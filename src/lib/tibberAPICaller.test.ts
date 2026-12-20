import assert from "node:assert";
import {
	EnergyResolution,
	PriceRangeResolution,
	type IConfig,
	type IConsumption,
	type IPagingOptions,
	type IProduction,
	type ISubscriptionPriceConnection,
} from "tibber-api";
import { createMockAdapter, drainMicrotasks, injectState, TEST_PRICES, type MockStore } from "./testHelpers.test.ts";
import { TibberAPICaller } from "./tibberAPICaller.ts";

const HOME = "test-home-1";

function makeCaller(): { caller: TibberAPICaller; store: MockStore } {
	const { adapter, store } = createMockAdapter();
	const fakeConfig = {
		apiEndpoint: { apiKey: "test-key", queryUrl: "https://api.tibber.com/v1-beta/gql", userAgent: "test" },
		homeId: HOME,
	} as unknown as IConfig;
	const caller = new TibberAPICaller(fakeConfig, adapter);
	return { caller, store };
}

// ── fetchPriceAverage ──────────────────────────────────────────────────────

describe("TibberAPICaller – fetchPriceAverage", () => {
	it("writes correct average total, energy, and tax", async () => {
		const { caller, store } = makeCaller();

		(caller as unknown as { fetchPriceAverage(h: string, d: string, p: unknown[]): void }).fetchPriceAverage(HOME, "PricesToday.average", TEST_PRICES);
		await drainMicrotasks();

		// Compute expected values the same way the implementation does to avoid floating-point surprises
		const n = TEST_PRICES.length;
		const sumOf = (key: "total" | "energy" | "tax"): number => TEST_PRICES.reduce((s, p) => s + (p[key] ?? 0), 0);
		const expectedTotal = Math.round((1000 * sumOf("total")) / n) / 1000;
		const expectedEnergy = Math.round((1000 * sumOf("energy")) / n) / 1000;
		const expectedTax = Math.round((1000 * sumOf("tax")) / n) / 1000;

		const total = store.states[`Homes.${HOME}.PricesToday.average.total`] as number;
		assert.strictEqual(total, expectedTotal);

		const energy = store.states[`Homes.${HOME}.PricesToday.average.energy`] as number;
		assert.strictEqual(energy, expectedEnergy);

		const tax = store.states[`Homes.${HOME}.PricesToday.average.tax`] as number;
		assert.strictEqual(tax, expectedTax);
	});

	it("does nothing for an empty price array", async () => {
		const { caller, store } = makeCaller();

		(caller as unknown as { fetchPriceAverage(h: string, d: string, p: unknown[]): void }).fetchPriceAverage(HOME, "PricesToday.average", []);
		await drainMicrotasks();

		assert.strictEqual(store.states[`Homes.${HOME}.PricesToday.average.total`], undefined);
	});
});

// ── fetchPriceMaximum ──────────────────────────────────────────────────────

describe("TibberAPICaller – fetchPriceMaximum", () => {
	it("writes the entry with the highest total price", async () => {
		const { caller, store } = makeCaller();

		(caller as unknown as { fetchPriceMaximum(h: string, d: string, p: unknown[]): void }).fetchPriceMaximum(HOME, "PricesToday.maximum", TEST_PRICES);
		await drainMicrotasks();

		// slot 0 has total=0.30 (maximum)
		const total = store.states[`Homes.${HOME}.PricesToday.maximum.total`] as number;
		assert.strictEqual(total, 0.3);

		const startsAt = store.states[`Homes.${HOME}.PricesToday.maximum.startsAt`] as string;
		assert.strictEqual(startsAt, "2023-01-01T00:00:00.000Z");
	});
});

// ── fetchPriceMinimum ──────────────────────────────────────────────────────

