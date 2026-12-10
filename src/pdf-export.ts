import { App, Notice, Platform, TFile } from "obsidian";
import html2canvas from "html2canvas";
import { PDFDocument, rgb, StandardFonts, type PDFFont, type PDFPage } from "pdf-lib";

export { isPhoneSession } from "./session";
import { slotFontPt, type PaginaSettings, type TimestampFormat } from "./types";
import { borderExtentMm, drawBorderBand } from "./header-borders";
import {
	footerBaselineFromBottomMm,
	headerBaselineFromTopMm,
	lineMm,
} from "./header-footer-layout";
import { effectiveLandscape, layoutWarning, resolveFrameMarginsMm, resolvePageSizeMm, resolvePrintMarginsMm } from "./page-presets";
import { fitStampedImages } from "./image-fit";
import { computePageLayout, type PageLayout } from "./paginate";
import {
	PRINT_CSS,
	insertForcedBreakSpacers,
	insertH1PageBreakSpacers,
	prepareConspectusForPrint,
} from "./print-styles";
import { applyContinuousText } from "./cheat-sheet";
import { dropTrailingBlankPage } from "./blank-page";
import { restampOrderedLists } from "./ordered-lists";
import { applyH1StyleClasses, collectStyles, renderFlagsFromSettings, renderNoteForExport, type RenderedNote } from "./render";
import { renderTemplate, formatTimestamp, formatPropertyValue, propertyTokenErrors, resolveNoteTitle, type VariableContext } from "./variables";
import { prepareCloneForCapture, sanitizeCssText } from "./css-sanitize";
import {
	applyPdfPostProcess,
	buildOutlineTree,
	collectHeadings,
	getDestPosition,
	type OutlineItem,
} from "./outline";
import {
	ExportCancelledError,
	isElectronPrintAvailable,
	makeElectronPrintOptions,
	obsidianTextFont,
	openPath,
	printElementToPdf,
	promptSavePath,
	tempPdfPath,
	writePdfToPath,
} from "./electron-pdf";
import { stampHeaderFooter } from "./stamp-header-footer";
import { loadEmbeddableFont, vaultTextFontFamily, type VaultFontFiles } from "./vault-font";
import { fillTocPageNumbers } from "./toc-layout";
import {
	contentTopY,
	placeSectionHeadings,
	readSectionHeadings,
	SECTION_TOP_SLACK_PX,
	sectionHeadingsFromOffsets,
	sectionHeadingsInContentBox,
	sectionTitleCandidates,
	sectionTitlesForDocument,
	sectionTitleForPage,
	slotsUseSection,
} from "./section-title";
import { slotLineCount, slotSpansForTexts, widestText, widthOfFont, wrapSlotText } from "./slot-wrap";

export interface BuildPdfResult {
	bytes: Uint8Array;
	totalPages: number;
}

export type PdfProgress = (message: string) => void;

const RASTER_PAGE_TIMEOUT_MS = 45_000;

const PT_PER_MM = 72 / 25.4;

function pt(mm: number): number {
	return mm * PT_PER_MM;
}

function withTimeout<T>(promise: Promise<T>, ms: number, message: string): Promise<T> {
	return new Promise<T>((resolve, reject) => {
		const timer = window.setTimeout(() => reject(new Error(message)), ms);
		promise.then(
			(value) => {
				window.clearTimeout(timer);
				resolve(value);
			},
			(err) => {
				window.clearTimeout(timer);
				reject(err instanceof Error ? err : new Error("Export timed out"));
			},
		);
	});
}

function yieldToUi(): Promise<void> {
	return new Promise((resolve) => window.setTimeout(resolve, 0));
}

/** Lay the note out at the margin-adjusted column and fit images into that box. */
async function applyExportContentBox(rendered: RenderedNote, layout: PageLayout): Promise<void> {
	const width = `${Math.max(1, Math.ceil(layout.contentWidthPx))}px`;
	rendered.printEl.style.width = width;
	rendered.contentEl.style.width = width;
	rendered.contentEl.style.maxWidth = width;
	rendered.contentEl.addClass("pagina-border-box");
	await fitStampedImages(rendered.contentEl, layout.contentWidthPx, layout.contentHeightPx);
}

/**
 * Build PDF bytes for a note (used by export and PDF preview).
 */
export async function buildPdfBytes(
	app: App,
	file: TFile,
	settings: PaginaSettings,
	existingRender?: RenderedNote,
	onProgress?: PdfProgress,
	noteTitle?: string,
): Promise<BuildPdfResult> {
	const layoutMessage = layoutWarning(settings);
	if (layoutMessage) {
		throw new Error(layoutMessage);
	}
	assertIndexedProperties(app, file, settings);
	if (!isElectronPrintAvailable()) {
		return buildPdfBytesRaster(app, file, settings, onProgress, noteTitle);
	}
	return buildPdfBytesElectron(app, file, settings, existingRender, noteTitle);
}

