import { setButtonIcon } from "./icons";
import { InlineVideoSettings } from "./types";
import { applyFirstFrameFragment, clamp, formatTime, nextPlaybackRate } from "./utils";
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
const LONG_PRESS_DELAY_MS = 300;
const MOVE_CANCEL_THRESHOLD_PX = 12;
const VOLUME_SLIDE_THRESHOLD_PX = 10;
const LEFT_VOLUME_ZONE_RATIO = 0.4;

type StageGestureMode = "idle" | "longpress" | "volume";

/**
 * Applies all required iOS WebKit / WKWebView inline playback attributes
 * to an HTMLVideoElement so iPhone never jumps to the native fullscreen player.
 */
export function enforceInlineAttributes(
	video: HTMLVideoElement,
	settings: InlineVideoSettings,
	hideNativeControls: boolean
): void {
	video.playsInline = true;
	video.setAttribute("playsinline", "");
	video.setAttribute("webkit-playsinline", "");
	video.setAttribute("x-webkit-playsinline", "");
	video.setAttribute("controlsList", "nofullscreen");

	if (!video.getAttribute("preload") || video.getAttribute("preload") === "none") {
		video.setAttribute("preload", "metadata");
	}

	if (hideNativeControls) {
		video.controls = false;
		video.removeAttribute("controls");
	} else {
		video.controls = true;
		video.setAttribute("controls", "");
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
	private settings: InlineVideoSettings;
	private overrides: PlayerOverrides;
	private onPlayCallback?: (player: InlineVideoPlayer) => void;
	private volumeCtrl: VideoVolumeController;

	private originalControls: boolean;
	private hostEl: HTMLElement | null = null;
	private wrapperEl: HTMLDivElement | null = null;
	private stageEl: HTMLDivElement | null = null;
	private controlsEl: HTMLDivElement | null = null;
	private thumbBadgeEl: HTMLDivElement | null = null;
	private speedPillEl: HTMLDivElement | null = null;
	private volumeHudEl: HTMLDivElement | null = null;
	private volumeHudIconEl: HTMLDivElement | null = null;
	private volumeHudFillEl: HTMLDivElement | null = null;
	private volumeHudPctEl: HTMLDivElement | null = null;
	private playBtn: HTMLButtonElement | null = null;
	private skipBackBtn: HTMLButtonElement | null = null;
	private skipFwdBtn: HTMLButtonElement | null = null;
	private muteBtn: HTMLButtonElement | null = null;
	private loopBtn: HTMLButtonElement | null = null;
	private speedBtn: HTMLButtonElement | null = null;
	private expandBtn: HTMLButtonElement | null = null;
	private timeLabel: HTMLSpanElement | null = null;
	private seekTrackEl: HTMLDivElement | null = null;
	private seekBufferedEl: HTMLDivElement | null = null;
	private seekFillEl: HTMLDivElement | null = null;
	private seekThumbEl: HTMLDivElement | null = null;
	private toastEl: HTMLDivElement | null = null;
	private errorEl: HTMLDivElement | null = null;

	// Fullscreen (in-app theater) state
	private isTheater = false;
	private theaterBackdropEl: HTMLDivElement | null = null;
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

	private activeStagePointerId: number | null = null;
	private gestureMode: StageGestureMode = "idle";
	private pointerStartX = 0;
	private pointerStartY = 0;
	private pointerStartedInLeftZone = false;
	private volumeSlideStartLevel = 1;
	private preLongPressRate = 1;
	private suppressNextClickUntil = 0;

	// Thumbnail tap vs scroll guard
	private thumbPointerId: number | null = null;
	private thumbStartX = 0;
	private thumbStartY = 0;
	private thumbMoved = false;

	private lastTapTime = 0;
	private lastTapZone: "left" | "center" | "right" | null = null;
	private appliedInitialStart = false;
	private destroyed = false;

	private cleanups: Array<() => void> = [];
	private uiCleanups: Array<() => void> = [];

	constructor(
		video: HTMLVideoElement,
		settings: InlineVideoSettings,
		overrides: PlayerOverrides = {},
		onPlayCallback?: (player: InlineVideoPlayer) => void
	) {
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
		const targetLoop = this.overrides.loop ?? this.settings.defaultLoop;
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
			this.video.playbackRate = targetRate;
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
		}
	}

	private applyMode(): void {
		const useCustom = this.settings.controlMode === "custom";
		enforceInlineAttributes(this.video, this.settings, useCustom);

		if (useCustom) {
			// Outside fullscreen, keep videos paused (thumbnail only)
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

	private isPortraitViewport(): boolean {
		return window.innerHeight >= window.innerWidth;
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
			// In custom mode, playback only occurs inside fullscreen mode
			if (this.settings.controlMode === "custom" && !this.isTheater) {
				this.video.pause();
				return;
			}
			enforceInlineAttributes(this.video, this.settings, this.settings.controlMode === "custom");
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
			if (!this.isScrubbing) {
				this.updateProgressUI();
			}
		};

		const onLoadedMetadata = () => {
			if (!this.appliedInitialStart && this.overrides.start !== undefined) {
				this.appliedInitialStart = true;
				const maxDur = Number.isFinite(this.video.duration) ? this.video.duration : this.overrides.start;
				this.video.currentTime = clamp(this.overrides.start, 0, maxDur);
			}
			const targetRate = this.overrides.speed ?? this.settings.defaultPlaybackRate;
			if (Number.isFinite(targetRate) && targetRate > 0) {
				this.video.playbackRate = targetRate;
			}
			this.hideError();
			this.syncUI();
		};

		const onProgress = () => {
			this.updateBufferedUI();
		};

		const onVolumeOrRateChange = () => {
			this.syncUI();
		};

		const onError = () => {
			this.showError(this.describeMediaError());
		};

		this.addCleanup(this.video, "play", onPlay);
		this.addCleanup(this.video, "playing", onPlay);
		this.addCleanup(this.video, "pause", onPauseOrEnd);
		this.addCleanup(this.video, "ended", onPauseOrEnd);
		this.addCleanup(this.video, "timeupdate", onTimeUpdate);
		this.addCleanup(this.video, "loadedmetadata", onLoadedMetadata);
		this.addCleanup(this.video, "durationchange", onLoadedMetadata);
		this.addCleanup(this.video, "progress", onProgress);
		this.addCleanup(this.video, "volumechange", onVolumeOrRateChange);
		this.addCleanup(this.video, "ratechange", onVolumeOrRateChange);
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

		// Move original <video> into stage without recreating it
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

		// Vertical Volume HUD shown while sliding on the left side of fullscreen stage
		const volumeHud = document.createElement("div");
		volumeHud.className = "ivp-volume-hud";
		volumeHud.setAttribute("aria-live", "polite");

		const volumeHudIcon = document.createElement("div");
		volumeHudIcon.className = "ivp-volume-hud-icon";
		setButtonIcon(volumeHudIcon, "volumeOn", 18);

		const volumeTrack = document.createElement("div");
		volumeTrack.className = "ivp-volume-hud-track";
		const volumeFill = document.createElement("div");
		volumeFill.className = "ivp-volume-hud-fill";
		volumeTrack.appendChild(volumeFill);

		const volumePct = document.createElement("div");
		volumePct.className = "ivp-volume-hud-pct";
		volumePct.textContent = "100%";

		volumeHud.appendChild(volumeHudIcon);
		volumeHud.appendChild(volumeTrack);
		volumeHud.appendChild(volumePct);
		stage.appendChild(volumeHud);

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

		// Buttons row
		const bar = document.createElement("div");
		bar.className = "ivp-bar";

		const leftGroup = document.createElement("div");
		leftGroup.className = "ivp-bar-group";

		const playBtn = this.createControlButton("play", "再生 / 一時停止", 18);
		const skipBackBtn = this.createControlButton("skipBack", `${this.settings.skipSeconds}秒戻る`, 17);
		const skipFwdBtn = this.createControlButton("skipForward", `${this.settings.skipSeconds}秒進む`, 17);

		const timeLabel = document.createElement("span");
		timeLabel.className = "ivp-time";
		timeLabel.textContent = "0:00 / 0:00";

		leftGroup.appendChild(playBtn);
		leftGroup.appendChild(skipBackBtn);
		leftGroup.appendChild(skipFwdBtn);
		leftGroup.appendChild(timeLabel);

		const rightGroup = document.createElement("div");
		rightGroup.className = "ivp-bar-group";

		const speedBtn = document.createElement("button");
		speedBtn.type = "button";
		speedBtn.className = "ivp-btn ivp-btn-text";
		speedBtn.setAttribute("aria-label", "再生速度");
		speedBtn.textContent = "1x";

		const loopBtn = this.createControlButton("loop", "ループ再生", 17);
		const muteBtn = this.createControlButton("volumeOn", "ミュート切替", 18);
		const expandBtn = this.createControlButton("collapse", "全画面を閉じる", 17);

		rightGroup.appendChild(speedBtn);
		rightGroup.appendChild(loopBtn);
		rightGroup.appendChild(muteBtn);
		rightGroup.appendChild(expandBtn);

		bar.appendChild(leftGroup);
		bar.appendChild(rightGroup);
		controls.appendChild(bar);
		wrapper.appendChild(controls);

		this.wrapperEl = wrapper;
		this.stageEl = stage;
		this.controlsEl = controls;
		this.thumbBadgeEl = thumbBadge;
		this.speedPillEl = speedPill;
		this.volumeHudEl = volumeHud;
		this.volumeHudIconEl = volumeHudIcon;
		this.volumeHudFillEl = volumeFill;
		this.volumeHudPctEl = volumePct;
		this.playBtn = playBtn;
		this.skipBackBtn = skipBackBtn;
		this.skipFwdBtn = skipFwdBtn;
		this.muteBtn = muteBtn;
		this.loopBtn = loopBtn;
		this.speedBtn = speedBtn;
		this.expandBtn = expandBtn;
		this.timeLabel = timeLabel;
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
			!this.loopBtn ||
			!this.speedBtn ||
			!this.expandBtn ||
			!this.seekTrackEl
		) {
			return;
		}

		// Prevent taps inside the player from focusing CodeMirror / popping up iOS keyboard
		for (const evtName of ["mousedown", "pointerdown", "touchstart", "click"]) {
			this.addCleanup(
				this.wrapperEl,
				evtName,
				(e) => this.stopEditorPropagation(e),
				{ passive: true },
				this.uiCleanups
			);
		}

		// Prevent iOS context menu / callout on long press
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

		// Unified stage pointer gestures:
		// - Outside fullscreen: tap opens fullscreen & plays (ignores scroll drags)
		// - Inside fullscreen: left-side vertical slide adjusts volume, long-press speeds up playback
		this.bindStageGestureEvents(this.stageEl);

		// Stage click: thumbnail tap -> open fullscreen; fullscreen tap -> double-tap seek or toggle controls/play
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

		// Keep controls alive while interacting with control bar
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
				this.video.playbackRate = next;
				this.showToast(`${next}x`);
				this.syncUI();
				this.scheduleAutoHide();
			},
			undefined,
			this.uiCleanups
		);

		this.addCleanup(
			this.loopBtn,
			"click",
			(e) => {
				e.preventDefault();
				e.stopPropagation();
				this.video.loop = !this.video.loop;
				this.showToast(this.video.loop ? "ループ ON" : "ループ OFF");
				this.syncUI();
				this.scheduleAutoHide();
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
				const muted = this.volumeCtrl.toggleMute();
				this.showToast(muted ? "ミュート" : `音量 ${Math.round(this.volumeCtrl.getVolume() * 100)}%`);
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

		// Touch & pointer scrubbing on seek bar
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

				const rect = stageEl.getBoundingClientRect();
				const relX = rect.width > 0 ? (pe.clientX - rect.left) / rect.width : 0.5;
				this.pointerStartedInLeftZone = relX <= LEFT_VOLUME_ZONE_RATIO;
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

				const dx = pe.clientX - this.pointerStartX;
				const dy = pe.clientY - this.pointerStartY;
				const absDx = Math.abs(dx);
				const absDy = Math.abs(dy);

				if (this.gestureMode === "idle") {
					if (Math.hypot(dx, dy) > MOVE_CANCEL_THRESHOLD_PX) {
						this.clearLongPressTimer();
					}
					if (
						this.pointerStartedInLeftZone &&
						absDy >= VOLUME_SLIDE_THRESHOLD_PX &&
						absDy > absDx * 1.15
					) {
						this.clearLongPressTimer();
						this.gestureMode = "volume";
						try {
							stageEl.setPointerCapture(pe.pointerId);
						} catch {
							// Ignore if unsupported
						}
					}
				}

				if (this.gestureMode === "volume") {
					pe.preventDefault();
					pe.stopPropagation();
					const rect = stageEl.getBoundingClientRect();
					const sensitivity = clamp(rect.height * 0.45, 160, 260);
					// Sliding UP (negative dy) increases volume; sliding DOWN decreases volume
					const nextVolume = clamp(this.volumeSlideStartLevel - dy / sensitivity, 0, 1);
					const applied = this.volumeCtrl.setVolume(nextVolume, true);
					this.showVolumeHud(applied);
					this.syncUI();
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
			this.gestureMode = "idle";
			this.activeStagePointerId = null;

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
				this.scheduleHideVolumeHud();
				this.suppressNextClickUntil = Date.now() + 350;
			}
		};

		this.addCleanup(stageEl, "pointerup", finishStageGesture, undefined, this.uiCleanups);
		this.addCleanup(stageEl, "pointercancel", finishStageGesture, undefined, this.uiCleanups);

		// Prevent iOS Safari bounce scroll / sidebar swipe when interacting in fullscreen stage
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

	private startLongPressSpeed(): void {
		this.gestureMode = "longpress";
		this.preLongPressRate = this.video.playbackRate;
		const fastRate = this.settings.longPressPlaybackRate;
		this.video.playbackRate = fastRate;

		if (this.speedPillEl) {
			this.speedPillEl.textContent = `▶▶ ${fastRate}x`;
			this.speedPillEl.classList.add("ivp-speed-pill-visible");
		}
		this.syncUI();
	}

	private endLongPressSpeed(restoreRate: boolean): void {
		if (restoreRate && Number.isFinite(this.preLongPressRate) && this.preLongPressRate > 0) {
			this.video.playbackRate = this.preLongPressRate;
		}
		this.speedPillEl?.classList.remove("ivp-speed-pill-visible");
		this.syncUI();
	}

	private clearLongPressTimer(): void {
		if (this.longPressTimer !== null) {
			window.clearTimeout(this.longPressTimer);
			this.longPressTimer = null;
		}
	}

	private showVolumeHud(level: number): void {
		if (!this.volumeHudEl || !this.volumeHudFillEl || !this.volumeHudPctEl || !this.volumeHudIconEl) {
			return;
		}
		const pct = Math.round(clamp(level, 0, 1) * 100);
		this.volumeHudFillEl.style.height = `${pct}%`;
		this.volumeHudPctEl.textContent = `${pct}%`;
		setButtonIcon(this.volumeHudIconEl, pct === 0 ? "volumeOff" : "volumeOn", 18);
		this.volumeHudEl.classList.add("ivp-volume-hud-visible");
		if (this.volumeHudTimer !== null) {
			window.clearTimeout(this.volumeHudTimer);
			this.volumeHudTimer = null;
		}
	}

	private scheduleHideVolumeHud(): void {
		if (this.volumeHudTimer !== null) {
			window.clearTimeout(this.volumeHudTimer);
		}
		this.volumeHudTimer = window.setTimeout(() => {
			this.volumeHudTimer = null;
			this.volumeHudEl?.classList.remove("ivp-volume-hud-visible");
		}, 650);
	}

	private bindSeekBarEvents(seekEl: HTMLDivElement): void {
		const seekToClientX = (clientX: number) => {
			const rect = seekEl.getBoundingClientRect();
			if (rect.width <= 0) {
				return;
			}
			const ratio = clamp((clientX - rect.left) / rect.width, 0, 1);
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
					// Pointer capture can throw on synthetic events
				}
				this.clearHideTimer();
				seekToClientX(pe.clientX);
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
				seekToClientX(pe.clientX);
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
					// Ignore if already released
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
		const relX = rect.width > 0 ? (e.clientX - rect.left) / rect.width : 0.5;
		const zone: "left" | "center" | "right" = relX < 0.35 ? "left" : relX > 0.65 ? "right" : "center";

		const now = Date.now();
		if (this.lastTapZone === zone && now - this.lastTapTime <= DOUBLE_TAP_WINDOW_MS) {
			if (this.singleTapTimer !== null) {
				window.clearTimeout(this.singleTapTimer);
				this.singleTapTimer = null;
			}
			this.lastTapTime = 0;
			this.lastTapZone = null;

			if (zone === "left") {
				this.seekBy(-this.settings.skipSeconds);
			} else if (zone === "right") {
				this.seekBy(this.settings.skipSeconds);
			} else {
				this.togglePlay();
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
		// In portrait fullscreen, controls sit cleanly below the video, so tapping the video toggles play/pause.
		if (this.isPortraitViewport()) {
			this.togglePlay();
			return;
		}

		// In landscape fullscreen, tapping toggles the floating overlay controls.
		this.setControlsVisible(!this.controlsVisible);
		if (this.controlsVisible) {
			this.scheduleAutoHide();
		} else {
			this.clearHideTimer();
		}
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
					this.showError("再生を開始できませんでした。もう一度タップしてください。");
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

	private enterTheaterMode(autoPlay: boolean): void {
		if (this.isTheater || !this.wrapperEl || !this.wrapperEl.parentNode) {
			return;
		}
		const placeholder = document.createComment("ivp-theater-placeholder");
		this.wrapperEl.parentNode.insertBefore(placeholder, this.wrapperEl);
		this.theaterPlaceholder = placeholder;

		const backdrop = document.createElement("div");
		backdrop.className = "ivp-theater-backdrop ivp-controls-visible";

		const topBar = document.createElement("div");
		topBar.className = "ivp-fs-topbar";

		const closeBtn = document.createElement("button");
		closeBtn.type = "button";
		closeBtn.className = "ivp-theater-close";
		closeBtn.setAttribute("aria-label", "全画面を閉じる");
		closeBtn.textContent = "✕ 閉じる";
		closeBtn.addEventListener("click", (e) => {
			e.preventDefault();
			e.stopPropagation();
			this.exitTheaterMode();
		});
		topBar.appendChild(closeBtn);

		backdrop.appendChild(topBar);
		backdrop.appendChild(this.wrapperEl);
		document.body.appendChild(backdrop);

		// Hide all non-plugin Obsidian UI while fullscreen is open (preserves scroll positions)
		document.documentElement.classList.add("ivp-fullscreen-active");
		document.body.classList.add("ivp-fullscreen-active");

		this.wrapperEl.classList.add("ivp-theater-active");
		this.theaterBackdropEl = backdrop;
		this.isTheater = true;
		this.setControlsVisible(true);

		const onKeyDown = (e: KeyboardEvent) => {
			if (e.key === "Escape") {
				e.preventDefault();
				this.exitTheaterMode();
			}
		};
		const onResize = () => {
			if (this.isPortraitViewport()) {
				this.clearHideTimer();
				this.setControlsVisible(true);
			} else if (!this.video.paused) {
				this.scheduleAutoHide();
			}
		};
		this.addCleanup(window, "keydown", onKeyDown as EventListener, undefined, this.theaterCleanups);
		this.addCleanup(window, "resize", onResize, undefined, this.theaterCleanups);

		this.syncUI();

		if (autoPlay) {
			enforceInlineAttributes(this.video, this.settings, this.settings.controlMode === "custom");
			this.volumeCtrl.resumeIfNeeded();
			const playPromise = this.video.play();
			if (playPromise && typeof playPromise.catch === "function") {
				playPromise.catch(() => {
					this.showError("再生を開始できませんでした。下の再生ボタンをタップしてください。");
				});
			}
		}
	}

	private exitTheaterMode(): void {
		if (!this.isTheater || !this.wrapperEl) {
			return;
		}
		this.clearLongPressTimer();
		if (this.gestureMode === "longpress") {
			this.endLongPressSpeed(true);
		}
		this.gestureMode = "idle";
		this.activeStagePointerId = null;

		// Pause when leaving fullscreen (no playback outside fullscreen)
		if (!this.video.paused) {
			this.video.pause();
		}

		for (const fn of this.theaterCleanups) {
			fn();
		}
		this.theaterCleanups = [];

		this.wrapperEl.classList.remove("ivp-theater-active");
		if (this.theaterPlaceholder && this.theaterPlaceholder.parentNode) {
			this.theaterPlaceholder.parentNode.insertBefore(this.wrapperEl, this.theaterPlaceholder);
			this.theaterPlaceholder.parentNode.removeChild(this.theaterPlaceholder);
		}
		if (this.theaterBackdropEl && this.theaterBackdropEl.parentNode) {
			this.theaterBackdropEl.parentNode.removeChild(this.theaterBackdropEl);
		}

		// Restore Obsidian UI if no other fullscreen overlay exists
		if (!document.querySelector(".ivp-theater-backdrop")) {
			document.documentElement.classList.remove("ivp-fullscreen-active");
			document.body.classList.remove("ivp-fullscreen-active");
		}

		this.theaterPlaceholder = null;
		this.theaterBackdropEl = null;
		this.isTheater = false;
		this.syncUI();
	}

	private setControlsVisible(visible: boolean): void {
		// In portrait fullscreen, controls sit below the video and stay visible
		const effectiveVisible = this.isTheater && this.isPortraitViewport() ? true : visible;
		this.controlsVisible = effectiveVisible;
		if (this.wrapperEl) {
			this.wrapperEl.classList.toggle("ivp-controls-visible", effectiveVisible);
			this.wrapperEl.classList.toggle("ivp-controls-hidden", !effectiveVisible);
		}
		if (this.theaterBackdropEl) {
			this.theaterBackdropEl.classList.toggle("ivp-controls-visible", effectiveVisible);
			this.theaterBackdropEl.classList.toggle("ivp-controls-hidden", !effectiveVisible);
		}
	}

	private scheduleAutoHide(): void {
		this.clearHideTimer();
		if (!this.isTheater || this.isPortraitViewport() || this.video.paused || this.isScrubbing) {
			this.setControlsVisible(true);
			return;
		}
		this.hideTimer = window.setTimeout(() => {
			this.hideTimer = null;
			if (this.isTheater && !this.isPortraitViewport() && !this.video.paused && !this.isScrubbing) {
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
			setButtonIcon(this.playBtn, isPlaying ? "pause" : "play", 18);
		}
		if (this.muteBtn) {
			const muted = this.video.muted || this.volumeCtrl.getVolume() <= 0.005;
			setButtonIcon(this.muteBtn, muted ? "volumeOff" : "volumeOn", 18);
			this.muteBtn.classList.toggle("ivp-active", muted);
		}
		if (this.loopBtn) {
			this.loopBtn.classList.toggle("ivp-active", this.video.loop);
		}
		if (this.speedBtn) {
			const rate = Number(this.video.playbackRate.toFixed(2));
			this.speedBtn.textContent = `${rate}x`;
			this.speedBtn.classList.toggle("ivp-active", Math.abs(rate - 1) > 0.01);
		}

		this.updateProgressUI();
		this.updateBufferedUI();
	}

	private updateProgressUI(): void {
		const current = Number.isFinite(this.video.currentTime) ? this.video.currentTime : 0;
		const duration = Number.isFinite(this.video.duration) && this.video.duration > 0 ? this.video.duration : 0;
		this.renderProgress(current, duration);
	}

	private renderProgress(current: number, duration: number): void {
		const pct = duration > 0 ? clamp((current / duration) * 100, 0, 100) : 0;
		if (this.seekFillEl) {
			this.seekFillEl.style.width = `${pct}%`;
		}
		if (this.seekThumbEl) {
			this.seekThumbEl.style.left = `${pct}%`;
		}
		if (this.seekTrackEl) {
			this.seekTrackEl.setAttribute("aria-valuenow", String(Math.round(pct)));
		}
		if (this.timeLabel) {
			this.timeLabel.textContent = `${formatTime(current)} / ${formatTime(duration)}`;
		}
	}

	private updateBufferedUI(): void {
		if (!this.seekBufferedEl) {
			return;
		}
		const duration = this.video.duration;
		if (!Number.isFinite(duration) || duration <= 0 || this.video.buffered.length === 0) {
			this.seekBufferedEl.style.width = "0%";
			return;
		}
		const end = this.video.buffered.end(this.video.buffered.length - 1);
		const pct = clamp((end / duration) * 100, 0, 100);
		this.seekBufferedEl.style.width = `${pct}%`;
	}

	private teardownCustomUI(): void {
		this.exitTheaterMode();
		this.clearHideTimer();
		this.clearLongPressTimer();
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
		this.volumeHudEl = null;
		this.volumeHudIconEl = null;
		this.volumeHudFillEl = null;
		this.volumeHudPctEl = null;
		this.playBtn = null;
		this.skipBackBtn = null;
		this.skipFwdBtn = null;
		this.muteBtn = null;
		this.loopBtn = null;
		this.speedBtn = null;
		this.expandBtn = null;
		this.timeLabel = null;
		this.seekTrackEl = null;
		this.seekBufferedEl = null;
		this.seekFillEl = null;
		this.seekThumbEl = null;
		this.toastEl = null;
		this.errorEl = null;
	}

	destroy(): void {
		if (this.destroyed) {
			return;
		}
		this.destroyed = true;
		this.teardownCustomUI();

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
