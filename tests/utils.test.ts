import { describe, it } from "node:test";
import assert from "node:assert/strict";
import {
	applyFirstFrameFragment,
	clamp,
	formatTime,
	isLocalVideoUrl,
	nextPlaybackRate,
	normalizeLinkTarget,
	parseInlineVideoBlock,
	parseTimeToSeconds,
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
