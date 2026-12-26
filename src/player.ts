import { App } from "obsidian";
import { FullscreenVideoModal } from "./fullscreenModal";
import { setButtonIcon } from "./icons";
import { InlineVideoSettings } from "./types";
import {
	applyFirstFrameFragment,
	clamp,
	formatTime,
	isFastPlaybackRate,
	mapSeekBarRatio,
	mapStageGestureCoords,
	nextPlaybackRate,
} from "./utils";
import { VideoVolumeController } from "./volume";

export interface PlayerOverrides {
	start?: number;
	end?: number;
	loop?: boolean;
	muted?: boolean;
	speed?: number;
	maxHeightVh?: number;
}

const CONTROLS_AUTO_HIDE_MS = 2800;
const DOUBLE_TAP_WINDOW_MS = 240;
const LONG_PRESS_DELAY_MS = 250;
const MOVE_CANCEL_THRESHOLD_PX = 12;
const VOLUME_SLIDE_THRESHOLD_PX = 10;
const DISMISS_SWIPE_START_PX = 14;
const DISMISS_SWIPE_THRESHOLD_PX = 70;
const DISMISS_FLICK_THRESHOLD_PX = 35;
const DISMISS_FLICK_MAX_MS = 280;

type StageGestureMode = "idle" | "longpress" | "volume" | "dismiss";
type OrientationMode = "portrait" | "landscape";

const activeFullscreenPlayers = new Set<InlineVideoPlayer>();
const fullscreenListeners = new Set<(active: boolean) => void>();

export function hasActiveFullscreenPlayer(): boolean {
	return activeFullscreenPlayers.size > 0;
}

export function onFullscreenStateChange(listener: (active: boolean) => void): () => void {
	fullscreenListeners.add(listener);
	return () => fullscreenListeners.delete(listener);
}

function notifyFullscreenListeners(active: boolean): void {
	for (const listener of fullscreenListeners) {
		try {
			listener(active);
		} catch {
			// Ignore listener errors
		}
	}
}

/**
 * Applies all required iOS WebKit / WKWebView inline playback attributes
 * idempotently (only mutating attributes that actually differ) so iPhone plays inline
 * without triggering unnecessary DOM or AVPlayer pipeline reconfigurations.
 */
export function enforceInlineAttributes(
	video: HTMLVideoElement,
	settings: InlineVideoSettings,
	hideNativeControls: boolean
): void {
	if (!video.playsInline) {
		video.playsInline = true;
	}
	if (!video.hasAttribute("playsinline")) {
		video.setAttribute("playsinline", "");
	}
	if (!video.hasAttribute("webkit-playsinline")) {
		video.setAttribute("webkit-playsinline", "");
	}
	if (!video.hasAttribute("x-webkit-playsinline")) {
		video.setAttribute("x-webkit-playsinline", "");
	}
	if (video.getAttribute("controlsList") !== "nofullscreen") {
		video.setAttribute("controlsList", "nofullscreen");
	}

	const pitchVideo = video as HTMLVideoElement & {
		preservesPitch?: boolean;
		webkitPreservesPitch?: boolean;
	};
	if ("preservesPitch" in pitchVideo && pitchVideo.preservesPitch !== settings.preservePitch) {
		pitchVideo.preservesPitch = settings.preservePitch;
	}
	if ("webkitPreservesPitch" in pitchVideo && pitchVideo.webkitPreservesPitch !== settings.preservePitch) {
		pitchVideo.webkitPreservesPitch = settings.preservePitch;
	}

	if (!video.getAttribute("preload") || video.getAttribute("preload") === "none") {
		video.setAttribute("preload", "metadata");
	}

	if (hideNativeControls) {
		if (video.controls) {
			video.controls = false;
		}
		if (video.hasAttribute("controls")) {
			video.removeAttribute("controls");
		}
	} else {
		if (!video.controls) {
			video.controls = true;
		}
		if (!video.hasAttribute("controls")) {
			video.setAttribute("controls", "");
		}
	}

	if (settings.firstFramePreviewFix) {
		const rawSrc = video.getAttribute("src");
		if (rawSrc) {
			if (video.dataset.ivpFragmentApplied !== rawSrc) {
				const updated = applyFirstFrameFragment(rawSrc);
				if (updated !== rawSrc) {
					video.dataset.ivpFragmentApplied = updated;
					video.setAttribute("src", updated);
				} else {
					video.dataset.ivpFragmentApplied = rawSrc;
				}
			}
		} else {
			const sourceEl = video.querySelector<HTMLSourceElement>("source[src]");
			const childSrc = sourceEl?.getAttribute("src");
			if (sourceEl && childSrc && sourceEl.dataset.ivpFragmentApplied !== childSrc) {
				const updated = applyFirstFrameFragment(childSrc);
				if (updated !== childSrc) {
					sourceEl.dataset.ivpFragmentApplied = updated;
					sourceEl.setAttribute("src", updated);
				} else {
					sourceEl.dataset.ivpFragmentApplied = childSrc;
				}
			}
		}
	}
}

export class InlineVideoPlayer {
	readonly video: HTMLVideoElement;
	private app: App;
	private settings: InlineVideoSettings;
	private overrides: PlayerOverrides;
	private onPlayCallback?: (player: InlineVideoPlayer) => void;
	private onExitFullscreenCallback?: () => void;
	private volumeCtrl: VideoVolumeController;

	private originalControls: boolean;
	private hostEl: HTMLElement | null = null;
	private wrapperEl: HTMLDivElement | null = null;
	private stageEl: HTMLDivElement | null = null;
	private controlsEl: HTMLDivElement | null = null;
	private thumbBadgeEl: HTMLDivElement | null = null;
	private speedPillEl: HTMLDivElement | null = null;
	private volumeBarEl: HTMLDivElement | null = null;
	private volumeBarFillEl: HTMLDivElement | null = null;
	private playBtn: HTMLButtonElement | null = null;
	private skipBackBtn: HTMLButtonElement | null = null;
	private skipFwdBtn: HTMLButtonElement | null = null;
	private muteBtn: HTMLButtonElement | null = null;
	private orientationBtn: HTMLButtonElement | null = null;
	private speedBtn: HTMLButtonElement | null = null;
	private expandBtn: HTMLButtonElement | null = null;
	private currentTimeLabel: HTMLSpanElement | null = null;
	private durationLabel: HTMLSpanElement | null = null;
	private seekTrackEl: HTMLDivElement | null = null;
	private seekBufferedEl: HTMLDivElement | null = null;
	private seekFillEl: HTMLDivElement | null = null;
	private seekThumbEl: HTMLDivElement | null = null;
	private toastEl: HTMLDivElement | null = null;
	private errorEl: HTMLDivElement | null = null;

	// Fullscreen (Obsidian Modal) state
	private isTheater = false;
	private orientationMode: OrientationMode = "portrait";
	private modal: FullscreenVideoModal | null = null;
	private modalContainerEl: HTMLElement | null = null;
	private rotatorEl: HTMLDivElement | null = null;
	private theaterPlaceholder: Comment | null = null;
	private theaterCleanups: Array<() => void> = [];

	// Interaction & gesture state
	private controlsVisible = true;
	private isScrubbing = false;
	private scrubPointerId: number | null = null;
	private hideTimer: number | null = null;
	private toastTimer: number | null = null;
	private volumeHudTimer: number | null = null;
	private singleTapTimer: number | null = null;
	private longPressTimer: number | null = null;
	private rateRampRaf: number | null = null;

