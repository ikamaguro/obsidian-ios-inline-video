import { InlineVideoBlockConfig, PLAYBACK_RATES, VideoGalleryConfig, VideoGallerySort } from "./types";

const VIDEO_EXTENSIONS = new Set(["mp4", "mov", "m4v", "webm", "ogv", "3gp", "3g2"]);

export function isVideoExtension(ext: string | null | undefined): boolean {
	if (!ext) {
		return false;
	}
	return VIDEO_EXTENSIONS.has(ext.replace(/^\./, "").trim().toLowerCase());
}

export function hasVideoExtensionInPath(filePath: string): boolean {
	const clean = filePath.split("#")[0].split("?")[0].trim();
	const dotIdx = clean.lastIndexOf(".");
	if (dotIdx === -1 || dotIdx === clean.length - 1) {
		return false;
	}
	return isVideoExtension(clean.slice(dotIdx + 1));
}

const LOCAL_URL_PREFIXES = [
	"capacitor://",
	"app://",
	"file://",
	"blob:",
	"data:",
	"http://localhost",
	"https://localhost",
	"http://127.0.0.1",
	"https://127.0.0.1",
];

/**
 * Determines whether a video source URL points to a local file/vault resource
 * (including Obsidian Mobile Capacitor bridge URLs and Obsidian Desktop app:// URLs).
 */
export function isLocalVideoUrl(src: string | null | undefined): boolean {
	if (!src) {
		return false;
	}
	const trimmed = src.trim();
	if (!trimmed) {
		return false;
	}
	const lower = trimmed.toLowerCase();
	for (const prefix of LOCAL_URL_PREFIXES) {
		if (lower.startsWith(prefix)) {
			return true;
		}
	}
	// Remote HTTP/HTTPS URLs are non-local
	if (lower.startsWith("http://") || lower.startsWith("https://") || lower.startsWith("//")) {
		return false;
	}
	// Relative paths or vault-relative paths are local
	return true;
}

/**
 * Checks whether an HTMLVideoElement represents a local video inside Obsidian.
 */
export function isLocalVideoElement(video: HTMLVideoElement): boolean {
	const directSrc = video.currentSrc || video.getAttribute("src") || "";
	if (directSrc) {
		return isLocalVideoUrl(directSrc);
	}

	const sources = video.querySelectorAll("source[src]");
	if (sources.length > 0) {
		for (const source of Array.from(sources)) {
			const src = source.getAttribute("src");
			if (isLocalVideoUrl(src)) {
				return true;
			}
		}
		return false;
	}

	// Obsidian sometimes inserts <video> inside an internal embed before hydrating `src`.
	return Boolean(
		video.closest(".internal-embed.media-embed, .video-embed, .video-container, [data-ivp-local='true']")
	);
}

/**
 * Appends `#t=0.001` to local video URLs without an existing fragment so iOS WKWebView
 * renders the first video frame instead of a blank black rectangle before playback.
 */
export function applyFirstFrameFragment(src: string): string {
	const trimmed = src.trim();
	if (!trimmed || !isLocalVideoUrl(trimmed)) {
		return src;
	}
	// Never touch blob: or data: URLs or URLs that already specify a fragment (e.g. #t=10).
	const lower = trimmed.toLowerCase();
	if (lower.startsWith("blob:") || lower.startsWith("data:") || trimmed.includes("#")) {
		return src;
	}
	return `${trimmed}#t=0.001`;
}

/**
 * Clamps a numeric value between min and max.
 */
export function clamp(value: number, min: number, max: number): number {
	if (!Number.isFinite(value)) {
		return min;
	}
	return Math.min(Math.max(value, min), max);
}

/**
 * Formats seconds into M:SS or H:MM:SS.
 */
export function formatTime(seconds: number): string {
	if (!Number.isFinite(seconds) || seconds < 0) {
		return "0:00";
	}
	const total = Math.floor(seconds);
	const hours = Math.floor(total / 3600);
	const minutes = Math.floor((total % 3600) / 60);
	const secs = total % 60;
	const paddedSecs = secs < 10 ? `0${secs}` : `${secs}`;
	if (hours > 0) {
		const paddedMins = minutes < 10 ? `0${minutes}` : `${minutes}`;
		return `${hours}:${paddedMins}:${paddedSecs}`;
	}
	return `${minutes}:${paddedSecs}`;
}

/**
 * Parses timestamp strings like "90", "1:30", "01:02:30", or "1m30s" into seconds.
 */
