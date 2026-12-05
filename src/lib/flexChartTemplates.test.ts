import assert from "node:assert";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { type IHomeInfo, enCalcType } from "./projectUtils.ts";
import { createMockAdapter, drainMicrotasks, injectState, TEST_PRICES, type MockStore } from "./testHelpers.test.ts";
import { TibberCharts } from "./tibberCharts.ts";

const REPO_ROOT = process.cwd();
const SUPPORTED_PLACEHOLDERS = ["%%seriesData%%", "%%CalcChannelsData%%"] as const;
const HOME = "test-home-1";

const HOME_INFO: IHomeInfo = {
	ID: HOME,
	NameInApp: "Test Home",
	RealTime: false,
	FeedActive: false,
	PriceDataPollActive: true,
};

function readRepoFile(...parts: string[]): string {
	return readFileSync(join(REPO_ROOT, ...parts), "utf8");
}

function extractPlaceholders(text: string): string[] {
	return [...new Set(text.match(/%%[^%]+%%/g) ?? [])];
}

/**
 * Pull the first fenced code block out of a documentation markdown file.
 */
function extractMarkdownCodeBlock(markdown: string): string {
	const match = markdown.match(/```(?:typescript|ts|javascript|js)?\s*([\s\S]*?)```/);
	assert.ok(match, "expected a fenced code block in the markdown file");
	return match[1].trim();
}

/**
 * FlexCharts templates are JavaScript object literals (comments, functions, unquoted keys),
 * not strict JSON. Evaluate them the same way a JS-capable chart host would.
 */
function evaluateChartOption(source: string): Record<string, unknown> {
	const trimmed = source.trim().replace(/;\s*$/, "");
	const option = new Function(`"use strict"; return (${trimmed});`)() as unknown;
	assert.ok(option !== null && typeof option === "object", "chart option must evaluate to an object");
	return option as Record<string, unknown>;
}

function adminDefaultTemplate(): string {
	const config = JSON.parse(readRepoFile("admin", "jsonConfig.json")) as {
		items: { _GraphsTab: { items: { FlexGraphJSON: { default: string } } } };
	};
	return config.items._GraphsTab.items.FlexGraphJSON.default;
}

function makeCharts(flexGraphJSON: string, extraConfig: Record<string, unknown> = {}): { charts: TibberCharts; store: MockStore } {
	const { adapter, store } = createMockAdapter({
		FlexGraphJSON: flexGraphJSON,
		// Omit past/future cut-off so TEST_PRICES (2023) are not filtered out as too old.
		UseCalculator: false,
		CalculatorList: [],
		...extraConfig,
	});
	injectState(store, `Homes.${HOME}.PricesToday.json`, JSON.stringify(TEST_PRICES));
	injectState(store, `Homes.${HOME}.PricesTomorrow.json`, JSON.stringify([]));
	return { charts: new TibberCharts(adapter), store };
}

async function renderTemplate(flexGraphJSON: string, extraConfig: Record<string, unknown> = {}): Promise<string> {
	const { charts, store } = makeCharts(flexGraphJSON, extraConfig);
	await charts.generateFlexChartJSONAllHomes([HOME_INFO]);
	await drainMicrotasks();
	const result = store.states[`Homes.${HOME}.PricesTotal.jsonFlexCharts`];
	assert.strictEqual(typeof result, "string");
	assert.ok((result as string).length > 0, "expected a rendered FlexCharts string");
	return result as string;
}

function assertOnlySupportedPlaceholders(source: string, label: string): void {
	const found = extractPlaceholders(source);
	const unexpected = found.filter(p => !SUPPORTED_PLACEHOLDERS.includes(p as (typeof SUPPORTED_PLACEHOLDERS)[number]));
	assert.deepStrictEqual(unexpected, [], `${label} uses unsupported placeholders: ${unexpected.join(", ")}`);
}

// ── placeholder inventory ──────────────────────────────────────────────────

describe("FlexCharts templates – placeholder inventory", () => {
	it("admin default FlexGraphJSON only uses supported placeholders", () => {
		const def = adminDefaultTemplate();
		assert.ok(def.includes("%%seriesData%%"));
		assert.ok(def.includes("%%CalcChannelsData%%"));
		assertOnlySupportedPlaceholders(def, "admin FlexGraphJSON default");
	});

	it("TemplateFlexChart01.md only uses supported placeholders", () => {
		const body = extractMarkdownCodeBlock(readRepoFile("docu", "TemplateFlexChart01.md"));
		assert.ok(body.includes("%%seriesData%%"));
		assert.ok(body.includes("%%CalcChannelsData%%"));
		assertOnlySupportedPlaceholders(body, "TemplateFlexChart01.md");
	});

	it("TemplateFlexChart02.md only uses supported placeholders", () => {
		const body = extractMarkdownCodeBlock(readRepoFile("docu", "TemplateFlexChart02.md"));
		assert.ok(body.includes("%%seriesData%%"));
		assert.ok(body.includes("%%CalcChannelsData%%"));
		assertOnlySupportedPlaceholders(body, "TemplateFlexChart02.md");
	});
});