	private activeStagePointerId: number | null = null;
	private gestureMode: StageGestureMode = "idle";
	private pointerStartX = 0;
	private pointerStartY = 0;
	private pointerStartTime = 0;
	private pointerStartedInLeftHalf = false;
	private volumeSlideStartLevel = 1;
	private dismissLastVdy = 0;
	private preLongPressRate = 1;
	private autoMutedForFastPlayback = false;
	private suppressNextClickUntil = 0;

	// Thumbnail tap vs scroll guard
	private thumbPointerId: number | null = null;
	private thumbStartX = 0;
	private thumbStartY = 0;
	private thumbMoved = false;

	private lastTapTime = 0;
	private lastTapZone: "left" | "center" | "right" | null = null;
	private appliedInitialStart = false;
	private appliedInitialRate = false;
	private lastRenderedCurrentSec = -1;
	private lastRenderedDurationSec = -1;
	private destroyed = false;

	private cleanups: Array<() => void> = [];
	private uiCleanups: Array<() => void> = [];

	constructor(
		app: App,
		video: HTMLVideoElement,
		settings: InlineVideoSettings,
		overrides: PlayerOverrides = {},
		onPlayCallback?: (player: InlineVideoPlayer) => void
	) {
		this.app = app;
		this.video = video;
		this.settings = { ...settings };
		this.overrides = overrides;
		this.onPlayCallback = onPlayCallback;
		this.originalControls = video.hasAttribute("controls") || video.controls;
		this.volumeCtrl = new VideoVolumeController(video);

		this.initialize();
	}

	private initialize(): void {
		this.video.dataset.ivpManaged = "true";
		this.applyDefaultsToVideo();
		this.bindVideoEvents();
		this.applyMode();
	}

	private applyDefaultsToVideo(): void {
		const targetLoop = this.overrides.loop ?? false;
		const targetMuted = this.overrides.muted ?? this.settings.defaultMuted;
		const targetRate = this.overrides.speed ?? this.settings.defaultPlaybackRate;

		if (targetLoop) {
			this.video.loop = true;
		}
		if (targetMuted) {
			this.video.muted = true;
		}
		if (Number.isFinite(targetRate) && targetRate > 0) {
			this.video.defaultPlaybackRate = targetRate;
			this.applyPlaybackRate(targetRate);
		}
	}

	updateSettings(nextSettings: InlineVideoSettings): void {
		if (this.destroyed) {
			return;
		}
		const modeChanged = this.settings.controlMode !== nextSettings.controlMode;
		this.settings = { ...nextSettings };

		if (modeChanged) {
			this.teardownCustomUI();
			this.applyMode();
		} else {
			enforceInlineAttributes(this.video, this.settings, this.settings.controlMode === "custom");
			this.applyMaxHeight();
			this.updateSkipLabels();
			this.syncFastPlaybackMute();
		}
	}

	private applyMode(): void {
		const useCustom = this.settings.controlMode === "custom";
		enforceInlineAttributes(this.video, this.settings, useCustom);

		if (useCustom) {
			if (!this.isTheater && !this.video.paused) {
				this.video.pause();
			}
			this.mountCustomUI();
			this.applyMaxHeight();
			this.syncUI();
		} else {
			this.applyMaxHeight();
		}
	}

	private applyMaxHeight(): void {
		const maxVh = this.overrides.maxHeightVh ?? this.settings.maxHeightVh;
		if (maxVh > 0) {
			this.video.style.setProperty("--ivp-max-height", `${maxVh}vh`);
			this.video.classList.add("ivp-constrained");
		} else {
			this.video.style.removeProperty("--ivp-max-height");
			this.video.classList.remove("ivp-constrained");
		}
	}

	private getActiveWindow(): Window {
		return this.modalContainerEl?.ownerDocument?.defaultView ?? this.video.ownerDocument?.defaultView ?? window;
	}

	private isPhysicalPortrait(): boolean {
		const win = this.getActiveWindow();
		return win.innerHeight >= win.innerWidth;
	}

	private isCssRotatedLandscape(): boolean {
		return this.isTheater && this.orientationMode === "landscape" && this.isPhysicalPortrait();
	}

	private isPortraitLayout(): boolean {
		return this.orientationMode === "portrait";
	}

	private addCleanup(
		target: EventTarget,
		type: string,
		listener: EventListenerOrEventListenerObject,
		options?: AddEventListenerOptions | boolean,
		bucket: Array<() => void> = this.cleanups
	): void {
		target.addEventListener(type, listener, options);
		bucket.push(() => target.removeEventListener(type, listener, options));
	}

	private bindVideoEvents(): void {
		const onPlay = () => {
			if (this.settings.controlMode === "custom" && !this.isTheater) {
				this.video.pause();
				return;
			}
			this.volumeCtrl.resumeIfNeeded();
			this.onPlayCallback?.(this);
			this.hideError();
			this.syncUI();
			this.scheduleAutoHide();
		};

		const onPauseOrEnd = () => {
			this.endLongPressSpeed(false);
			this.clearHideTimer();
			this.setControlsVisible(true);
			this.syncUI();
		};

		const onTimeUpdate = () => {
			if (this.overrides.end !== undefined && this.video.currentTime >= this.overrides.end) {
				if (this.video.loop) {
					this.video.currentTime = this.overrides.start ?? 0;
				} else {
					this.video.pause();
				}
			}
			if (this.isTheater && this.controlsVisible && !this.isScrubbing) {
				this.updateProgressUI();
			}
		};

		const onLoadedMetadata = () => {
			if (!this.appliedInitialStart && this.overrides.start !== undefined) {
				this.appliedInitialStart = true;
				const maxDur = Number.isFinite(this.video.duration) ? this.video.duration : this.overrides.start;
				this.video.currentTime = clamp(this.overrides.start, 0, maxDur);
			}
			if (!this.appliedInitialRate) {
				this.appliedInitialRate = true;
				const targetRate = this.overrides.speed ?? this.settings.defaultPlaybackRate;
				if (Number.isFinite(targetRate) && targetRate > 0 && Math.abs(targetRate - this.video.playbackRate) > 0.01) {
					this.applyPlaybackRate(targetRate);
				}
			}
			this.hideError();
			this.syncUI();
		};

		const onDurationChange = () => {
			if (this.thumbBadgeEl) {
				const dur = this.video.duration;
				this.thumbBadgeEl.textContent = Number.isFinite(dur) && dur > 0 ? formatTime(dur) : "動画";
			}
			if (this.isTheater && this.controlsVisible) {
				this.updateProgressUI();
			}
		};

		const onProgress = () => {
			if (this.isTheater && this.controlsVisible) {
				this.updateBufferedUI();
			}
		};

		const onVolumeChange = () => {
			this.updateMuteButtonUI();
		};

		const onRateChange = () => {
			if (this.gestureMode !== "longpress") {
				this.updateSpeedButtonUI();
			}
		};

		const onError = () => {
			this.showError(this.describeMediaError());
		};

		this.addCleanup(this.video, "play", onPlay);
		this.addCleanup(this.video, "pause", onPauseOrEnd);
		this.addCleanup(this.video, "ended", onPauseOrEnd);
		this.addCleanup(this.video, "timeupdate", onTimeUpdate);
		this.addCleanup(this.video, "loadedmetadata", onLoadedMetadata);
		this.addCleanup(this.video, "durationchange", onDurationChange);
		this.addCleanup(this.video, "progress", onProgress);
		this.addCleanup(this.video, "volumechange", onVolumeChange);
		this.addCleanup(this.video, "ratechange", onRateChange);
		this.addCleanup(this.video, "error", onError);
	}

