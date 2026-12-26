import { App, Modal } from "obsidian";

/**
 * Uses Obsidian's official Modal lifecycle so Obsidian 1.16+ Mobile's Native Interface
 * reads our opaque black `.modal-bg` and dims/covers native iOS floating buttons (`+`,
 * navbar, sidebar toggle) completely instead of letting them float above the player.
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

	onOpen(): void {
		this.containerEl.addClass("ivp-fullscreen-modal");
		this.modalEl.addClass("ivp-fullscreen-modal-box");
		this.contentEl.addClass("ivp-fullscreen-modal-content");
		this.contentEl.empty();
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
