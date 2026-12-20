import assert from "node:assert";
import { createMockAdapter, injectState } from "./testHelpers.test.ts";
import { TibberLocal } from "./tibberLocal.ts";
import {
	LIVE_FEED_INSTANT_STATES,
	LIVE_FEED_POWER_STATES,
	LOCAL_PULSE_INSTANT_STATES,
	LOCAL_PULSE_POWER_STATES,
	STATE_QUALITY_CONNECTION_PROBLEM,
	STALE_VALUES_TIMEOUT_MS,
	StaleValueReset,
	staleTimeoutForPollInterval,
} from "./staleValueReset.ts";

const P = "LocalPulse.0";

function setup(): {
	reset: StaleValueReset;
	adapter: ReturnType<typeof createMockAdapter>["adapter"];
	store: ReturnType<typeof createMockAdapter>["store"];
	writes: string[];
} {
	const { adapter, store } = createMockAdapter();
	const writes: string[] = [];
	const origSet = adapter.setStateAsync.bind(adapter);
	adapter.setStateAsync = ((id: string, v: unknown) => {
		writes.push(id);
		return origSet(id, v as ioBroker.StateValue);
	}) as typeof adapter.setStateAsync;
	const reset = new StaleValueReset(
		adapter,
		LOCAL_PULSE_INSTANT_STATES.map(n => `${P}.${n}`),
		STALE_VALUES_TIMEOUT_MS,
		"test",
		LOCAL_PULSE_POWER_STATES.map(n => `${P}.${n}`),
	);
	return { reset, adapter, store, writes };
}

