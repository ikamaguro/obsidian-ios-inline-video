import { App, FuzzySuggestModal, MarkdownPostProcessorContext, TAbstractFile, TFile, TFolder } from "obsidian";
import { InlineVideoPlayer } from "./player";
import { getCachedThumbnail, getMemoryCachedThumbnail, setCachedThumbnail } from "./thumbCache";
import { InlineVideoSettings, VideoGalleryConfig } from "./types";
import {
	applyFirstFrameFragment,
	buildThumbnailCacheKey,
	isBlankCanvasFrame,
	isVideoExtension,
	parseVideoGalleryBlock,
	resolveThumbnailTime,
} from "./utils";

const THUMB_MAX_DIM = 360;
const THUMB_CAPTURE_TIMEOUT_MS = 12000;
const MAX_CONCURRENT_CAPTURES = 1;

interface CaptureJob {
	cacheKey: string;
	resourceUrl: string;
	thumbPosition: string;
	resolvers: Array<(dataUrl: string | null) => void>;
}

class ThumbnailQueue {
	private queue: CaptureJob[] = [];
	private pendingByKey = new Map<string, CaptureJob>();
	private active = 0;
	private paused = false;
	private activeAborters = new Set<() => void>();

	/**
	 * Immediately pauses background thumbnail decoding and aborts in-flight captures
	 * so fullscreen playback gets 100% of iPhone's hardware decoders and Capacitor file I/O.
	 */
	pauseAndAbortActive(): void {
		this.paused = true;
		for (const abort of Array.from(this.activeAborters)) {
			abort();
		}
		this.activeAborters.clear();
	}

	resume(): void {
		if (!this.paused) {
			return;
		}
		this.paused = false;
		this.pump();
	}

	enqueue(cacheKey: string, resourceUrl: string, thumbPosition: string): Promise<string | null> {
		const memHit = getMemoryCachedThumbnail(cacheKey);
		if (memHit) {
			return Promise.resolve(memHit);
		}

		return getCachedThumbnail(cacheKey).then((persisted) => {
			if (persisted) {
				return persisted;
			}

			const existing = this.pendingByKey.get(cacheKey);
			if (existing) {
				return new Promise<string | null>((resolve) => {
					existing.resolvers.push(resolve);
				});
			}

			return new Promise<string | null>((resolve) => {
				const job: CaptureJob = {
					cacheKey,
					resourceUrl,
					thumbPosition,
					resolvers: [resolve],
				};
				this.pendingByKey.set(cacheKey, job);
				this.queue.push(job);
				this.pump();
			});
		});
	}

	private resolveJob(job: CaptureJob, dataUrl: string | null): void {
		this.pendingByKey.delete(job.cacheKey);
		for (const resolve of job.resolvers) {
			resolve(dataUrl);
		}
	}

	private pump(): void {
		if (this.paused) {
			return;
		}
		while (!this.paused && this.active < MAX_CONCURRENT_CAPTURES && this.queue.length > 0) {
			const job = this.queue.shift();
			if (!job) {
				return;
			}
			const memHit = getMemoryCachedThumbnail(job.cacheKey);
			if (memHit) {
				this.resolveJob(job, memHit);
				continue;
			}
			this.active++;
			this.captureFrame(job.resourceUrl, job.thumbPosition)
				.then((result) => {
					if (result.aborted) {
						// Re-queue at front so it finishes right after fullscreen closes
						this.queue.unshift(job);
						return;
					}
					if (result.dataUrl) {
						setCachedThumbnail(job.cacheKey, result.dataUrl).catch(() => {});
					}
					this.resolveJob(job, result.dataUrl);
				})
				.catch(() => {
					this.resolveJob(job, null);
				})
				.finally(() => {
					this.active--;
					this.pump();
				});
		}
	}

	private isFastStartSpec(spec: string): boolean {
		const normalized = (spec || "").trim().toLowerCase();
		return normalized === "" || normalized === "0" || normalized === "0s" || normalized === "start";
	}