describe("TibberAPICaller – fetchPriceMinimum", () => {
	it("writes the entry with the lowest total price", async () => {
		const { caller, store } = makeCaller();

		(caller as unknown as { fetchPriceMinimum(h: string, d: string, p: unknown[]): void }).fetchPriceMinimum(HOME, "PricesToday.minimum", TEST_PRICES);
		await drainMicrotasks();

		// slot 1 has total=0.10 (minimum)
		const total = store.states[`Homes.${HOME}.PricesToday.minimum.total`] as number;
		assert.strictEqual(total, 0.1);

		const startsAt = store.states[`Homes.${HOME}.PricesToday.minimum.startsAt`] as string;
		assert.strictEqual(startsAt, "2023-01-01T00:15:00.000Z");
	});
});

// ── null-price handling ────────────────────────────────────────────────────

type PriceStats = {
	fetchPriceMinimum(h: string, d: string, p: unknown[]): void;
	fetchPriceMaximum(h: string, d: string, p: unknown[]): void;
	fetchPriceAverage(h: string, d: string, p: unknown[]): void;
};

/** TEST_PRICES plus one slot with total === null (would have been treated as 0 before). */
const PRICES_WITH_NULL = [...TEST_PRICES, { startsAt: "2023-01-01T02:00:00.000Z", total: null, energy: null, tax: null, level: null }];

describe("TibberAPICaller – null prices are ignored", () => {
	it("minimum ignores entries with total == null", async () => {
		const { caller, store } = makeCaller();
		(caller as unknown as PriceStats).fetchPriceMinimum(HOME, "PricesToday.minimum", PRICES_WITH_NULL);
		await drainMicrotasks();
		assert.strictEqual(store.states[`Homes.${HOME}.PricesToday.minimum.total`], 0.1);
		assert.strictEqual(store.states[`Homes.${HOME}.PricesToday.minimum.startsAt`], "2023-01-01T00:15:00.000Z");
	});

	it("maximum ignores entries with total == null", async () => {
		const { caller, store } = makeCaller();
		(caller as unknown as PriceStats).fetchPriceMaximum(HOME, "PricesToday.maximum", [{ ...PRICES_WITH_NULL[8] }, ...TEST_PRICES]);
		await drainMicrotasks();
		assert.strictEqual(store.states[`Homes.${HOME}.PricesToday.maximum.total`], 0.3);
		assert.strictEqual(store.states[`Homes.${HOME}.PricesToday.maximum.startsAt`], "2023-01-01T00:00:00.000Z");
	});

	it("average is not diluted by entries with total == null", async () => {
		const { caller, store } = makeCaller();
		(caller as unknown as PriceStats).fetchPriceAverage(HOME, "PricesToday.average", PRICES_WITH_NULL);
		await drainMicrotasks();
		const expected = Math.round((1000 * TEST_PRICES.reduce((s, p) => s + (p.total ?? 0), 0)) / TEST_PRICES.length) / 1000;
		assert.strictEqual(store.states[`Homes.${HOME}.PricesToday.average.total`], expected);
	});
});

// ── stale per-slot price states after DST days ─────────────────────────────

type SlotCleanup = {
	deleteSurplusPriceStates(h: string, f: string, c: number): Promise<void>;
	emptyingPriceSlots(h: string, f: string): Promise<void>;
	updatePricesToday(h: string, r: string, force?: boolean): Promise<boolean>;
	updatePricesTomorrow(h: string, r: string, force?: boolean): Promise<boolean>;
};

/** Injects a complete per-slot price folder (folder object + sub states) like fetchPrice() creates it. */
function injectSlot(store: MockStore, folder: string, slot: number, startsAt: string, total: number): void {
	const base = `Homes.${HOME}.${folder}.${slot}`;
	store.objects[base] = { type: "folder", common: { name: "valid from xx:xx" }, native: {} };
	injectState(store, `${base}.total`, total);
	injectState(store, `${base}.energy`, total);
	injectState(store, `${base}.tax`, 0);
	injectState(store, `${base}.startsAt`, startsAt);
	injectState(store, `${base}.level`, "NORMAL");
}