describe("StaleValueReset", () => {
	it("does nothing while data is younger than the timeout", async () => {
		const { reset, store } = setup();
		injectState(store, `${P}.Power`, 500);
		const t0 = Date.now();
		reset.noteDataReceived();
		assert.deepStrictEqual(await reset.check(t0 + 59_000), []);
		assert.strictEqual(store.states[`${P}.Power`], 500);
	});

	it("sets power (W) to 0 with q=2 and other instantaneous states to null, once; keeps counters", async () => {
		const { reset, store, writes } = setup();
		injectState(store, `${P}.Power`, 500);
		injectState(store, `${P}.Power_L1`, -120);
		injectState(store, `${P}.Voltage_L1`, 230);
		injectState(store, `${P}.Current_L2`, 1.5);
		injectState(store, `${P}.Import_total`, 1234.5);
		const t0 = Date.now();
		const done = await reset.check(t0 + 61_000);
		assert.deepStrictEqual(
			done.sort(),
			[`${P}.Power`, `${P}.Power_L1`, `${P}.Voltage_L1`, `${P}.Current_L2`].sort(),
		);
		assert.strictEqual(store.states[`${P}.Power`], 0);
		assert.strictEqual(store.qualities[`${P}.Power`], STATE_QUALITY_CONNECTION_PROBLEM);
		assert.strictEqual(store.states[`${P}.Power_L1`], 0);
		assert.strictEqual(store.qualities[`${P}.Power_L1`], 2);
		assert.strictEqual(store.states[`${P}.Voltage_L1`], null);
		assert.strictEqual(store.states[`${P}.Current_L2`], null);
		assert.strictEqual(store.states[`${P}.Import_total`], 1234.5);
		// later checks do not write again
		const before = writes.length;
		assert.deepStrictEqual(await reset.check(t0 + 120_000), []);
		assert.deepStrictEqual(await reset.check(t0 + 600_000), []);
		assert.strictEqual(writes.length, before);
	});

	it("marks a power state that is already 0 but not yet marked with q=2", async () => {
		const { reset, store } = setup();
		injectState(store, `${P}.Power`, 0);
		store.qualities[`${P}.Power`] = 0;
		assert.deepStrictEqual(await reset.check(Date.now() + 61_000), [`${P}.Power`]);
		assert.strictEqual(store.states[`${P}.Power`], 0);
		assert.strictEqual(store.qualities[`${P}.Power`], 2);
	});

	it("does not create states that do not exist", async () => {
		const { reset, store } = setup();
		await reset.check(Date.now() + 61_000);
		assert.strictEqual(`${P}.Power` in store.states, false);
	});

	it("fresh data written via checkAndSetValueNumber sets q back to 0, and the reset arms again", async () => {
		const { reset, adapter, store } = setup();
		injectState(store, `${P}.Power`, 500);
		await reset.check(Date.now() + 61_000);
		assert.strictEqual(store.qualities[`${P}.Power`], 2);
		// connection back: the local parser writes the new value (even the same 0) with setState
		const local = new TibberLocal(adapter) as unknown as {
			checkAndSetValueNumber(id: string, v: number): Promise<void>;
		};
		await local.checkAndSetValueNumber(`${P}.Power`, 0);
		reset.noteDataReceived();
		assert.strictEqual(store.states[`${P}.Power`], 0);
		assert.strictEqual(store.qualities[`${P}.Power`], 0);
		const t1 = Date.now();
		assert.deepStrictEqual(await reset.check(t1 + 30_000), []);
		await reset.check(t1 + 61_000);
		assert.strictEqual(store.qualities[`${P}.Power`], 2);
	});

	it("invalidates ProjectUtils write-on-change cache when resetting power to 0 (q=2) so fresh 0 resets q back to 0", async () => {
		const { reset, adapter, store } = setup();
		const local = new TibberLocal(adapter) as unknown as {
			checkAndSetValueNumber(id: string, v: number): Promise<void>;
		};
		// Write 0 via ProjectUtils BEFORE the outage (e.g. powerProduction = 0 at night) so 0 is cached
		await local.checkAndSetValueNumber(`${P}.Power`, 0);
		assert.strictEqual(store.states[`${P}.Power`], 0);
		assert.strictEqual(store.qualities[`${P}.Power`], 0);

		// Outage: stale reset marks Power as 0 with q = 2 and forgets cached value
		const resetIds = await reset.check(Date.now() + 61_000);
		assert.deepStrictEqual(resetIds, [`${P}.Power`]);
		assert.strictEqual(store.states[`${P}.Power`], 0);
		assert.strictEqual(store.qualities[`${P}.Power`], 2);

		// Recovery with the SAME value 0: must NOT be skipped by write-on-change, so q goes back to 0
		await local.checkAndSetValueNumber(`${P}.Power`, 0);
		assert.strictEqual(store.states[`${P}.Power`], 0);
		assert.strictEqual(store.qualities[`${P}.Power`], 0);
	});

	it("invalidates ProjectUtils write-on-change cache when resetting non-power state to null so same fresh value writes again", async () => {
		const { reset, adapter, store } = setup();
		const local = new TibberLocal(adapter) as unknown as {
			checkAndSetValueNumber(id: string, v: number): Promise<void>;
		};
		await local.checkAndSetValueNumber(`${P}.Voltage_L1`, 230);
		assert.strictEqual(store.states[`${P}.Voltage_L1`], 230);

		await reset.check(Date.now() + 61_000);
		assert.strictEqual(store.states[`${P}.Voltage_L1`], null);

		// Recovery with the SAME value 230: must write 230 again instead of leaving null stuck
		await local.checkAndSetValueNumber(`${P}.Voltage_L1`, 230);
		assert.strictEqual(store.states[`${P}.Voltage_L1`], 230);
	});

	it("does nothing after stop", async () => {
		const { reset, store } = setup();
		injectState(store, `${P}.Power`, 500);
		reset.stop();
		await reset.check(Date.now() + 600_000);
		assert.strictEqual(store.states[`${P}.Power`], 500);
	});

	it("timeout is at least 60 s and always longer than the local poll interval", () => {
		assert.strictEqual(staleTimeoutForPollInterval(2000), 60_000);
		assert.strictEqual(staleTimeoutForPollInterval(30_000), 60_000);
		assert.strictEqual(staleTimeoutForPollInterval(100_000), 115_000);
	});

	it("power lists are subsets of the reset lists and contain no cumulative counters", () => {
		assert.ok(LOCAL_PULSE_POWER_STATES.every(n => LOCAL_PULSE_INSTANT_STATES.includes(n)));
		assert.ok(LIVE_FEED_POWER_STATES.every(n => LIVE_FEED_INSTANT_STATES.includes(n)));
		assert.deepStrictEqual([...LIVE_FEED_POWER_STATES], ["power", "powerConsumption", "powerProduction"]);
		assert.ok(!LOCAL_PULSE_INSTANT_STATES.some(n => /total/i.test(n)));
		assert.ok(!LIVE_FEED_INSTANT_STATES.some(n => /accumulated|lastMeter|min|max|average/i.test(n)));
	});
});
