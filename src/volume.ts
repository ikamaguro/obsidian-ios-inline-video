import { clamp } from "./utils";

interface AudioGraph {
	ctx: AudioContext;
	source: MediaElementAudioSourceNode;
	gain: GainNode;
}

const audioGraphs = new WeakMap<HTMLVideoElement, AudioGraph>();

type AudioContextCtor = typeof AudioContext;

function getAudioContextCtor(): AudioContextCtor | null {
	const win = window as unknown as {
		AudioContext?: AudioContextCtor;
		webkitAudioContext?: AudioContextCtor;
	};
	return win.AudioContext ?? win.webkitAudioContext ?? null;
}

/**
 * Ensures iOS 16.4+ audioSession stays in "playback" mode before creating an AudioContext
 * so the iPhone silent switch does not unexpectedly mute Web Audio output.
 */
function ensurePlaybackAudioSession(): void {
	try {
		const nav = navigator as unknown as { audioSession?: { type: string } };
		if (nav.audioSession && nav.audioSession.type !== "playback") {
			nav.audioSession.type = "playback";
		}
	} catch {
		// Ignore unsupported browsers
	}
}

/**
 * Controls video volume cross-platform including iPhone (iOS WKWebView),
 * where HTMLVideoElement.volume is read-only and requires Web Audio GainNode.
 */
export class VideoVolumeController {
	private video: HTMLVideoElement;
	private level = 1;
	private lastNonZeroLevel = 1;
	private webAudioFailed = false;

	constructor(video: HTMLVideoElement) {
		this.video = video;
		this.level = video.muted ? 0 : clamp(video.volume, 0, 1);
		if (this.level > 0) {
			this.lastNonZeroLevel = this.level;
		}
	}

	getVolume(): number {
		if (this.video.muted) {
			return 0;
		}
		return this.level;
	}

	/**
	 * Lazily connects a Web Audio GainNode graph to the <video> element inside a user gesture.
	 * Safe to call repeatedly: reuses any existing graph for the same HTMLVideoElement.
	 */
	private ensureAudioGraph(): AudioGraph | null {
		if (this.webAudioFailed) {
			return null;
		}
		const existing = audioGraphs.get(this.video);
		if (existing) {
			if (existing.ctx.state === "suspended") {
				existing.ctx.resume().catch(() => {});
			}
			return existing;
		}

		const Ctor = getAudioContextCtor();
		if (!Ctor) {
			this.webAudioFailed = true;
			return null;
		}

		try {
			ensurePlaybackAudioSession();
			const ctx = new Ctor();
			const source = ctx.createMediaElementSource(this.video);
			const gain = ctx.createGain();
			gain.gain.value = this.level;
			source.connect(gain);
			gain.connect(ctx.destination);
			if (ctx.state === "suspended") {
				ctx.resume().catch(() => {});
			}
			const graph: AudioGraph = { ctx, source, gain };
			audioGraphs.set(this.video, graph);
			return graph;
		} catch {
			this.webAudioFailed = true;
			return null;
		}
	}

	setVolume(nextLevel: number, useWebAudio = true): number {
		const clamped = clamp(nextLevel, 0, 1);
		this.level = clamped;
		if (clamped > 0.01) {
			this.lastNonZeroLevel = clamped;
		}

		if (clamped <= 0.005) {
			this.video.muted = true;
		} else if (this.video.muted) {
			this.video.muted = false;
		}

		// Works on Desktop / Android; silently ignored on iOS
		try {
			this.video.volume = clamped;
		} catch {
			// Ignore read-only volume errors
		}

		// Works on iPhone / iOS WKWebView via GainNode
		if (useWebAudio) {
			const graph = this.ensureAudioGraph();
			if (graph) {
				try {
					graph.gain.gain.setTargetAtTime(clamped, graph.ctx.currentTime, 0.015);
				} catch {
					graph.gain.gain.value = clamped;
				}
			}
		}

		return clamped;
	}

	toggleMute(): boolean {
		if (this.video.muted || this.level <= 0.005) {
			const restore = this.lastNonZeroLevel > 0.05 ? this.lastNonZeroLevel : 1;
			this.video.muted = false;
			this.setVolume(restore, audioGraphs.has(this.video));
			return false;
		}
		this.video.muted = true;
		const existing = audioGraphs.get(this.video);
		if (existing) {
			try {
				existing.gain.gain.setTargetAtTime(0, existing.ctx.currentTime, 0.015);
			} catch {
				existing.gain.gain.value = 0;
			}
		}
		return true;
	}

	resumeIfNeeded(): void {
		const existing = audioGraphs.get(this.video);
		if (existing && existing.ctx.state === "suspended") {
			existing.ctx.resume().catch(() => {});
		}
	}
}
