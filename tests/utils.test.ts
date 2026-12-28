import { describe, it } from "node:test";
import assert from "node:assert/strict";
import {
	applyFirstFrameFragment,
	buildThumbnailCacheKey,
	clamp,
	formatTime,
	hasVideoExtensionInPath,
	isBlankCanvasFrame,
	isFastPlaybackRate,
	isLocalVideoUrl,
	isVideoExtension,
	mapSeekBarRatio,
	mapStageGestureCoords,
	nextPlaybackRate,
	normalizeLinkTarget,
	parseInlineVideoBlock,
	parseTimeToSeconds,
	parseVideoGalleryBlock,
	resolveThumbnailTime,
} from "../src/utils";

describe("isLocalVideoUrl", () => {
	it("recognizes iOS Capacitor, Desktop app://, file://, blob:, and relative vault paths as local", () => {
		assert.equal(isLocalVideoUrl("capacitor://localhost/_capacitor_file_/var/mobile/video.mp4"), true);
		assert.equal(isLocalVideoUrl("app://local/Users/test/vault/video.mov"), true);
		assert.equal(isLocalVideoUrl("file:///private/var/mobile/clip.mp4"), true);
		assert.equal(isLocalVideoUrl("http://localhost/_capacitor_file_/clip.mp4"), true);
		assert.equal(isLocalVideoUrl("blob:capacitor://localhost/1234-5678"), true);
		assert.equal(isLocalVideoUrl("attachments/demo.mp4"), true);
	});

	it("treats remote HTTP/HTTPS URLs as non-local", () => {
		assert.equal(isLocalVideoUrl("https://example.com/video.mp4"), false);
		assert.equal(isLocalVideoUrl("http://cdn.example.org/movie.mp4"), false);
		assert.equal(isLocalVideoUrl("//cdn.example.org/movie.mp4"), false);
		assert.equal(isLocalVideoUrl(""), false);
		assert.equal(isLocalVideoUrl(null), false);
	});
});

describe("applyFirstFrameFragment", () => {
	it("appends #t=0.001 to local video URLs without an existing fragment", () => {
		assert.equal(
			applyFirstFrameFragment("capacitor://localhost/_capacitor_file_/clip.mp4"),
			"capacitor://localhost/_capacitor_file_/clip.mp4#t=0.001"
		);
	});

	it("preserves existing media fragments and skips blob/remote URLs", () => {
		assert.equal(
			applyFirstFrameFragment("capacitor://localhost/_capacitor_file_/clip.mp4#t=12"),
			"capacitor://localhost/_capacitor_file_/clip.mp4#t=12"
		);
		assert.equal(
			applyFirstFrameFragment("blob:capacitor://localhost/abc"),
			"blob:capacitor://localhost/abc"
		);
		assert.equal(
			applyFirstFrameFragment("https://example.com/clip.mp4"),
			"https://example.com/clip.mp4"
		);
	});
});

describe("formatTime and parseTimeToSeconds", () => {
	it("formats durations cleanly", () => {
		assert.equal(formatTime(0), "0:00");
		assert.equal(formatTime(9), "0:09");
		assert.equal(formatTime(75), "1:15");
		assert.equal(formatTime(3665), "1:01:05");
		assert.equal(formatTime(Number.NaN), "0:00");
		assert.equal(formatTime(-5), "0:00");
	});

	it("parses numeric, colon, and unit timestamps", () => {
		assert.equal(parseTimeToSeconds(42), 42);
		assert.equal(parseTimeToSeconds("15.5"), 15.5);
		assert.equal(parseTimeToSeconds("1:30"), 90);
		assert.equal(parseTimeToSeconds("1:02:03"), 3723);
		assert.equal(parseTimeToSeconds("2m15s"), 135);
		assert.equal(parseTimeToSeconds("1h30s"), 3630);
		assert.equal(parseTimeToSeconds("invalid"), undefined);
	});
});

describe("playback helpers", () => {
	it("cycles playback rates properly", () => {
		assert.equal(nextPlaybackRate(1), 1.25);
		assert.equal(nextPlaybackRate(2), 0.5);
		assert.equal(nextPlaybackRate(1.33), 1);
	});

	it("clamps numbers safely", () => {
		assert.equal(clamp(15, 0, 10), 10);
		assert.equal(clamp(-3, 0, 10), 0);
		assert.equal(clamp(Number.NaN, 0, 10), 0);
	});

	it("identifies fast playback rates strictly above 1.0x", () => {
		assert.equal(isFastPlaybackRate(0.5), false);
		assert.equal(isFastPlaybackRate(1), false);
		assert.equal(isFastPlaybackRate(1.0), false);
		assert.equal(isFastPlaybackRate(1.25), true);
		assert.equal(isFastPlaybackRate(2), true);
		assert.equal(isFastPlaybackRate(3), true);
		assert.equal(isFastPlaybackRate(Number.NaN), false);
	});
});