export function parseTimeToSeconds(raw: string | number | undefined): number | undefined {
	if (raw === undefined || raw === null) {
		return undefined;
	}
	if (typeof raw === "number") {
		return Number.isFinite(raw) && raw >= 0 ? raw : undefined;
	}
	const trimmed = raw.trim();
	if (!trimmed) {
		return undefined;
	}

	// Pure numeric seconds (e.g. "15" or "12.5")
	if (/^\d+(?:\.\d+)?$/.test(trimmed)) {
		return Number(trimmed);
	}

	// Colon notation: MM:SS or HH:MM:SS
	if (/^\d+:\d{1,2}(?::\d{1,2})?(?:\.\d+)?$/.test(trimmed)) {
		const parts = trimmed.split(":").map(Number);
		if (parts.some((n) => !Number.isFinite(n))) {
			return undefined;
		}
		if (parts.length === 2) {
			return parts[0] * 60 + parts[1];
		}
		if (parts.length === 3) {
			return parts[0] * 3600 + parts[1] * 60 + parts[2];
		}
	}

	// Human notation: e.g. "1h2m30s", "2m15s", "45s"
	const unitMatch = /^(?:(\d+)h)?(?:(\d+)m)?(?:(\d+(?:\.\d+)?)s)?$/i.exec(trimmed);
	if (unitMatch && (unitMatch[1] || unitMatch[2] || unitMatch[3])) {
		const h = unitMatch[1] ? Number(unitMatch[1]) : 0;
		const m = unitMatch[2] ? Number(unitMatch[2]) : 0;
		const s = unitMatch[3] ? Number(unitMatch[3]) : 0;
		return h * 3600 + m * 60 + s;
	}

	return undefined;
}

/**
 * Returns the next playback rate in the cycle.
 */
export function nextPlaybackRate(current: number): number {
	const index = PLAYBACK_RATES.findIndex((rate) => Math.abs(rate - current) < 0.01);
	if (index === -1) {
		return 1;
	}
	return PLAYBACK_RATES[(index + 1) % PLAYBACK_RATES.length];
}

/**
 * Returns true when playback rate is strictly faster than normal 1.0x speed.
 */
export function isFastPlaybackRate(rate: number): boolean {
	return Number.isFinite(rate) && rate > 1.01;
}

/**
 * Strips Obsidian wiki-link brackets like `[[path/to/video.mp4|alias]]` to `path/to/video.mp4`.
 */
export function normalizeLinkTarget(raw: string): string {
	let value = raw.trim();
	if (value.startsWith("!")) {
		value = value.slice(1).trim();
	}
	if (value.startsWith("[[") && value.endsWith("]]")) {
		value = value.slice(2, -2).trim();
	}
	const pipeIndex = value.indexOf("|");
	if (pipeIndex !== -1) {
		value = value.slice(0, pipeIndex).trim();
	}
	// Strip surrounding quotes if present
	if (
		(value.startsWith('"') && value.endsWith('"')) ||
		(value.startsWith("'") && value.endsWith("'"))
	) {
		value = value.slice(1, -1).trim();
	}
	return value;
}

function parseBoolean(raw: string): boolean | undefined {
	const lower = raw.trim().toLowerCase();
	if (lower === "true" || lower === "yes" || lower === "on" || lower === "1") {
		return true;
	}
	if (lower === "false" || lower === "no" || lower === "off" || lower === "0") {
		return false;
	}
	return undefined;
}

/**
 * Parses an ```inline-video``` Markdown code block body into structured options.
 */
