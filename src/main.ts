import { Editor, MarkdownPostProcessorContext, Notice, Plugin, TFile } from "obsidian";
import {
	pauseGalleryThumbnails,
	renderVideoGalleryBlock,
	resumeGalleryThumbnails,
	VideoFolderSuggestModal,
} from "./gallery";
import { InlineVideoManager } from "./manager";
import { onFullscreenStateChange } from "./player";
import { InlineVideoSettingTab } from "./settings";
import { DEFAULT_SETTINGS, InlineVideoSettings } from "./types";
import { applyFirstFrameFragment, parseInlineVideoBlock } from "./utils";

export default class IOSInlineVideoPlugin extends Plugin {
	settings: InlineVideoSettings = { ...DEFAULT_SETTINGS };
	private manager!: InlineVideoManager;
	private unsubscribeFullscreen: (() => void) | null = null;

	async onload(): Promise<void> {
		await this.loadSettings();

		this.unsubscribeFullscreen = onFullscreenStateChange((active) => {
			if (active) {
				pauseGalleryThumbnails();
			} else {
				resumeGalleryThumbnails();
			}
		});

		this.manager = new InlineVideoManager(this.app, this.settings);
		this.manager.start(document.body);

		// Reading View: enhance embedded local <video> elements immediately
		this.registerMarkdownPostProcessor((el) => {
			this.manager.scanContainer(el, true);
		});

		// Optional ```inline-video``` code block for per-video options (start, end, loop, speed, caption)
		this.registerMarkdownCodeBlockProcessor("inline-video", (source, el, ctx) => {
			this.renderInlineVideoBlock(source, el, ctx);
		});

		// ```video-gallery``` code block: 3-column thumbnail + title grid for a folder or list of videos
		this.registerMarkdownCodeBlockProcessor("video-gallery", (source, el, ctx) => {
			renderVideoGalleryBlock(this.app, () => this.settings, source, el, ctx);
		});

		// Rescan on workspace transitions (Live Preview, direct video file view, tab switches)
		this.registerEvent(
			this.app.workspace.on("layout-change", () => {
				this.manager.scanContainer(document.body);
			})
		);
		this.registerEvent(
			this.app.workspace.on("active-leaf-change", () => {
				this.manager.scanContainer(document.body);
			})
		);
		this.registerEvent(
			this.app.workspace.on("file-open", () => {
				window.setTimeout(() => this.manager.scanContainer(document.body), 50);
			})
		);

		this.addCommand({
			id: "insert-video-gallery",
			name: "動画サムネイル一覧（フォルダ選択）を挿入",
			editorCallback: (editor: Editor) => {
				new VideoFolderSuggestModal(this.app, (folderPath) => {
					const block = `\n\`\`\`video-gallery\nfolder: ${folderPath}\n\`\`\`\n`;
					editor.replaceSelection(block);
				}).open();
			},
		});

		this.addCommand({
			id: "pause-all-inline-videos",
			name: "再生中のすべてのインライン動画を一時停止",
			callback: () => {
				const count = this.manager.pauseAll();
				if (count > 0) {
					new Notice(`${count}件の動画を一時停止しました`);
				}
			},
		});

		this.addCommand({
			id: "rescan-inline-videos",
			name: "画面内の動画をインライン再生用に再スキャン",
			callback: () => {
				this.manager.scanContainer(document.body);
				new Notice(`インライン動画プレイヤーを確認しました（管理中: ${this.manager.activeCount}件）`);
			},
		});

		this.addSettingTab(new InlineVideoSettingTab(this.app, this));
	}

	private renderInlineVideoBlock(
		source: string,
		el: HTMLElement,
		ctx: MarkdownPostProcessorContext
	): void {
		const config = parseInlineVideoBlock(source);
		const container = el.createDiv({ cls: "ivp-block-container" });
		container.dataset.ivpBlock = "true";

		if (!config.file) {
			container.createDiv({
				cls: "ivp-block-error",
				text: "inline-video: 動画ファイル名を指定してください（例: file: sample.mp4）",
			});
			return;
		}

		const targetFile = this.resolveVaultFile(config.file, ctx.sourcePath);
		if (!targetFile) {
			container.createDiv({
				cls: "ivp-block-error",
				text: `inline-video: Vault内にファイルが見つかりません: ${config.file}`,
			});
			return;
		}

		let resourceUrl = this.app.vault.getResourcePath(targetFile);
		if (config.start === undefined && this.settings.firstFramePreviewFix) {
			resourceUrl = applyFirstFrameFragment(resourceUrl);
		}

		const video = container.createEl("video", {
			attr: {
				src: resourceUrl,
				playsinline: "",
				"webkit-playsinline": "",
				"x-webkit-playsinline": "",
				preload: "metadata",
				"data-ivp-local": "true",
			},
		});
		video.playsInline = true;

		this.manager.attachVideo(
			video,
			{
				start: config.start,
				end: config.end,
				loop: config.loop,
				muted: config.muted,
				speed: config.speed,
				maxHeightVh: config.maxHeightVh,
			},
			true
		);

		if (config.caption) {
			container.createDiv({ cls: "ivp-block-caption", text: config.caption });
		}
	}

	private resolveVaultFile(linkpath: string, sourcePath: string): TFile | null {
		const resolved = this.app.metadataCache.getFirstLinkpathDest(linkpath, sourcePath);
		if (resolved instanceof TFile) {
			return resolved;
		}
		const direct = this.app.vault.getAbstractFileByPath(linkpath);
		if (direct instanceof TFile) {
			return direct;
		}
		return null;
	}

	onunload(): void {
		this.unsubscribeFullscreen?.();
		this.unsubscribeFullscreen = null;
		this.manager?.destroy();
	}

	async loadSettings(): Promise<void> {
		const saved = (await this.loadData()) as Partial<InlineVideoSettings> | null;
		this.settings = Object.assign({}, DEFAULT_SETTINGS, saved);

		// One-time v1.4.0 migration: upgrade old v1.3.2 default ("0s") to "15s" now that
		// thumbnails are persistently cached in IndexedDB. Future user changes are preserved.
		if (saved && !saved.thumbPositionMigratedV14) {
			if (!saved.galleryThumbPosition || saved.galleryThumbPosition === "0s") {
				this.settings.galleryThumbPosition = "15s";
			}
			this.settings.thumbPositionMigratedV14 = true;
			await this.saveData(this.settings);
		}
	}

	async saveSettings(): Promise<void> {
		await this.saveData(this.settings);
		this.manager?.updateSettings(this.settings, document.body);
	}
}