	private describeMediaError(): string {
		const err = this.video.error;
		if (!err) {
			return "動画を読み込めませんでした。";
		}
		switch (err.code) {
			case MediaError.MEDIA_ERR_SRC_NOT_SUPPORTED:
				return "iOS非対応の形式、またはファイルが見つかりません（MP4/MOV推奨・iCloudのダウンロード状態を確認してください）。";
			case MediaError.MEDIA_ERR_DECODE:
				return "動画のデコードに失敗しました（H.264/AAC形式のMP4を推奨します）。";
			case MediaError.MEDIA_ERR_NETWORK:
				return "動画ファイルの読み込み中にエラーが発生しました。";
			default:
				return "動画を再生できませんでした。";
		}
	}

	private mountCustomUI(): void {
		if (this.wrapperEl || !this.video.parentElement) {
			return;
		}

		const parent = this.video.parentElement;
		this.hostEl = parent.closest<HTMLElement>(".internal-embed.media-embed, .video-embed");
		if (this.hostEl) {
			this.hostEl.classList.add("ivp-embed-host");
		}

		const wrapper = document.createElement("div");
		wrapper.className = "ivp-wrapper ivp-controls-visible";
		wrapper.setAttribute("data-ivp-wrapper", "true");

		const stage = document.createElement("div");
		stage.className = "ivp-stage";

		parent.insertBefore(wrapper, this.video);
		stage.appendChild(this.video);
		this.video.classList.add("ivp-video");
		wrapper.appendChild(stage);

		// Subtle corner duration badge shown on inline thumbnail (never in the center)
		const thumbBadge = document.createElement("div");
		thumbBadge.className = "ivp-thumb-badge";
		thumbBadge.textContent = "動画";
		stage.appendChild(thumbBadge);

		// Persistent pill shown while long-pressing for fast playback
		const speedPill = document.createElement("div");
		speedPill.className = "ivp-speed-pill";
		speedPill.setAttribute("aria-live", "polite");
		stage.appendChild(speedPill);

		// Minimal single-bar Volume indicator on the left side (no icon, no % number)
		const volumeBar = document.createElement("div");
		volumeBar.className = "ivp-volume-bar";
		volumeBar.setAttribute("aria-hidden", "true");

		const volumeBarFill = document.createElement("div");
		volumeBarFill.className = "ivp-volume-bar-fill";
		volumeBar.appendChild(volumeBarFill);
		stage.appendChild(volumeBar);

		// Seek / action toast indicator
		const toastEl = document.createElement("div");
		toastEl.className = "ivp-toast";
		toastEl.setAttribute("aria-live", "polite");
		stage.appendChild(toastEl);

		// Error banner (hidden unless media error occurs)
		const errorEl = document.createElement("div");
		errorEl.className = "ivp-error";
		errorEl.hidden = true;
		stage.appendChild(errorEl);

		// Controls panel (sibling of stage so in portrait fullscreen it sits strictly BELOW the video)
		const controls = document.createElement("div");
		controls.className = "ivp-controls";

		// Seek bar row
		const seekContainer = document.createElement("div");
		seekContainer.className = "ivp-seek-container";
		seekContainer.setAttribute("role", "slider");
		seekContainer.setAttribute("aria-label", "再生位置");
		seekContainer.setAttribute("aria-valuemin", "0");
		seekContainer.setAttribute("aria-valuemax", "100");
		seekContainer.setAttribute("aria-valuenow", "0");

		const seekTrack = document.createElement("div");
		seekTrack.className = "ivp-seek-track";

		const seekBuffered = document.createElement("div");
		seekBuffered.className = "ivp-seek-buffered";

		const seekFill = document.createElement("div");
		seekFill.className = "ivp-seek-fill";

		const seekThumb = document.createElement("div");
		seekThumb.className = "ivp-seek-thumb";

		seekTrack.appendChild(seekBuffered);
		seekTrack.appendChild(seekFill);
		seekTrack.appendChild(seekThumb);
		seekContainer.appendChild(seekTrack);
		controls.appendChild(seekContainer);

		// Compact time row directly below seek bar
		const timeRow = document.createElement("div");
		timeRow.className = "ivp-time-row";

		const currentTimeLabel = document.createElement("span");
		currentTimeLabel.className = "ivp-time";
		currentTimeLabel.textContent = "0:00";

		const durationLabel = document.createElement("span");
		durationLabel.className = "ivp-time";
		durationLabel.textContent = "0:00";

		timeRow.appendChild(currentTimeLabel);
		timeRow.appendChild(durationLabel);
		controls.appendChild(timeRow);

		// Buttons row: 3-column grid with large Play/Pause dead-center below the seek bar
		const bar = document.createElement("div");
		bar.className = "ivp-bar";

		const leftGroup = document.createElement("div");
		leftGroup.className = "ivp-bar-group ivp-bar-left";

		const skipBackBtn = this.createControlButton("skipBack", `${this.settings.skipSeconds}秒戻る`, 18);
		const skipFwdBtn = this.createControlButton("skipForward", `${this.settings.skipSeconds}秒進む`, 18);
		leftGroup.appendChild(skipBackBtn);
		leftGroup.appendChild(skipFwdBtn);

		const centerGroup = document.createElement("div");
		centerGroup.className = "ivp-bar-group ivp-bar-center";

		const playBtn = this.createControlButton("play", "再生 / 一時停止", 28);
		playBtn.classList.add("ivp-btn-play");
		centerGroup.appendChild(playBtn);

		const rightGroup = document.createElement("div");
		rightGroup.className = "ivp-bar-group ivp-bar-right";

		const speedBtn = document.createElement("button");
		speedBtn.type = "button";
		speedBtn.className = "ivp-btn ivp-btn-text";
		speedBtn.setAttribute("aria-label", "再生速度");
		speedBtn.textContent = "1x";

		// Portrait / Landscape orientation toggle
		const orientationBtn = this.createControlButton("rotateLandscape", "横再生に切替", 18);
		const muteBtn = this.createControlButton("volumeOn", "ミュート切替", 18);
		const expandBtn = this.createControlButton("collapse", "全画面を閉じる", 17);

		rightGroup.appendChild(speedBtn);
		rightGroup.appendChild(orientationBtn);
		rightGroup.appendChild(muteBtn);
		rightGroup.appendChild(expandBtn);

		bar.appendChild(leftGroup);
		bar.appendChild(centerGroup);
		bar.appendChild(rightGroup);
		controls.appendChild(bar);
		wrapper.appendChild(controls);

		this.wrapperEl = wrapper;
		this.stageEl = stage;
		this.controlsEl = controls;
		this.thumbBadgeEl = thumbBadge;
		this.speedPillEl = speedPill;
		this.volumeBarEl = volumeBar;
		this.volumeBarFillEl = volumeBarFill;
		this.playBtn = playBtn;
		this.skipBackBtn = skipBackBtn;
		this.skipFwdBtn = skipFwdBtn;
		this.muteBtn = muteBtn;
		this.orientationBtn = orientationBtn;
		this.speedBtn = speedBtn;
		this.expandBtn = expandBtn;
		this.currentTimeLabel = currentTimeLabel;
		this.durationLabel = durationLabel;
		this.seekTrackEl = seekContainer;
		this.seekBufferedEl = seekBuffered;
		this.seekFillEl = seekFill;
		this.seekThumbEl = seekThumb;
		this.toastEl = toastEl;
		this.errorEl = errorEl;

		this.bindCustomUIEvents();
	}