/** Builds n quarter-hour prices starting at the given ISO date. */
function quarterPrices(startIso: string, n: number): Array<{ startsAt: string; total: number; energy: number; tax: number; level: string }> {
	const start = Date.parse(startIso);
	return Array.from({ length: n }, (_, i) => ({
		startsAt: new Date(start + i * 15 * 60_000).toISOString(),
		total: 0.2 + i / 1000,
		energy: 0.1,
		tax: 0.1,
		level: "NORMAL",
	}));
}

describe("TibberAPICaller – stale price slot cleanup (DST 92/100 quarter hours)", () => {
	it("deleteSurplusPriceStates removes slots >= count incl. sub states and keeps the others", async () => {
		const { caller, store } = makeCaller();
		for (let i = 94; i < 100; i++) {
			injectSlot(store, "PricesToday", i, "2026-10-25T22:00:00.000Z", 0.19);
		}
		await (caller as unknown as SlotCleanup).deleteSurplusPriceStates(HOME, "PricesToday", 96);

		assert.ok(store.objects[`Homes.${HOME}.PricesToday.94`]);
		assert.ok(store.objects[`Homes.${HOME}.PricesToday.95`]);
		assert.strictEqual(store.states[`Homes.${HOME}.PricesToday.95.total`], 0.19);
		for (let i = 96; i < 100; i++) {
			assert.strictEqual(store.objects[`Homes.${HOME}.PricesToday.${i}`], undefined, `folder ${i} should be deleted`);
			assert.strictEqual(store.states[`Homes.${HOME}.PricesToday.${i}.total`], undefined, `state ${i}.total should be deleted`);
			assert.strictEqual(store.states[`Homes.${HOME}.PricesToday.${i}.startsAt`], undefined, `state ${i}.startsAt should be deleted`);
		}
	});

	it("deleteSurplusPriceStates does not call delObject for non-existing slots", async () => {
		const { adapter, store } = createMockAdapter();
		let delCalls = 0;
		const orgDel = adapter.delObjectAsync.bind(adapter);
		(adapter as unknown as { delObjectAsync: unknown }).delObjectAsync = (id: string, o?: unknown): Promise<void> => {
			delCalls++;
			return (orgDel as (id: string, o?: unknown) => Promise<void>)(id, o);
		};
		const caller = new TibberAPICaller({ homeId: HOME } as unknown as IConfig, adapter);
		await (caller as unknown as SlotCleanup).deleteSurplusPriceStates(HOME, "PricesToday", 96);
		assert.strictEqual(delCalls, 0);
		assert.deepStrictEqual(store.objects, {});
	});

	it("updatePricesToday removes leftovers 96..99 of a previous 100-slot DST day", async () => {
		const { caller, store } = makeCaller();
		for (let i = 0; i < 100; i++) {
			injectSlot(store, "PricesToday", i, "2026-10-25T00:00:00.000+02:00", 0.19);
		}
		const prices = quarterPrices("2026-11-03T00:00:00.000+01:00", 96);
		(caller.tibberQuery as unknown as { getTodaysEnergyPrices: unknown }).getTodaysEnergyPrices = (): Promise<unknown> => Promise.resolve(prices);

		await (caller as unknown as SlotCleanup).updatePricesToday(HOME, "QUARTER_HOURLY", true);
		await drainMicrotasks();

		assert.strictEqual(store.states[`Homes.${HOME}.PricesToday.95.startsAt`], prices[95].startsAt);
		for (let i = 96; i < 100; i++) {
			assert.strictEqual(store.objects[`Homes.${HOME}.PricesToday.${i}`], undefined, `folder ${i} should be deleted`);
			assert.strictEqual(store.states[`Homes.${HOME}.PricesToday.${i}.total`], undefined);
		}
	});

	it("updatePricesToday removes slots 92..95 on a 92-slot DST day", async () => {
		const { caller, store } = makeCaller();
		for (let i = 0; i < 96; i++) {
			injectSlot(store, "PricesToday", i, "2026-03-28T00:00:00.000+01:00", 0.19);
		}
		const prices = quarterPrices("2026-03-29T00:00:00.000+01:00", 92);
		(caller.tibberQuery as unknown as { getTodaysEnergyPrices: unknown }).getTodaysEnergyPrices = (): Promise<unknown> => Promise.resolve(prices);

		await (caller as unknown as SlotCleanup).updatePricesToday(HOME, "QUARTER_HOURLY", true);
		await drainMicrotasks();

		assert.strictEqual(store.states[`Homes.${HOME}.PricesToday.91.startsAt`], prices[91].startsAt);
		for (let i = 92; i < 96; i++) {
			assert.strictEqual(store.objects[`Homes.${HOME}.PricesToday.${i}`], undefined, `folder ${i} should be deleted`);
		}
	});

	it("updatePricesTomorrow writes all 100 slots on a DST fall-back day", async () => {
		const { caller, store } = makeCaller();
		const prices = quarterPrices("2099-10-25T00:00:00.000+02:00", 100);
		(caller.tibberQuery as unknown as { getTomorrowsEnergyPrices: unknown }).getTomorrowsEnergyPrices = (): Promise<unknown> => Promise.resolve(prices);

		await (caller as unknown as SlotCleanup).updatePricesTomorrow(HOME, "QUARTER_HOURLY", true);
		await drainMicrotasks();

		assert.strictEqual(store.states[`Homes.${HOME}.PricesTomorrow.99.startsAt`], prices[99].startsAt);
	});

	it("updatePricesTomorrow without prices empties slots 0..95 incl. startsAt and deletes 96..99", async () => {
		const { caller, store } = makeCaller();
		for (let i = 0; i < 100; i++) {
			injectSlot(store, "PricesTomorrow", i, "2026-10-25T00:00:00.000+02:00", 0.19);
		}
		(caller.tibberQuery as unknown as { getTomorrowsEnergyPrices: unknown }).getTomorrowsEnergyPrices = (): Promise<unknown> => Promise.resolve([]);

		await (caller as unknown as SlotCleanup).updatePricesTomorrow(HOME, "QUARTER_HOURLY", true);
		await drainMicrotasks();

		for (let i = 0; i < 96; i++) {
			assert.ok(store.objects[`Homes.${HOME}.PricesTomorrow.${i}`], `folder ${i} should be kept`);
			assert.strictEqual(store.states[`Homes.${HOME}.PricesTomorrow.${i}.total`], 0);
			assert.strictEqual(store.states[`Homes.${HOME}.PricesTomorrow.${i}.startsAt`], "Not known now");
		}
		for (let i = 96; i < 100; i++) {
			assert.strictEqual(store.objects[`Homes.${HOME}.PricesTomorrow.${i}`], undefined, `folder ${i} should be deleted`);
			assert.strictEqual(store.states[`Homes.${HOME}.PricesTomorrow.${i}.startsAt`], undefined);
		}
	});
});

