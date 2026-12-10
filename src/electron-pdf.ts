import { promises as fs } from "fs";
import os from "os";
import path from "path";
import electron from "electron";
import { borderExtentMm, borderSvg } from "./header-borders";
import { emMm, lineMm, mmToCssPx } from "./header-footer-layout";
import { slotFontPt, type PaginaSettings, type TimestampFormat } from "./types";
import { effectiveLandscape, layoutWarning, resolvePageSizeMm, resolvePrintMarginsMm } from "./page-presets";
import { slotSpansForTexts } from "./slot-wrap";
import { restampOrderedLists } from "./ordered-lists";
import { formatTimestamp, renderTemplate, type VariableContext } from "./variables";

interface IpcRendererLike {
	send: (channel: string, ...args: unknown[]) => void;
	once: (channel: string, listener: (event: unknown, result?: unknown) => void) => void;
}

interface WithWin {
	win?: { electron?: { ipcRenderer?: IpcRendererLike } };
}

export class ExportCancelledError extends Error {
	constructor() {
		super("Export cancelled");
		this.name = "ExportCancelledError";
	}
}

function ipcFrom(target: object | null | undefined): IpcRendererLike | undefined {
	if (!target) return undefined;
	return (target as WithWin).win?.electron?.ipcRenderer;
}

function ipcFromModule(): IpcRendererLike | undefined {
	try {
		return electron.ipcRenderer;
	} catch {
		return undefined;
	}
}

function getIpc(printEl?: HTMLElement): IpcRendererLike {
	const viaWindow = (window as unknown as { electron?: { ipcRenderer?: IpcRendererLike } }).electron
		?.ipcRenderer;
	const ipc =
		(printEl ? ipcFrom(printEl) : undefined) ?? ipcFrom(document.body) ?? viaWindow ?? ipcFromModule();
	if (!ipc) {
		throw new Error("Electron IPC is not available");
	}
	return ipc;
}

export function isElectronPrintAvailable(): boolean {
	try {
		const hasDialog = Boolean(electron.remote?.dialog?.showSaveDialog);
		const hasIpc = Boolean(
			(window as unknown as { electron?: { ipcRenderer?: IpcRendererLike } }).electron?.ipcRenderer ||
				ipcFrom(document.body) ||
				ipcFromModule(),
		);
		return hasDialog && hasIpc;
	} catch {
		return false;
	}
}

function suggestedFileName(basename: string, timestampFormat: TimestampFormat): string {
	if (timestampFormat === "none") return `${basename}.pdf`;
	const stamp = formatTimestamp(timestampFormat);
	return `${basename}-${stamp}.pdf`;
}

export async function promptSavePath(basename: string, timestampFormat: TimestampFormat): Promise<string> {
	const dialog = electron.remote?.dialog;
	if (!dialog?.showSaveDialog) {
		throw new Error("Save dialog is not available");
	}
	const result = await dialog.showSaveDialog({
		title: "Export to PDF",
		defaultPath: suggestedFileName(basename, timestampFormat),
		filters: [{ name: "PDF", extensions: ["pdf"] }],
		properties: ["showOverwriteConfirmation", "createDirectory"],
	});
	if (result.canceled || !result.filePath) {
		throw new ExportCancelledError();
	}
	return result.filePath;
}

export async function writePdfToPath(filePath: string, bytes: Uint8Array): Promise<void> {
	await fs.writeFile(filePath, bytes);
}

export async function openPath(filePath: string): Promise<void> {
	const shell = electron.remote?.shell ?? electron.shell;
	await shell?.openPath(filePath);
}

export function tempPdfPath(filePath: string): string {
	const safe = filePath.replace(/[/\\:]/g, "_");
	return path.join(os.tmpdir(), `pagina-${safe}-${Date.now()}.pdf`);
}