	private createControlButton(
		icon: Parameters<typeof setButtonIcon>[1],
		ariaLabel: string,
		size: number
	): HTMLButtonElement {
		const btn = document.createElement("button");
		btn.type = "button";
		btn.className = "ivp-btn";
		btn.setAttribute("aria-label", ariaLabel);
		setButtonIcon(btn, icon, size);
		return btn;
	}

	private stopEditorPropagation(e: Event): void {
		if (this.settings.preventLivePreviewKeyboard) {
			e.stopPropagation();
		}
	}

	private bindCustomUIEvents(): void {
		if (
			!this.wrapperEl ||
			!this.stageEl ||
			!this.controlsEl ||
			!this.playBtn ||
			!this.skipBackBtn ||
			!this.skipFwdBtn ||
			!this.muteBtn ||
			!this.orientationBtn ||
			!this.speedBtn ||
			!this.expandBtn ||
			!this.seekTrackEl
		) {
			return;
		}

		for (const evtName of ["mousedown", "pointerdown", "touchstart", "click"]) {
			this.addCleanup(
				this.wrapperEl,
				evtName,
				(e) => this.stopEditorPropagation(e),
				{ passive: true },
				this.uiCleanups
			);
		}

		this.addCleanup(
			this.stageEl,
			"contextmenu",
			(e) => {
				if (this.isTheater) {
					e.preventDefault();
				}
			},
			undefined,
			this.uiCleanups
		);

		this.bindStageGestureEvents(this.stageEl);

		this.addCleanup(
			this.stageEl,
			"click",
			(e) => {
				e.preventDefault();
				e.stopPropagation();
				if (Date.now() < this.suppressNextClickUntil) {
					return;
				}
				if (!this.isTheater) {
					if (!this.thumbMoved) {
						this.enterTheaterMode(true);
					}
					return;
				}
				this.handleFullscreenStageTap(e as MouseEvent);
			},
			undefined,
			this.uiCleanups
		);

		this.addCleanup(
			this.controlsEl,
			"click",
			(e) => {
				e.stopPropagation();
				if (!this.video.paused) {
					this.scheduleAutoHide();
				}
			},
			undefined,
			this.uiCleanups
		);

		this.addCleanup(
			this.playBtn,
			"click",
			(e) => {
				e.preventDefault();
				e.stopPropagation();
				this.togglePlay();
			},
			undefined,
			this.uiCleanups
		);

		this.addCleanup(
			this.skipBackBtn,
			"click",
			(e) => {
				e.preventDefault();
				e.stopPropagation();
				this.seekBy(-this.settings.skipSeconds);
			},
			undefined,
			this.uiCleanups
		);

		this.addCleanup(
			this.skipFwdBtn,
			"click",
			(e) => {
				e.preventDefault();
				e.stopPropagation();
				this.seekBy(this.settings.skipSeconds);
			},
			undefined,
			this.uiCleanups
		);

		this.addCleanup(
			this.speedBtn,
			"click",
			(e) => {
				e.preventDefault();
				e.stopPropagation();
				const next = nextPlaybackRate(this.video.playbackRate);
				this.applyPlaybackRate(next);
				this.showToast(`${next}x`);
				this.syncUI();
				this.scheduleAutoHide();
			},
			undefined,
			this.uiCleanups
		);

		this.addCleanup(
			this.orientationBtn,
			"click",
			(e) => {
				e.preventDefault();
				e.stopPropagation();
				this.toggleOrientationMode();
			},
			undefined,
			this.uiCleanups
		);

		this.addCleanup(
			this.muteBtn,
			"click",
			(e) => {
				e.preventDefault();
				e.stopPropagation();
				// Manual mute/unmute explicitly overrides fast-playback auto-mute
				this.autoMutedForFastPlayback = false;
				const muted = this.volumeCtrl.toggleMute();
				this.showToast(muted ? "ミュート" : "音声 ON");
				this.syncUI();
				this.scheduleAutoHide();
			},
			undefined,
			this.uiCleanups
		);

		this.addCleanup(
			this.expandBtn,
			"click",
			(e) => {
				e.preventDefault();
				e.stopPropagation();
				this.exitTheaterMode();
			},
			undefined,
			this.uiCleanups
		);

		this.bindSeekBarEvents(this.seekTrackEl);
	}