async function buildPdfBytesElectron(
	app: App,
	file: TFile,
	settings: PaginaSettings,
	existingRender?: RenderedNote,
	noteTitle?: string,
): Promise<BuildPdfResult> {
	const rendered =
		existingRender ??
		(await renderNoteForExport({
			app,
			file,
			...renderFlagsFromSettings(settings),
			titleText: noteTitle,
		}));
	applyH1StyleClasses(rendered.printEl, settings);
	if (settings.cheatSheet && settings.cheatSheetDensity === "continuous") {
		applyContinuousText(rendered.contentEl);
	}
	prepareConspectusForPrint(rendered.contentEl);
	const shouldCleanup = !existingRender;
	try {
		const frontmatter = rendered.frontmatter ?? app.metadataCache.getFileCache(file)?.frontmatter ?? {};
		const ctx: VariableContext = {
			title: resolveNoteTitle(frontmatter, file.basename, noteTitle),
			filename: file.name,
			page: 1,
			pages: 1,
			frontmatter,
			now: new Date(),
		};
		const files = vaultFontFiles(app);
		const noteFont = obsidianTextFont(rendered.printEl);
		const vaultFont = await vaultTextFontFamily(files);
		const headerChoice = (settings.header.fontFamily ?? "").trim() || vaultFont || noteFont;
		const footerChoice = (settings.footer.fontFamily ?? "").trim() || vaultFont || noteFont;
		const headerLoaded = settings.displayHeader ? await loadEmbeddableFont(headerChoice, files) : { bytes: null };
		const footerLoaded = settings.displayFooter ? await loadEmbeddableFont(footerChoice, files) : { bytes: null };
		const headerFace = headerLoaded.bytes;
		const footerFace = footerLoaded.bytes;
		if (headerLoaded.error) new Notice(headerLoaded.error);
		if (footerLoaded.error && footerLoaded.error !== headerLoaded.error) new Notice(footerLoaded.error);
		const headerUsesSection = settings.displayHeader && slotsUseSection(settings.header);
		const footerUsesSection = settings.displayFooter && slotsUseSection(settings.footer);
		const columnPt = pt(computePageLayout(settings).contentWidthMm);
		const level = Number(settings.sectionHeadingLevel) || 1;
		const headingSources = readSectionHeadings(rendered.contentEl);
		const headerLines = await runningEdgeLines(
			settings.displayHeader,
			settings.header,
			headerFace,
			ctx,
			headingSources,
			level,
			columnPt,
			slotFontPt(settings.header.fontSizePx),
		);
		const footerLines = await runningEdgeLines(
			settings.displayFooter,
			settings.footer,
			footerFace,
			ctx,
			headingSources,
			level,
			columnPt,
			slotFontPt(settings.footer.fontSizePx),
		);
		const bands = { headerLines, footerLines };
		const bandWarning = layoutWarning(settings, bands);
		if (bandWarning) throw new Error(bandWarning);
		const layout = computePageLayout(settings, bands);
		const options = makeElectronPrintOptions(settings, ctx, rendered.printEl, {
			headerOmitText: headerFace != null || headerUsesSection,
			footerOmitText: footerFace != null || footerUsesSection,
			headerOmitRule: headerFace != null,
			footerOmitRule: footerFace != null,
			headerLines,
			footerLines,
		});
		await applyExportContentBox(rendered, layout);
		let raw = await printElementToPdf(
			rendered.printEl,
			options,
			tempPdfPath(file.path),
			file.basename,
		);
		if (rendered.contentEl.querySelector(".conspectus-toc-page")) {
			const probe = await PDFDocument.load(raw);
			fillTocPageNumbers(rendered.contentEl, await getDestPosition(probe));
			raw = await printElementToPdf(
				rendered.printEl,
				options,
				tempPdfPath(file.path),
				file.basename,
			);
		}
		const processed = await applyPdfPostProcess(copyBuffer(raw), {
			headingRoot: rendered.contentEl,
			maxLevel: Number(settings.maxHeadingLevel) || 6,
			tagged: settings.generateTaggedPDF,
			metadata: metadataFrom(settings, file, frontmatter, noteTitle),
		});
		let printable = copyBytes(processed);
		let redrawEdges = false;
		if (settings.cheatSheet) {
			const dropped = await dropTrailingBlankPage(printable, settings);
			printable = dropped.bytes;
			redrawEdges =
				dropped.removed &&
				((settings.displayHeader && !headerFace) || (settings.displayFooter && !footerFace));
		}
		const stampFallback =
			redrawEdges || (headerUsesSection && !headerFace) || (footerUsesSection && !footerFace);
		let sections: string[] | undefined;
		if (headerUsesSection || footerUsesSection) {
			sections = await sectionTitlesFromPrintedPdf(
				printable,
				rendered.contentEl,
				Number(settings.sectionHeadingLevel) || 1,
				layout.marginTopMm,
			);
		}
		// The print canvas is cleared to transparent around the print-to-pdf call
		// (see clearPageCanvas in electron-pdf.ts), so Chromium emits no page
		// background and the margins need no white repair pass.
		const stamped = await stampHeaderFooter(
			printable,
			settings,
			ctx,
			{
				header: headerFace,
				footer: footerFace,
			},
			{
				...(redrawEdges ? { cover: true } : {}),
				...(stampFallback ? { standardFallback: true } : {}),
				...(sections ? { sections } : {}),
				headerLines,
				footerLines,
			},
		);
		return { bytes: copyBytes(stamped), totalPages: 0 };
	} finally {
		if (shouldCleanup) rendered.cleanup();
	}
}

async function runningEdgeLines(
	display: boolean,
	slots: PaginaSettings["header"],
	fontBytes: Uint8Array | null,
	ctx: VariableContext,
	headings: readonly { level: number; title: string }[],
	level: number,
	columnPt: number,
	fontSize: number,
): Promise<number> {
	if (!display) return 1;
	const widthOf = await widthOfFont(fontBytes, fontSize);
	const section = widestText(sectionTitleCandidates(headings, level), widthOf);
	const slotCtx: VariableContext = { ...ctx, page: 999, pages: 999, section, datetimeFormat: slots.datetimeFormat };
	const texts = [slots.left, slots.center, slots.right].map((template) =>
		renderTemplate(template, slotCtx),
	) as [string, string, string];
	const spans = slotSpansForTexts(columnPt, texts, widthOf);
	return slotLineCount(
		texts,
		widthOf,
		spans.map((span) => span.width),
	);
}

