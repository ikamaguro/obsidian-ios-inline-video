const SVG_NS = "http://www.w3.org/2000/svg";

export type IconName =
	| "play"
	| "pause"
	| "skipBack"
	| "skipForward"
	| "volumeOn"
	| "volumeOff"
	| "rotateLandscape"
	| "rotatePortrait"
	| "expand"
	| "collapse";

interface PathDef {
	tag: "path" | "polygon" | "rect" | "line" | "polyline" | "circle";
	attrs: Record<string, string>;
}

const ICONS: Record<IconName, PathDef[]> = {
	play: [
		{
			tag: "polygon",
			attrs: { points: "6,4 20,12 6,20", fill: "currentColor", stroke: "none" },
		},
	],
	pause: [
		{
			tag: "rect",
			attrs: { x: "6", y: "4", width: "4", height: "16", rx: "1", fill: "currentColor", stroke: "none" },
		},
		{
			tag: "rect",
			attrs: { x: "14", y: "4", width: "4", height: "16", rx: "1", fill: "currentColor", stroke: "none" },
		},
	],
	skipBack: [
		{
			tag: "path",
			attrs: { d: "M3 12a9 9 0 1 0 3-6.7L3 8" },
		},
		{
			tag: "polyline",
			attrs: { points: "3 3 3 8 8 8" },
		},
	],
	skipForward: [
		{
			tag: "path",
			attrs: { d: "M21 12a9 9 0 1 1-3-6.7L21 8" },
		},
		{
			tag: "polyline",
			attrs: { points: "21 3 21 8 16 8" },
		},
	],
	volumeOn: [
		{
			tag: "polygon",
			attrs: { points: "11 5 6 9 2 9 2 15 6 15 11 19 11 5", fill: "currentColor" },
		},
		{
			tag: "path",
			attrs: { d: "M15.54 8.46a5 5 0 0 1 0 7.07" },
		},
		{
			tag: "path",
			attrs: { d: "M19.07 4.93a10 10 0 0 1 0 14.14" },
		},
	],
	volumeOff: [
		{
			tag: "polygon",
			attrs: { points: "11 5 6 9 2 9 2 15 6 15 11 19 11 5", fill: "currentColor" },
		},
		{
			tag: "line",
			attrs: { x1: "23", y1: "9", x2: "17", y2: "15" },
		},
		{
			tag: "line",
			attrs: { x1: "17", y1: "9", x2: "23", y2: "15" },
		},
	],
	rotateLandscape: [
		{
			tag: "rect",
			attrs: { x: "2", y: "6", width: "20", height: "12", rx: "2" },
		},
	],
	rotatePortrait: [
		{
			tag: "rect",
			attrs: { x: "6", y: "2", width: "12", height: "20", rx: "2" },
		},
	],
	expand: [
		{
			tag: "polyline",
			attrs: { points: "15 3 21 3 21 9" },
		},
		{
			tag: "polyline",
			attrs: { points: "9 21 3 21 3 15" },
		},
		{
			tag: "line",
			attrs: { x1: "21", y1: "3", x2: "14", y2: "10" },
		},
		{
			tag: "line",
			attrs: { x1: "3", y1: "21", x2: "10", y2: "14" },
		},
	],
	collapse: [
		{
			tag: "polyline",
			attrs: { points: "4 14 10 14 10 20" },
		},
		{
			tag: "polyline",
			attrs: { points: "20 10 14 10 14 4" },
		},
		{
			tag: "line",
			attrs: { x1: "14", y1: "10", x2: "21", y2: "3" },
		},
		{
			tag: "line",
			attrs: { x1: "3", y1: "21", x2: "10", y2: "14" },
		},
	],
};

/**
 * Safely creates an SVG icon element using DOM APIs (no innerHTML).
 */
export function createIcon(name: IconName, size = 20): SVGSVGElement {
	const svg = document.createElementNS(SVG_NS, "svg");
	svg.setAttribute("viewBox", "0 0 24 24");
	svg.setAttribute("width", String(size));
	svg.setAttribute("height", String(size));
	svg.setAttribute("fill", "none");
	svg.setAttribute("stroke", "currentColor");
	svg.setAttribute("stroke-width", "2");
	svg.setAttribute("stroke-linecap", "round");
	svg.setAttribute("stroke-linejoin", "round");
	svg.setAttribute("aria-hidden", "true");

	for (const def of ICONS[name]) {
		const el = document.createElementNS(SVG_NS, def.tag);
		for (const [k, v] of Object.entries(def.attrs)) {
			el.setAttribute(k, v);
		}
		svg.appendChild(el);
	}
	return svg;
}

export function setButtonIcon(button: HTMLElement, name: IconName, size = 20): void {
	const key = `${name}:${size}`;
	if (button.dataset.ivpIconKey === key && button.firstChild) {
		return;
	}
	button.dataset.ivpIconKey = key;
	while (button.firstChild) {
		button.removeChild(button.firstChild);
	}
	button.appendChild(createIcon(name, size));
}
