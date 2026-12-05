import assert from "node:assert";
import { type IHomeInfo } from "./projectUtils.ts";
import { createMockAdapter, drainMicrotasks, injectState, TEST_PRICES, type MockStore } from "./testHelpers.test.ts";
import { parseCalculationOutput, TibberCharts } from "./tibberCharts.ts";

const HOME = "test-home-1";

const HOME_INFO: IHomeInfo = {
	ID: HOME,
	NameInApp: "Test Home",
	RealTime: false,
	FeedActive: false,
	PriceDataPollActive: true,
};

function makeCharts(extraConfig: Record<string, unknown> = {}): { charts: TibberCharts; store: MockStore } {
	const { adapter, store } = createMockAdapter({
		FlexGraphJSON: "%%seriesData%%",
		// FlexGraphPastCutOff and FlexGraphFutureCutOff intentionally omitted:
		// the filter only applies when both are numbers; omitting them prevents
		// TEST_PRICES (from 2023) from being filtered out as "too old".
		UseCalculator: false,
		CalculatorList: [],
		...extraConfig,
	});
	injectState(store, `Homes.${HOME}.PricesToday.json`, JSON.stringify(TEST_PRICES));
	injectState(store, `Homes.${HOME}.PricesTomorrow.json`, JSON.stringify([]));
	return { charts: new TibberCharts(adapter), store };
}

// ── seriesData placeholder ─────────────────────────────────────────────────

describe("TibberCharts – generateFlexChartJSON", () => {
	it("replaces %%seriesData%% with time-series price data", async () => {
		const { charts, store } = makeCharts();

		await charts.generateFlexChartJSONAllHomes([HOME_INFO]);
		await drainMicrotasks();

		const result = store.states[`Homes.${HOME}.PricesTotal.jsonFlexCharts`] as string;
		assert.strictEqual(typeof result, "string");
		// Must be valid JSON array (the series data)
		const parsed: unknown[][] = JSON.parse(result);
		assert.ok(Array.isArray(parsed));
		// 8 slots + 1 duplicated final slot = 9 entries
		assert.strictEqual(parsed.length, 9);
		// Each entry is [timestamp_ms, total_price]
		assert.strictEqual(parsed[0].length, 2);
	});

	it("works with an empty tomorrow array", async () => {
		const { charts, store } = makeCharts();

		await charts.generateFlexChartJSONAllHomes([HOME_INFO]);
		await drainMicrotasks();

		const result = store.states[`Homes.${HOME}.PricesTotal.jsonFlexCharts`] as string;
		assert.strictEqual(typeof result, "string");
		assert.ok(result.length > 0);
	});

	it("replaces %%CalcChannelsData%% with empty marker when no active channels", async () => {
		const { charts, store } = makeCharts({
			FlexGraphJSON: "%%seriesData%%\n%%CalcChannelsData%%",
			UseCalculator: true,
			CalculatorList: [],
		});

		await charts.generateFlexChartJSONAllHomes([HOME_INFO]);
		await drainMicrotasks();

		const result = store.states[`Homes.${HOME}.PricesTotal.jsonFlexCharts`] as string;
		assert.ok(result.includes(`[{xAxis: ""}, {xAxis: ""}]`));
	});

	it("skips homes with PriceDataPollActive=false", async () => {
		const { charts, store } = makeCharts();
		const inactiveHome: IHomeInfo = { ...HOME_INFO, PriceDataPollActive: false };

		await charts.generateFlexChartJSONAllHomes([inactiveHome]);
		await drainMicrotasks();

		assert.strictEqual(store.states[`Homes.${HOME}.PricesTotal.jsonFlexCharts`], undefined);
	});

	it("does not error when PricesToday is missing and tomorrow is empty (startup race with cut-offs)", async () => {
		const { adapter, store } = createMockAdapter({
			FlexGraphJSON: "%%seriesData%%",
			FlexGraphPastCutOff: 24,
			FlexGraphFutureCutOff: 36,
			UseCalculator: false,
			CalculatorList: [],
		});
		const errors: string[] = [];
		const debugs: string[] = [];
		adapter.log.error = (msg: string): void => {
			errors.push(msg);
		};
		adapter.log.debug = (msg: string): void => {
			debugs.push(msg);
		};
		// Typical start before the first price fetch: today not written yet, tomorrow already "[]"
		injectState(store, `Homes.${HOME}.PricesTomorrow.json`, JSON.stringify([]));

		const charts = new TibberCharts(adapter);
		await charts.generateFlexChartJSONAllHomes([HOME_INFO]);
		await drainMicrotasks();

		assert.deepStrictEqual(errors, []);
		assert.ok(debugs.some(msg => msg.includes("no price data yet")));
		assert.strictEqual(store.states[`Homes.${HOME}.PricesTotal.jsonFlexCharts`], undefined);
	});

	it("does not error when PricesToday.json is the JSON value null", async () => {
		const { adapter, store } = createMockAdapter({
			FlexGraphJSON: "%%seriesData%%",
			FlexGraphPastCutOff: 24,
			FlexGraphFutureCutOff: 36,
			UseCalculator: false,
			CalculatorList: [],
		});
		const errors: string[] = [];
		adapter.log.error = (msg: string): void => {
			errors.push(msg);
		};
		injectState(store, `Homes.${HOME}.PricesToday.json`, "null");
		injectState(store, `Homes.${HOME}.PricesTomorrow.json`, JSON.stringify([]));

		const charts = new TibberCharts(adapter);
		await charts.generateFlexChartJSONAllHomes([HOME_INFO]);
		await drainMicrotasks();

		assert.deepStrictEqual(errors, []);
		assert.strictEqual(store.states[`Homes.${HOME}.PricesTotal.jsonFlexCharts`], undefined);
	});

	it("does not error when UseCalculator is on but CalculatorList is missing", async () => {
		const { charts, store } = makeCharts({
			FlexGraphJSON: "%%seriesData%%\n%%CalcChannelsData%%",
			UseCalculator: true,
			CalculatorList: undefined,
		});
		const errors: string[] = [];
		(charts as unknown as { adapter: { log: { error: (m: string) => void } } }).adapter.log.error = m => errors.push(m);

		await charts.generateFlexChartJSONAllHomes([HOME_INFO]);
		await drainMicrotasks();

		assert.deepStrictEqual(errors, []);
		const result = store.states[`Homes.${HOME}.PricesTotal.jsonFlexCharts`] as string;
		assert.ok(result.includes(`[{xAxis: ""}, {xAxis: ""}]`));
	});
});