export function parseInlineVideoBlock(source: string): InlineVideoBlockConfig {
	const config: InlineVideoBlockConfig = { file: "" };
	const lines = source
		.split(/\r?\n/)
		.map((line) => line.trim())
		.filter((line) => line.length > 0 && !line.startsWith("#"));

	for (const line of lines) {
		const colonIdx = line.indexOf(":");
		// Support bare single-line filename or [[wikilink]] without `file:` prefix
		if (colonIdx === -1) {
			if (!config.file) {
				config.file = normalizeLinkTarget(line);
			}
			continue;
		}

		const key = line.slice(0, colonIdx).trim().toLowerCase();
		const value = line.slice(colonIdx + 1).trim();

		switch (key) {
			case "file":
			case "src":
			case "path":
			case "video":
				config.file = normalizeLinkTarget(value);
				break;
			case "start":
			case "from":
				config.start = parseTimeToSeconds(value);
				break;
			case "end":
			case "to":
				config.end = parseTimeToSeconds(value);
				break;
			case "loop": {
				const parsed = parseBoolean(value);
				if (parsed !== undefined) {
					config.loop = parsed;
				}
				break;
			}
			case "muted":
			case "mute": {
				const parsed = parseBoolean(value);
				if (parsed !== undefined) {
					config.muted = parsed;
				}
				break;
			}
			case "speed":
			case "rate": {
				const num = Number(value.replace(/x$/i, ""));
				if (Number.isFinite(num) && num >= 0.25 && num <= 4) {
					config.speed = num;
				}
				break;
			}
			case "caption":
			case "title":
				config.caption = value;
				break;
			case "maxheight":
			case "max-height":
			case "height": {
				const num = Number(value.replace(/vh$/i, ""));
				if (Number.isFinite(num) && num >= 0 && num <= 100) {
					config.maxHeightVh = num;
				}
				break;
			}
			default:
				break;
		}
	}

	return config;
}

export interface RectLike {
	left: number;
	top: number;
	width: number;
	height: number;
}

export interface VisualPointDelta {
	relX: number;
	vdx: number;
	vdy: number;
	visualHeight: number;
}

/**
 * Maps screen client coordinates into visual coordinates of the player stage,
 * accounting for 90-degree clockwise CSS rotation in forced-landscape mode.
 */
export function mapStageGestureCoords(
	clientX: number,
	clientY: number,
	startX: number,
	startY: number,
	rect: RectLike,
	rotated90Deg: boolean
): VisualPointDelta {
	if (!rotated90Deg) {
		return {
			relX: rect.width > 0 ? clamp((clientX - rect.left) / rect.width, 0, 1) : 0.5,
			vdx: clientX - startX,
			vdy: clientY - startY,
			visualHeight: rect.height,
		};
	}

	// After 90deg clockwise rotation:
	// - Visual X (left -> right) maps to screen +Y (top -> bottom)
	// - Visual Y (top -> bottom) maps to screen -X (right -> left)
	return {
		relX: rect.height > 0 ? clamp((clientY - rect.top) / rect.height, 0, 1) : 0.5,
		vdx: clientY - startY,
		vdy: -(clientX - startX),
		visualHeight: rect.width,
	};
}

/**
 * Maps a pointer position along the seek bar to a 0..1 progress ratio,
 * supporting both normal orientation and 90-degree clockwise rotated landscape mode.
 */
export function mapSeekBarRatio(
	clientX: number,
	clientY: number,
	rect: RectLike,
	rotated90Deg: boolean
): number {
	if (!rotated90Deg) {
		return rect.width > 0 ? clamp((clientX - rect.left) / rect.width, 0, 1) : 0;
	}
	return rect.height > 0 ? clamp((clientY - rect.top) / rect.height, 0, 1) : 0;
}

/**
 * Parses a ```video-gallery``` code block into a structured gallery configuration.
 * Supports specifying a Vault folder (`folder: ...`), explicit video files (`[[clip.mov]]`
 * or `- clip.mp4`), or both.
 */
