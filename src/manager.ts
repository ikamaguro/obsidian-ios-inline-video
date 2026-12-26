import { App } from "obsidian";
import { hasActiveFullscreenPlayer, InlineVideoPlayer, PlayerOverrides } from "./player";
import { InlineVideoSettings } from "./types";
import { isLocalVideoElement } from "./utils";

const OBSIDIAN_SCOPE_SELECTOR = ".workspace, .modal-container, .popover, [data-ivp-block='true']";

export class InlineVideoManager {
	private app: App;
	private players = new Map<HTMLVideoElement, InlineVideoPlayer>();
	private everConnected = new WeakSet<HTMLVideoElement>();
	private observer: MutationObserver | null = null;
	private settings: InlineVideoSettings;
	private scanQueued = false;

	constructor(app: App, settings: InlineVideoSettings) {
		this.app = app;
		this.settings = { ...settings };
	}

	start(root: HTMLElement = document.body): void {
		this.scanContainer(root);

		if (this.observer) {
			this.observer.disconnect();
		}

		this.observer = new MutationObserver((mutations) => {
			if (hasActiveFullscreenPlayer()) {
				return;
			}
			let shouldScan = false;
			let shouldPrune = false;

			for (const mutation of mutations) {
				if (mutation.type === "childList") {
					for (const node of Array.from(mutation.addedNodes)) {
						if (node instanceof HTMLVideoElement) {
							this.attachVideo(node);
						} else if (node instanceof HTMLElement) {
							if (
								node.dataset.ivpWrapper === "true" ||
								node.classList.contains("ivp-fullscreen-modal") ||
								node.classList.contains("ivp-rotator")
							) {
								continue;
							}
							if (node.querySelector("video")) {
								shouldScan = true;
							}
						}
					}
					if (mutation.removedNodes.length > 0) {
						shouldPrune = true;
					}
				} else if (mutation.type === "attributes" && mutation.target instanceof HTMLVideoElement) {
					const video = mutation.target;
					if (this.players.has(video)) {
						// Re-enforce inline attributes if Obsidian updates `src` or re-applies `controls`
						if (
							mutation.attributeName === "src" ||
							(mutation.attributeName === "controls" &&
								this.settings.controlMode === "custom" &&
								video.hasAttribute("controls"))
						) {
							this.players.get(video)?.updateSettings(this.settings);
						}
					} else if (mutation.attributeName === "src") {
						this.attachVideo(video);
					}
				}
			}

			if (shouldScan) {
				this.scheduleScan(root);
			}
			if (shouldPrune) {
				this.pruneDisconnected();
			}
		});

		this.observer.observe(root, {
			childList: true,
			subtree: true,
			attributes: true,
			attributeFilter: ["src", "controls"],
		});
	}

	private scheduleScan(root: HTMLElement): void {
		if (this.scanQueued) {
			return;
		}
		this.scanQueued = true;
		window.requestAnimationFrame(() => {
			this.scanQueued = false;
			this.scanContainer(root);
		});
	}

	scanContainer(container: ParentNode, bypassScopeCheck = false): void {
		const videos = container.querySelectorAll<HTMLVideoElement>("video");
		for (const video of Array.from(videos)) {
			this.attachVideo(video, {}, bypassScopeCheck);
		}
		this.pruneDisconnected();
	}

	attachVideo(
		video: HTMLVideoElement,
		overrides: PlayerOverrides = {},
		bypassScopeCheck = false
	): InlineVideoPlayer | null {
		if (video.dataset.ivpSkip === "true") {
			return null;
		}
		if (this.players.has(video)) {
			if (video.isConnected) {
				this.everConnected.add(video);
			}
			return this.players.get(video) ?? null;
		}
		if (!bypassScopeCheck && !video.closest(OBSIDIAN_SCOPE_SELECTOR)) {
			return null;
		}
		if (this.settings.localVideosOnly && !isLocalVideoElement(video)) {
			return null;
		}

		const player = new InlineVideoPlayer(this.app, video, this.settings, overrides, (activePlayer) => {
			if (this.settings.autoPauseOthers) {
				this.pauseAllExcept(activePlayer);
			}
		});

		this.players.set(video, player);
		if (video.isConnected) {
			this.everConnected.add(video);
		}
		return player;
	}

	updateSettings(nextSettings: InlineVideoSettings, root: HTMLElement = document.body): void {
		this.settings = { ...nextSettings };

		// Detach non-local videos if user switched on localVideosOnly
		for (const [video, player] of Array.from(this.players.entries())) {
			if (this.settings.localVideosOnly && !isLocalVideoElement(video)) {
				player.destroy();
				this.players.delete(video);
				continue;
			}
			player.updateSettings(this.settings);
		}

		this.scanContainer(root);
	}

	pauseAll(): number {
		let pausedCount = 0;
		for (const player of this.players.values()) {
			if (!player.video.paused) {
				player.pause();
				pausedCount++;
			}
		}
		return pausedCount;
	}

	private pauseAllExcept(activePlayer: InlineVideoPlayer): void {
		for (const player of this.players.values()) {
			if (player !== activePlayer && !player.video.paused) {
				player.pause();
			}
		}
	}

	private pruneDisconnected(): void {
		for (const [video, player] of Array.from(this.players.entries())) {
			if (video.isConnected) {
				this.everConnected.add(video);
			} else if (this.everConnected.has(video)) {
				player.destroy();
				this.players.delete(video);
			}
		}
	}

	get activeCount(): number {
		return this.players.size;
	}

	destroy(): void {
		if (this.observer) {
			this.observer.disconnect();
			this.observer = null;
		}
		for (const player of this.players.values()) {
			player.destroy();
		}
		this.players.clear();
	}
}