function chromiumSlot(template: string, ctx: VariableContext, datetimeFormat?: string): string {
	const pagePlaceholder = "\u0000PAGE\u0000";
	const pagesPlaceholder = "\u0000PAGES\u0000";
	const protectedText = template
		.replace(/\{\{\s*page\s*\}\}/gi, pagePlaceholder)
		.replace(/\{\{\s*pages\s*\}\}/gi, pagesPlaceholder);
	const rendered = renderTemplate(protectedText, { ...ctx, datetimeFormat });
	return rendered
		.replaceAll(pagePlaceholder, '<span class="pageNumber"></span>')
		.replaceAll(pagesPlaceholder, '<span class="totalPages"></span>');
}

/** Font stack used by the open note, or by the Obsidian interface when no note is rendered. */
export function obsidianTextFont(root?: ParentNode | null): string {
	if (typeof document === "undefined") return "";
	const note = root?.querySelector?.(".markdown-rendered");
	const el = note?.instanceOf(HTMLElement) ? note : document.body;
	const computed = getComputedStyle(el).fontFamily?.trim();
	if (computed) return computed;
	return getComputedStyle(document.body).getPropertyValue("--font-text").trim();
}

export function obsidianFontLabel(): string {
	try {
		const fromVariable = fontNameFromStack(noteFontVariable());
		if (fromVariable) return fromVariable;
		const fromComputed = fontNameFromStack(obsidianTextFont());
		if (fromComputed) return fromComputed;
	} catch (error) {
		console.error("Pagina: could not read the note font name", error);
	}
	return "the note font";
}

/** The vault text font, from Obsidian's CSS variables rather than the computed UI face. */
function noteFontVariable(): string {
	if (typeof document === "undefined") return "";
	const style = getComputedStyle(document.body);
	for (const name of ["--font-text-override", "--font-text-theme", "--font-text"]) {
		const value = style.getPropertyValue(name).trim();
		if (value) return value;
	}
	return "";
}

function fontNameFromStack(stack: string): string {
	for (const part of fontFamilyNames(stack)) {
		if (!part || part === "??" || part.startsWith("var(")) continue;
		if (GENERIC_FAMILIES.has(part.toLowerCase())) continue;
		return part;
	}
	return "";
}

const GENERIC_FAMILIES = new Set([
	"serif",
	"sans-serif",
	"monospace",
	"cursive",
	"fantasy",
	"system-ui",
	"ui-sans-serif",
	"ui-serif",
	"ui-monospace",
]);

