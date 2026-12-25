"use strict";
var __importDefault = (this && this.__importDefault) || function (mod) {
    return (mod && mod.__esModule) ? mod : { "default": mod };
};
Object.defineProperty(exports, "__esModule", { value: true });
exports.TibberWeeklyForecast = exports.WEEKLY_FORECAST_URLS = exports.WEEKLY_FORECAST_CHANNEL = exports.WEEKLY_FORECAST_TIMEOUT_MS = exports.WEEKLY_FORECAST_INTERVAL_MS = void 0;
exports.normalizeWeeklyForecastMarket = normalizeWeeklyForecastMarket;
exports.decodeFlattenedData = decodeFlattenedData;
exports.richTextToPlainText = richTextToPlainText;
exports.parseWeeklyForecastPage = parseWeeklyForecastPage;
const axios_1 = __importDefault(require("axios"));
const projectUtils_js_1 = require("./projectUtils.js");
exports.WEEKLY_FORECAST_INTERVAL_MS = 6 * 60 * 60 * 1000;
exports.WEEKLY_FORECAST_TIMEOUT_MS = 15_000;
exports.WEEKLY_FORECAST_CHANNEL = "WeeklyForecast";
exports.WEEKLY_FORECAST_URLS = {
    de: "https://tibber.com/de/strompreisentwicklung",
    nl: "https://tibber.com/nl/stroomprijsprognose",
    no: "https://tibber.com/no/stromprisprognose",
    se: "https://tibber.com/se/elprisprognos",
};
function normalizeWeeklyForecastMarket(value) {
    const market = typeof value === "string" ? value.trim().toLowerCase() : "";
    return market === "nl" || market === "no" || market === "se" ? market : "de";
}
function isObject(value) {
    return typeof value === "object" && value !== null && !Array.isArray(value);
}
function decodeFlattenedData(flat) {
    const memo = new Map();
    const indexOf = (value) => (typeof value === "string" && /^-?\d+$/.test(value) ? Number(value) : undefined);
    const hydrate = (index, depth) => {
        if (index < 0 || index >= flat.length || depth > 200) {
            return undefined;
        }
        if (memo.has(index)) {
            return memo.get(index);
        }
        const value = flat[index];
        if (Array.isArray(value)) {
            const arr = [];
            memo.set(index, arr);
            for (const item of value) {
                const ref = indexOf(item);
                arr.push(ref === undefined ? item : hydrate(ref, depth + 1));
            }
            return arr;
        }
        if (isObject(value)) {
            const obj = {};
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
const NAMED_ENTITIES = {
    amp: "&",
    lt: "<",
    gt: ">",
    quot: '"',
    apos: "'",
    nbsp: " ",
};
function cleanText(text) {
    return text.replace(/&(#x[0-9a-f]+|#\d+|[a-z]+);/gi, (match, entity) => {
        if (entity[0] === "#") {
            const code = entity[1].toLowerCase() === "x" ? parseInt(entity.slice(2), 16) : parseInt(entity.slice(1), 10);
            return Number.isFinite(code) && code > 0 && code <= 0x10ffff ? String.fromCodePoint(code) : match;
        }
        return NAMED_ENTITIES[entity.toLowerCase()] ?? match;
    });
}
function normalizeText(text) {
    return cleanText(text)
        .replace(/\r/g, "")
        .replace(/\u00a0/g, " ")
        .split("\n")
        .map(line => line.replace(/[ \t]+/g, " ").trim())
        .join("\n")
        .replace(/\n{3,}/g, "\n\n")
        .trim();
}
function richTextToPlainText(node, depth = 0) {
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
function readBlocks(root) {
    if (!isObject(root)) {
        return [];
    }
    const responses = isObject(root.responses) ? root.responses : root;
    const presentation = isObject(responses.presentation) ? responses.presentation : responses;
    const fields = isObject(presentation.fields) ? presentation.fields : presentation;
    const blocks = Array.isArray(fields.blocks) ? fields.blocks : [];
    const result = [];
    for (const block of blocks) {
        if (!isObject(block) || !isObject(block.fields)) {
            continue;
        }
        const f = block.fields;
        const sys = isObject(block.sys) ? block.sys : {};
        const contentType = isObject(sys.contentType) && isObject(sys.contentType.sys) && typeof sys.contentType.sys.id === "string" ? sys.contentType.sys.id : "";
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
const TEXT_BLOCK_TYPES = new Set(["Core/CenteredText+Media", "Core/Media+Text", "Core/Text+Media"]);
const MARKETING_META = /\b(app|banner|faq|promo|cta|calculator|high prices|norgespris)\b/i;
function isTextBlock(block) {
    return TEXT_BLOCK_TYPES.has(block.type) || (block.contentType === "cta" && block.type.startsWith("Core/"));
}
function isMarketingBlock(block) {
    return !isTextBlock(block) || block.hasCta || MARKETING_META.test(block.metaTitle);
}
function extractNextData(html) {
    const match = /<script[^>]*\bid=["']__NEXT_DATA__["'][^>]*>([\s\S]*?)<\/script>/i.exec(html);
    if (!match) {
        return undefined;
    }
    try {
        return JSON.parse(match[1]);
    }
    catch {
        return undefined;
    }
}
function readPageData(nextData) {
    if (!isObject(nextData) || !isObject(nextData.props) || !isObject(nextData.props.pageProps)) {
        return undefined;
    }
    const data = nextData.props.pageProps.data;
    if (typeof data === "string") {
        try {
            const flat = JSON.parse(data);
            return Array.isArray(flat) ? decodeFlattenedData(flat) : flat;
        }
        catch {
            return undefined;
        }
    }
    if (Array.isArray(data)) {
        return decodeFlattenedData(data);
    }
    return data;
}
function latestTimestamp(values) {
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
function parseWeeklyForecastPage(html) {
    if (typeof html !== "string" || html.length === 0) {
        return undefined;
    }
    const blocks = readBlocks(readPageData(extractNextData(html)));
    const summaryIndex = blocks.findIndex(block => block.type === "Core/CenteredText+Media" && block.contentType !== "hero" && !!(block.title || block.text));
    if (summaryIndex < 0) {
        return undefined;
    }
    const summaryBlock = blocks[summaryIndex];
    const details = [];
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
class TibberWeeklyForecast extends projectUtils_js_1.ProjectUtils {
    timer;
    running = false;
    stopped = false;
    lastWarning = "";
    market;
    userAgent;
    constructor(adapter, userAgent = "") {
        super(adapter);
        this.market = normalizeWeeklyForecastMarket(adapter.config.WeeklyForecastMarket);
        this.userAgent = userAgent;
    }
    async start() {
        if (this.adapter.config.UseWeeklyForecast !== true) {
            return;
        }
        this.stopped = false;
        if (this.timer === undefined) {
            this.timer = this.adapter.setInterval(() => {
                void this.update();
            }, exports.WEEKLY_FORECAST_INTERVAL_MS);
        }
        await this.update();
    }
    stop() {
        this.stopped = true;
        if (this.timer !== undefined) {
            this.adapter.clearInterval(this.timer);
            this.timer = undefined;
        }
    }
    async update() {
        if (this.running) {
            return false;
        }
        this.running = true;
        const url = exports.WEEKLY_FORECAST_URLS[this.market];
        try {
            const response = await axios_1.default.get(url, {
                timeout: exports.WEEKLY_FORECAST_TIMEOUT_MS,
                responseType: "text",
                headers: {
                    Accept: "text/html",
                    ...(this.userAgent ? { "User-Agent": this.userAgent } : {}),
                },
                transformResponse: [(data) => data],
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
        }
        catch (error) {
            const status = axios_1.default.isAxiosError(error) ? error.response?.status : undefined;
            const reason = status !== undefined ? `HTTP ${status}` : error instanceof Error ? error.message : String(error);
            this.warnOnce(`Weekly price forecast: download of ${url} failed (${reason})`);
            return false;
        }
        finally {
            this.running = false;
        }
    }
    async writeForecast(forecast, url) {
        const channel = exports.WEEKLY_FORECAST_CHANNEL;
        await this.checkAndSetChannel(channel, "Tibber weekly price forecast");
        await this.checkAndSetValue(`${channel}.Title`, forecast.title, "Heading of Tibber's weekly price forecast", "text");
        await this.checkAndSetValue(`${channel}.Summary`, forecast.summary, "Short summary of Tibber's weekly price forecast", "text");
        await this.checkAndSetValue(`${channel}.Text`, forecast.text, "Full text of Tibber's weekly price forecast", "text");
        await this.checkAndSetValue(`${channel}.UpdatedAt`, forecast.updatedAt, "Last change of the forecast text on the Tibber website (CMS updatedAt)", "date");
        await this.checkAndSetValue(`${channel}.SourceUrl`, url, "Tibber website page of the weekly price forecast", "url");
    }
    warnOnce(message) {
        if (message !== this.lastWarning) {
            this.adapter.log.warn(message);
            this.lastWarning = message;
        }
        else {
            this.adapter.log.debug(message);
        }
    }
}
exports.TibberWeeklyForecast = TibberWeeklyForecast;
//# sourceMappingURL=weeklyForecast.js.map