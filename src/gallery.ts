import { App, FuzzySuggestModal, MarkdownPostProcessorContext, TAbstractFile, TFile, TFolder } from "obsidian";
import { InlineVideoPlayer } from "./player";
import { InlineVideoSettings, VideoGalleryConfig } from "./types";
import { isVideoExtension, parseVideoGalleryBlock, resolveThumbnailTime } from "./utils";

const THUMB_MAX_DIM = 360;
const THUMB_CAPTURE_TIMEOUT_MS = 8000;
const MAX_CONCURRENT_CAPTURES = 2;

const thumbnailCache = new Map<string, string>();

interface CaptureJob {
	cacheKey: string;
	resourceUrl: string;
	thumbPosition: string;
	resolve: (dataUrl: string | null) => void;
}

class ThumbnailQueue {
	private queue: CaptureJob[] = [];
	private active = 0;

	enqueue(cacheKey: string, resourceUrl: string, thumbPosition: string): Promise<string | null> {
		const cached = thumbnailCache.get(cacheKey);
		if (cached) {
			return Promise.resolve(cached);
		}
		return new Promise((resolve) => {
			this.queue.push({ cacheKey, resourceUrl, thumbPosition, resolve });
			this.pump();
		});
	}

	private pump(): void {
		while (this.active < MAX_CONCURRENT_CAPTURES && this.queue.length > 0) {
			const job = this.queue.shift();
			if (!job) {
				return;
			}
			const cached = thumbnailCache.get(job.cacheKey);
			if (cached) {
				job.resolve(cached);
				continue;
			}
			this.active++;
			this.captureFrame(job.resourceUrl, job.thumbPosition)
				.then((dataUrl) => {
					if (dataUrl) {
						thumbnailCache.set(job.cacheKey, dataUrl);
					}
					job.resolve(dataUrl);
				})
				.catch(() => {
					job.resolve(null);
				})
				.finally(() => {
					this.active--;
					this.pump();
				});
		}
	}

	private captureFrame(resourceUrl: string, thumbPosition: string): Promise<string | null> {
		return new Promise((resolve) => {
			const video = document.createElement("video");
			video.muted = true;
			video.playsInline = true;
			video.setAttribute("playsinline", "");
			video.setAttribute("webkit-playsinline", "");
			video.preload = "auto";

			let settled = false;
			let seekStarted = false;
			let timer: number | null = null;

			const finish = (result: string | null) => {
				if (settled) {
					return;
				}
				settled = true;
				if (timer !== null) {
					window.clearTimeout(timer);
					timer = null;
				}
				video.removeEventListener("loadedmetadata", onMetadata);
				video.removeEventListener("seeked", onSeeked);
				video.removeEventListener("error", onError);
				try {
					video.pause();
					video.removeAttribute("src");
					video.load();
				} catch {
					// Ignore release errors
				}
				resolve(result);
			};

			const onError = () => finish(null);

			const drawCurrentFrame = () => {
				const vw = video.videoWidth;
				const vh = video.videoHeight;
				if (!vw || !vh) {
					finish(null);
					return;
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
						finish(null);
						return;
					}
					ctx.drawImage(video, 0, 0, cw, ch);
					const dataUrl = canvas.toDataURL("image/jpeg", 0.78);
					finish(dataUrl && dataUrl.length > 32 ? dataUrl : null);
				} catch {
					finish(null);
				}
			};

			const onSeeked = () => {
				// Wait 1 animation frame on iOS WebKit so the decoded target frame is ready for drawImage
				window.requestAnimationFrame(() => drawCurrentFrame());
			};

			const onMetadata = () => {
				if (seekStarted) {
					return;
				}
				seekStarted = true;
				const targetTime = resolveThumbnailTime(video.duration, thumbPosition);
				try {
					video.currentTime = targetTime;
				} catch {
					drawCurrentFrame();
				}
			};

			timer = window.setTimeout(() => finish(null), THUMB_CAPTURE_TIMEOUT_MS);
			video.addEventListener("loadedmetadata", onMetadata, { once: true });
			video.addEventListener("seeked", onSeeked, { once: true });
			video.addEventListener("error", onError, { once: true });
			video.src = resourceUrl;
			video.load();
		});
	}
}

const sharedThumbQueue = new ThumbnailQueue();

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

	// 1. Explicit files specified in block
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

	// 2. Folder specified (or default to current note's folder when neither folder nor files given)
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

	// Sort videos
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

	const thumbPosition = config.thumbPosition ?? getSettings().galleryThumbPosition ?? "25%";

	const loadItemThumb = (file: TFile, thumbBox: HTMLElement) => {
		if (thumbBox.dataset.ivpThumbLoaded === "true") {
			return;
		}
		thumbBox.dataset.ivpThumbLoaded = "true";

		const resourceUrl = app.vault.getResourcePath(file);
		const cacheKey = `${file.path}:${file.stat?.mtime ?? 0}:${thumbPosition}`;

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
				// Graceful fallback when canvas extraction isn't available
				const fallbackSec = resolveThumbnailTime(0, thumbPosition);
				const fallbackSrc = resourceUrl.includes("#") ? resourceUrl : `${resourceUrl}#t=${fallbackSec}`;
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

		// Tap vs scroll guard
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
 * Creates a single on-demand <video> + InlineVideoPlayer for a tapped gallery item,
 * launches it directly into fullscreen playback, and disposes the decoder cleanly on close.
 */
function launchGalleryVideoFullscreen(app: App, file: TFile, settings: InlineVideoSettings): void {
	const tempHost = document.createElement("div");
	tempHost.style.display = "none";
	document.body.appendChild(tempHost);

	const resourceUrl = app.vault.getResourcePath(file);
	const video = document.createElement("video");
	video.src = resourceUrl;
	video.playsInline = true;
	video.setAttribute("playsinline", "");
	video.setAttribute("webkit-playsinline", "");
	video.setAttribute("x-webkit-playsinline", "");
	video.setAttribute("preload", "auto");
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

		// Show folders containing videos first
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