async function sectionTitlesFromPrintedPdf(
	bytes: Uint8Array,
	root: ParentNode,
	level: number,
	marginTopMm: number,
): Promise<string[]> {
	const doc = await PDFDocument.load(bytes);
	const positions = await getDestPosition(doc);
	const placed = placeSectionHeadings(readSectionHeadings(root), positions);
	return doc.getPages().map((page, pageIndex) =>
		sectionTitleForPage(placed, pageIndex, level, contentTopY(page.getHeight(), marginTopMm)),
	);
}

function rasterSectionTitles(
	root: HTMLElement,
	pageHeightPx: number,
	pageCount: number,
	settings: PaginaSettings,
): string[] {
	const uses =
		(settings.displayHeader && slotsUseSection(settings.header)) ||
		(settings.displayFooter && slotsUseSection(settings.footer));
	if (!uses) return [];
	const placed = sectionHeadingsFromOffsets(sectionHeadingsInContentBox(root), pageHeightPx);
	return sectionTitlesForDocument(
		placed,
		pageCount,
		Number(settings.sectionHeadingLevel) || 1,
		pageHeightPx,
		SECTION_TOP_SLACK_PX,
	);
}

export async function buildPdfBytesRaster(
	app: App,
	file: TFile,
	settings: PaginaSettings,
	onProgress?: PdfProgress,
	noteTitle?: string,
): Promise<BuildPdfResult> {
	const preliminary = computePageLayout(settings);
	onProgress?.("Pagina: preparing PDF…");
	// HTML preview is not raster-ready (no inlined images / mermaid snapshots).
	const rendered = await renderNoteForExport({
		app,
		file,
		...renderFlagsFromSettings(settings),
		titleText: noteTitle,
		forRaster: true,
		bakeMermaid: false,
		contentWidthPx: preliminary.contentWidthPx,
	});

	try {
		rendered.printEl.addClass("pagina-print-shown");
		const frontmatter = app.metadataCache.getFileCache(file)?.frontmatter ?? {};
		const measureCtx: VariableContext = {
			title: resolveNoteTitle(frontmatter, file.basename, noteTitle),
			filename: file.name,
			page: 1,
			pages: 1,
			frontmatter,
			now: new Date(),
		};
		const columnPt = pt(preliminary.contentWidthMm);
		const level = Number(settings.sectionHeadingLevel) || 1;
		const headingSources = readSectionHeadings(rendered.contentEl);
		const bands = {
			headerLines: await runningEdgeLines(
				settings.displayHeader,
				settings.header,
				null,
				measureCtx,
				headingSources,
				level,
				columnPt,
				slotFontPt(settings.header.fontSizePx),
			),
			footerLines: await runningEdgeLines(
				settings.displayFooter,
				settings.footer,
				null,
				measureCtx,
				headingSources,
				level,
				columnPt,
				slotFontPt(settings.footer.fontSizePx),
			),
		};
		const bandWarning = layoutWarning(settings, bands);
		if (bandWarning) throw new Error(bandWarning);
		const layout = computePageLayout(settings, bands);
		await applyExportContentBox(rendered, layout);
		const contentEl = rendered.contentEl;
		void contentEl.offsetHeight;

		prepareConspectusForPrint(contentEl);
		if (settings.pageBreakBeforeH1 && !settings.cheatSheet) {
			insertH1PageBreakSpacers(contentEl, layout.contentHeightPx);
		}
		insertForcedBreakSpacers(contentEl, layout.contentHeightPx);

		const maxLevel = Number(settings.maxHeadingLevel) || 6;
		const headings = collectHeadings(contentEl, maxLevel);
		const outlines = buildOutlineTree(headings, layout.contentHeightPx);

		const contentWidth = Math.ceil(layout.contentWidthPx);
		const totalHeight = Math.ceil(Math.max(contentEl.scrollHeight, contentEl.offsetHeight, 1));
		const pageHeight = Math.max(1, Math.ceil(layout.contentHeightPx));
		const totalPages = Math.max(1, Math.ceil(totalHeight / pageHeight));
		const sectionTitles = rasterSectionTitles(contentEl, pageHeight, totalPages, settings);
		const scale = captureScale(contentWidth, Math.min(pageHeight, totalHeight));

		const pdf = await PDFDocument.create();
		const font = await pdf.embedFont(StandardFonts.Helvetica);
		const pageWidthPt = pt(layout.pageWidthMm);
		const pageHeightPt = pt(layout.pageHeightMm);

		const now = new Date();
		const prevOverflow = rendered.printEl.style.overflow;
		const prevHostHeight = rendered.printEl.style.height;
		const prevTransform = contentEl.style.transform;
		restampOrderedLists(rendered.printEl);

		try {
			for (let pageIndex = 0; pageIndex < totalPages; pageIndex++) {
				onProgress?.(`Pagina: exporting PDF… page ${pageIndex + 1}/${totalPages}`);
				await yieldToUi();

				const page = pdf.addPage([pageWidthPt, pageHeightPt]);

				const srcY = pageIndex * pageHeight;
				const srcH = Math.min(pageHeight, totalHeight - srcY);
				if (srcH <= 0) continue;

				let strip: HTMLCanvasElement | null = null;
				let detached: DetachedNode[] = [];
				try {
					rendered.printEl.addClass("pagina-clip");
					rendered.printEl.style.height = `${Math.ceil(srcH)}px`;
					contentEl.style.transform = `translateY(${-srcY}px)`;
					void contentEl.offsetHeight;
					detached = detachOffPageChildren(contentEl, rendered.printEl);

					strip = await withTimeout(
						html2canvas(rendered.printEl, {
							backgroundColor: "#ffffff",
							scale,
							useCORS: true,
							logging: false,
							x: 0,
							y: 0,
							windowWidth: contentWidth,
							windowHeight: Math.ceil(srcH),
							width: contentWidth,
							height: Math.ceil(srcH),
							scrollX: 0,
							scrollY: 0,
							onclone: (clonedDoc) => {
								const sheet = new CSSStyleSheet();
								sheet.replaceSync(sanitizeCssText(collectStyles()));
								clonedDoc.adoptedStyleSheets = [sheet];
								prepareCloneForCapture(clonedDoc, settings.printBackground);
							},
						}),
						RASTER_PAGE_TIMEOUT_MS,
						`Timed out drawing page ${pageIndex + 1}/${totalPages}. Try a shorter note or a smaller page size.`,
					);

					const imgHeightMm = (srcH / contentWidth) * layout.contentWidthMm;
					const jpeg = await pdf.embedJpg(strip.toDataURL("image/jpeg", 0.72));
					const imgHeightPt = pt(imgHeightMm);
					const drawHeight = Math.min(imgHeightPt, pt(layout.contentHeightMm));
					page.drawImage(jpeg, {
						x: pt(layout.marginLeftMm),
						y: pageHeightPt - pt(layout.marginTopMm) - drawHeight,
						width: pt(layout.contentWidthMm),
						height: drawHeight,
					});
				} catch (error) {
					console.error("Pagina: raster capture failed", error);
					const message = error instanceof Error ? error.message : String(error);
					if (message.startsWith("Timed out")) {
						throw error instanceof Error ? error : new Error(message);
					}
					new Notice(
						"Pagina could not draw this PDF on this device. Try a shorter note or a smaller page size.",
						8000,
					);
					throw new Error("Raster PDF capture ran out of memory");
				} finally {
					restoreDetached(detached);
					if (strip) releaseCanvas(strip);
				}

				const varCtx: VariableContext = {
					title: resolveNoteTitle(frontmatter, file.basename, noteTitle),
					filename: file.name,
					page: pageIndex + 1,
					pages: totalPages,
					frontmatter,
					now,
					section: sectionTitles[pageIndex] ?? "",
				};
				drawHeaderFooter(page, pageHeightPt, font, settings, layout, varCtx);
			}
		} finally {
			rendered.printEl.removeClass("pagina-clip");
			rendered.printEl.style.overflow = prevOverflow;
			rendered.printEl.style.height = prevHostHeight;
			contentEl.style.transform = prevTransform;
		}

		clampOutlinePages(outlines, totalPages - 1);

		const raw = await pdf.save();
		const processed = await applyPdfPostProcess(copyBuffer(raw), {
			outlines,
			tagged: settings.generateTaggedPDF,
			metadata: metadataFrom(settings, file, frontmatter, noteTitle),
		});

		const out = new Uint8Array(processed.byteLength);
		out.set(processed);
		return { bytes: out, totalPages };
	} finally {
		rendered.cleanup();
	}
}

