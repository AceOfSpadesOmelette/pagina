import electron from "electron";
import { clearPageCanvas, clearPrintWindowBackground } from "../src/electron-pdf";

describe("page canvas", () => {
	let host: HTMLDivElement;

	beforeEach(() => {
		host = document.createElement("div");
		document.body.appendChild(host);
	});

	afterEach(() => {
		host.remove();
		document.documentElement.removeAttribute("style");
		document.body.removeAttribute("style");
		delete (electron as { remote?: unknown }).remote;
	});

	it("clears the page canvas inline with !important", () => {
		document.documentElement.style.setProperty("background-color", "#1c1c1c", "important");
		document.body.style.setProperty("background-color", "#1c1c1c");
		host.style.setProperty("background-color", "#ffffff");

		clearPageCanvas(host);

		for (const el of [document.documentElement, document.body, host]) {
			expect(el.style.getPropertyValue("background-color")).toBe("transparent");
			expect(el.style.getPropertyPriority("background-color")).toBe("important");
			expect(el.style.getPropertyValue("background-image")).toBe("none");
			expect(el.style.getPropertyPriority("background-image")).toBe("important");
		}
		// A light colour scheme also stops the UA from inking the canvas.
		for (const el of [document.documentElement, document.body]) {
			expect(el.style.getPropertyValue("color-scheme")).toBe("light");
			expect(el.style.getPropertyPriority("color-scheme")).toBe("important");
		}
	});

	it("restores the canvas exactly afterwards", () => {
		document.documentElement.style.setProperty("background-color", "#1c1c1c", "important");
		document.body.style.setProperty("background-color", "#2b2b2b");
		host.style.setProperty("background-color", "#ffffff");

		const before = {
			root: document.documentElement.style.getPropertyValue("background-color"),
			rootPriority: document.documentElement.style.getPropertyPriority("background-color"),
			body: document.body.style.getPropertyValue("background-color"),
			host: host.style.getPropertyValue("background-color"),
		};
		expect(before.root).not.toBe("");

		const restore = clearPageCanvas(host);
		restore();

		expect(document.documentElement.style.getPropertyValue("background-color")).toBe(before.root);
		expect(document.documentElement.style.getPropertyPriority("background-color")).toBe(
			before.rootPriority,
		);
		expect(document.body.style.getPropertyValue("background-color")).toBe(before.body);
		expect(document.body.style.getPropertyPriority("background-color")).toBe("");
		expect(host.style.getPropertyValue("background-color")).toBe(before.host);
	});

	it("removes what it added when nothing was set inline", () => {
		const restore = clearPageCanvas(host);
		restore();

		expect(document.documentElement.style.getPropertyValue("background-color")).toBe("");
		expect(document.documentElement.style.getPropertyValue("color-scheme")).toBe("");
		expect(document.body.style.getPropertyValue("background-color")).toBe("");
		expect(host.style.getPropertyValue("background-image")).toBe("");
	});

	it("also clears the note container that paints the page plate", () => {
		const view = document.createElement("div");
		view.className = "markdown-preview-view markdown-rendered";
		host.appendChild(view);
		// What an enabled CSS snippet does: force the page plate white.
		view.style.setProperty("background-color", "#ffffff", "important");
		const inner = document.createElement("div");
		inner.className = "callout";
		inner.style.setProperty("background-color", "#edf2f7");
		view.appendChild(inner);

		clearPageCanvas(host);

		expect(view.style.getPropertyValue("background-color")).toBe("transparent");
		expect(view.style.getPropertyPriority("background-color")).toBe("important");
		// Content backgrounds inside the note are kept.
		expect(inner.style.getPropertyValue("background-color")).toBe("rgb(237, 242, 247)");
	});
});

describe("print window background", () => {
	function stubWindow(options: { color?: string; canRead?: boolean; throwOnRestore?: boolean }) {
		let color = options.color ?? "#1C1C1C";
		const calls: string[] = [];
		const win = {
			...(options.canRead === false
				? {}
				: {
						getBackgroundColor: () => color,
					}),
			setBackgroundColor: (next: string) => {
				calls.push(next);
				if (options.throwOnRestore && next !== "#00000000") throw new Error("window gone");
				color = next;
			},
		};
		(electron as { remote?: unknown }).remote = { getCurrentWindow: () => win };
		return { win, calls, current: () => color };
	}

	it("clears the window colour that Electron paints as the page base", () => {
		const stub = stubWindow({ color: "#1C1C1C" });

		const restore = clearPrintWindowBackground();
		expect(stub.current()).toBe("#00000000");

		restore();
		expect(stub.current()).toBe("#1C1C1C");
	});

	it("leaves the window alone when the colour cannot be read back", () => {
		const stub = stubWindow({ canRead: false });

		const restore = clearPrintWindowBackground();
		expect(stub.calls).toEqual([]);

		restore();
	});

	it("does not throw when restoring the window fails", () => {
		stubWindow({ throwOnRestore: true });

		const restore = clearPrintWindowBackground();
		expect(() => restore()).not.toThrow();
	});

	it("is a no-op without an Electron remote", () => {
		expect(() => clearPrintWindowBackground()()).not.toThrow();
	});
});