	private bindStageGestureEvents(stageEl: HTMLDivElement): void {
		this.addCleanup(
			stageEl,
			"pointerdown",
			(e) => {
				const pe = e as PointerEvent;
				if (!pe.isPrimary || pe.button === 2) {
					return;
				}

				if (!this.isTheater) {
					this.thumbPointerId = pe.pointerId;
					this.thumbStartX = pe.clientX;
					this.thumbStartY = pe.clientY;
					this.thumbMoved = false;
					return;
				}

				// Fullscreen stage gesture start
				this.activeStagePointerId = pe.pointerId;
				this.gestureMode = "idle";
				this.pointerStartX = pe.clientX;
				this.pointerStartY = pe.clientY;
				this.pointerStartTime = Date.now();
				this.dismissLastVdy = 0;

				const rect = stageEl.getBoundingClientRect();
				const mapped = mapStageGestureCoords(
					pe.clientX,
					pe.clientY,
					pe.clientX,
					pe.clientY,
					rect,
					this.isCssRotatedLandscape()
				);
				this.pointerStartedInLeftHalf = mapped.relX < 0.5;
				this.volumeSlideStartLevel = this.volumeCtrl.getVolume();

				this.clearLongPressTimer();
				this.longPressTimer = window.setTimeout(() => {
					this.longPressTimer = null;
					if (this.activeStagePointerId === null || this.gestureMode !== "idle" || !this.isTheater) {
						return;
					}
					if (!this.video.paused) {
						this.startLongPressSpeed();
					}
				}, LONG_PRESS_DELAY_MS);
			},
			undefined,
			this.uiCleanups
		);

		this.addCleanup(
			stageEl,
			"pointermove",
			(e) => {
				const pe = e as PointerEvent;

				if (!this.isTheater) {
					if (this.thumbPointerId === pe.pointerId) {
						const dist = Math.hypot(pe.clientX - this.thumbStartX, pe.clientY - this.thumbStartY);
						if (dist > MOVE_CANCEL_THRESHOLD_PX) {
							this.thumbMoved = true;
						}
					}
					return;
				}

				if (this.activeStagePointerId !== pe.pointerId) {
					return;
				}

				const rect = stageEl.getBoundingClientRect();
				const { vdx, vdy, visualHeight } = mapStageGestureCoords(
					pe.clientX,
					pe.clientY,
					this.pointerStartX,
					this.pointerStartY,
					rect,
					this.isCssRotatedLandscape()
				);
				const absVdx = Math.abs(vdx);
				const absVdy = Math.abs(vdy);

				if (this.gestureMode === "idle") {
					if (Math.hypot(vdx, vdy) > MOVE_CANCEL_THRESHOLD_PX) {
						this.clearLongPressTimer();
					}

					// Left half vertical slide -> volume adjustment
					if (
						this.pointerStartedInLeftHalf &&
						absVdy >= VOLUME_SLIDE_THRESHOLD_PX &&
						absVdy > absVdx * 1.15
					) {
						this.clearLongPressTimer();
						this.gestureMode = "volume";
						try {
							stageEl.setPointerCapture(pe.pointerId);
						} catch {
							// Ignore
						}
					}
					// Right half downward swipe -> exit fullscreen
					else if (
						!this.pointerStartedInLeftHalf &&
						vdy >= DISMISS_SWIPE_START_PX &&
						vdy > absVdx * 1.15
					) {
						this.clearLongPressTimer();
						this.gestureMode = "dismiss";
						try {
							stageEl.setPointerCapture(pe.pointerId);
						} catch {
							// Ignore
						}
					}
				}

				if (this.gestureMode === "volume") {
					pe.preventDefault();
					pe.stopPropagation();
					this.autoMutedForFastPlayback = false;
					const sensitivity = clamp(visualHeight * 0.45, 150, 260);
					// Sliding UP (negative vdy) increases volume; sliding DOWN decreases volume
					const nextVolume = clamp(this.volumeSlideStartLevel - vdy / sensitivity, 0, 1);
					const applied = this.volumeCtrl.setVolume(nextVolume, true);
					this.showVolumeBar(applied);
					this.updateMuteButtonUI();
				} else if (this.gestureMode === "dismiss") {
					pe.preventDefault();
					pe.stopPropagation();
					this.dismissLastVdy = Math.max(0, vdy);
					const offset = clamp(this.dismissLastVdy * 0.45, 0, 120);
					const opacity = 1 - clamp(this.dismissLastVdy / 420, 0, 0.45);
					stageEl.style.transform = `translateY(${offset}px)`;
					stageEl.style.opacity = String(opacity);
				}
			},
			undefined,
			this.uiCleanups
		);

		const finishStageGesture = (e: Event) => {
			const pe = e as PointerEvent;
			if (!this.isTheater) {
				if (this.thumbPointerId === pe.pointerId) {
					this.thumbPointerId = null;
				}
				return;
			}
			if (this.activeStagePointerId !== pe.pointerId) {
				return;
			}

			this.clearLongPressTimer();
			const endedMode = this.gestureMode;
			const elapsedMs = Date.now() - this.pointerStartTime;
			const finalDismissVdy = this.dismissLastVdy;

			this.gestureMode = "idle";
			this.activeStagePointerId = null;
			this.dismissLastVdy = 0;

			try {
				if (stageEl.hasPointerCapture(pe.pointerId)) {
					stageEl.releasePointerCapture(pe.pointerId);
				}
			} catch {
				// Ignore
			}

			if (endedMode === "longpress") {
				this.endLongPressSpeed(true);
				this.suppressNextClickUntil = Date.now() + 350;
			} else if (endedMode === "volume") {
				this.scheduleHideVolumeBar();
				this.suppressNextClickUntil = Date.now() + 350;
			} else if (endedMode === "dismiss") {
				stageEl.style.transform = "";
				stageEl.style.opacity = "";
				this.suppressNextClickUntil = Date.now() + 450;
				const shouldClose =
					finalDismissVdy >= DISMISS_SWIPE_THRESHOLD_PX ||
					(finalDismissVdy >= DISMISS_FLICK_THRESHOLD_PX && elapsedMs <= DISMISS_FLICK_MAX_MS);
				if (shouldClose) {
					this.exitTheaterMode();
				}
			}
		};

		this.addCleanup(stageEl, "pointerup", finishStageGesture, undefined, this.uiCleanups);
		this.addCleanup(stageEl, "pointercancel", finishStageGesture, undefined, this.uiCleanups);

		// Prevent iOS Safari bounce scroll / Obsidian edge swipe when interacting in fullscreen stage
		this.addCleanup(
			stageEl,
			"touchmove",
			(e) => {
				if (this.isTheater) {
					e.preventDefault();
					e.stopPropagation();
				}
			},
			{ passive: false },
			this.uiCleanups
		);
	}

	private cancelRateRamp(): void {
		if (this.rateRampRaf !== null) {
			window.cancelAnimationFrame(this.rateRampRaf);
			this.rateRampRaf = null;
		}
	}

	private updateSpeedButtonUI(displayRate?: number): void {
		if (!this.speedBtn) {
			return;
		}
		const rate = Number((displayRate ?? this.video.playbackRate).toFixed(2));
		const label = `${rate}x`;
		if (this.speedBtn.textContent !== label) {
			this.speedBtn.textContent = label;
		}
		this.speedBtn.classList.toggle("ivp-active", Math.abs(rate - 1) > 0.01);
	}

	/**
	 * Applies a playback rate change while coordinating the optional `muteOnFastPlayback` setting.
	 * Ordering is deliberate for iOS AVPlayer:
	 * - Entering fast playback (>1.0x): mute BEFORE raising playbackRate so AVPlayer skips audio
	 *   time-stretch/pitch-shift buffer re-priming during the speed transition.
	 * - Returning to normal/slow speed (<=1.0x): restore playbackRate FIRST, then unmute so audio
	 *   resumes cleanly at 1.0x without running fast-speed DSP.
	 */
	private applyPlaybackRate(nextRate: number): void {
		const shouldAutoMute = this.settings.muteOnFastPlayback && isFastPlaybackRate(nextRate);
		if (shouldAutoMute) {
			if (!this.autoMutedForFastPlayback && !this.video.muted && this.volumeCtrl.getVolume() > 0.005) {
				this.autoMutedForFastPlayback = true;
				this.volumeCtrl.setTemporaryMute(true);
			}
			this.video.playbackRate = nextRate;
		} else {
			this.video.playbackRate = nextRate;
			if (this.autoMutedForFastPlayback) {
				this.autoMutedForFastPlayback = false;
				this.volumeCtrl.setTemporaryMute(false);
			}
		}
		this.updateMuteButtonUI();
	}

	private syncFastPlaybackMute(): void {
		const isFast = isFastPlaybackRate(this.video.playbackRate);
		if (this.settings.muteOnFastPlayback && isFast) {
			if (!this.autoMutedForFastPlayback && !this.video.muted && this.volumeCtrl.getVolume() > 0.005) {
				this.autoMutedForFastPlayback = true;
				this.volumeCtrl.setTemporaryMute(true);
				this.updateMuteButtonUI();
			}
		} else if (this.autoMutedForFastPlayback) {
			this.autoMutedForFastPlayback = false;
			this.volumeCtrl.setTemporaryMute(false);
			this.updateMuteButtonUI();
		}
	}

	private startLongPressSpeed(): void {
		this.gestureMode = "longpress";
		this.preLongPressRate = this.video.playbackRate;
		const fastRate = this.settings.longPressPlaybackRate;

		// Single atomic write to playbackRate (with optional pre-mute so AVPlayer skips audio DSP transition)
		this.applyPlaybackRate(fastRate);

		// Defer visual pill reveal to next animation frame so style work never contends with media rate switch
		this.cancelRateRamp();
		this.rateRampRaf = window.requestAnimationFrame(() => {
			this.rateRampRaf = null;
			if (this.gestureMode !== "longpress" || !this.speedPillEl) {
				return;
			}
			const label = `▶▶ ${fastRate}x`;
			if (this.speedPillEl.textContent !== label) {
				this.speedPillEl.textContent = label;
			}
			this.speedPillEl.classList.add("ivp-speed-pill-visible");
		});
	}