function fontFamilyNames(stack: string): string[] {
	return stack
		.split(",")
		.map((part) => part.trim().replace(/^['"]|['"]$/g, ""))
		.filter(Boolean);
}

function cssFontFamily(value: string | undefined, fallback: string): string {
	const names = fontFamilyNames((value ?? "").trim() || fallback.trim());
	if (names.length === 0) return "sans-serif";
	return names.map((name) => `'${name.replace(/\\/g, "\\\\").replace(/'/g, "\\'")}'`).join(", ");
}

function widthOfCssFont(
	fontFamily: string,
	fontPx: number,
): (text: string) => number | null {
	const fallback = (text: string) => text.length * fontPx * 0.5;
	if (typeof document === "undefined") return fallback;
	const canvas = document.createElement("canvas");
	const context = canvas.getContext("2d");
	if (!context) return fallback;
	context.font = `${fontPx}px ${fontFamily}`;
	return (text: string) => {
		try {
			const width = context.measureText(text).width;
			return Number.isFinite(width) ? width : fallback(text);
		} catch {
			return fallback(text);
		}
	};
}

function headerFooterHtml(
	slots: {
		left: string;
		center: string;
		right: string;
		borderStyle?: string;
		borderColor?: string;
		textColor?: string;
		fontFamily?: string;
		fontSizePx?: number;
		datetimeFormat?: string;
	},
	ctx: VariableContext,
	marginLeftIn: number,
	marginRightIn: number,
	edge: "header" | "footer",
	noteFont: string,
	omitText: boolean,
	omitRule: boolean,
	lines: number,
	contentWidthPx: number,
	gapMm: number,
): string {
	const left = omitText ? "" : chromiumSlot(slots.left, ctx, slots.datetimeFormat);
	const center = omitText ? "" : chromiumSlot(slots.center, ctx, slots.datetimeFormat);
	const right = omitText ? "" : chromiumSlot(slots.right, ctx, slots.datetimeFormat);
	const textColor = slots.textColor || "#555555";
	const fontFamily = cssFontFamily(slots.fontFamily, noteFont);
	const rule = omitRule ? "" : borderSvg(slots.borderStyle, slots.borderColor);
	const fontPt = slotFontPt(slots.fontSizePx);
	const linePx = mmToCssPx(lineMm(fontPt));
	const rowPx = mmToCssPx(lineMm(fontPt) * Math.max(1, lines));
	const emPx = mmToCssPx(emMm(fontPt));
	const gapPx = mmToCssPx(gapMm);
	const borderPx = mmToCssPx(borderExtentMm(slots.borderStyle));
	// Pack the band against the note, leaving the entered margin empty at the page edge.
	const justify = edge === "header" ? "flex-end" : "flex-start";
	const alignItems = edge === "header" ? "flex-start" : "flex-end";
	const ruleHtml =
		borderPx > 0
			? `<div style="width:100%;height:${borderPx}px;line-height:0;font-size:0;">${omitRule ? "" : rule}</div>`
			: "";
	const gapHtml = `<div style="height:${gapPx}px;line-height:0;font-size:0;"></div>`;
	const measureCtx: VariableContext = {
		...ctx,
		page: 999,
		pages: 999,
		datetimeFormat: slots.datetimeFormat,
	};
	const measured = (
		omitText
			? ["", "", ""]
			: [slots.left, slots.center, slots.right].map((template) => renderTemplate(template, measureCtx))
	) as [string, string, string];
	const spans = slotSpansForTexts(contentWidthPx, measured, widthOfCssFont(fontFamily, emPx));
	const percents = spans.map((span) =>
		contentWidthPx > 0 ? Math.round((span.width / contentWidthPx) * 1000) / 10 : 100 / 3,
	);
	const slot = (align: string, text: string, percent: number) =>
		`<div style="flex:0 0 ${percent}%;width:${percent}%;min-width:0;height:${rowPx}px;line-height:${linePx}px;font-size:${emPx}px;overflow:hidden;white-space:normal;overflow-wrap:break-word;word-break:normal;text-align:${align};">${text}</div>`;
	const row = `<div style="width:100%;height:${rowPx}px;display:flex;align-items:${alignItems};overflow:hidden;">
${slot("left", left, percents[0] ?? 0)}${slot("center", center, percents[1] ?? 0)}${slot("right", right, percents[2] ?? 0)}
</div>`;
	if (omitText && !rule) return "<span></span>";
	const body = edge === "header" ? `${row}${gapHtml}${ruleHtml}` : `${ruleHtml}${gapHtml}${row}`;
	return `<div style="width:100%;height:100vh;box-sizing:border-box;font-size:${emPx}px;line-height:${linePx}px;font-family:${fontFamily};color:${textColor};padding-left:${marginLeftIn}in;padding-right:${marginRightIn}in;display:flex;flex-direction:column;justify-content:${justify};">${body}</div>`;
}

export interface ElectronPrintExtras {
	/** Vault font is stamped on afterwards, so the template keeps the border spacer only. */
	headerOmitText?: boolean;
	footerOmitText?: boolean;
	/** The stamp draws the rule next to that text, so Chromium must not draw one too. */
	headerOmitRule?: boolean;
	footerOmitRule?: boolean;
	/** Lines reserved so a wrapped slot stays above the border. */
	headerLines?: number;
	footerLines?: number;
}

export function makeElectronPrintOptions(
	settings: PaginaSettings,
	ctx: VariableContext,
	noteRoot?: ParentNode | null,
	extras?: ElectronPrintExtras,
): Record<string, unknown> {
	const page = resolvePageSizeMm(
		settings.pageSize,
		settings.customPageWidthMm,
		settings.customPageHeightMm,
		false,
	);
	const banded = {
		...settings,
		header: {
			borderStyle: settings.header.borderStyle,
			lines: extras?.headerLines,
			fontSizePx: settings.header.fontSizePx,
		},
		footer: {
			borderStyle: settings.footer.borderStyle,
			lines: extras?.footerLines,
			fontSizePx: settings.footer.fontSizePx,
		},
	};
	const margins = resolvePrintMarginsMm(banded);
	const layoutMessage = layoutWarning(banded);
	if (layoutMessage) {
		throw new Error(layoutMessage);
	}
	const noteFont = obsidianTextFont(noteRoot);
	const toIn = (mm: number) => mm / 25.4;
	const contentWidthPx = mmToCssPx(Math.max(0, page.width - margins.left - margins.right));
	const scale = Math.min(2, Math.max(0.01, settings.downscalePercent / 100));

	return {
		landscape: effectiveLandscape(settings),
		printBackground: settings.printBackground,
		generateTaggedPDF: settings.generateTaggedPDF,
		pageSize: {
			width: toIn(page.width),
			height: toIn(page.height),
		},
		scale,
		margins: {
			marginType: "custom",
			top: toIn(margins.top),
			bottom: toIn(margins.bottom),
			left: toIn(margins.left),
			right: toIn(margins.right),
		},
		displayHeaderFooter: settings.displayHeader || settings.displayFooter,
		headerTemplate: settings.displayHeader
			? headerFooterHtml(
					settings.header,
					ctx,
					toIn(margins.left),
					toIn(margins.right),
					"header",
					noteFont,
					Boolean(extras?.headerOmitText),
					Boolean(extras?.headerOmitRule),
					Math.max(1, extras?.headerLines ?? 1),
					contentWidthPx,
					settings.ruleGapMm,
				)
			: "<span></span>",
		footerTemplate: settings.displayFooter
			? headerFooterHtml(
					settings.footer,
					ctx,
					toIn(margins.left),
					toIn(margins.right),
					"footer",
					noteFont,
					Boolean(extras?.footerOmitText),
					Boolean(extras?.footerOmitRule),
					Math.max(1, extras?.footerLines ?? 1),
					contentWidthPx,
					settings.ruleGapMm,
				)
			: "<span></span>",
	};
}

const sleep = (ms: number) => new Promise((resolve) => window.setTimeout(resolve, ms));

/** One print at a time. Obsidian's print-to-pdf uses the live window title and .print nodes. */
class PrintMutex {
	private tail: Promise<void> = Promise.resolve();

	run<T>(fn: () => Promise<T>): Promise<T> {
		const job = this.tail.then(fn, fn);
		this.tail = job.then(
			() => undefined,
			() => undefined,
		);
		return job;
	}
}

const printMutex = new PrintMutex();

const CANVAS_PROPS = ["background-color", "background-image"] as const;

interface SavedCanvasProp {
	prop: string;
	value: string;
	priority: string;
}

interface SavedCanvasStyle {
	el: HTMLElement;
	values: SavedCanvasProp[];
}

/**
 * Make the printed page canvas uncoloured, and return a closure that restores it.
 *
 * Chromium inks the page base as a rectangle on its device-pixel grid. That grid does
 * not divide the page box exactly, so the fill reaches a fraction of a point past the
 * MediaBox and any viewer that rounds the page up draws the sliver as a hairline of
 * the colour along the right and bottom edges.
 *
 * A print stylesheet cannot be relied on to stop it: a later rule of equal
 * specificity, a theme's own `!important` background, or an enabled CSS snippet wins.
 * Inline `!important` beats every stylesheet, so the canvas is cleared here for the
 * duration of one print and then put back exactly as it was.
 */
export function clearPageCanvas(printEl: HTMLElement): () => void {
	const doc = printEl.ownerDocument;
	const root = doc.documentElement;
	const body = doc.body;
	const plans: { el: HTMLElement; props: readonly string[] }[] = [];
	if (root) plans.push({ el: root, props: [...CANVAS_PROPS, "color-scheme"] });
	if (body) plans.push({ el: body, props: [...CANVAS_PROPS, "color-scheme"] });
	plans.push({ el: printEl, props: CANVAS_PROPS });
	/*
		The note container paints the page plate as well. A theme or a CSS snippet often
		forces it white with `!important`, which is what a white note box in the PDF is.
	*/
	printEl.querySelectorAll<HTMLElement>(".markdown-preview-view").forEach((el) => {
		plans.push({ el, props: CANVAS_PROPS });
	});

	const saved: SavedCanvasStyle[] = plans.map(({ el, props }) => ({
		el,
		values: props.map((prop) => ({
			prop,
			value: el.style.getPropertyValue(prop),
			priority: el.style.getPropertyPriority(prop),
		})),
	}));

	for (const { el, props } of plans) {
		for (const prop of props) {
			const value =
				prop === "background-image" ? "none" : prop === "color-scheme" ? "light" : "transparent";
			el.style.setProperty(prop, value, "important");
		}
	}

	return () => {
		for (const { el, values } of saved) {
			for (const { prop, value, priority } of values) {
				if (value) el.style.setProperty(prop, value, priority);
				else el.style.removeProperty(prop);
			}
		}
	};
}

/**
 * Make the window behind the page uncoloured, and return a closure that restores it.
 *
 * Electron paints `printToPDF`'s page base with the BrowserWindow background colour,
 * not with the document's canvas, so a dark Obsidian window leaves a full-page dark
 * rectangle underneath the note even when `html`, `body`, and the print host are all
 * transparent. Chromium then snaps that rectangle to its device-pixel grid, which is
 * what overhangs the page box by a fraction of a point.
 *
 * Nothing in CSS can reach the window colour, so it is cleared through the Electron
 * remote for the duration of the print. If the colour cannot be read back it is left
 * alone, so a failed export can never strip the app's window background for good.
 */
export function clearPrintWindowBackground(): () => void {
	try {
		const win = electron.remote?.getCurrentWindow?.();
		const setColor = win?.setBackgroundColor;
		const getColor = win?.getBackgroundColor;
		if (!win || typeof setColor !== "function" || typeof getColor !== "function") {
			return () => {};
		}
		const previous = getColor.call(win);
		setColor.call(win, "#00000000");
		return () => {
			try {
				setColor.call(win, previous);
			} catch {
				// The export already finished; a stuck window colour is not worth throwing.
			}
		};
	} catch {
		return () => {};
	}
}

/**
 * Print a `.print` element with Obsidian's built-in print-to-pdf IPC.
 * Chromium writes the PDF to `filepath`; this reads those bytes back.
 */
export async function printElementToPdf(
	printEl: HTMLElement,
	options: Record<string, unknown>,
	filepath: string,
	title: string,
): Promise<Uint8Array> {
	return printMutex.run(async () => {
		const ipc = getIpc(printEl);
		const previousTitle = document.title;
		printEl.addClass("pagina-print-shown");
		const restoreCanvas = clearPageCanvas(printEl);
		const restoreWindow = clearPrintWindowBackground();
		document.title = title;
		try {
			await sleep(200);
			restampOrderedLists(printEl);
			await new Promise<void>((resolve, reject) => {
				const timer = window.setTimeout(() => reject(new Error("print-to-pdf timed out")), 60000);
				ipc.once("print-to-pdf", () => {
					window.clearTimeout(timer);
					resolve();
				});
				ipc.send("print-to-pdf", { ...options, filepath });
			});

			try {
				await fs.access(filepath);
			} catch {
				throw new Error(
					"Chromium could not render the PDF. Check page size, margins, and header/footer settings.",
				);
			}
			const data = await fs.readFile(filepath);
			const bytes = new Uint8Array(data.byteLength);
			bytes.set(data);
			return bytes;
		} finally {
			void fs.unlink(filepath).catch(() => undefined);
			restoreCanvas();
			restoreWindow();
			printEl.removeClass("pagina-print-shown");
			document.title = previousTitle;
		}
	});
}