function captureScale(width: number, height: number): number {
	const maxPixels = Platform.isMobile ? 700_000 : 16_000_000;
	let scale = Platform.isMobile ? 0.5 : 2;
	const area = Math.max(1, width) * Math.max(1, height);
	while (area * scale * scale > maxPixels && scale > 0.35) {
		scale = Math.round((scale - 0.1) * 100) / 100;
	}
	if (area * scale * scale > maxPixels) {
		scale = Math.max(0.2, Math.sqrt(maxPixels / area));
	}
	return scale;
}

interface DetachedNode {
	parent: Node;
	node: HTMLElement;
	next: ChildNode | null;
}

function detachOffPageChildren(contentEl: HTMLElement, hostEl: HTMLElement): DetachedNode[] {
	const host = hostEl.getBoundingClientRect();
	const detached: DetachedNode[] = [];
	for (const node of Array.from(contentEl.children)) {
		if (!(node.instanceOf(HTMLElement)) || node.tagName === "STYLE") continue;
		const box = node.getBoundingClientRect();
		if (box.bottom <= host.top + 1 || box.top >= host.bottom - 1) {
			detached.push({ parent: contentEl, node, next: node.nextSibling });
			node.remove();
		}
	}
	return detached;
}

function restoreDetached(detached: DetachedNode[]): void {
	for (const item of detached) {
		item.parent.insertBefore(item.node, item.next);
	}
}

function releaseCanvas(canvas: HTMLCanvasElement): void {
	canvas.width = 0;
	canvas.height = 0;
}

export async function exportNoteToPdf(
	app: App,
	file: TFile,
	settings: PaginaSettings,
	onProgress?: PdfProgress,
): Promise<string> {
	if (!isElectronPrintAvailable()) {
		return exportNoteWithoutElectron(app, file, settings, onProgress);
	}
	const { bytes } = await buildPdfBytes(app, file, settings, undefined, onProgress);

	const dest = await promptSavePath(file.basename, settings.timestampFormat);
	await writePdfToPath(dest, bytes);
	if (settings.openAfterExport) {
		await openPath(dest);
	}
	return dest;
}

export class WebPrintUnavailableError extends Error {
	constructor() {
		super("WebView print is not available");
		this.name = "WebPrintUnavailableError";
	}
}

/**
 * Android/iOS export through the WebView print dialog (Save as PDF).
 * Throws WebPrintUnavailableError when print() cannot be called.
 */
