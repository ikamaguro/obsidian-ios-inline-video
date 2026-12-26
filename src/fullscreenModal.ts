import { App, Modal } from "obsidian";

/**
 * Uses Obsidian's official Modal lifecycle so Obsidian 1.16+ Mobile's Native Interface
 * reads our opaque black `.modal-bg` and dims/covers native iOS floating buttons (`+`,
 * navbar, sidebar button) completely instead of letting them float above the player.
 * Also hides every Obsidian-injected close button or sibling chrome inside the modal
 * WITHOUT observing contentEl subtree mutations during playback.
 */
export class FullscreenVideoModal extends Modal {
	private onOpenHost: (contentEl: HTMLElement, containerEl: HTMLElement) => void;
	private onCloseHost: () => void;
	private closedByHost = false;
	private chromeObserver: MutationObserver | null = null;

	constructor(
		app: App,
		onOpenHost: (contentEl: HTMLElement, containerEl: HTMLElement) => void,
		onCloseHost: () => void
	) {
		super(app);
		this.onOpenHost = onOpenHost;
		this.onCloseHost = onCloseHost;
	}

	private hideElement(el: HTMLElement): void {
		if (el.dataset.ivpHiddenChrome === "true") {
			return;
		}
		el.dataset.ivpHiddenChrome = "true";
		el.style.setProperty("display", "none", "important");
		el.style.setProperty("visibility", "hidden", "important");
		el.style.setProperty("opacity", "0", "important");
		el.style.setProperty("pointer-events", "none", "important");
	}

	private stripAllModalChrome(): void {
		// Hide every direct child of modalEl other than our contentEl
		for (const child of Array.from(this.modalEl.children)) {
			if (child !== this.contentEl && child instanceof HTMLElement) {
				this.hideElement(child);
			}
		}

		// Hide every direct child of containerEl other than .modal-bg and modalEl
		for (const child of Array.from(this.containerEl.children)) {
			if (
				child !== this.modalEl &&
				child instanceof HTMLElement &&
				!child.classList.contains("modal-bg")
			) {
				this.hideElement(child);
			}
		}
	}

	onOpen(): void {
		this.containerEl.addClass("ivp-fullscreen-modal");
		this.modalEl.addClass("ivp-fullscreen-modal-box");
		this.contentEl.addClass("ivp-fullscreen-modal-content");
		this.contentEl.empty();

		this.stripAllModalChrome();

		// Observe ONLY direct children (subtree: false) of containerEl and modalEl so
		// playback time/progress updates inside contentEl NEVER trigger the observer.
		if (typeof MutationObserver !== "undefined") {
			this.chromeObserver = new MutationObserver(() => {
				this.stripAllModalChrome();
			});
			this.chromeObserver.observe(this.containerEl, { childList: true, subtree: false });
			this.chromeObserver.observe(this.modalEl, { childList: true, subtree: false });
		}

		const win = this.containerEl.ownerDocument?.defaultView ?? window;
		win.requestAnimationFrame(() => this.stripAllModalChrome());

		this.onOpenHost(this.contentEl, this.containerEl);
	}

	closeFromHost(): void {
		this.closedByHost = true;
		this.disconnectObserver();
		this.containerEl.removeClass("ivp-fullscreen-modal");
		this.close();
	}

	private disconnectObserver(): void {
		if (this.chromeObserver) {
			this.chromeObserver.disconnect();
			this.chromeObserver = null;
		}
	}

	onClose(): void {
		this.disconnectObserver();
		this.containerEl.removeClass("ivp-fullscreen-modal");
		if (!this.closedByHost) {
			this.onCloseHost();
		}
		this.contentEl.empty();
	}
}