	private endLongPressSpeed(restoreRate: boolean): void {
		this.cancelRateRamp();
		if (restoreRate && Number.isFinite(this.preLongPressRate) && this.preLongPressRate > 0) {
			this.applyPlaybackRate(this.preLongPressRate);
		} else {
			this.syncFastPlaybackMute();
		}
		this.speedPillEl?.classList.remove("ivp-speed-pill-visible");
	}

	private clearLongPressTimer(): void {
		if (this.longPressTimer !== null) {
			window.clearTimeout(this.longPressTimer);
			this.longPressTimer = null;
		}
	}

	private showVolumeBar(level: number): void {
		if (!this.volumeBarEl || !this.volumeBarFillEl) {
			return;
		}
		const pct = clamp(level, 0, 1) * 100;
		this.volumeBarFillEl.style.height = `${pct}%`;
		this.volumeBarEl.classList.add("ivp-volume-bar-visible");
		if (this.volumeHudTimer !== null) {
			window.clearTimeout(this.volumeHudTimer);
			this.volumeHudTimer = null;
		}
	}

	private scheduleHideVolumeBar(): void {
		if (this.volumeHudTimer !== null) {
			window.clearTimeout(this.volumeHudTimer);
		}
		this.volumeHudTimer = window.setTimeout(() => {
			this.volumeHudTimer = null;
			this.volumeBarEl?.classList.remove("ivp-volume-bar-visible");
		}, 650);
	}

	private bindSeekBarEvents(seekEl: HTMLDivElement): void {
		const seekToPointer = (clientX: number, clientY: number) => {
			const rect = seekEl.getBoundingClientRect();
			const ratio = mapSeekBarRatio(clientX, clientY, rect, this.isCssRotatedLandscape());
			const duration = this.video.duration;
			if (Number.isFinite(duration) && duration > 0) {
				this.video.currentTime = ratio * duration;
				this.renderProgress(ratio * duration, duration);
			}
		};

		this.addCleanup(
			seekEl,
			"pointerdown",
			(e) => {
				const pe = e as PointerEvent;
				pe.preventDefault();
				pe.stopPropagation();
				this.isScrubbing = true;
				this.scrubPointerId = pe.pointerId;
				seekEl.classList.add("ivp-scrubbing");
				try {
					seekEl.setPointerCapture(pe.pointerId);
				} catch {
					// Ignore
				}
				this.clearHideTimer();
				seekToPointer(pe.clientX, pe.clientY);
			},
			undefined,
			this.uiCleanups
		);

		this.addCleanup(
			seekEl,
			"pointermove",
			(e) => {
				const pe = e as PointerEvent;
				if (!this.isScrubbing || (this.scrubPointerId !== null && pe.pointerId !== this.scrubPointerId)) {
					return;
				}
				pe.preventDefault();
				pe.stopPropagation();
				seekToPointer(pe.clientX, pe.clientY);
			},
			undefined,
			this.uiCleanups
		);

		const endScrub = (e: Event) => {
			if (!this.isScrubbing) {
				return;
			}
			const pe = e as PointerEvent;
			if (this.scrubPointerId !== null && pe.pointerId !== undefined && pe.pointerId !== this.scrubPointerId) {
				return;
			}
			e.stopPropagation();
			this.isScrubbing = false;
			if (this.scrubPointerId !== null) {
				try {
					seekEl.releasePointerCapture(this.scrubPointerId);
				} catch {
					// Ignore
				}
			}
			this.scrubPointerId = null;
			seekEl.classList.remove("ivp-scrubbing");
			if (!this.video.paused) {
				this.scheduleAutoHide();
			}
		};

		this.addCleanup(seekEl, "pointerup", endScrub, undefined, this.uiCleanups);
		this.addCleanup(seekEl, "pointercancel", endScrub, undefined, this.uiCleanups);

		this.addCleanup(
			seekEl,
			"touchstart",
			(e) => {
				e.stopPropagation();
			},
			{ passive: true },
			this.uiCleanups
		);
		this.addCleanup(
			seekEl,
			"touchmove",
			(e) => {
				e.preventDefault();
				e.stopPropagation();
			},
			{ passive: false },
			this.uiCleanups
		);
	}

	private handleFullscreenStageTap(e: MouseEvent): void {
		if (!this.settings.enableDoubleTapSeek) {
			this.performSingleFullscreenTap();
			return;
		}

		const rect = this.stageEl?.getBoundingClientRect() ?? this.video.getBoundingClientRect();
		const { relX } = mapStageGestureCoords(
			e.clientX,
			e.clientY,
			e.clientX,
			e.clientY,
			rect,
			this.isCssRotatedLandscape()
		);
		const zone: "left" | "center" | "right" = relX < 0.35 ? "left" : relX > 0.65 ? "right" : "center";

		const now = Date.now();
		if (zone !== "center" && this.lastTapZone === zone && now - this.lastTapTime <= DOUBLE_TAP_WINDOW_MS) {
			if (this.singleTapTimer !== null) {
				window.clearTimeout(this.singleTapTimer);
				this.singleTapTimer = null;
			}
			this.lastTapTime = 0;
			this.lastTapZone = null;

			if (zone === "left") {
				this.seekBy(-this.settings.skipSeconds);
			} else {
				this.seekBy(this.settings.skipSeconds);
			}
			return;
		}

		this.lastTapTime = now;
		this.lastTapZone = zone;
		if (this.singleTapTimer !== null) {
			window.clearTimeout(this.singleTapTimer);
		}
		this.singleTapTimer = window.setTimeout(() => {
			this.singleTapTimer = null;
			this.performSingleFullscreenTap();
		}, DOUBLE_TAP_WINDOW_MS);
	}

	private performSingleFullscreenTap(): void {
		// Single tap never toggles play/pause.
		// In portrait mode controls stay below the video, so tapping the video does nothing.
		if (this.isPortraitLayout()) {
			return;
		}

		// In landscape mode, single tap only toggles control bar visibility.
		this.setControlsVisible(!this.controlsVisible);
		if (this.controlsVisible) {
			this.scheduleAutoHide();
		} else {
			this.clearHideTimer();
		}
	}

	private toggleOrientationMode(): void {
		this.orientationMode = this.orientationMode === "portrait" ? "landscape" : "portrait";
		this.applyOrientationClasses();
		this.showToast(this.orientationMode === "landscape" ? "横再生" : "縦再生");
		this.syncUI();

		if (this.isPortraitLayout()) {
			this.clearHideTimer();
			this.setControlsVisible(true);
		} else if (!this.video.paused) {
			this.setControlsVisible(true);
			this.scheduleAutoHide();
		}
	}

	private applyOrientationClasses(): void {
		if (!this.rotatorEl || !this.wrapperEl) {
			return;
		}
		const isLandscape = this.orientationMode === "landscape";
		const forceRotate = this.isCssRotatedLandscape();

		this.rotatorEl.classList.toggle("ivp-mode-portrait", !isLandscape);
		this.rotatorEl.classList.toggle("ivp-mode-landscape", isLandscape);
		this.rotatorEl.classList.toggle("ivp-force-landscape", forceRotate);
	}

