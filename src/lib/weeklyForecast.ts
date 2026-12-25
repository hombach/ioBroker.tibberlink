import axios from "axios";
import type * as utils from "@iobroker/adapter-core";
import { ProjectUtils } from "./projectUtils.js";

/** Refresh interval of the weekly forecast text (the page is updated about once a week). */
export const WEEKLY_FORECAST_INTERVAL_MS = 6 * 60 * 60 * 1000;
/** Timeout for downloading the forecast page. */
export const WEEKLY_FORECAST_TIMEOUT_MS = 15_000;
/** Top-level channel of the forecast states (country-wide forecast, not per home). */
export const WEEKLY_FORECAST_CHANNEL = "WeeklyForecast";

/** Tibber markets that publish a weekly price forecast page. */
export type WeeklyForecastMarket = "de" | "nl" | "no" | "se";

/** Public Tibber pages with the editorial weekly price forecast. */
export const WEEKLY_FORECAST_URLS: Record<WeeklyForecastMarket, string> = {
	de: "https://tibber.com/de/strompreisentwicklung",
	nl: "https://tibber.com/nl/stroomprijsprognose",
	no: "https://tibber.com/no/stromprisprognose",
	se: "https://tibber.com/se/elprisprognos",
};

/** Extracted weekly forecast. */
export interface WeeklyForecast {
	/** Heading of the weekly summary, e.g. "Prognose für Kalenderwoche 52". */
	title: string;
	/** Short weekly summary below the heading. */
	summary: string;
	/** Full forecast text (details, reasons, conclusion), sections separated by blank lines. */
	text: string;
	/** Latest CMS updatedAt of the forecast blocks (ISO 8601), empty if unknown. */
	updatedAt: string;
}

/**
 * Returns the supported market for a configured value (unknown or missing values fall back to "de").
 *
 * @param value - Configured market.
 * @returns Supported market code.
 */
export function normalizeWeeklyForecastMarket(value: unknown): WeeklyForecastMarket {
	const market = typeof value === "string" ? value.trim().toLowerCase() : "";
	return market === "nl" || market === "no" || market === "se" ? market : "de";
}

type Json = Record<string, unknown>;

/**
 * Checks whether a value is a plain object.
 *
 * @param value - Value to check.
 * @returns true for non-null, non-array objects.
 */
function isObject(value: unknown): value is Json {
	return typeof value === "object" && value !== null && !Array.isArray(value);
}

/**
 * Decodes the flattened reference array used by Tibber's Next.js pages (pageProps.data is a JSON string).
 * Objects store their values and arrays their items as indices into the flat array (numeric strings);
 * plain numbers are literal values (e.g. publishedVersion). Shared references are kept, cycles included.
 *
 * @param flat - Parsed flat array.
 * @returns Decoded root value, or undefined if the root is missing.
 */
export function decodeFlattenedData(flat: unknown[]): unknown {
	const memo = new Map<number, unknown>();
	const indexOf = (value: unknown): number | undefined => (typeof value === "string" && /^-?\d+$/.test(value) ? Number(value) : undefined);
	const hydrate = (index: number, depth: number): unknown => {
		if (index < 0 || index >= flat.length || depth > 200) {
			return undefined;
		}
		if (memo.has(index)) {
			return memo.get(index);
		}
		const value = flat[index];
		if (Array.isArray(value)) {
			const arr: unknown[] = [];
			memo.set(index, arr);
			for (const item of value) {
				const ref = indexOf(item);
				arr.push(ref === undefined ? item : hydrate(ref, depth + 1));
			}
			return arr;
		}
		if (isObject(value)) {
			const obj: Json = {};
			memo.set(index, obj);
			for (const [key, item] of Object.entries(value)) {
				const ref = indexOf(item);
				obj[key] = ref === undefined ? item : hydrate(ref, depth + 1);
			}
			return obj;
		}
		return value;
	};
	return flat.length > 0 ? hydrate(0, 0) : undefined;
}

/** Named HTML entities that may appear in CMS text. */
const NAMED_ENTITIES: Record<string, string> = {
	amp: "&",
	lt: "<",
	gt: ">",
	quot: '"',
	apos: "'",
	nbsp: " ",
};

/**
 * Decodes HTML entities and removes HTML tags from a text.
 *
 * @param text - Raw text.
 * @returns Clean plain text.
 */