export async function exportNoteViaWebPrint(
	app: App,
	file: TFile,
	settings: PaginaSettings,
	onProgress?: PdfProgress,
	noteTitle?: string,
): Promise<void> {
	const layoutMessage = layoutWarning(settings);
	if (layoutMessage) throw new Error(layoutMessage);
	assertIndexedProperties(app, file, settings);
	onProgress?.("Pagina: preparing the print dialog…");
	const rendered = await renderNoteForExport({
		app,
		file,
		...renderFlagsFromSettings(settings),
		titleText: noteTitle,
		forPrint: true,
	});
	applyH1StyleClasses(rendered.printEl, settings);

	const iframe = createEl("iframe", {
		cls: "pagina-print-iframe",
		attr: { title: file.basename },
	});
	document.body.appendChild(iframe);

	let settled = false;
	const finish = () => {
		if (settled) return;
		settled = true;
		rendered.cleanup();
		iframe.remove();
	};

	try {
		const doc = iframe.contentDocument;
		const win = iframe.contentWindow;
		if (!doc || !win || typeof win.print !== "function") {
			throw new WebPrintUnavailableError();
		}
		const page = resolvePageSizeMm(
			settings.pageSize,
			settings.customPageWidthMm,
			settings.customPageHeightMm,
			effectiveLandscape(settings),
		);
		const margins = resolvePrintMarginsMm(settings);
		const frame = resolveFrameMarginsMm(settings);
		const frontmatter = rendered.frontmatter ?? app.metadataCache.getFileCache(file)?.frontmatter ?? {};
		const ctx: VariableContext = {
			title: resolveNoteTitle(frontmatter, file.basename, noteTitle),
			filename: file.name,
			page: 1,
			pages: 1,
			frontmatter,
			now: new Date(),
		};
		const css = printFrameCss(page, margins, frame, settings);
		const contentWidthMm = Math.max(0, page.width - margins.left - margins.right);
		await mountPrintFrame(doc, file.basename, css, settings, ctx, contentWidthMm);

		rendered.printEl.removeClass("pagina-parked-print");
		rendered.printEl.addClass("pagina-print-flow");
		rendered.printEl.style.removeProperty("transform");
		doc.body.appendChild(rendered.printEl);
		await applyExportContentBox(rendered, computePageLayout(settings));
		await waitForPrintImages(doc);
		restampOrderedLists(rendered.printEl);

		let dialogOpened = false;
		win.addEventListener(
			"beforeprint",
			() => {
				dialogOpened = true;
			},
			{ once: true },
		);
		win.addEventListener("afterprint", finish, { once: true });
		window.setTimeout(finish, 120_000);
		win.focus();
		try {
			win.print();
		} catch {
			throw new WebPrintUnavailableError();
		}
		await new Promise<void>((resolve) => window.setTimeout(resolve, 700));
		if (!dialogOpened) {
			throw new WebPrintUnavailableError();
		}
		onProgress?.("Pagina: choose Save as PDF…");
		iframe.addClass("is-parked");
	} catch (error) {
		finish();
		throw error;
	}
}

export async function exportNoteWithoutElectron(
	app: App,
	file: TFile,
	settings: PaginaSettings,
	onProgress?: PdfProgress,
	noteTitle?: string,
): Promise<string> {
	try {
		await exportNoteViaWebPrint(app, file, settings, onProgress, noteTitle);
		return "";
	} catch (error) {
		if (!(error instanceof WebPrintUnavailableError)) throw error;
	}
	onProgress?.("Pagina: print dialog unavailable, building a smaller PDF…");
	const { bytes } = await buildPdfBytesRaster(app, file, settings, onProgress, noteTitle);
	return sharePdfOutsideVault(app, file, bytes, settings, onProgress);
}

function printFrameCss(
	page: { width: number; height: number },
	margins: { top: number; bottom: number; left: number; right: number },
	frame: { top: number; bottom: number; left: number; right: number },
	settings: PaginaSettings,
): string {
	const colorAdjust = settings.printBackground
		? "-webkit-print-color-adjust:exact;print-color-adjust:exact;"
		: "";
	return `
@page { size: ${page.width}mm ${page.height}mm; margin: ${margins.top}mm ${margins.right}mm ${margins.bottom}mm ${margins.left}mm; }
html, body { margin: 0; padding: 0; background: #fff; color: #222; ${colorAdjust} }
.pagina-run-header, .pagina-run-footer {
  position: fixed; display: flex; gap: 0;
  left: ${frame.left}mm; right: ${frame.right}mm;
  font-size: 9px; line-height: 1.2; box-sizing: border-box;
}
.pagina-run-header { top: ${frame.top}mm; }
.pagina-run-footer { bottom: ${frame.bottom}mm; }
.pagina-run-header > div, .pagina-run-footer > div { flex: 0 0 auto; min-width: 0; box-sizing: border-box; }
.pagina-run-header .center, .pagina-run-footer .center { text-align: center; }
.pagina-run-header .right, .pagina-run-footer .right { text-align: right; }
.pagina-page-num::after { content: counter(page); }
.pagina-pages-num::after { content: counter(pages); }
${PRINT_CSS}
`;
}

function appendPrintSlot(
	parent: HTMLElement,
	template: string,
	ctx: VariableContext,
	datetimeFormat?: string,
): void {
	const pageToken = "\u0001PAGINA_PAGE\u0001";
	const pagesToken = "\u0001PAGINA_PAGES\u0001";
	const marked = template
		.replace(/\{\{\s*page\s*\}\}/gi, pageToken)
		.replace(/\{\{\s*pages\s*\}\}/gi, pagesToken);
	const rendered = renderTemplate(marked, { ...ctx, datetimeFormat });
	for (const piece of rendered.split(new RegExp(`(${pageToken}|${pagesToken})`))) {
		if (!piece) continue;
		if (piece === pageToken || piece === pagesToken) {
			parent.appendChild(
				createSpan({ cls: piece === pageToken ? "pagina-page-num" : "pagina-pages-num" }),
			);
			continue;
		}
		parent.appendText(piece);
	}
}

