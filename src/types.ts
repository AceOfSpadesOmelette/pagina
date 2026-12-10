import { normalizeBorderStyle, type HeaderBorderStyle } from "./header-borders";

export interface HeaderFooterSlots {
	left: string;
	center: string;
	right: string;
	borderStyle?: HeaderBorderStyle;
	borderColor?: string;
	textColor?: string;
	/** CSS font-family name. Blank uses the font of the open note. */
	fontFamily?: string;
	/** Running text size in pixels. The default, 9, is the old 6.75pt size. */
	fontSizePx: number;
	/** Applied to a plain {{datetime}}. An explicit {{datetime:FORMAT}} still wins. */
	datetimeFormat?: DatetimeFormat;
}

export type DatetimeFormat =
	| "locale"
	| "EPOCH"
	| "YYYYMMDD"
	| "YYYY-MM-DD"
	| "YYYYMMDD-HHMMSS"
	| "YYYY-MM-DD HH:MM"
	| "YYYY-MM-DD HH:MM:SS";

export const DATETIME_FORMATS: { id: DatetimeFormat; label: string }[] = [
	{ id: "locale", label: "System default" },
	{ id: "EPOCH", label: "EPOCH" },
	{ id: "YYYYMMDD", label: "YYYYMMDD" },
	{ id: "YYYY-MM-DD", label: "YYYY-MM-DD" },
	{ id: "YYYYMMDD-HHMMSS", label: "YYYYMMDD-HHMMSS" },
	{ id: "YYYY-MM-DD HH:MM", label: "YYYY-MM-DD HH:MM" },
	{ id: "YYYY-MM-DD HH:MM:SS", label: "YYYY-MM-DD HH:MM:SS" },
];

export type MaxHeadingLevel = "1" | "2" | "3" | "4" | "5" | "6";

/** Compact keeps each line. Continuous joins text into one run. */
export type CheatSheetDensity = "compact" | "continuous";

/** Body, header, and footer text. 2–512 can be typed; 8–96 is the suggested reading range. */
export const TEXT_PX_MIN = 2;
export const TEXT_PX_MAX = 512;
export const TEXT_PX_SUGGESTED_MIN = 8;
export const TEXT_PX_SUGGESTED_MAX = 96;
export const TEXT_SIZE_DESC = "Pixels, from 2 to 512. Suggested range is 8 to 96 for reading.";
/** Header and footer. 9px is 6.75pt, the size used before this setting. */
export const SLOT_FONT_DEFAULT_PX = 9;
/** Cheat sheet body. 11px is the old 8pt default, rounded. */
export const BODY_FONT_DEFAULT_PX = 11;
/** Point size of the default header and footer, for PDF drawing. */
export const SLOT_FONT_DEFAULT_PT = (SLOT_FONT_DEFAULT_PX * 72) / 96;
export const CHEAT_SHEET_COLUMNS_DEFAULT = 3;

/** Note body line height. 1 is single spacing (the default); 1.5 matches Obsidian's reading view. */
export const LINE_SPACING_MIN = 1;
export const LINE_SPACING_MAX = 2.5;
export const LINE_SPACING_DEFAULT = 1;
/**
 * Gap between paragraphs, list items, and tables, as a multiple of the body text
 * size. 1 keeps Obsidian's proportion at any size; smaller packs the export.
 */
export const BLOCK_SPACING_MIN = 0;
export const BLOCK_SPACING_MAX = 3;
export const BLOCK_SPACING_DEFAULT = 1;

/** Two, three, or four columns in either orientation. */
export function cheatSheetColumnBounds(): { min: number; max: number } {
	return { min: 2, max: 4 };
}

export function cheatSheetColumnChoices(): Record<string, string> {
	const { min, max } = cheatSheetColumnBounds();
	const options: Record<string, string> = {};
	for (let n = min; n <= max; n++) options[String(n)] = String(n);
	return options;
}

export type TimestampFormat = "none" | "EPOCH" | "YYYYMMDD" | "YYYY-MM-DD" | "YYYYMMDD-HHMMSS";