function cleanText(text: string): string {
	// decode entities; encoded markup (&lt;b&gt;) stays visible text
	return text.replace(/&(#x[0-9a-f]+|#\d+|[a-z]+);/gi, (match, entity: string) => {
		if (entity[0] === "#") {
			const code = entity[1].toLowerCase() === "x" ? parseInt(entity.slice(2), 16) : parseInt(entity.slice(1), 10);
			return Number.isFinite(code) && code > 0 && code <= 0x10ffff ? String.fromCodePoint(code) : match;
		}
		return NAMED_ENTITIES[entity.toLowerCase()] ?? match;
	});
}

/**
 * Normalizes whitespace of a plain text: trims lines, collapses spaces and limits blank lines to one.
 *
 * @param text - Text to normalize.
 * @returns Normalized text.
 */
function normalizeText(text: string): string {
	return cleanText(text)
		.replace(/\r/g, "")
		.replace(/\u00a0/g, " ")
		.split("\n")
		.map(line => line.replace(/[ \t]+/g, " ").trim())
		.join("\n")
		.replace(/\n{3,}/g, "\n\n")
		.trim();
}

/**
 * Converts a Contentful rich-text node (or a plain string) to plain text.
 * Paragraphs become separate blocks, list items get a "- " prefix.
 *
 * @param node - Rich-text node or string.
 * @param depth - Recursion depth guard.
 * @returns Plain text.
 */
export function richTextToPlainText(node: unknown, depth = 0): string {
	if (typeof node === "string") {
		return node;
	}
	if (depth > 50 || !isObject(node)) {
		return "";
	}
	if (node.nodeType === "text") {
		return typeof node.value === "string" ? node.value : "";
	}
	const children = Array.isArray(node.content) ? node.content : [];
	const type = typeof node.nodeType === "string" ? node.nodeType : "";
	if (type === "unordered-list" || type === "ordered-list") {
		return `${children
			.map(child => richTextToPlainText(child, depth + 1).trim())
			.filter(Boolean)
			.join("\n")}\n\n`;
	}
	if (type === "list-item") {
		const inner = children
			.map(child => richTextToPlainText(child, depth + 1))
			.join("")
			.replace(/\s*\n\s*/g, " ")
			.trim();
		return inner ? `- ${inner}` : "";
	}
	const inner = children.map(child => richTextToPlainText(child, depth + 1)).join("");
	if (type === "paragraph" || type.startsWith("heading-") || type === "blockquote") {
		return `${inner}\n\n`;
	}
	if (type === "hr") {
		return "\n";
	}
	return inner;
}

/** A CMS block of the forecast page, reduced to the fields used here. */
interface ForecastBlock {
	/** Layout type, e.g. "Core/CenteredText+Media". */
	type: string;
	/** Content type id, e.g. "cta", "hero", "list". */
	contentType: string;
	/** Internal editorial name. */
	metaTitle: string;
	/** Visible heading. */
	title: string;
	/** Plain text of the block body. */
	text: string;
	/** CMS updatedAt. */
	updatedAt: string;
	/** true if the block has a call-to-action button (typical for marketing blocks). */
	hasCta: boolean;
}

/**
 * Reads the blocks of the page presentation from decoded page data.
 *
 * @param root - Decoded page data.
 * @returns Blocks in page order.
 */
function readBlocks(root: unknown): ForecastBlock[] {
	if (!isObject(root)) {
		return [];
	}
	const responses = isObject(root.responses) ? root.responses : root;
	const presentation = isObject(responses.presentation) ? responses.presentation : responses;
	const fields = isObject(presentation.fields) ? presentation.fields : presentation;
	const blocks = Array.isArray(fields.blocks) ? fields.blocks : [];
	const result: ForecastBlock[] = [];
	for (const block of blocks) {
		if (!isObject(block) || !isObject(block.fields)) {
			continue; // unresolved references or unknown entries
		}
		const f = block.fields;
		const sys = isObject(block.sys) ? block.sys : {};
		const contentType =
			isObject(sys.contentType) && isObject(sys.contentType.sys) && typeof sys.contentType.sys.id === "string" ? sys.contentType.sys.id : "";
		result.push({
			type: typeof f.type === "string" ? f.type : "",
			contentType,
			metaTitle: typeof f.metaTitle === "string" ? f.metaTitle : "",
			title: typeof f.title === "string" ? normalizeText(f.title) : "",
			text: normalizeText(richTextToPlainText(f.text ?? f.body ?? f.content)),
			updatedAt: typeof sys.updatedAt === "string" ? sys.updatedAt : "",
			hasCta: typeof f.primaryCtaText === "string" && f.primaryCtaText.trim().length > 0,
		});
	}
	return result;
}