async function appendPrintBand(
	doc: Document,
	kind: "header" | "footer",
	slots: PaginaSettings["header"],
	ctx: VariableContext,
	contentWidthMm: number,
	gapMm: number,
): Promise<void> {
	if (!slots.left && !slots.center && !slots.right) return;
	const band = createDiv({ cls: `pagina-run-${kind}` });
	band.style.color = slots.textColor || "#555555";
	const fontPt = slotFontPt(slots.fontSizePx);
	band.style.fontSize = `${fontPt}pt`;
	const face = slots.fontFamily?.trim();
	if (face) band.style.fontFamily = face;
	if (slots.borderStyle && slots.borderStyle !== "none") {
		const border = `1px solid ${slots.borderColor || "#000000"}`;
		const gap = `${gapMm}mm`;
		if (kind === "header") {
			band.style.borderBottom = border;
			band.style.paddingBottom = gap;
		} else {
			band.style.borderTop = border;
			band.style.paddingTop = gap;
		}
	}
	const measureCtx: VariableContext = { ...ctx, page: 999, pages: 999, datetimeFormat: slots.datetimeFormat };
	const texts = (["left", "center", "right"] as const).map((align) =>
		renderTemplate(slots[align], measureCtx),
	) as [string, string, string];
	const widthOf = await widthOfFont(null, fontPt);
	const contentPt = pt(contentWidthMm);
	const spans = slotSpansForTexts(contentPt, texts, widthOf);
	const aligns = ["left", "center", "right"] as const;
	for (let i = 0; i < aligns.length; i++) {
		const align = aligns[i]!;
		const cell = band.createDiv({ cls: align });
		const span = spans[i];
		const share = contentPt > 0 ? ((span?.width ?? 0) / contentPt) * 100 : 100 / 3;
		cell.style.width = `${share}%`;
		appendPrintSlot(cell, slots[align], ctx, slots.datetimeFormat);
	}
	doc.body.appendChild(doc.importNode(band, true));
	band.remove();
}

async function mountPrintFrame(
	doc: Document,
	title: string,
	css: string,
	settings: PaginaSettings,
	ctx: VariableContext,
	contentWidthMm: number,
): Promise<void> {
	const titleEl = createEl("title", { text: title });
	doc.head.appendChild(doc.importNode(titleEl, true));
	titleEl.remove();
	const sheet = new CSSStyleSheet();
	sheet.replaceSync(css);
	doc.adoptedStyleSheets = [sheet];
	if (settings.displayHeader) await appendPrintBand(doc, "header", settings.header, ctx, contentWidthMm, settings.ruleGapMm);
	if (settings.displayFooter) await appendPrintBand(doc, "footer", settings.footer, ctx, contentWidthMm, settings.ruleGapMm);
}

function waitForPrintImages(doc: Document): Promise<void> {
	const pending = Array.from(doc.images).map(
		(img) =>
			new Promise<void>((resolve) => {
				if (img.complete) {
					resolve();
					return;
				}
				img.addEventListener("load", () => resolve(), { once: true });
				img.addEventListener("error", () => resolve(), { once: true });
			}),
	);
	return Promise.race([
		Promise.all(pending).then(() => undefined),
		new Promise<void>((resolve) => window.setTimeout(resolve, 8000)),
	]);
}

function vaultFontFiles(app: App): VaultFontFiles {
	const adapter = app.vault.adapter;
	return {
		configDir: app.vault.configDir,
		read: (normalizedPath) => adapter.read(normalizedPath),
		readBinary: (normalizedPath) => adapter.readBinary(normalizedPath),
		list: (normalizedPath) => adapter.list(normalizedPath),
	};
}

function copyBuffer(data: Uint8Array): ArrayBuffer {
	return data.buffer.slice(data.byteOffset, data.byteOffset + data.byteLength) as ArrayBuffer;
}

function copyBytes(data: Uint8Array): Uint8Array {
	const out = new Uint8Array(data.byteLength);
	out.set(data);
	return out;
}

function assertIndexedProperties(app: App, file: TFile, settings: PaginaSettings): void {
	const frontmatter = app.metadataCache.getFileCache(file)?.frontmatter ?? {};
	const templates: string[] = [];
	const take = (slots: { left: string; center: string; right: string }) => {
		templates.push(slots.left ?? "", slots.center ?? "", slots.right ?? "");
	};
	if (settings.displayHeader) take(settings.header);
	if (settings.displayFooter) take(settings.footer);
	const errors = propertyTokenErrors(templates, frontmatter);
	if (errors.length) throw new Error(errors.join("\n"));
}

function metadataFrom(
	settings: PaginaSettings,
	file: TFile,
	frontmatter: object,
	noteTitle?: string,
):
	| {
			title?: string;
			author?: string;
			subject?: string;
			keywords?: string;
			creator?: string;
			producer?: string;
	  }
	| undefined {
	if (!settings.pdfMetadata) return undefined;
	const fm = frontmatter as Record<string, unknown>;
	return {
		title: resolveNoteTitle(fm, file.basename, noteTitle),
		author: formatPropertyValue(fm.author),
		subject: formatPropertyValue(fm.subject),
		keywords: formatPropertyValue(fm.keywords) || formatPropertyValue(fm.tags),
		creator: formatPropertyValue(fm.creator) || "Pagina",
		producer: formatPropertyValue(fm.producer) || "Pagina for Obsidian",
	};
}