	private captureFrame(
		resourceUrl: string,
		thumbPosition: string
	): Promise<{ dataUrl: string | null; aborted: boolean }> {
		return new Promise((resolve) => {
			const fastStart = this.isFastStartSpec(thumbPosition);
			const video = document.createElement("video");
			video.muted = true;
			video.defaultMuted = true;
			video.playsInline = true;
			video.setAttribute("muted", "");
			video.setAttribute("playsinline", "");
			video.setAttribute("webkit-playsinline", "");
			video.setAttribute("aria-hidden", "true");
			video.dataset.ivpSkip = "true";
			// CRITICAL FOR iOS WKWebView:
			// Mid-video seeks require `preload="auto"` and render-tree attachment so AVPlayer
			// actually decodes and uploads the target CVPixelBuffer before `drawImage()`.
			video.preload = fastStart ? "metadata" : "auto";
			video.style.position = "fixed";
			video.style.left = "0";
			video.style.top = "0";
			video.style.width = "2px";
			video.style.height = "2px";
			video.style.opacity = "0.001";
			video.style.pointerEvents = "none";
			video.style.zIndex = "-1";
			document.body.appendChild(video);

			let settled = false;
			let seekStarted = false;
			let seekCompleted = false;
			let decodeKicked = false;
			let kicking = false;
			let fallbackSeekTried = false;
			let timer: number | null = null;
			let kickTimer: number | null = null;

			const cleanup = () => {
				if (timer !== null) {
					window.clearTimeout(timer);
					timer = null;
				}
				if (kickTimer !== null) {
					window.clearTimeout(kickTimer);
					kickTimer = null;
				}
				this.activeAborters.delete(abort);
				video.removeEventListener("loadeddata", onLoadedData);
				video.removeEventListener("canplay", onCanPlay);
				video.removeEventListener("loadedmetadata", onMetadata);
				video.removeEventListener("seeked", onSeeked);
				video.removeEventListener("timeupdate", onKickFrame);
				video.removeEventListener("error", onError);
				try {
					video.pause();
					video.removeAttribute("src");
					video.load();
				} catch {
					// Ignore release errors
				}
				video.remove();
			};

			const finish = (dataUrl: string | null, aborted = false) => {
				if (settled) {
					return;
				}
				settled = true;
				cleanup();
				resolve({ dataUrl, aborted });
			};

			const abort = () => finish(null, true);
			this.activeAborters.add(abort);

			const onError = () => finish(null);

			const tryDrawCurrentFrame = (): { dataUrl: string | null; blank: boolean } => {
				const vw = video.videoWidth;
				const vh = video.videoHeight;
				if (!vw || !vh || video.readyState < 2) {
					return { dataUrl: null, blank: true };
				}
				try {
					const scale = Math.min(1, THUMB_MAX_DIM / Math.max(vw, vh));
					const cw = Math.max(1, Math.round(vw * scale));
					const ch = Math.max(1, Math.round(vh * scale));
					const canvas = document.createElement("canvas");
					canvas.width = cw;
					canvas.height = ch;
					const ctx = canvas.getContext("2d");
					if (!ctx) {
						return { dataUrl: null, blank: true };
					}
					ctx.drawImage(video, 0, 0, cw, ch);
					try {
						const pixels = ctx.getImageData(0, 0, cw, ch).data;
						if (isBlankCanvasFrame(pixels)) {
							return { dataUrl: null, blank: true };
						}
					} catch {
						// If canvas is tainted (should not happen for local Vault files), fall through
					}
					const dataUrl = canvas.toDataURL("image/jpeg", 0.78);
					return {
						dataUrl: dataUrl && dataUrl.length > 32 ? dataUrl : null,
						blank: false,
					};
				} catch {
					return { dataUrl: null, blank: true };
				}
			};

			const onKickFrame = () => {
				if (settled || !kicking) {
					return;
				}
				kicking = false;
				video.removeEventListener("timeupdate", onKickFrame);
				if (kickTimer !== null) {
					window.clearTimeout(kickTimer);
					kickTimer = null;
				}
				try {
					video.pause();
				} catch {
					// Ignore
				}
				window.requestAnimationFrame(() => attemptCapture());
			};

			const triggerDecodeKick = () => {
				decodeKicked = true;
				kicking = true;
				video.addEventListener("timeupdate", onKickFrame, { once: true });
				kickTimer = window.setTimeout(() => {
					kickTimer = null;
					onKickFrame();
				}, 220);

				const rvfc = (
					video as HTMLVideoElement & {
						requestVideoFrameCallback?: (cb: () => void) => number;
					}
				).requestVideoFrameCallback;
				if (typeof rvfc === "function") {
					try {
						rvfc.call(video, () => onKickFrame());
					} catch {
						// Ignore
					}
				}

				try {
					const p = video.play();
					if (p && typeof p.catch === "function") {
						p.catch(() => {
							// Autoplay rejected; fall back immediately on kickTimer
						});
					}
				} catch {
					// Ignore
				}
			};

			const attemptCapture = () => {
				if (settled || kicking) {
					return;
				}
				const { dataUrl, blank } = tryDrawCurrentFrame();
				if (dataUrl && !blank) {
					finish(dataUrl);
					return;
				}

				// On iOS WebKit, a brief muted play/pause kick forces AVPlayer to flush the
				// decoded CVPixelBuffer to the compositor so drawImage() gets real pixels.
				if (!decodeKicked) {
					triggerDecodeKick();
					return;
				}

				// If the requested timestamp itself is pure black (e.g. a black fade at 15s),
				// try one early non-zero fallback timestamp before giving up without caching black.
				if (!fastStart && !fallbackSeekTried) {
					fallbackSeekTried = true;
					decodeKicked = false;
					seekCompleted = false;
					const dur = video.duration;
					const fallbackTime =
						Number.isFinite(dur) && dur > 0 ? Math.min(0.5, Math.max(0.05, dur * 0.1)) : 0.1;
					try {
						video.currentTime = fallbackTime;
						return;
					} catch {
						// Fall through to finish(null)
					}
				}

				// Never cache an unrendered/black frame; returning null lets the DOM video fallback show it
				finish(null);
			};

			const onReadyForCapture = () => {
				if (settled || kicking || video.readyState < 2) {
					return;
				}
				if (!fastStart && (!seekCompleted || video.seeking)) {
					return;
				}
				window.requestAnimationFrame(() => attemptCapture());
			};

			const onLoadedData = () => {
				if (fastStart || seekCompleted) {
					onReadyForCapture();
				}
			};

			const onCanPlay = () => {
				if (fastStart || seekCompleted) {
					onReadyForCapture();
				}
			};

			const onSeeked = () => {
				seekCompleted = true;
				if (video.readyState >= 2) {
					onReadyForCapture();
				}
				// Otherwise onLoadedData / onCanPlay will trigger once frame data is ready
			};

			const onMetadata = () => {
				if (fastStart || seekStarted) {
					return;
				}
				seekStarted = true;
				seekCompleted = false;
				const targetTime = resolveThumbnailTime(video.duration, thumbPosition);
				try {
					video.currentTime = targetTime;
				} catch {
					seekCompleted = true;
					onReadyForCapture();
				}
			};

			timer = window.setTimeout(() => finish(null), THUMB_CAPTURE_TIMEOUT_MS);
			if (fastStart) {
				video.addEventListener("loadeddata", onLoadedData, { once: true });
				video.addEventListener("canplay", onCanPlay, { once: true });
				video.addEventListener("seeked", onSeeked, { once: true });
				video.addEventListener("error", onError, { once: true });
				video.src = applyFirstFrameFragment(resourceUrl);
			} else {
				video.addEventListener("loadedmetadata", onMetadata, { once: true });
				video.addEventListener("loadeddata", onLoadedData);
				video.addEventListener("canplay", onCanPlay);
				video.addEventListener("seeked", onSeeked);
				video.addEventListener("error", onError, { once: true });
				video.src = resourceUrl;
			}
			video.load();
		});
	}
}