export interface PaginaSettings {
	includeFileNameAsTitle: boolean;
	/** Horizontally center the file-name title. */
	centerNoteTitle: boolean;
	/** Millimetres between the header and the note title. Does not move body headings. */
	noteTitleGapMm: number;
	/** Millimetres between header or footer text and its rule. */
	ruleGapMm: number;
	/** Print the note's properties under the title. */
	showProperties: boolean;
	/** Start a new PDF page at each body H1 (excludes the file-name title). */
	pageBreakBeforeH1: boolean;
	/** Horizontally center body H1s in the PDF (excludes the file-name title). */
	centerH1: boolean;
	/** Underline body H1s in the PDF (excludes the file-name title). */
	underlineH1: boolean;
	pageSize: string;
	customPageWidthMm: number;
	customPageHeightMm: number;
	marginPreset: string;
	customMarginTopMm: number;
	customMarginBottomMm: number;
	customMarginLeftMm: number;
	customMarginRightMm: number;
	downscalePercent: number;
	landscape: boolean;
	/** Columns per page. Orientation is the page setting, not forced. */
	cheatSheet: boolean;
	cheatSheetDensity: CheatSheetDensity;
	/** 2, 3, or 4 columns in either orientation. */
	cheatSheetColumns: number;
	/** Note text size in pixels. Used by the cheat sheet, and by a normal export after it is changed. */
	bodyFontSizePx: number;
	/** False until the body size is edited, so a normal export keeps the note's own font. */
	applyBodyFontSize: boolean;
	/** Line height factor of the note body. */
	lineSpacing: number;
	/** Gap between blocks, as a multiple of the body text size. */
	blockSpacing: number;
	/** Headings use the body size. They stay bold. */
	cheatSheetUniformText: boolean;
	displayHeader: boolean;
	header: HeaderFooterSlots;
	displayFooter: boolean;
	footer: HeaderFooterSlots;
	/** Heading level substituted for {{section}}. */
	sectionHeadingLevel: MaxHeadingLevel;
	/** Contents lines jump to their headings. */
	linkTocEntries: boolean;
	/** Heading text jumps back to the first printed table of contents. */
	linkHeadingText: boolean;
	openAfterExport: boolean;
	printBackground: boolean;
	generateTaggedPDF: boolean;
	maxHeadingLevel: MaxHeadingLevel;
	pdfMetadata: boolean;
	timestampFormat: TimestampFormat;
	/** Show a PDF preview in the export dialog. Off skips the slow raster on phones. */
	enablePreview: boolean;
}

export const DEFAULT_SETTINGS: PaginaSettings = {
	includeFileNameAsTitle: true,
	centerNoteTitle: false,
	noteTitleGapMm: 0,
	ruleGapMm: 0.8,
	showProperties: false,
	pageBreakBeforeH1: false,
	centerH1: false,
	underlineH1: false,
	pageSize: "A4",
	customPageWidthMm: 210,
	customPageHeightMm: 297,
	marginPreset: "Default",
	customMarginTopMm: 18,
	customMarginBottomMm: 18,
	customMarginLeftMm: 23,
	customMarginRightMm: 23,
	downscalePercent: 100,
	landscape: false,
	cheatSheet: false,
	cheatSheetDensity: "compact",
	cheatSheetColumns: CHEAT_SHEET_COLUMNS_DEFAULT,
	bodyFontSizePx: BODY_FONT_DEFAULT_PX,
	applyBodyFontSize: false,
	lineSpacing: LINE_SPACING_DEFAULT,
	blockSpacing: BLOCK_SPACING_DEFAULT,
	cheatSheetUniformText: true,
	displayHeader: false,
	header: {
		left: "",
		center: "{{title}}",
		right: "",
		borderStyle: "none",
		borderColor: "#000000",
		textColor: "#555555",
		fontFamily: "",
		fontSizePx: SLOT_FONT_DEFAULT_PX,
		datetimeFormat: "locale",
	},
	displayFooter: true,
	footer: {
		left: "",
		center: "{{page}} / {{pages}}",
		right: "",
		borderStyle: "none",
		borderColor: "#000000",
		textColor: "#555555",
		fontFamily: "",
		fontSizePx: SLOT_FONT_DEFAULT_PX,
		datetimeFormat: "locale",
	},
	sectionHeadingLevel: "1",
	linkTocEntries: true,
	linkHeadingText: true,
	openAfterExport: true,
	printBackground: true,
	generateTaggedPDF: false,
	maxHeadingLevel: "6",
	pdfMetadata: true,
	timestampFormat: "none",
	enablePreview: true,
};

