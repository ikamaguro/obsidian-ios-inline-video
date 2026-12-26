import { clamp } from "./utils";

interface AudioGraph {
	source: MediaElementAudioSourceNode;
	gain: GainNode;
	connected: boolean;
}

const audioGraphs = new WeakMap<HTMLVideoElement, AudioGraph>();

let sharedAudioContext: AudioContext | null = null;
let activeGraphCount = 0;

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

function getOrCreateSharedAudioContext(): AudioContext | null {
	if (sharedAudioContext && sharedAudioContext.state !== "closed") {
		return sharedAudioContext;
	}
	const Ctor = getAudioContextCtor();
	if (!Ctor) {
		return null;
	}
	try {
		ensurePlaybackAudioSession();
		// Use "playback" latencyHint on iOS to maximize buffer stability and reduce audio crackle/drift
		sharedAudioContext = new Ctor({ latencyHint: "playback" });
		return sharedAudioContext;
	} catch {
		try {
			sharedAudioContext = new Ctor();
			return sharedAudioContext;
		} catch {
			return null;
		}
	}
}

/**
 * Controls video volume cross-platform including iPhone (iOS WKWebView).
 *
 * IMPORTANT FOR iOS A/V SYNC:
 * On iOS WebKit, calling `createMediaElementSource(video)` detaches audio from AVPlayer's
 * native hardware A/V sync clock and can introduce latency/drift during 2x playback.
 * Therefore we keep playback on native AVPlayer audio at 100% and muted (0%), and ONLY
 * attach a shared playback-buffered GainNode when an intermediate volume (1%–98%) is requested.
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

	private ensureAudioGraph(): AudioGraph | null {
		if (this.webAudioFailed) {
			return null;
		}
		const ctx = getOrCreateSharedAudioContext();
		if (!ctx) {
			this.webAudioFailed = true;
			return null;
		}

		const existing = audioGraphs.get(this.video);
		if (existing) {
			if (!existing.connected) {
				try {
					existing.source.connect(existing.gain);
					existing.gain.connect(ctx.destination);
					existing.connected = true;
					activeGraphCount++;
				} catch {
					// Ignore
				}
			}
			if (ctx.state === "suspended") {
				ctx.resume().catch(() => {});
			}
			return existing;
		}

		try {
			const source = ctx.createMediaElementSource(this.video);
			const gain = ctx.createGain();
			gain.gain.value = this.level;
			source.connect(gain);
			gain.connect(ctx.destination);
			activeGraphCount++;
			if (ctx.state === "suspended") {
				ctx.resume().catch(() => {});
			}
			const graph: AudioGraph = { source, gain, connected: true };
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

		// Only attach Web Audio on iOS if an existing graph is already attached OR an intermediate
		// volume (1%–98%) is requested. Keeping 100% and 0% on native AVPlayer preserves tight A/V sync.
		const alreadyAttached = audioGraphs.has(this.video);
		const needsWebAudioGain = alreadyAttached || (useWebAudio && clamped > 0.005 && clamped < 0.99);
		if (needsWebAudioGain) {
			const graph = this.ensureAudioGraph();
			if (graph && sharedAudioContext) {
				try {
					graph.gain.gain.setTargetAtTime(clamped, sharedAudioContext.currentTime, 0.015);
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
		if (existing && sharedAudioContext) {
			try {
				existing.gain.gain.setTargetAtTime(0, sharedAudioContext.currentTime, 0.015);
			} catch {
				existing.gain.gain.value = 0;
			}
		}
		return true;
	}

	/**
	 * Temporarily mutes or restores audio (e.g. during fast-forward) without altering
	 * the user's saved volume level and without ever attaching a Web Audio graph.
	 */
	setTemporaryMute(muted: boolean): void {
		const existing = audioGraphs.get(this.video);
		if (muted) {
			this.video.muted = true;
			if (existing) {
				try {
					existing.gain.gain.value = 0;
				} catch {
					// Ignore
				}
			}
			return;
		}

		if (this.level > 0.005) {
			this.video.muted = false;
			if (existing) {
				try {
					existing.gain.gain.value = this.level;
				} catch {
					// Ignore
				}
			}
		}
	}

	resumeIfNeeded(): void {
		if (audioGraphs.has(this.video) && sharedAudioContext && sharedAudioContext.state === "suspended") {
			sharedAudioContext.resume().catch(() => {});
		}
	}

	destroy(): void {
		const existing = audioGraphs.get(this.video);
		if (existing && existing.connected) {
			try {
				existing.source.disconnect();
				existing.gain.disconnect();
			} catch {
				// Ignore
			}
			existing.connected = false;
			activeGraphCount = Math.max(0, activeGraphCount - 1);
			if (activeGraphCount === 0 && sharedAudioContext && sharedAudioContext.state === "running") {
				sharedAudioContext.suspend().catch(() => {});
			}
		}
	}
}
