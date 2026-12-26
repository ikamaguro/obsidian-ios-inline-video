import { App, Modal } from "obsidian";

/**
 * Uses Obsidian's official Modal lifecycle so Obsidian 1.16+ Mobile's Native Interface
 * reads our opaque black `.modal-bg` and dims/covers native iOS floating buttons (`+`,
 * navbar, sidebar button) completely instead of letting them float above the player.
 * Also hides every Obsidian-injected close button or sibling chrome inside the modal.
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
		el.style.setProperty("display", "none", "important");
		el.style.setProperty("visibility", "hidden", "important");
		el.style.setProperty("opacity", "0", "important");
		el.style.setProperty("pointer-events", "none", "important");
	}

	private stripAllModalChrome(): void {
		// Hide every direct child of modalEl other than our contentEl (catches any close X / header regardless of class)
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

		// Also strip any close-button class or aria-label inside containerEl outside contentEl
		const closeCandidates = this.containerEl.querySelectorAll<HTMLElement>(
			".modal-close-button, .modal-header, .modal-title, .modal-nav-action, [aria-label='Close'], [aria-label='閉じる']"
		);
		for (const el of Array.from(closeCandidates)) {
			if (!this.contentEl.contains(el)) {
				this.hideElement(el);
			}
		}
	}

	onOpen(): void {
		this.containerEl.addClass("ivp-fullscreen-modal");
		this.modalEl.addClass("ivp-fullscreen-modal-box");
		this.contentEl.addClass("ivp-fullscreen-modal-content");
		this.contentEl.empty();

		this.stripAllModalChrome();

		// Watch for any asynchronously injected close buttons while the modal is open
		if (typeof MutationObserver !== "undefined") {
			this.chromeObserver = new MutationObserver(() => {
				this.stripAllModalChrome();
			});
			this.chromeObserver.observe(this.containerEl, {
				childList: true,
				subtree: true,
			});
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