function clampOutlinePages(items: OutlineItem[], maxPage: number): void {
	for (const item of items) {
		item.pageIndex = Math.min(item.pageIndex, maxPage);
		clampOutlinePages(item.children, maxPage);
	}
}

function drawHeaderFooter(
	page: PDFPage,
	pageHeightPt: number,
	font: PDFFont,
	settings: PaginaSettings,
	layout: PageLayout,
	ctx: VariableContext,
): void {
	const ink = rgb(80 / 255, 80 / 255, 80 / 255);
	const contentLeft = layout.marginLeftMm;
	const contentWidth = layout.contentWidthMm;

	const frameTop = layout.marginTopMm - layout.headerBandMm;
	const frameBottom = layout.marginBottomMm - layout.footerBandMm;
	if (settings.displayHeader) {
		const headerPt = slotFontPt(settings.header.fontSizePx);
		const borderMm = borderExtentMm(settings.header.borderStyle);
		const textY = headerBaselineFromTopMm(headerPt, frameTop);
		drawSlots(
			page,
			pageHeightPt,
			font,
			ink,
			settings.header,
			contentLeft,
			textY,
			contentWidth,
			ctx,
			"down",
		);
		if (borderMm > 0) {
			drawBorderBand(
				page,
				pageHeightPt,
				settings.header.borderStyle,
				settings.header.borderColor,
				contentLeft,
				frameTop + lineMm(headerPt) * layout.headerLines + settings.ruleGapMm,
				contentWidth,
			);
		}
	}
	if (settings.displayFooter) {
		const footerPt = slotFontPt(settings.footer.fontSizePx);
		const borderMm = borderExtentMm(settings.footer.borderStyle);
		const textY = layout.pageHeightMm - footerBaselineFromBottomMm(footerPt, frameBottom);
		if (borderMm > 0) {
			drawBorderBand(
				page,
				pageHeightPt,
				settings.footer.borderStyle,
				settings.footer.borderColor,
				contentLeft,
				layout.pageHeightMm - frameBottom - lineMm(footerPt) * layout.footerLines - settings.ruleGapMm - borderMm,
				contentWidth,
			);
		}
		drawSlots(
			page,
			pageHeightPt,
			font,
			ink,
			settings.footer,
			contentLeft,
			textY,
			contentWidth,
			ctx,
			"up",
		);
	}
}

function drawSlots(
	page: PDFPage,
	pageHeightPt: number,
	font: PDFFont,
	ink: ReturnType<typeof rgb>,
	slots: { left: string; center: string; right: string; datetimeFormat?: string; fontSizePx?: number },
	contentLeftMm: number,
	y: number,
	contentWidthMm: number,
	ctx: VariableContext,
	direction: "down" | "up",
): void {
	const slotCtx = { ...ctx, datetimeFormat: slots.datetimeFormat };
	const fontPt = slotFontPt(slots.fontSizePx);
	const widthOf = (sample: string): number | null => {
		try {
			return font.widthOfTextAtSize(sample, fontPt);
		} catch {
			return null;
		}
	};
	const texts = [slots.left, slots.center, slots.right].map((template) =>
		renderTemplate(template, slotCtx),
	) as [string, string, string];
	const spans = slotSpansForTexts(pt(contentWidthMm), texts, widthOf);
	const aligns = ["left", "center", "right"] as const;
	for (let i = 0; i < aligns.length; i++) {
		const span = spans[i];
		if (!span) continue;
		const align = aligns[i]!;
		const leftMm = contentLeftMm + span.left / PT_PER_MM;
		const widthMm = span.width / PT_PER_MM;
		const anchor =
			align === "left" ? leftMm : align === "center" ? leftMm + widthMm / 2 : leftMm + widthMm;
		drawSlot(page, pageHeightPt, font, ink, texts[i] ?? "", anchor, y, widthMm, align, direction, fontPt);
	}
}

function drawSlot(
	page: PDFPage,
	pageHeightPt: number,
	font: PDFFont,
	ink: ReturnType<typeof rgb>,
	text: string,
	anchorMm: number,
	yMm: number,
	maxWidthMm: number,
	align: "left" | "center" | "right",
	direction: "down" | "up",
	fontPt: number,
): void {
	const printable = winAnsi(text);
	if (!printable) return;
	const size = fontPt;
	const step = lineMm(size);
	const lines = wrapSlotText(
		printable,
		(sample) => {
			try {
				return font.widthOfTextAtSize(sample, size);
			} catch {
				return null;
			}
		},
		pt(maxWidthMm),
	);
	lines.forEach((line, index) => {
		let width = 0;
		try {
			width = font.widthOfTextAtSize(line, size);
		} catch {
			return;
		}
		let x = pt(anchorMm);
		if (align === "center") x = pt(anchorMm) - width / 2;
		if (align === "right") x = pt(anchorMm) - width;
		const lineY = direction === "down" ? yMm + index * step : yMm - index * step;
		try {
			page.drawText(line, {
				x,
				y: pageHeightPt - pt(lineY),
				size,
				font,
				color: ink,
			});
		} catch {
			// The raster fallback uses Helvetica. Skip a line it cannot encode.
		}
	});
}

function winAnsi(text: string): string {
	let out = "";
	for (const ch of text) {
		if (ch.length !== 1) continue;
		const code = ch.charCodeAt(0);
		if (code === 9 || code === 10 || code === 13 || (code >= 32 && code <= 255)) out += ch;
	}
	return out;
}

function suggestedPdfName(file: TFile, timestampFormat: TimestampFormat): string {
	const stamp = timestampFormat !== "none" ? `-${formatTimestamp(timestampFormat)}` : "";
	return `${file.basename}${stamp}.pdf`;
}