// ── skip repeated emptying of tomorrow's prices ───────────────────────────

describe("TibberAPICaller – prices tomorrow not available yet", () => {
	it("does not empty the slot states again when they are already empty", async () => {
		const { caller, store } = makeCaller();
		injectState(store, `Homes.${HOME}.PricesTomorrow.json`, "[]");
		injectSlot(store, "PricesTomorrow", 0, "Not known now", 0);
		let writes = 0;
		const adapter = (caller as unknown as { adapter: { setState: (...a: unknown[]) => Promise<void> } }).adapter;
		const orig = adapter.setState;
		adapter.setState = (...a: unknown[]): Promise<void> => {
			writes++;
			return orig(...a);
		};
		(caller.tibberQuery as unknown as { getTomorrowsEnergyPrices: unknown }).getTomorrowsEnergyPrices = (): Promise<unknown> => Promise.resolve([]);

		const ok = await (caller as unknown as SlotCleanup).updatePricesTomorrow(HOME, "QUARTER_HOURLY");
		await drainMicrotasks();

		assert.strictEqual(ok, false);
		assert.strictEqual(writes, 0);
	});

	it("empties the slot states once when yesterday's prices are still stored", async () => {
		const { caller, store } = makeCaller();
		const yesterday = new Date(Date.now() - 86_400_000).toISOString();
		injectState(store, `Homes.${HOME}.PricesTomorrow.json`, JSON.stringify(quarterPrices(yesterday, 96)));
		injectSlot(store, "PricesTomorrow", 0, yesterday, 0.19);
		(caller.tibberQuery as unknown as { getTomorrowsEnergyPrices: unknown }).getTomorrowsEnergyPrices = (): Promise<unknown> => Promise.resolve([]);

		const ok = await (caller as unknown as SlotCleanup).updatePricesTomorrow(HOME, "QUARTER_HOURLY");
		await drainMicrotasks();

		assert.strictEqual(ok, false);
		assert.strictEqual(store.states[`Homes.${HOME}.PricesTomorrow.json`], "[]");
		assert.strictEqual(store.states[`Homes.${HOME}.PricesTomorrow.0.total`], 0);
		assert.strictEqual(store.states[`Homes.${HOME}.PricesTomorrow.0.startsAt`], "Not known now");
	});
});