describe("rotation coordinate mapping", () => {
	const rect = { left: 0, top: 0, width: 400, height: 800 };

	it("maps stage gestures in upright orientation", () => {
		const res = mapStageGestureCoords(100, 300, 100, 360, rect, false);
		assert.equal(res.relX, 0.25);
		assert.equal(res.vdx, 0);
		assert.equal(res.vdy, -60);
		assert.equal(res.visualHeight, 800);
	});

	it("maps stage gestures accurately when rotated 90deg clockwise", () => {
		// In 90deg clockwise rotation:
		// visual left -> top of phone (y=0), visual right -> bottom of phone (y=800)
		// visual down -> moving toward physical left of phone (x decreases)
		const rightHalfSwipeDown = mapStageGestureCoords(200, 600, 290, 600, rect, true);
		assert.equal(rightHalfSwipeDown.relX, 0.75);
		assert.equal(rightHalfSwipeDown.vdx, 0);
		assert.equal(rightHalfSwipeDown.vdy, 90);
		assert.equal(rightHalfSwipeDown.visualHeight, 400);

		const leftHalfSlideUp = mapStageGestureCoords(260, 200, 200, 200, rect, true);
		assert.equal(leftHalfSlideUp.relX, 0.25);
		assert.equal(leftHalfSlideUp.vdy, -60);
	});

	it("maps seek bar ratios in both upright and 90deg rotated landscape modes", () => {
		assert.equal(mapSeekBarRatio(200, 50, { left: 0, top: 0, width: 400, height: 30 }, false), 0.5);
		assert.equal(mapSeekBarRatio(15, 600, { left: 0, top: 0, width: 30, height: 800 }, true), 0.75);
	});
});

describe("parseInlineVideoBlock", () => {
	it("parses key-value block options including wikilinks", () => {
		const parsed = parseInlineVideoBlock(`
# comment line
file: ![[media/clip.mp4|Demo]]
start: 1:15
end: 2:00
loop: true
muted: false
speed: 1.5x
maxHeight: 55vh
caption: iPhone ローカル動画テスト
		`);

		assert.deepEqual(parsed, {
			file: "media/clip.mp4",
			start: 75,
			end: 120,
			loop: true,
			muted: false,
			speed: 1.5,
			maxHeightVh: 55,
			caption: "iPhone ローカル動画テスト",
		});
	});

	it("supports a bare single-line wikilink or filename", () => {
		assert.equal(parseInlineVideoBlock("[[demo.mov]]").file, "demo.mov");
		assert.equal(normalizeLinkTarget(' "folder/test.mp4" '), "folder/test.mp4");
	});
});

describe("parseVideoGalleryBlock", () => {
	it("parses folder, columns, sort, recursive, extension, and thumb options", () => {
		const parsed = parseVideoGalleryBlock(`
folder: ダウンロード/
columns: 3
sort: newest
recursive: false
extension: false
thumb: 35%
		`);
		assert.deepEqual(parsed, {
			folder: "ダウンロード",
			files: [],
			columns: 3,
			recursive: false,
			sort: "newest",
			showExtension: false,
			thumbPosition: "35%",
		});
	});

	it("parses explicit file lists and bare folder names", () => {
		const fileList = parseVideoGalleryBlock(`
[[IMG_6966.MOV]]
- IMG_6967.MOV
- media/IMG_6968.mp4
		`);
		assert.equal(fileList.folder, undefined);
		assert.deepEqual(fileList.files, ["IMG_6966.MOV", "IMG_6967.MOV", "media/IMG_6968.mp4"]);

		const bareFolder = parseVideoGalleryBlock("Videos/Travel");
		assert.equal(bareFolder.folder, "Videos/Travel");
		assert.equal(isVideoExtension("MOV"), true);
		assert.equal(isVideoExtension("png"), false);
		assert.equal(hasVideoExtensionInPath("clips/IMG_6973.MOV"), true);
	});
});

describe("resolveThumbnailTime", () => {
	it("computes percentage and fixed-time thumbnail seek targets safely", () => {
		assert.equal(resolveThumbnailTime(60, "25%"), 15);
		assert.equal(resolveThumbnailTime(10, "50%"), 5);
		assert.equal(resolveThumbnailTime(0.4, "25%"), 0.2);
		assert.equal(resolveThumbnailTime(60, "5s"), 5);
		assert.equal(resolveThumbnailTime(60, "15s"), 15);
		assert.equal(resolveThumbnailTime(8, "15s"), 7.8);
		assert.equal(resolveThumbnailTime(4, "10s"), 3.8);
		assert.equal(resolveThumbnailTime(120, "0:30"), 30);
	});

	it("builds deterministic persistent cache keys sensitive to vault, mtime, size, and position", () => {
		const k1 = buildThumbnailCacheKey("MainVault", "videos/IMG_001.MOV", 1700000000, 123456, "15s");
		const k2 = buildThumbnailCacheKey("MainVault", "videos/IMG_001.MOV", 1700000000, 123456, " 15S ");
		const k3 = buildThumbnailCacheKey("MainVault", "videos/IMG_001.MOV", 1700000001, 123456, "15s");
		const k4 = buildThumbnailCacheKey("OtherVault", "videos/IMG_001.MOV", 1700000000, 123456, "15s");
		assert.equal(k1, k2);
		assert.notEqual(k1, k3);
		assert.notEqual(k1, k4);
	});

	it("detects transparent and pure-black unrendered canvas frames", () => {
		const transparent = new Uint8ClampedArray(16 * 4);
		assert.equal(isBlankCanvasFrame(transparent), true);

		const pureBlack = new Uint8ClampedArray(16 * 4);
		for (let i = 3; i < pureBlack.length; i += 4) {
			pureBlack[i] = 255;
		}
		assert.equal(isBlankCanvasFrame(pureBlack), true);

		const dimRealFrame = new Uint8ClampedArray(16 * 4);
		for (let i = 0; i < dimRealFrame.length; i += 4) {
			dimRealFrame[i] = 18;
			dimRealFrame[i + 1] = 14;
			dimRealFrame[i + 2] = 12;
			dimRealFrame[i + 3] = 255;
		}
		assert.equal(isBlankCanvasFrame(dimRealFrame), false);
	});
});