export function normalizeSettings(raw: unknown): PaginaSettings {
	const data = (raw ?? {}) as Partial<PaginaSettings> & { cheatSheetFontSizePt?: unknown };
	const { cheatSheetFontSizePt: legacyCheatPt, ...rest } = data;
	const level = String(data.maxHeadingLevel ?? DEFAULT_SETTINGS.maxHeadingLevel);
	const maxHeadingLevel = (["1", "2", "3", "4", "5", "6"].includes(level)
		? level
		: "6") as MaxHeadingLevel;

	return {
		...DEFAULT_SETTINGS,
		...rest,
		header: normalizeSlots(DEFAULT_SETTINGS.header, data.header),
		footer: normalizeSlots(DEFAULT_SETTINGS.footer, data.footer),
		downscalePercent: clamp(
			typeof data.downscalePercent === "number" ? data.downscalePercent : DEFAULT_SETTINGS.downscalePercent,
			0,
			200,
		),
		maxHeadingLevel,
		pageBreakBeforeH1: data.pageBreakBeforeH1 ?? DEFAULT_SETTINGS.pageBreakBeforeH1,
		centerNoteTitle: data.centerNoteTitle ?? DEFAULT_SETTINGS.centerNoteTitle,
		noteTitleGapMm: clampTitleGapMm(data.noteTitleGapMm),
		ruleGapMm: clampRuleGapMm(data.ruleGapMm),
		showProperties: data.showProperties === true,
		centerH1: data.centerH1 ?? DEFAULT_SETTINGS.centerH1,
		underlineH1: data.underlineH1 ?? DEFAULT_SETTINGS.underlineH1,
		printBackground: data.printBackground ?? DEFAULT_SETTINGS.printBackground,
		generateTaggedPDF: data.generateTaggedPDF ?? DEFAULT_SETTINGS.generateTaggedPDF,
		pdfMetadata: data.pdfMetadata ?? DEFAULT_SETTINGS.pdfMetadata,
		enablePreview: data.enablePreview ?? DEFAULT_SETTINGS.enablePreview,
		landscape: data.landscape === true,
		cheatSheet: data.cheatSheet === true,
		cheatSheetDensity: data.cheatSheetDensity === "continuous" ? "continuous" : "compact",
		cheatSheetColumns: clampCheatSheetColumns(data.cheatSheetColumns),
		bodyFontSizePx: migratedTextPx(data.bodyFontSizePx, legacyCheatPt, BODY_FONT_DEFAULT_PX),
		applyBodyFontSize: data.applyBodyFontSize === true,
		lineSpacing: clampLineSpacing(data.lineSpacing ?? DEFAULT_SETTINGS.lineSpacing),
		blockSpacing: clampBlockSpacing(data.blockSpacing ?? DEFAULT_SETTINGS.blockSpacing),
		cheatSheetUniformText: data.cheatSheetUniformText ?? DEFAULT_SETTINGS.cheatSheetUniformText,
		sectionHeadingLevel: (["1", "2", "3", "4", "5", "6"].includes(String(data.sectionHeadingLevel))
			? String(data.sectionHeadingLevel)
			: DEFAULT_SETTINGS.sectionHeadingLevel) as MaxHeadingLevel,
		linkTocEntries: data.linkTocEntries ?? DEFAULT_SETTINGS.linkTocEntries,
		linkHeadingText: data.linkHeadingText ?? DEFAULT_SETTINGS.linkHeadingText,
		timestampFormat: (["none", "EPOCH", "YYYYMMDD", "YYYY-MM-DD", "YYYYMMDD-HHMMSS"].includes(
			String(data.timestampFormat),
		)
			? (data.timestampFormat as TimestampFormat)
			: DEFAULT_SETTINGS.timestampFormat),
	};
}