// ── no personal data of the account owner in the debug log ────────────────

describe("TibberAPICaller – homes debug log", () => {
	it("logs id, nickname and features but no name, e-mail, phone or address", async () => {
		const { caller } = makeCaller();
		const debug: string[] = [];
		const log = (caller as unknown as { adapter: { log: { level: string; debug: (m: string) => void } } }).adapter.log;
		log.level = "debug";
		log.debug = (m: string): void => {
			debug.push(m);
		};
		const home = {
			id: HOME,
			appNickname: "Home",
			features: { realTimeConsumptionEnabled: true },
			address: { address1: "Example Street 1", postalCode: "12345", city: "Sampletown", latitude: "51.1", longitude: "6.4" },
			owner: { firstName: "Erika", lastName: "Mustermann", contactInfo: { email: "erika@example.com", mobile: "+49 170 0000000" } },
		};
		(caller.tibberQuery as unknown as { getHomes: unknown }).getHomes = (): Promise<unknown> => Promise.resolve([home]);

		await caller.updateHomesFromAPI();
		await drainMicrotasks();

		const line = debug.find(m => m.includes("home(s) from tibber api"));
		assert.ok(line, "debug line expected");
		assert.ok(line.includes(HOME) && line.includes("realTimeConsumptionEnabled"));
		for (const secret of ["Erika", "Mustermann", "erika@example.com", "+49 170", "Example Street", "Sampletown", "12345", "51.1"]) {
			assert.ok(!line.includes(secret), `debug log must not contain ${secret}`);
		}
	});
});

// ── fixConsumptionEndDates (issue #890) ────────────────────────────────────

type EndDateFixer = { fixConsumptionEndDates(c: IConsumption[], r: EnergyResolution): IConsumption[] };

/** Minimal weekly consumption entry with the Tibber `to === from` quirk from issue #890. */
function weeklyEntry(from: string): IConsumption {
	return {
		from,
		to: from, // Tibber server returns to === from for weekly buckets
		cost: 1,
		unitPrice: 0.2,
		unitPriceVAT: 0.03,
		consumption: 10,
		consumptionUnit: "kWh",
		totalCost: 1.2,
		unitCost: 1,
		currency: "EUR",
	};
}