/** Layout types of the text blocks used for the weekly forecast. */
const TEXT_BLOCK_TYPES = new Set(["Core/CenteredText+Media", "Core/Media+Text", "Core/Text+Media"]);
/** Editorial names of blocks that are marketing, not forecast content. */
const MARKETING_META = /\b(app|banner|faq|promo|cta|calculator|high prices|norgespris)\b/i;

/**
 * Checks whether a block is a text block that can contain forecast content.
 *
 * @param block - Block to check.
 * @returns true for text/media blocks.
 */
function isTextBlock(block: ForecastBlock): boolean {
	return TEXT_BLOCK_TYPES.has(block.type) || (block.contentType === "cta" && block.type.startsWith("Core/"));
}

/**
 * Checks whether a block is marketing content that ends the forecast section.
 *
 * @param block - Block to check.
 * @returns true for marketing blocks.
 */
function isMarketingBlock(block: ForecastBlock): boolean {
	// forecast detail blocks have no call-to-action button; marketing blocks (e.g. the app promo) usually do
	return !isTextBlock(block) || block.hasCta || MARKETING_META.test(block.metaTitle);
}

/**
 * Extracts the JSON of the __NEXT_DATA__ script from a page.
 *
 * @param html - Page HTML.
 * @returns Parsed __NEXT_DATA__, or undefined if missing or invalid.
 */