const sharedThumbQueue = new ThumbnailQueue();

export function pauseGalleryThumbnails(): void {
	sharedThumbQueue.pauseAndAbortActive();
}

export function resumeGalleryThumbnails(): void {
	sharedThumbQueue.resume();
}

function collectFolderVideos(folder: TFolder, recursive: boolean, out: TFile[]): void {
	for (const child of folder.children) {
		if (child instanceof TFile && isVideoExtension(child.extension)) {
			out.push(child);
		} else if (recursive && child instanceof TFolder) {
			collectFolderVideos(child, true, out);
		}
	}
}

function resolveGalleryFiles(
	app: App,
	config: VideoGalleryConfig,
	sourcePath: string
): { files: TFile[]; error?: string } {
	const results: TFile[] = [];
	const seen = new Set<string>();

	const addFile = (file: TFile) => {
		if (!seen.has(file.path) && isVideoExtension(file.extension)) {
			seen.add(file.path);
			results.push(file);
		}
	};

	for (const ref of config.files) {
		const dest = app.metadataCache.getFirstLinkpathDest(ref, sourcePath);
		if (dest instanceof TFile) {
			addFile(dest);
			continue;
		}
		const direct = app.vault.getAbstractFileByPath(ref);
		if (direct instanceof TFile) {
			addFile(direct);
		}
	}

	let folderSpec = config.folder;
	if (!folderSpec && config.files.length === 0) {
		folderSpec = ".";
	}

	if (folderSpec !== undefined) {
		let targetFolder: TFolder | null = null;
		if (folderSpec === "/" || folderSpec.toLowerCase() === "all") {
			targetFolder = app.vault.getRoot();
		} else if (folderSpec === ".") {
			const currentFile = app.vault.getAbstractFileByPath(sourcePath);
			targetFolder = currentFile instanceof TFile && currentFile.parent ? currentFile.parent : app.vault.getRoot();
		} else {
			const found: TAbstractFile | null = app.vault.getAbstractFileByPath(folderSpec);
			if (found instanceof TFolder) {
				targetFolder = found;
			} else if (found instanceof TFile && isVideoExtension(found.extension)) {
				addFile(found);
				return { files: results };
			} else {
				return {
					files: [],
					error: `フォルダが見つかりません: ${folderSpec}`,
				};
			}
		}

		if (targetFolder) {
			const folderVideos: TFile[] = [];
			collectFolderVideos(targetFolder, config.recursive, folderVideos);
			for (const f of folderVideos) {
				addFile(f);
			}
		}
	}

	const collator = new Intl.Collator(undefined, { numeric: true, sensitivity: "base" });
	results.sort((a, b) => {
		switch (config.sort) {
			case "name-desc":
				return collator.compare(b.name, a.name);
			case "newest":
				return (b.stat?.mtime ?? 0) - (a.stat?.mtime ?? 0);
			case "oldest":
				return (a.stat?.mtime ?? 0) - (b.stat?.mtime ?? 0);
			case "name":
			default:
				return collator.compare(a.name, b.name);
		}
	});

	return { files: results };
}