describe("TibberAPICaller – fixConsumptionEndDates (#890)", () => {
	it("sets each weekly bucket's `to` to the next bucket's `from`", () => {
		const { caller } = makeCaller();
		// Real data shape from the issue: consecutive Mondays, to === from.
		const input = [weeklyEntry("2026-04-20T00:00:00.000+02:00"), weeklyEntry("2026-04-27T00:00:00.000+02:00")];

		const result = (caller as unknown as EndDateFixer).fixConsumptionEndDates(input, EnergyResolution.WEEKLY);

		// bucket 0 ends where bucket 1 starts
		assert.strictEqual(result[0].from, "2026-04-20T00:00:00.000+02:00");
		assert.strictEqual(result[0].to, "2026-04-27T00:00:00.000+02:00");
		// last bucket has no successor → from + 7 days, offset preserved
		assert.strictEqual(result[1].from, "2026-04-27T00:00:00.000+02:00");
		assert.strictEqual(result[1].to, "2026-05-04T00:00:00.000+02:00");
	});

	it("advances the last bucket across a month boundary correctly", () => {
		const { caller } = makeCaller();
		const input = [weeklyEntry("2026-12-28T00:00:00.000+01:00")];

		const result = (caller as unknown as EndDateFixer).fixConsumptionEndDates(input, EnergyResolution.WEEKLY);

		// 2026-12-28 + 7 days = 2027-01-04, offset kept
		assert.strictEqual(result[0].to, "2027-01-04T00:00:00.000+01:00");
	});

	it("leaves correctly-filled entries (to !== from) untouched", () => {
		const { caller } = makeCaller();
		const entry = weeklyEntry("2026-04-20T00:00:00.000+02:00");
		entry.to = "2026-04-27T00:00:00.000+02:00"; // already correct (e.g. daily/hourly case)

		const result = (caller as unknown as EndDateFixer).fixConsumptionEndDates([entry], EnergyResolution.WEEKLY);

		assert.strictEqual(result[0].to, "2026-04-27T00:00:00.000+02:00");
	});
});

// ── updateProductionAllHomes ───────────────────────────────────────────────