function extractNextData(html: string): unknown {
	const match = /<script[^>]*\bid=["']__NEXT_DATA__["'][^>]*>([\s\S]*?)<\/script>/i.exec(html);
	if (!match) {
		return undefined;
	}
	try {
		return JSON.parse(match[1]);
	} catch {
		return undefined;
	}
}

/**
 * Returns the page data of __NEXT_DATA__, decoding the flattened format if necessary.
 *
 * @param nextData - Parsed __NEXT_DATA__.
 * @returns Decoded page data or undefined.
 */
function readPageData(nextData: unknown): unknown {
	if (!isObject(nextData) || !isObject(nextData.props) || !isObject(nextData.props.pageProps)) {
		return undefined;
	}
	const data = nextData.props.pageProps.data;
	if (typeof data === "string") {
		try {
			const flat: unknown = JSON.parse(data);
			return Array.isArray(flat) ? decodeFlattenedData(flat) : flat;
		} catch {
			return undefined;
		}
	}
	if (Array.isArray(data)) {
		return decodeFlattenedData(data);
	}
	return data;
}

/**
 * Returns the latest valid ISO timestamp.
 *
 * @param values - Timestamps.
 * @returns Latest timestamp or empty string.
 */
function latestTimestamp(values: string[]): string {
	let best = "";
	let bestMs = -Infinity;
	for (const value of values) {
		const ms = Date.parse(value);
		if (Number.isFinite(ms) && ms > bestMs) {
			bestMs = ms;
			best = value;
		}
	}
	return best;
}

/**
 * Parses Tibber's weekly price forecast page.
 *
 * The forecast consists of the first centered text block after the hero (heading + short summary) and the
 * following text/media blocks until the first marketing block (app promo, banners, FAQ, lists, ...).
 *
 * @param html - HTML of the forecast page.
 * @returns Forecast, or undefined if the page does not contain a recognizable forecast.
 */
export function parseWeeklyForecastPage(html: string): WeeklyForecast | undefined {
	if (typeof html !== "string" || html.length === 0) {
		return undefined;
	}
	const blocks = readBlocks(readPageData(extractNextData(html)));
	const summaryIndex = blocks.findIndex(block => block.type === "Core/CenteredText+Media" && block.contentType !== "hero" && !!(block.title || block.text));
	if (summaryIndex < 0) {
		return undefined;
	}
	const summaryBlock = blocks[summaryIndex];
	const details: ForecastBlock[] = [];
	for (let i = summaryIndex + 1; i < blocks.length; i++) {
		const block = blocks[i];
		if (isMarketingBlock(block)) {
			break;
		}
		if (block.title || block.text) {
			details.push(block);
		}
	}
	const sections = details.map(block => [block.title, block.text].filter(Boolean).join("\n\n"));
	if (sections.length === 0 && summaryBlock.text) {
		sections.push(summaryBlock.text);
	}
	const title = summaryBlock.title;
	const summary = summaryBlock.text;
	const text = sections.join("\n\n").trim();
	if (!title && !summary && !text) {
		return undefined;
	}
	return {
		title,
		summary,
		text,
		updatedAt: latestTimestamp([summaryBlock, ...details].map(block => block.updatedAt)),
	};
}

/**
 * Downloads and publishes Tibber's weekly price forecast text as states below "WeeklyForecast".
 * Optional feature (UseWeeklyForecast); failures are logged and never affect the price polling.
 */
export class TibberWeeklyForecast extends ProjectUtils {
	private timer: ioBroker.Interval | undefined;
	private running = false;
	private stopped = false;
	private lastWarning = "";
	private readonly market: WeeklyForecastMarket;
	private readonly userAgent: string;

	/**
	 * constructor
	 *
	 * @param adapter - ioBroker adapter instance
	 * @param userAgent - User-Agent header for the download (optional)
	 */
	constructor(adapter: utils.AdapterInstance, userAgent = "") {
		super(adapter);
		this.market = normalizeWeeklyForecastMarket(adapter.config.WeeklyForecastMarket);
		this.userAgent = userAgent;
	}

	/**
	 * Starts the feature if enabled: fetches once and then every 6 hours. Does nothing if disabled.
	 *
	 * @returns Resolves when the first fetch is done (or immediately if disabled).
	 */
	async start(): Promise<void> {
		if (this.adapter.config.UseWeeklyForecast !== true) {
			return;
		}
		this.stopped = false;
		if (this.timer === undefined) {
			this.timer = this.adapter.setInterval(() => {
				void this.update();
			}, WEEKLY_FORECAST_INTERVAL_MS);
		}
		await this.update();
	}

	/**
	 * Stops the periodic refresh (called on adapter unload).
	 */
	stop(): void {
		this.stopped = true;
		if (this.timer !== undefined) {
			this.adapter.clearInterval(this.timer);
			this.timer = undefined;
		}
	}

	/**
	 * Fetches the forecast page and writes the states. Never throws.
	 *
	 * @returns true if the states were updated.
	 */
	async update(): Promise<boolean> {
		if (this.running) {
			return false;
		}
		this.running = true;
		const url = WEEKLY_FORECAST_URLS[this.market];
		try {
			const response = await axios.get<string>(url, {
				timeout: WEEKLY_FORECAST_TIMEOUT_MS,
				responseType: "text",
				headers: {
					Accept: "text/html",
					...(this.userAgent ? { "User-Agent": this.userAgent } : {}),
				},
				transformResponse: [(data: unknown): unknown => data],
			});
			const html = typeof response.data === "string" ? response.data : "";
			const forecast = parseWeeklyForecastPage(html);
			if (!forecast) {
				this.warnOnce(`Weekly price forecast: no forecast text found on ${url} - Tibber may have changed the page`);
				return false;
			}
			if (this.stopped) {
				return false;
			}
			await this.writeForecast(forecast, url);
			this.lastWarning = "";
			this.adapter.log.debug(`Weekly price forecast (${this.market}) updated: ${forecast.title}`);
			return true;
		} catch (error: unknown) {
			const status = axios.isAxiosError(error) ? error.response?.status : undefined;
			const reason = status !== undefined ? `HTTP ${status}` : error instanceof Error ? error.message : String(error);
			this.warnOnce(`Weekly price forecast: download of ${url} failed (${reason})`);
			return false;
		} finally {
			this.running = false;
		}
	}

	/**
	 * Creates the channel and states and writes the forecast (write-on-change).
	 *
	 * @param forecast - Parsed forecast.
	 * @param url - Source URL.
	 */
	private async writeForecast(forecast: WeeklyForecast, url: string): Promise<void> {
		const channel = WEEKLY_FORECAST_CHANNEL;
		await this.checkAndSetChannel(channel, "Tibber weekly price forecast");
		await this.checkAndSetValue(`${channel}.Title`, forecast.title, "Heading of Tibber's weekly price forecast", "text");
		await this.checkAndSetValue(`${channel}.Summary`, forecast.summary, "Short summary of Tibber's weekly price forecast", "text");
		await this.checkAndSetValue(`${channel}.Text`, forecast.text, "Full text of Tibber's weekly price forecast", "text");
		await this.checkAndSetValue(
			`${channel}.UpdatedAt`,
			forecast.updatedAt,
			"Last change of the forecast text on the Tibber website (CMS updatedAt)",
			"date",
		);
		await this.checkAndSetValue(`${channel}.SourceUrl`, url, "Tibber website page of the weekly price forecast", "url");
	}

	/**
	 * Logs a warning, but not the same warning again on every refresh.
	 *
	 * @param message - Warning text.
	 */
	private warnOnce(message: string): void {
		if (message !== this.lastWarning) {
			this.adapter.log.warn(message);
			this.lastWarning = message;
		} else {
			this.adapter.log.debug(message);
		}
	}
}