/**
 * Renders a ```video-gallery``` Markdown code block showing a clean thumbnail + title grid
 * (no dates or file sizes). Tapping any thumbnail opens our fullscreen in-app video player.
 */
export function renderVideoGalleryBlock(
	app: App,
	getSettings: () => InlineVideoSettings,
	source: string,
	el: HTMLElement,
	ctx: MarkdownPostProcessorContext
): void {
	const config = parseVideoGalleryBlock(source);
	const root = el.createDiv({ cls: "ivp-gallery-root" });

	const { files, error } = resolveGalleryFiles(app, config, ctx.sourcePath);
	if (error) {
		root.createDiv({ cls: "ivp-block-error", text: `video-gallery: ${error}` });
		return;
	}

	if (files.length === 0) {
		root.createDiv({
			cls: "ivp-gallery-empty",
			text: "表示できる動画ファイルがありません。",
		});
		return;
	}

	const grid = root.createDiv({ cls: "ivp-gallery-grid" });
	grid.style.setProperty("--ivp-gallery-cols", String(config.columns));

	const thumbPosition = config.thumbPosition ?? getSettings().galleryThumbPosition ?? "15s";
	const vaultName = app.vault.getName();

	const loadItemThumb = (file: TFile, thumbBox: HTMLElement) => {
		if (thumbBox.dataset.ivpThumbLoaded === "true") {
			return;
		}
		thumbBox.dataset.ivpThumbLoaded = "true";

		const resourceUrl = app.vault.getResourcePath(file);
		const cacheKey = buildThumbnailCacheKey(
			vaultName,
			file.path,
			file.stat?.mtime ?? 0,
			file.stat?.size ?? 0,
			thumbPosition
		);

		sharedThumbQueue.enqueue(cacheKey, resourceUrl, thumbPosition).then((dataUrl) => {
			if (!thumbBox.isConnected) {
				return;
			}
			thumbBox.empty();
			if (dataUrl) {
				const img = thumbBox.createEl("img", {
					cls: "ivp-gallery-thumb-img",
					attr: {
						src: dataUrl,
						alt: file.basename,
						draggable: "false",
					},
				});
				img.loading = "lazy";
			} else {
				const fallbackSrc = applyFirstFrameFragment(resourceUrl);
				const fallbackVideo = thumbBox.createEl("video", {
					cls: "ivp-gallery-thumb-video",
					attr: {
						src: fallbackSrc,
						preload: "metadata",
						playsinline: "",
						"webkit-playsinline": "",
						"data-ivp-skip": "true",
					},
				});
				fallbackVideo.muted = true;
				fallbackVideo.playsInline = true;
			}
		});
	};

	const observer =
		typeof IntersectionObserver !== "undefined"
			? new IntersectionObserver(
					(entries, obs) => {
						for (const entry of entries) {
							if (!entry.isIntersecting) {
								continue;
							}
							const box = entry.target as HTMLElement;
							const idx = Number(box.dataset.ivpFileIdx);
							const file = files[idx];
							if (file) {
								loadItemThumb(file, box);
							}
							obs.unobserve(box);
						}
					},
					{ rootMargin: "240px 0px" }
				)
			: null;

	files.forEach((file, index) => {
		const item = grid.createDiv({ cls: "ivp-gallery-item" });
		item.setAttribute("role", "button");
		item.setAttribute("tabindex", "0");

		const thumbBox = item.createDiv({ cls: "ivp-gallery-thumb-box" });
		thumbBox.dataset.ivpFileIdx = String(index);
		thumbBox.createDiv({ cls: "ivp-gallery-thumb-placeholder" });

		const titleText = config.showExtension ? file.name : file.basename;
		const titleEl = item.createDiv({ cls: "ivp-gallery-title", text: titleText });
		titleEl.setAttribute("title", titleText);

		if (observer) {
			observer.observe(thumbBox);
		} else {
			loadItemThumb(file, thumbBox);
		}

		let startX = 0;
		let startY = 0;
		let moved = false;

		item.addEventListener(
			"pointerdown",
			(e) => {
				startX = e.clientX;
				startY = e.clientY;
				moved = false;
			},
			{ passive: true }
		);
		item.addEventListener(
			"pointermove",
			(e) => {
				if (Math.hypot(e.clientX - startX, e.clientY - startY) > 12) {
					moved = true;
				}
			},
			{ passive: true }
		);

		const openVideo = (e: Event) => {
			e.preventDefault();
			e.stopPropagation();
			if (moved) {
				return;
			}
			launchGalleryVideoFullscreen(app, file, getSettings());
		};

		item.addEventListener("click", openVideo);
		item.addEventListener("keydown", (e) => {
			if (e.key === "Enter" || e.key === " ") {
				openVideo(e);
			}
		});
	});
}