describe("TibberCharts – calculator channels on adapter start", () => {
	it("uses the position in CalculatorList when chChannelID is not set yet (first calculator run still pending)", async () => {
		const output = TEST_PRICES.map((p, i) => ({ startsAt: p.startsAt, total: p.total, output: i < 2 }));
		const { charts, store } = makeCharts({
			FlexGraphJSON: "%%seriesData%% | %%CalcChannelsData%%",
			UseCalculator: true,
			CalculatorList: [
				{ chActive: true, chHomeID: "other-home", chType: 1, chName: "other", chGraphEnabled: true },
				{ chActive: true, chHomeID: HOME, chType: 1, chName: "Test", chGraphEnabled: true, chTriggerPrice: 0.3 },
			],
		});
		injectState(store, `Homes.${HOME}.Calculations.1.OutputJSON`, JSON.stringify(output));
		const errors: string[] = [];
		(charts as unknown as { adapter: { log: { error: (m: string) => void; warn: (m: string) => void } } }).adapter.log.error = m => errors.push(m);
		(charts as unknown as { adapter: { log: { error: (m: string) => void; warn: (m: string) => void } } }).adapter.log.warn = m => errors.push(m);

		await charts.generateFlexChartJSONAllHomes([HOME_INFO]);
		await drainMicrotasks();

		assert.deepStrictEqual(errors, []);
		const result = store.states[`Homes.${HOME}.PricesTotal.jsonFlexCharts`] as string;
		assert.match(result, /name: "Test"/, "channel 1 is drawn from Calculations.1.OutputJSON");
	});

	it("parseCalculationOutput: missing, empty or invalid OutputJSON gives an empty list", () => {
		assert.deepStrictEqual(parseCalculationOutput(null), []);
		assert.deepStrictEqual(parseCalculationOutput(""), []);
		assert.deepStrictEqual(parseCalculationOutput("{broken"), []);
		assert.deepStrictEqual(parseCalculationOutput('{"a":1}'), []);
		assert.strictEqual(parseCalculationOutput('[{"startsAt":"x","output":true}]').length, 1);
	});
});