export function parseVideoGalleryBlock(source: string): VideoGalleryConfig {
	const config: VideoGalleryConfig = {
		files: [],
		columns: 3,
		recursive: true,
		sort: "name",
		showExtension: true,
	};

	const lines = source
		.split(/\r?\n/)
		.map((line) => line.trim())
		.filter((line) => line.length > 0 && !line.startsWith("#"));

	let readingFilesList = false;

	for (const line of lines) {
		// Bullet item (`- [[video.mov]]` or `- video.mp4`)
		if (/^[-*]\s+/.test(line)) {
			const target = normalizeLinkTarget(line.replace(/^[-*]\s+/, ""));
			if (target) {
				config.files.push(target);
			}
			continue;
		}

		const colonIdx = line.indexOf(":");
		if (colonIdx === -1) {
			const normalized = normalizeLinkTarget(line);
			if (!normalized) {
				continue;
			}
			// If it looks like a wikilink or video file, add to files list; otherwise treat as folder path
			if (readingFilesList || line.includes("[[") || hasVideoExtensionInPath(normalized)) {
				config.files.push(normalized);
			} else if (!config.folder) {
				config.folder = normalized.replace(/^\/+|\/+$/g, "");
			}
			continue;
		}

		readingFilesList = false;
		const key = line.slice(0, colonIdx).trim().toLowerCase();
		const value = line.slice(colonIdx + 1).trim();

		switch (key) {
			case "folder":
			case "dir":
			case "path": {
				const cleaned = normalizeLinkTarget(value);
				if (cleaned === "/" || cleaned === "." || cleaned.toLowerCase() === "all") {
					config.folder = cleaned;
				} else {
					config.folder = cleaned.replace(/^\/+|\/+$/g, "");
				}
				break;
			}
			case "files":
			case "file":
			case "videos": {
				if (!value) {
					readingFilesList = true;
				} else {
					const items = value
						.split(",")
						.map((s) => normalizeLinkTarget(s))
						.filter(Boolean);
					config.files.push(...items);
				}
				break;
			}
			case "columns":
			case "cols": {
				const num = Number(value);
				if (Number.isFinite(num)) {
					config.columns = Math.round(clamp(num, 1, 5));
				}
				break;
			}
			case "recursive":
			case "subfolders": {
				const parsed = parseBoolean(value);
				if (parsed !== undefined) {
					config.recursive = parsed;
				}
				break;
			}
			case "sort": {
				const lower = value.toLowerCase();
				if (lower === "name" || lower === "name-desc" || lower === "newest" || lower === "oldest") {
					config.sort = lower as VideoGallerySort;
				}
				break;
			}
			case "extension":
			case "ext":
			case "showextension": {
				const parsed = parseBoolean(value);
				if (parsed !== undefined) {
					config.showExtension = parsed;
				}
				break;
			}
			case "thumb":
			case "thumbnail":
			case "time": {
				if (value) {
					config.thumbPosition = value.trim();
				}
				break;
			}
			default:
				break;
		}
	}

	return config;
}

/**
 * Computes the target seek time (in seconds) for thumbnail frame extraction
 * given a video's duration and a position spec like "25%", "5s", "10", or "0:15".
 */
export function resolveThumbnailTime(duration: number, positionSpec = "25%"): number {
	const spec = (positionSpec || "25%").trim();
	const hasDuration = Number.isFinite(duration) && duration > 0;

	const pctMatch = /^(\d+(?:\.\d+)?)%$/.exec(spec);
	if (pctMatch) {
		const pct = clamp(Number(pctMatch[1]), 1, 95);
		if (!hasDuration) {
			return 2;
		}
		if (duration <= 0.6) {
			return duration * 0.5;
		}
		return clamp(duration * (pct / 100), 0.3, Math.max(0.3, duration - 0.2));
	}

	const parsedSec = parseTimeToSeconds(spec);
	if (parsedSec !== undefined) {
		if (!hasDuration) {
			return parsedSec;
		}
		if (duration <= 0.5) {
			return duration * 0.5;
		}
		return clamp(parsedSec, 0, Math.max(0, duration - 0.2));
	}

	// Safe fallback: 25% of duration
	if (!hasDuration) {
		return 2;
	}
	return clamp(duration * 0.25, 0.3, Math.max(0.3, duration - 0.2));
}

/**
 * Builds a deterministic persistent cache key for a video thumbnail so vault switches,
 * file edits, or thumbnail extraction time changes automatically invalidate stale entries.
 */
export function buildThumbnailCacheKey(
	vaultName: string,
	filePath: string,
	mtime: number,
	size: number,
	thumbPosition: string
): string {
	return `${vaultName}::${filePath}::${mtime}::${size}::${(thumbPosition || "15s").trim().toLowerCase()}`;
}

/**
 * Returns true if a captured canvas RGBA buffer is completely transparent (unrendered
 * WebKit video texture) or pure digital black (max RGB channel <= 6 across sampled pixels).
 */
export function isBlankCanvasFrame(rgba: Uint8ClampedArray): boolean {
	const totalPixels = Math.floor(rgba.length / 4);
	if (totalPixels === 0) {
		return true;
	}
	const step = Math.max(1, Math.floor(totalPixels / 256));
	let hasOpaquePixel = false;
	let maxChannel = 0;
	for (let p = 0; p < totalPixels; p += step) {
		const i = p * 4;
		if (rgba[i + 3] === 0) {
			continue;
		}
		hasOpaquePixel = true;
		const peak = Math.max(rgba[i], rgba[i + 1], rgba[i + 2]);
		if (peak > maxChannel) {
			maxChannel = peak;
			if (maxChannel > 6) {
				return false;
			}
		}
	}
	return !hasOpaquePixel || maxChannel <= 6;
}