// ── test/fixtures/DemoE-Charts.txt (static historical sample, not a current template) ────

describe("test/fixtures/DemoE-Charts.txt – static sample", () => {
	const source = readRepoFile("test", "fixtures", "DemoE-Charts.txt");

	it("has no FlexCharts placeholders (it is a filled snapshot, not a template)", () => {
		assert.deepStrictEqual(extractPlaceholders(source), []);
	});

	it("evaluates as a JavaScript ECharts option", () => {
		const option = evaluateChartOption(source);
		const xAxis = option.xAxis as Record<string, unknown>;
		const yAxis = option.yAxis as Record<string, unknown>;
		const series = option.series as Array<Record<string, unknown>>;

		assert.strictEqual(xAxis.type, "category");
		assert.ok(Array.isArray(xAxis.data));
		assert.strictEqual((xAxis.data as unknown[]).length, 25);
		assert.strictEqual(yAxis.type, "value");
		assert.ok(Array.isArray(series) && series.length >= 1);
		assert.strictEqual(series[0].type, "line");
		assert.ok(Array.isArray(series[0].data));
		assert.strictEqual((series[0].data as unknown[]).length, 25);
		for (const value of series[0].data as unknown[]) {
			assert.strictEqual(typeof value, "number");
		}
	});
});

// ── official templates rendered by TibberCharts ────────────────────────────

describe("FlexCharts official templates – render through TibberCharts", () => {
	it("renders Template 01 to an evaluable option with [timestamp, price] series data", async () => {
		const template = extractMarkdownCodeBlock(readRepoFile("docu", "TemplateFlexChart01.md"));
		const rendered = await renderTemplate(template);

		assert.ok(!rendered.includes("%%seriesData%%"));
		assert.ok(!rendered.includes("%%CalcChannelsData%%"));

		const option = evaluateChartOption(rendered);
		const xAxis = option.xAxis as Record<string, unknown>;
		const series = option.series as Array<Record<string, unknown>>;
		assert.strictEqual(xAxis.type, "time");
		assert.ok(Array.isArray(series) && series.length >= 1);
		const data = series[0].data as unknown[];
		// 8 slots + 1 duplicated final slot
		assert.strictEqual(data.length, 9);
		for (const point of data) {
			assert.ok(Array.isArray(point) && point.length === 2);
			assert.strictEqual(typeof (point as unknown[])[0], "number");
			assert.strictEqual(typeof (point as unknown[])[1], "number");
		}
	});

	it("renders Template 02 to an evaluable option with [timestamp, price] series data", async () => {
		const template = extractMarkdownCodeBlock(readRepoFile("docu", "TemplateFlexChart02.md"));
		const rendered = await renderTemplate(template);

		assert.ok(!rendered.includes("%%seriesData%%"));
		assert.ok(!rendered.includes("%%CalcChannelsData%%"));

		const option = evaluateChartOption(rendered);
		const series = option.series as Array<Record<string, unknown>>;
		assert.ok(Array.isArray(series) && series.length >= 1);
		const data = series[0].data as unknown[];
		assert.strictEqual(data.length, 9);
		assert.ok(Array.isArray(data[0]) && (data[0] as unknown[]).length === 2);
	});

	it("renders Template 01 with a calculator channel into named mark areas", async () => {
		const template = extractMarkdownCodeBlock(readRepoFile("docu", "TemplateFlexChart01.md"));
		const outputJSON = TEST_PRICES.map((price, index) => ({
			hour: 0,
			startsAt: price.startsAt,
			total: price.total,
			// two consecutive cheap slots so they become one continuous mark area
			output: index === 1 || index === 2,
		}));

		const { charts, store } = makeCharts(template, {
			UseCalculator: true,
			CalculatorList: [
				{
					chType: enCalcType.BestCost,
					chActive: true,
					chHomeID: HOME,
					chName: "Car Charging",
					chChannelID: "0",
					chTriggerPrice: 0.2,
					chGraphEnabled: true,
					chGraphColor: "rgba(120, 200, 120, 0.2)",
				},
			],
		});
		injectState(store, `Homes.${HOME}.Calculations.0.OutputJSON`, JSON.stringify(outputJSON));
		await charts.generateFlexChartJSONAllHomes([HOME_INFO]);
		await drainMicrotasks();
		const result = store.states[`Homes.${HOME}.PricesTotal.jsonFlexCharts`] as string;
		assert.strictEqual(typeof result, "string");
		assert.ok(!result.includes("%%seriesData%%"));
		assert.ok(!result.includes("%%CalcChannelsData%%"));
		assert.ok(result.includes("Car Charging"), "mark area should be named after the channel");

		const option = evaluateChartOption(result);
		const series = option.series as Array<Record<string, unknown>>;
		const markArea = series[0].markArea as { data: unknown[] };
		assert.ok(Array.isArray(markArea.data) && markArea.data.length >= 1);
		const firstArea = markArea.data[0] as Array<Record<string, unknown>>;
		assert.strictEqual(firstArea[0].name, "Car Charging");
		assert.strictEqual(typeof firstArea[0].xAxis, "number");
		assert.strictEqual(typeof firstArea[1].xAxis, "number");
	});
});