function normalizeSlots(
	defaults: HeaderFooterSlots,
	raw?: Partial<HeaderFooterSlots> & { fontSizePt?: unknown },
): HeaderFooterSlots {
	const source = raw ?? {};
	const { fontSizePt, fontSizePx, ...rest } = source;
	const slots: HeaderFooterSlots = { ...defaults, ...rest };
	slots.borderStyle = normalizeBorderStyle(slots.borderStyle);
	slots.datetimeFormat = normalizeDatetimeFormat(slots.datetimeFormat);
	slots.fontSizePx = migratedTextPx(fontSizePx, fontSizePt, defaults.fontSizePx);
	return slots;
}

function normalizeDatetimeFormat(value: unknown): DatetimeFormat {
	const raw = typeof value === "string" ? value : "locale";
	return DATETIME_FORMATS.some((entry) => entry.id === raw) ? (raw as DatetimeFormat) : "locale";
}

function clamp(n: number, min: number, max: number): number {
	return Math.min(max, Math.max(min, n));
}

export function pxToPt(px: number): number {
	return (px * 72) / 96;
}

export function ptToPx(pt: number): number {
	return Math.round((pt * 96) / 72);
}

/** Whole pixels from 2 to 512. A missing or invalid value uses the fallback. */
export function clampTextPx(value: unknown, fallback: number): number {
	const parsed =
		typeof value === "number"
			? value
			: typeof value === "string" && value.trim() !== ""
				? Number(value)
				: Number.NaN;
	const base = Number.isFinite(parsed) ? Math.round(parsed) : fallback;
	return clamp(base, TEXT_PX_MIN, TEXT_PX_MAX);
}

/** A saved pixel size wins. Otherwise a saved point size converts at 96/72. */
export function migratedTextPx(px: unknown, legacyPt: unknown, fallback: number): number {
	if (px != null && px !== "") return clampTextPx(px, fallback);
	if (legacyPt != null && legacyPt !== "") return clampTextPx(ptToPx(Number(legacyPt)), fallback);
	return fallback;
}

function clampSpacing(value: unknown, fallback: number, min: number, max: number): number {
	const parsed =
		typeof value === "number"
			? value
			: typeof value === "string" && value.trim() !== ""
				? Number(value)
				: Number.NaN;
	if (!Number.isFinite(parsed)) return fallback;
	return clamp(Math.round(parsed * 100) / 100, min, max);
}

/** Note body line height, from 1 (single spacing) to 2.5. */
export function clampLineSpacing(value: unknown): number {
	return clampSpacing(value, LINE_SPACING_DEFAULT, LINE_SPACING_MIN, LINE_SPACING_MAX);
}

/** Block gap as a multiple of the body text size, from 0 to 3. */
export function clampBlockSpacing(value: unknown): number {
	return clampSpacing(value, BLOCK_SPACING_DEFAULT, BLOCK_SPACING_MIN, BLOCK_SPACING_MAX);
}

/** Default millimetres between header or footer text and its rule. */
export const RULE_GAP_DEFAULT_MM = 0.8;

/** Space between header or footer text and its rule. A missing value keeps the default. */
export function clampRuleGapMm(value: unknown): number {
	if (value == null || value === "") return RULE_GAP_DEFAULT_MM;
	const parsed =
		typeof value === "number"
			? value
			: typeof value === "string" && value.trim() !== ""
				? Number(value)
				: Number.NaN;
	if (!Number.isFinite(parsed) || parsed < 0) return 0;
	return Math.round(parsed * 10) / 10;
}

/** Space above the note title. Negative values become 0. */
export function clampTitleGapMm(value: unknown): number {
	const parsed =
		typeof value === "number"
			? value
			: typeof value === "string" && value.trim() !== ""
				? Number(value)
				: Number.NaN;
	if (!Number.isFinite(parsed) || parsed < 0) return 0;
	return Math.round(parsed * 10) / 10;
}

/** PDF point size for a stored pixel size. */
export function slotFontPt(px: unknown): number {
	return pxToPt(clampTextPx(px, SLOT_FONT_DEFAULT_PX));
}

export function clampCheatSheetColumns(value: unknown): number {
	const { min, max } = cheatSheetColumnBounds();
	const parsed = typeof value === "number" ? value : typeof value === "string" ? Number(value) : NaN;
	const n = Number.isFinite(parsed) ? Math.round(parsed) : CHEAT_SHEET_COLUMNS_DEFAULT;
	return clamp(n, min, max);
}
