import { App, Modal } from "obsidian";

/**
 * Uses Obsidian's official Modal lifecycle so Obsidian 1.16+ Mobile's Native Interface
 * reads our opaque black `.modal-bg` and dims/covers native iOS floating buttons (`+`,
 * navbar, sidebar button) completely instead of letting them float above the player.
 */
export class FullscreenVideoModal extends Modal {
	private onOpenHost: (contentEl: HTMLElement, containerEl: HTMLElement) => void;
	private onCloseHost: () => void;
	private closedByHost = false;

	constructor(
		app: App,
		onOpenHost: (contentEl: HTMLElement, containerEl: HTMLElement) => void,
		onCloseHost: () => void
	) {
		super(app);
		this.onOpenHost = onOpenHost;
		this.onCloseHost = onCloseHost;
	}

	private removeBuiltInCloseButtons(): void {
		const targets = this.containerEl.querySelectorAll(".modal-close-button, .modal-header");
		for (const el of Array.from(targets)) {
			(el as HTMLElement).style.setProperty("display", "none", "important");
			el.remove();
		}
	}

	onOpen(): void {
		this.containerEl.addClass("ivp-fullscreen-modal");
		this.modalEl.addClass("ivp-fullscreen-modal-box");
		this.contentEl.addClass("ivp-fullscreen-modal-content");
		this.contentEl.empty();
		this.removeBuiltInCloseButtons();
		// Also strip any close button injected on the next frame by mobile modal transitions
		const win = this.containerEl.ownerDocument?.defaultView ?? window;
		win.requestAnimationFrame(() => this.removeBuiltInCloseButtons());
		this.onOpenHost(this.contentEl, this.containerEl);
	}

	closeFromHost(): void {
		this.closedByHost = true;
		this.containerEl.removeClass("ivp-fullscreen-modal");
		this.close();
	}

	onClose(): void {
		this.containerEl.removeClass("ivp-fullscreen-modal");
		if (!this.closedByHost) {
			this.onCloseHost();
		}
		this.contentEl.empty();
	}
}