function bytesToBase64(data: Uint8Array): string {
	const chunk = 0x2000;
	let binary = "";
	for (let i = 0; i < data.length; i += chunk) {
		binary += String.fromCharCode(...data.subarray(i, i + chunk));
	}
	return btoa(binary);
}

function isShareCancel(error: unknown): boolean {
	if (error instanceof ExportCancelledError) return true;
	if (error instanceof DOMException && error.name === "AbortError") return true;
	const message = error instanceof Error ? error.message : "";
	const lower = message.toLowerCase();
	return lower.includes("cancel") || lower.includes("dismiss") || lower.includes("abort");
}

interface CapacitorFilesystem {
	writeFile: (opts: { path: string; data: string; directory: string }) => Promise<unknown>;
	getUri: (opts: { path: string; directory: string }) => Promise<{ uri: string }>;
}

interface CapacitorShare {
	share: (opts: { title?: string; text?: string; url?: string; files?: string[]; dialogTitle?: string }) => Promise<unknown>;
}

function capacitorPlugins(): { Filesystem?: CapacitorFilesystem; Share?: CapacitorShare } | null {
	const cap = (window as unknown as { Capacitor?: { Plugins?: { Filesystem?: CapacitorFilesystem; Share?: CapacitorShare } } })
		.Capacitor;
	return cap?.Plugins ?? null;
}

async function shareViaCapacitor(fileName: string, data: Uint8Array, dialogTitle: string): Promise<string> {
	const plugins = capacitorPlugins();
	const fs = plugins?.Filesystem;
	const share = plugins?.Share;
	if (!fs || !share) return "";
	const path = fileName;
	await fs.writeFile({ path, data: bytesToBase64(data), directory: "CACHE" });
	const { uri } = await fs.getUri({ path, directory: "CACHE" });
	await share.share({
		title: fileName,
		url: uri,
		files: [uri],
		dialogTitle,
	});
	return uri;
}

async function shareViaWebShare(fileName: string, data: Uint8Array, mime: string): Promise<boolean> {
	const nav = navigator as Navigator & {
		canShare?: (data: ShareData) => boolean;
		share?: (data: ShareData) => Promise<void>;
	};
	if (typeof nav.share !== "function" || typeof File === "undefined") return false;
	const fileObj = new File([copyBuffer(data)], fileName, { type: mime });
	const payload: ShareData = { files: [fileObj], title: fileName };
	if (typeof nav.canShare === "function" && !nav.canShare(payload)) return false;
	await nav.share(payload);
	return true;
}

function downloadViaObjectUrl(fileName: string, data: Uint8Array, mime: string): boolean {
	const blob = new Blob([copyBuffer(data)], { type: mime });
	const url = URL.createObjectURL(blob);
	const a = createEl("a", {
		cls: "pagina-hidden",
		attr: { href: url, download: fileName, rel: "noopener" },
	});
	document.body.appendChild(a);
	a.click();
	window.setTimeout(() => {
		a.remove();
		URL.revokeObjectURL(url);
	}, 2000);
	return true;
}

export async function sharePdfOutsideVault(
	app: App,
	file: TFile,
	data: Uint8Array,
	settings: PaginaSettings,
	onProgress?: PdfProgress,
): Promise<string> {
	const fileName = suggestedPdfName(file, settings.timestampFormat);
	onProgress?.("Pagina: choose where to save…");
	try {
		const capacitorUri = await shareViaCapacitor(fileName, data, "Save PDF");
		if (capacitorUri) return capacitorUri;
		if (await shareViaWebShare(fileName, data, "application/pdf")) return fileName;
		if (downloadViaObjectUrl(fileName, data, "application/pdf")) return fileName;
	} catch (error) {
		if (isShareCancel(error)) throw new ExportCancelledError();
		console.error("Pagina: share outside vault failed", error);
	}

	new Notice("Pagina: share sheet unavailable — saved inside the vault instead.", 8000);
	const outPath = await writePdfToVault(app, file, data, settings.timestampFormat);
	if (settings.openAfterExport) {
		await openExportedPdf(app, outPath);
	}
	return outPath;
}

async function writePdfToVault(
	app: App,
	file: TFile,
	data: Uint8Array,
	timestampFormat: TimestampFormat,
): Promise<string> {
	const folder = file.parent?.path && file.parent.path !== "/" ? file.parent.path : "";
	const stamp = timestampFormat !== "none" ? `-${formatTimestamp(timestampFormat)}` : "";
	const baseName = `${file.basename}${stamp}.pdf`;
	const outPath = folder ? `${folder}/${baseName}` : baseName;

	const existing = app.vault.getAbstractFileByPath(outPath);
	const buffer = data.buffer.slice(data.byteOffset, data.byteOffset + data.byteLength) as ArrayBuffer;
	if (existing instanceof TFile) {
		await app.vault.modifyBinary(existing, buffer);
	} else {
		await app.vault.createBinary(outPath, buffer);
	}
	return outPath;
}

async function openExportedPdf(app: App, path: string): Promise<void> {
	const openDefault = (app as App & { openWithDefaultApp?: (path: string) => Promise<void> })
		.openWithDefaultApp;
	if (typeof openDefault === "function") {
		try {
			await openDefault.call(app, path);
			return;
		} catch {
			/* fall through */
		}
	}
	try {
		const abstract = app.vault.getAbstractFileByPath(path);
		if (abstract instanceof TFile) {
			await app.workspace.getLeaf(false).openFile(abstract);
			return;
		}
	} catch {
		/* ignore */
	}
	new Notice(`Pagina: saved ${path}`);
}