describe("TibberAPICaller – updateProductionAllHomes", () => {
	const home = {
		homeID: HOME,
		statsActive: true,
		numberConsHourly: 0,
		numberConsDaily: 3,
		numberConsWeekly: 0,
		numberConsMonthly: 0,
		numberConsAnnual: 0,
	};

	function makeProductionCaller(config: Record<string, unknown>): {
		caller: TibberAPICaller;
		store: MockStore;
		calls: { resolution: EnergyResolution; lastCount: number; homeId?: string }[];
	} {
		const { adapter, store } = createMockAdapter(config);
		const fakeConfig = {
			apiEndpoint: { apiKey: "test-key", queryUrl: "https://api.tibber.com/v1-beta/gql", userAgent: "test" },
			homeId: HOME,
		} as unknown as IConfig;
		const caller = new TibberAPICaller(fakeConfig, adapter);
		const calls: { resolution: EnergyResolution; lastCount: number; homeId?: string }[] = [];
		const now = new Date();
		const iso = (d: Date): string => d.toISOString();
		const day = (offset: number): Date => new Date(now.getFullYear(), now.getMonth(), 1 + offset, 12);
		caller.tibberQuery.getProduction = (resolution: EnergyResolution, lastCount: number, homeId?: string): Promise<IProduction[]> => {
			calls.push({ resolution, lastCount, homeId });
			const mk = (d: Date, production: number | null, profit: number | null): IProduction =>
				({
					from: iso(d),
					to: iso(new Date(d.getTime() + 86_400_000)),
					production,
					profit,
					unitPrice: 0.08,
					unitPriceVAT: 0,
					productionUnit: "kWh",
					currency: "EUR",
				}) as unknown as IProduction;
			// one entry of the previous month, two of the current month (one with null values)
			return Promise.resolve([mk(day(-5), 9, 0.9), mk(day(0), 2.5, 0.2), mk(day(0), null, null), mk(day(0), 1.25, 0.1)]);
		};
		return { caller, store, calls };
	}

	it("does nothing when production data is disabled (default)", async () => {
		const { caller, store, calls } = makeProductionCaller({ HomesList: [home] });
		await caller.updateProductionAllHomes();
		await drainMicrotasks();
		assert.strictEqual(calls.length, 0);
		assert.strictEqual(store.states[`Homes.${HOME}.Production.jsonDaily`], undefined);
	});

	it("writes JSON and current month production / profit when enabled", async () => {
		const { caller, store, calls } = makeProductionCaller({ HomesList: [home], ProductionDataActive: true });
		await caller.updateProductionAllHomes();
		await drainMicrotasks();

		assert.deepStrictEqual(calls, [{ resolution: EnergyResolution.DAILY, lastCount: 3, homeId: HOME }]);
		const daily = JSON.parse(store.states[`Homes.${HOME}.Production.jsonDaily`] as string) as IProduction[];
		assert.strictEqual(daily.length, 4);
		assert.strictEqual(store.states[`Homes.${HOME}.Production.jsonHourly`], "[]");
		assert.strictEqual(store.states[`Homes.${HOME}.Production.currentMonthProduction`], 3.75);
		assert.strictEqual(store.states[`Homes.${HOME}.Production.currentMonthProfit`], 0.3);
		const profitObj = store.objects[`Homes.${HOME}.Production.currentMonthProfit`] as { common: { unit?: string } };
		assert.strictEqual(profitObj.common.unit, "EUR");
	});

	it("fetches only the resolutions of the requested scope", async () => {
		const both = { ...home, numberConsHourly: 2, numberConsWeekly: 2, numberConsAnnual: 1 };
		const { caller, calls } = makeProductionCaller({ HomesList: [both], ProductionDataActive: true });
		await caller.updateProductionAllHomes("short");
		assert.deepStrictEqual(
			calls.map(c => c.resolution),
			[EnergyResolution.HOURLY, EnergyResolution.DAILY],
		);
		calls.length = 0;
		await caller.updateProductionAllHomes("long");
		assert.deepStrictEqual(
			calls.map(c => c.resolution),
			[EnergyResolution.WEEKLY, EnergyResolution.ANNUAL],
		);
		calls.length = 0;
		await caller.updateProductionAllHomes();
		assert.strictEqual(calls.length, 4);
	});

	it("reports success and failure of the run", async () => {
		const { caller } = makeProductionCaller({ HomesList: [home], ProductionDataActive: true });
		assert.strictEqual(await caller.updateProductionAllHomes(), true);
		caller.tibberQuery.getProduction = (): Promise<IProduction[]> => Promise.reject(new Error("boom"));
		assert.strictEqual(await caller.updateProductionAllHomes(), false);
	});

	it("skips homes without statistics enabled", async () => {
		const { caller, calls } = makeProductionCaller({ HomesList: [{ ...home, statsActive: false }], ProductionDataActive: true });
		await caller.updateProductionAllHomes();
		assert.strictEqual(calls.length, 0);
	});

	it("catches API rejections (tibber-api 6) without throwing", async () => {
		const { caller } = makeProductionCaller({ HomesList: [home], ProductionDataActive: true });
		caller.tibberQuery.getProduction = (): Promise<IProduction[]> =>
			Promise.reject({ errors: [{ message: "Context creation failed", extensions: { code: "UNAUTHENTICATED" } }], httpCode: 200 });
		await assert.doesNotReject(caller.updateProductionAllHomes());
	});
});

// ── updatePriceHistoryAllHomes ─────────────────────────────────────────────