/**
 * Launches a tapped gallery video directly into fullscreen playback while pausing
 * background thumbnail decoding so iPhone decoders & Capacitor I/O are 100% dedicated to playback.
 */
function launchGalleryVideoFullscreen(app: App, file: TFile, settings: InlineVideoSettings): void {
	pauseGalleryThumbnails();

	const tempHost = document.createElement("div");
	tempHost.style.position = "fixed";
	tempHost.style.opacity = "0";
	tempHost.style.pointerEvents = "none";
	document.body.appendChild(tempHost);

	const resourceUrl = app.vault.getResourcePath(file);
	const video = document.createElement("video");
	video.src = resourceUrl;
	video.playsInline = true;
	video.setAttribute("playsinline", "");
	video.setAttribute("webkit-playsinline", "");
	video.setAttribute("x-webkit-playsinline", "");
	video.setAttribute("preload", "metadata");
	video.dataset.ivpLocal = "true";
	video.dataset.ivpSkip = "true";
	tempHost.appendChild(video);

	const forcedCustomSettings: InlineVideoSettings = {
		...settings,
		controlMode: "custom",
		firstFramePreviewFix: false,
	};

	const player = new InlineVideoPlayer(app, video, forcedCustomSettings);
	player.openFullscreen(() => {
		player.destroy();
		try {
			video.pause();
			video.removeAttribute("src");
			video.load();
		} catch {
			// Ignore
		}
		tempHost.remove();
		resumeGalleryThumbnails();
	});
}

function countFolderVideos(folder: TFolder): number {
	const list: TFile[] = [];
	collectFolderVideos(folder, true, list);
	return list.length;
}

/**
 * Folder picker modal so iPhone users can insert a ```video-gallery``` block without typing paths.
 */
export class VideoFolderSuggestModal extends FuzzySuggestModal<TFolder> {
	private onChoose: (folderPath: string) => void;
	private counts = new Map<string, number>();

	constructor(app: App, onChoose: (folderPath: string) => void) {
		super(app);
		this.onChoose = onChoose;
		this.setPlaceholder("動画一覧を表示するフォルダを選択...");
	}

	getItems(): TFolder[] {
		const folders: TFolder[] = [];
		const walk = (folder: TFolder) => {
			const count = countFolderVideos(folder);
			this.counts.set(folder.path, count);
			folders.push(folder);
			for (const child of folder.children) {
				if (child instanceof TFolder) {
					walk(child);
				}
			}
		};
		walk(this.app.vault.getRoot());

		folders.sort((a, b) => {
			const diff = (this.counts.get(b.path) ?? 0) - (this.counts.get(a.path) ?? 0);
			if (diff !== 0) {
				return diff;
			}
			return a.path.localeCompare(b.path);
		});
		return folders;
	}

	getItemText(folder: TFolder): string {
		const count = this.counts.get(folder.path) ?? 0;
		const label = folder.isRoot() ? "/（Vault全体）" : folder.path;
		return count > 0 ? `${label}（動画 ${count}件）` : label;
	}

	onChooseItem(folder: TFolder): void {
		const folderValue = folder.isRoot() ? "/" : folder.path;
		this.onChoose(folderValue);
	}
}
