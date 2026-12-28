export type ControlMode = "custom" | "native";

export interface InlineVideoSettings {
	controlMode: ControlMode;
	skipSeconds: number;
	defaultPlaybackRate: number;
	longPressPlaybackRate: number;
	muteOnFastPlayback: boolean;
	preservePitch: boolean;
	galleryThumbPosition: string;
	defaultLoop: boolean;
	defaultMuted: boolean;
	maxHeightVh: number;
	autoPauseOthers: boolean;
	enableDoubleTapSeek: boolean;
	firstFramePreviewFix: boolean;
	localVideosOnly: boolean;
	preventLivePreviewKeyboard: boolean;
	thumbPositionMigratedV14?: boolean;
}

export const PLAYBACK_RATES: readonly number[] = [0.5, 0.75, 1, 1.25, 1.5, 2];
export const LONG_PRESS_RATES: readonly number[] = [1.25, 1.5, 1.75, 2, 2.5, 3];

export const DEFAULT_SETTINGS: InlineVideoSettings = {
	controlMode: "custom",
	skipSeconds: 10,
	defaultPlaybackRate: 1,
	longPressPlaybackRate: 2,
	muteOnFastPlayback: false,
	preservePitch: true,
	galleryThumbPosition: "15s",
	defaultLoop: false,
	defaultMuted: false,
	maxHeightVh: 65,
	autoPauseOthers: true,
	enableDoubleTapSeek: true,
	firstFramePreviewFix: true,
	localVideosOnly: true,
	preventLivePreviewKeyboard: true,
	thumbPositionMigratedV14: true,
};

export interface InlineVideoBlockConfig {
	file: string;
	start?: number;
	end?: number;
	loop?: boolean;
	muted?: boolean;
	speed?: number;
	caption?: string;
	maxHeightVh?: number;
}

export type VideoGallerySort = "name" | "name-desc" | "newest" | "oldest";

export interface VideoGalleryConfig {
	folder?: string;
	files: string[];
	columns: number;
	recursive: boolean;
	sort: VideoGallerySort;
	showExtension: boolean;
	thumbPosition?: string;
}