describe("TibberAPICaller – updatePriceHistoryAllHomes", () => {
	const homeInfo = [{ ID: HOME, NameInApp: "x", RealTime: false, FeedActive: false, PriceDataPollActive: true }];

	function makeHistoryCaller(config: Record<string, unknown>): {
		caller: TibberAPICaller;
		store: MockStore;
		calls: { homeId: string; resolution: PriceRangeResolution; paging: IPagingOptions }[];
	} {
		const { adapter, store } = createMockAdapter(config);
		const fakeConfig = {
			apiEndpoint: { apiKey: "test-key", queryUrl: "https://api.tibber.com/v1-beta/gql", userAgent: "test" },
			homeId: HOME,
		} as unknown as IConfig;
		const caller = new TibberAPICaller(fakeConfig, adapter);
		const calls: { homeId: string; resolution: PriceRangeResolution; paging: IPagingOptions }[] = [];
		caller.tibberQuery.getEnergyPriceRange = (homeId: string, resolution: PriceRangeResolution, paging: IPagingOptions): Promise<ISubscriptionPriceConnection> => {
			calls.push({ homeId, resolution, paging });
			return Promise.resolve({ pageInfo: {}, edges: [], nodes: TEST_PRICES } as unknown as ISubscriptionPriceConnection);
		};
		return { caller, store, calls };
	}

	it("normalizes the configured number of days", () => {
		assert.strictEqual(TibberAPICaller.getPriceHistoryDays(undefined), 7);
		assert.strictEqual(TibberAPICaller.getPriceHistoryDays(0), 7);
		assert.strictEqual(TibberAPICaller.getPriceHistoryDays("abc"), 7);
		assert.strictEqual(TibberAPICaller.getPriceHistoryDays(3), 3);
		assert.strictEqual(TibberAPICaller.getPriceHistoryDays(99), 31);
	});

	it("does nothing when price history is disabled (default)", async () => {
		const { caller, store, calls } = makeHistoryCaller({});
		assert.strictEqual(await caller.updatePriceHistoryAllHomes(homeInfo), true);
		assert.strictEqual(calls.length, 0);
		assert.strictEqual(store.states[`Homes.${HOME}.PricesHistory.json`], undefined);
	});

	it("requests hourly prices of the last N full days and writes json, average, min and max", async () => {
		const { caller, store, calls } = makeHistoryCaller({ PriceHistoryActive: true, PriceHistoryDays: 2 });
		assert.strictEqual(await caller.updatePriceHistoryAllHomes(homeInfo), true);
		await drainMicrotasks();

		assert.strictEqual(calls.length, 1);
		assert.strictEqual(calls[0].homeId, HOME);
		assert.strictEqual(calls[0].resolution, PriceRangeResolution.HOURLY);
		assert.strictEqual(calls[0].paging.last, 48);
		const before = calls[0].paging.before as Date;
		assert.ok(before instanceof Date);
		assert.deepStrictEqual([before.getHours(), before.getMinutes(), before.getSeconds()], [0, 0, 0]);

		assert.strictEqual(JSON.parse(store.states[`Homes.${HOME}.PricesHistory.json`] as string).length, TEST_PRICES.length);
		const expectedAvg = Math.round((1000 * TEST_PRICES.reduce((s, p) => s + (p.total ?? 0), 0)) / TEST_PRICES.length) / 1000;
		assert.strictEqual(store.states[`Homes.${HOME}.PricesHistory.average.total`], expectedAvg);
		assert.strictEqual(store.states[`Homes.${HOME}.PricesHistory.minimum.total`], 0.1);
		assert.strictEqual(store.states[`Homes.${HOME}.PricesHistory.minimum.startsAt`], "2023-01-01T00:15:00.000Z");
		assert.strictEqual(store.states[`Homes.${HOME}.PricesHistory.maximum.total`], 0.3);
		assert.strictEqual(store.states[`Homes.${HOME}.PricesHistory.days`], 2);
	});

	it("skips homes with disabled price poll", async () => {
		const { caller, calls } = makeHistoryCaller({ PriceHistoryActive: true });
		await caller.updatePriceHistoryAllHomes([{ ...homeInfo[0], PriceDataPollActive: false }]);
		assert.strictEqual(calls.length, 0);
	});

	it("returns false on empty data or rejected API calls without throwing", async () => {
		const { caller, store } = makeHistoryCaller({ PriceHistoryActive: true });
		caller.tibberQuery.getEnergyPriceRange = (): Promise<ISubscriptionPriceConnection> =>
			Promise.resolve({ nodes: [] } as unknown as ISubscriptionPriceConnection);
		assert.strictEqual(await caller.updatePriceHistoryAllHomes(homeInfo), false);
		caller.tibberQuery.getEnergyPriceRange = (): Promise<ISubscriptionPriceConnection> =>
			Promise.reject({ errors: [{ message: "boom" }], httpCode: 500 });
		assert.strictEqual(await caller.updatePriceHistoryAllHomes(homeInfo), false);
		assert.strictEqual(store.states[`Homes.${HOME}.PricesHistory.json`], undefined);
	});
});