	togglePlay(): void {
		if (this.settings.controlMode === "custom" && !this.isTheater) {
			this.enterTheaterMode(true);
			return;
		}
		enforceInlineAttributes(this.video, this.settings, this.settings.controlMode === "custom");
		if (this.video.paused || this.video.ended) {
			if (this.overrides.end !== undefined && this.video.currentTime >= this.overrides.end) {
				this.video.currentTime = this.overrides.start ?? 0;
			}
			this.volumeCtrl.resumeIfNeeded();
			const playPromise = this.video.play();
			if (playPromise && typeof playPromise.catch === "function") {
				playPromise.catch(() => {
					this.showError("再生を開始できませんでした。下の再生ボタンをタップしてください。");
				});
			}
		} else {
			this.video.pause();
		}
	}

	pause(): void {
		if (!this.video.paused) {
			this.video.pause();
		}
	}

	seekBy(deltaSeconds: number): void {
		const duration = this.video.duration;
		const current = Number.isFinite(this.video.currentTime) ? this.video.currentTime : 0;
		const upper = Number.isFinite(duration) && duration > 0 ? duration : current + Math.max(0, deltaSeconds);
		const target = clamp(current + deltaSeconds, 0, upper);
		this.video.currentTime = target;
		this.updateProgressUI();
		const sign = deltaSeconds >= 0 ? "+" : "";
		this.showToast(`${sign}${deltaSeconds}s`);
		if (!this.video.paused) {
			this.scheduleAutoHide();
		}
	}

	openFullscreen(onExit?: () => void): void {
		this.onExitFullscreenCallback = onExit;
		this.enterTheaterMode(true);
	}

	private enterTheaterMode(autoPlay: boolean): void {
		if (this.isTheater || !this.wrapperEl) {
			return;
		}
		const wrapper = this.wrapperEl;
		const parentNode = wrapper.parentNode;
		if (parentNode) {
			const placeholder = document.createComment("ivp-theater-placeholder");
			parentNode.insertBefore(placeholder, wrapper);
			this.theaterPlaceholder = placeholder;
		}

		this.orientationMode = this.isPhysicalPortrait() ? "portrait" : "landscape";

		const modal = new FullscreenVideoModal(
			this.app,
			(contentEl, containerEl) => {
				this.modalContainerEl = containerEl;
				const doc = containerEl.ownerDocument ?? document;
				const win = doc.defaultView ?? window;

				const rotator = doc.createElement("div");
				rotator.className = "ivp-rotator ivp-controls-visible";

				rotator.appendChild(wrapper);
				contentEl.appendChild(rotator);

				doc.documentElement.classList.add("ivp-fullscreen-active");
				doc.body.classList.add("ivp-fullscreen-active");
				const wasEmpty = activeFullscreenPlayers.size === 0;
				activeFullscreenPlayers.add(this);
				if (wasEmpty) {
					notifyFullscreenListeners(true);
				}

				wrapper.classList.add("ivp-theater-active");
				this.rotatorEl = rotator;
				this.isTheater = true;
				this.applyOrientationClasses();
				this.setControlsVisible(true);

				const onResize = () => {
					// Sync natural orientation changes seamlessly
					this.applyOrientationClasses();
					if (this.isPortraitLayout()) {
						this.clearHideTimer();
						this.setControlsVisible(true);
					} else if (!this.video.paused) {
						this.scheduleAutoHide();
					}
				};
				this.addCleanup(win, "resize", onResize, undefined, this.theaterCleanups);

				this.syncUI();

				if (autoPlay) {
					this.volumeCtrl.resumeIfNeeded();
					const playPromise = this.video.play();
					if (playPromise && typeof playPromise.catch === "function") {
						playPromise.catch(() => {
							this.showError("再生を開始できませんでした。下の再生ボタンをタップしてください。");
						});
					}
				}
			},
			() => {
				this.cleanupTheaterState(false);
			}
		);

		this.modal = modal;
		modal.open();
	}

	private exitTheaterMode(): void {
		this.cleanupTheaterState(true);
	}

	private cleanupTheaterState(closeModal: boolean): void {
		if (!this.isTheater && !this.modal) {
			return;
		}
		this.clearLongPressTimer();
		this.cancelRateRamp();
		if (this.gestureMode === "longpress") {
			this.applyPlaybackRate(this.preLongPressRate);
			this.speedPillEl?.classList.remove("ivp-speed-pill-visible");
		}
		this.gestureMode = "idle";
		this.activeStagePointerId = null;
		this.dismissLastVdy = 0;

		if (this.stageEl) {
			this.stageEl.style.transform = "";
			this.stageEl.style.opacity = "";
		}

		if (!this.video.paused) {
			this.video.pause();
		}

		for (const fn of this.theaterCleanups) {
			fn();
		}
		this.theaterCleanups = [];

		const containerEl = this.modalContainerEl;
		const doc = containerEl?.ownerDocument ?? document;

		if (this.wrapperEl) {
			this.wrapperEl.classList.remove("ivp-theater-active");
			if (this.theaterPlaceholder && this.theaterPlaceholder.parentNode) {
				this.theaterPlaceholder.parentNode.insertBefore(this.wrapperEl, this.theaterPlaceholder);
				this.theaterPlaceholder.parentNode.removeChild(this.theaterPlaceholder);
			}
		}

		containerEl?.classList.remove("ivp-fullscreen-modal");
		const hadPlayer = activeFullscreenPlayers.delete(this);

		if (activeFullscreenPlayers.size === 0) {
			doc.documentElement.classList.remove("ivp-fullscreen-active");
			doc.body.classList.remove("ivp-fullscreen-active");
			document.documentElement.classList.remove("ivp-fullscreen-active");
			document.body.classList.remove("ivp-fullscreen-active");
			if (hadPlayer) {
				notifyFullscreenListeners(false);
			}
		}

		const activeModal = this.modal;
		const onExit = this.onExitFullscreenCallback;
		this.modal = null;
		this.modalContainerEl = null;
		this.rotatorEl = null;
		this.theaterPlaceholder = null;
		this.isTheater = false;
		this.orientationMode = "portrait";
		this.onExitFullscreenCallback = undefined;

		if (closeModal && activeModal) {
			activeModal.closeFromHost();
		}

		this.syncUI();
		onExit?.();
	}

	private setControlsVisible(visible: boolean): void {
		const effectiveVisible = this.isTheater && this.isPortraitLayout() ? true : visible;
		const becameVisible = effectiveVisible && !this.controlsVisible;
		this.controlsVisible = effectiveVisible;
		if (this.wrapperEl) {
			this.wrapperEl.classList.toggle("ivp-controls-visible", effectiveVisible);
			this.wrapperEl.classList.toggle("ivp-controls-hidden", !effectiveVisible);
		}
		if (this.rotatorEl) {
			this.rotatorEl.classList.toggle("ivp-controls-visible", effectiveVisible);
			this.rotatorEl.classList.toggle("ivp-controls-hidden", !effectiveVisible);
		}
		if (becameVisible && this.isTheater) {
			this.updateProgressUI();
			this.updateBufferedUI();
		}
	}

	private scheduleAutoHide(): void {
		this.clearHideTimer();
		if (!this.isTheater || this.isPortraitLayout() || this.video.paused || this.isScrubbing) {
			this.setControlsVisible(true);
			return;
		}
		this.hideTimer = window.setTimeout(() => {
			this.hideTimer = null;
			if (this.isTheater && !this.isPortraitLayout() && !this.video.paused && !this.isScrubbing) {
				this.setControlsVisible(false);
			}
		}, CONTROLS_AUTO_HIDE_MS);
	}

	private clearHideTimer(): void {
		if (this.hideTimer !== null) {
			window.clearTimeout(this.hideTimer);
			this.hideTimer = null;
		}
	}

	private showToast(text: string): void {
		if (!this.toastEl) {
			return;
		}
		this.toastEl.textContent = text;
		this.toastEl.classList.add("ivp-toast-visible");
		if (this.toastTimer !== null) {
			window.clearTimeout(this.toastTimer);
		}
		this.toastTimer = window.setTimeout(() => {
			this.toastTimer = null;
			this.toastEl?.classList.remove("ivp-toast-visible");
		}, 750);
	}

	private showError(message: string): void {
		if (!this.errorEl) {
			return;
		}
		this.errorEl.textContent = message;
		this.errorEl.hidden = false;
	}

	private hideError(): void {
		if (!this.errorEl) {
			return;
		}
		this.errorEl.hidden = true;
		this.errorEl.textContent = "";
	}

	private updateSkipLabels(): void {
		if (this.skipBackBtn) {
			this.skipBackBtn.setAttribute("aria-label", `${this.settings.skipSeconds}秒戻る`);
		}
		if (this.skipFwdBtn) {
			this.skipFwdBtn.setAttribute("aria-label", `${this.settings.skipSeconds}秒進む`);
		}
	}

	private syncUI(): void {
		if (!this.wrapperEl) {
			return;
		}

		const isPlaying = !this.video.paused && !this.video.ended;
		this.wrapperEl.classList.toggle("ivp-playing", isPlaying);

		if (this.thumbBadgeEl) {
			const dur = this.video.duration;
			this.thumbBadgeEl.textContent = Number.isFinite(dur) && dur > 0 ? formatTime(dur) : "動画";
		}
		if (this.playBtn) {
			setButtonIcon(this.playBtn, isPlaying ? "pause" : "play", 28);
		}
		this.updateMuteButtonUI();
		if (this.orientationBtn) {
			const isLandscape = this.orientationMode === "landscape";
			setButtonIcon(this.orientationBtn, isLandscape ? "rotatePortrait" : "rotateLandscape", 18);
			this.orientationBtn.setAttribute("aria-label", isLandscape ? "縦再生に切替" : "横再生に切替");
			this.orientationBtn.classList.toggle("ivp-active", isLandscape);
		}
		if (this.speedBtn) {
			const rate = Number(this.video.playbackRate.toFixed(2));
			this.speedBtn.textContent = `${rate}x`;
			this.speedBtn.classList.toggle("ivp-active", Math.abs(rate - 1) > 0.01);
		}

		this.updateProgressUI();
		this.updateBufferedUI();
	}

	private updateMuteButtonUI(): void {
		if (!this.muteBtn) {
			return;
		}
		const muted = this.video.muted || this.volumeCtrl.getVolume() <= 0.005;
		const nextState = muted ? "1" : "0";
		if (this.muteBtn.dataset.ivpMuted !== nextState) {
			this.muteBtn.dataset.ivpMuted = nextState;
			setButtonIcon(this.muteBtn, muted ? "volumeOff" : "volumeOn", 18);
			this.muteBtn.classList.toggle("ivp-active", muted);
		}
	}

	private updateProgressUI(): void {
		const current = Number.isFinite(this.video.currentTime) ? this.video.currentTime : 0;
		const duration = Number.isFinite(this.video.duration) && this.video.duration > 0 ? this.video.duration : 0;
		this.renderProgress(current, duration);
	}

	private renderProgress(current: number, duration: number): void {
		const ratio = duration > 0 ? clamp(current / duration, 0, 1) : 0;
		const pct = ratio * 100;
		if (this.seekFillEl) {
			this.seekFillEl.style.transform = `scaleX(${ratio})`;
		}
		if (this.seekThumbEl) {
			this.seekThumbEl.style.left = `${pct}%`;
		}
		const currentSec = Math.floor(current);
		if (this.currentTimeLabel && currentSec !== this.lastRenderedCurrentSec) {
			this.lastRenderedCurrentSec = currentSec;
			this.currentTimeLabel.textContent = formatTime(current);
		}
		const durationSec = Math.floor(duration);
		if (this.durationLabel && durationSec !== this.lastRenderedDurationSec) {
			this.lastRenderedDurationSec = durationSec;
			this.durationLabel.textContent = formatTime(duration);
		}
	}

	private updateBufferedUI(): void {
		if (!this.seekBufferedEl) {
			return;
		}
		const duration = this.video.duration;
		if (!Number.isFinite(duration) || duration <= 0 || this.video.buffered.length === 0) {
			this.seekBufferedEl.style.transform = "scaleX(0)";
			return;
		}
		const end = this.video.buffered.end(this.video.buffered.length - 1);
		const ratio = clamp(end / duration, 0, 1);
		this.seekBufferedEl.style.transform = `scaleX(${ratio})`;
	}

	private teardownCustomUI(): void {
		this.exitTheaterMode();
		this.clearHideTimer();
		this.clearLongPressTimer();
		this.cancelRateRamp();
		if (this.toastTimer !== null) {
			window.clearTimeout(this.toastTimer);
			this.toastTimer = null;
		}
		if (this.volumeHudTimer !== null) {
			window.clearTimeout(this.volumeHudTimer);
			this.volumeHudTimer = null;
		}
		if (this.singleTapTimer !== null) {
			window.clearTimeout(this.singleTapTimer);
			this.singleTapTimer = null;
		}
		for (const fn of this.uiCleanups) {
			fn();
		}
		this.uiCleanups = [];

		if (this.wrapperEl && this.wrapperEl.parentNode) {
			this.wrapperEl.parentNode.insertBefore(this.video, this.wrapperEl);
			this.wrapperEl.parentNode.removeChild(this.wrapperEl);
		}
		this.video.classList.remove("ivp-video");
		if (this.hostEl) {
			this.hostEl.classList.remove("ivp-embed-host");
			this.hostEl = null;
		}

		this.wrapperEl = null;
		this.stageEl = null;
		this.controlsEl = null;
		this.thumbBadgeEl = null;
		this.speedPillEl = null;
		this.volumeBarEl = null;
		this.volumeBarFillEl = null;
		this.playBtn = null;
		this.skipBackBtn = null;
		this.skipFwdBtn = null;
		this.muteBtn = null;
		this.orientationBtn = null;
		this.speedBtn = null;
		this.expandBtn = null;
		this.currentTimeLabel = null;
		this.durationLabel = null;
		this.seekTrackEl = null;
		this.seekBufferedEl = null;
		this.seekFillEl = null;
		this.seekThumbEl = null;
		this.toastEl = null;
		this.errorEl = null;
		this.lastRenderedCurrentSec = -1;
		this.lastRenderedDurationSec = -1;
	}

	destroy(): void {
		if (this.destroyed) {
			return;
		}
		this.destroyed = true;
		this.teardownCustomUI();
		this.volumeCtrl.destroy();

		for (const fn of this.cleanups) {
			fn();
		}
		this.cleanups = [];

		this.video.classList.remove("ivp-constrained");
		this.video.style.removeProperty("--ivp-max-height");
		delete this.video.dataset.ivpManaged;

		if (this.originalControls) {
			this.video.controls = true;
			this.video.setAttribute("controls", "");
		}
	}
}
