import assert from "node:assert";
import { createMockAdapter, injectState } from "./testHelpers.test.ts";
import {
	LIVE_FEED_INSTANT_STATES,
	LOCAL_PULSE_INSTANT_STATES,
	STALE_VALUES_TIMEOUT_MS,
	StaleValueReset,
	staleTimeoutForPollInterval,
} from "./staleValueReset.ts";

const P = "LocalPulse.0";

function setup(): { reset: StaleValueReset; store: ReturnType<typeof createMockAdapter>["store"]; writes: string[] } {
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
	);
	return { reset, store, writes };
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

	it("resets instantaneous states to null once after the timeout, keeps counters", async () => {
		const { reset, store, writes } = setup();
		injectState(store, `${P}.Power`, 500);
		injectState(store, `${P}.Voltage_L1`, 230);
		injectState(store, `${P}.Import_total`, 1234.5);
		const t0 = Date.now();
		const done = await reset.check(t0 + 61_000);
		assert.deepStrictEqual(done.sort(), [`${P}.Power`, `${P}.Voltage_L1`].sort());
		assert.strictEqual(store.states[`${P}.Power`], null);
		assert.strictEqual(store.states[`${P}.Voltage_L1`], null);
		assert.strictEqual(store.states[`${P}.Import_total`], 1234.5);
		// later checks do not write null again
		const before = writes.length;
		assert.deepStrictEqual(await reset.check(t0 + 120_000), []);
		assert.deepStrictEqual(await reset.check(t0 + 600_000), []);
		assert.strictEqual(writes.length, before);
	});

	it("does not create states that do not exist", async () => {
		const { reset, store } = setup();
		await reset.check(Date.now() + 61_000);
		assert.strictEqual(`${P}.Power` in store.states, false);
	});

	it("arms again after new data arrived", async () => {
		const { reset, store } = setup();
		injectState(store, `${P}.Power`, 500);
		await reset.check(Date.now() + 61_000);
		assert.strictEqual(store.states[`${P}.Power`], null);
		// connection back, new value written
		store.states[`${P}.Power`] = 700;
		reset.noteDataReceived();
		const t1 = Date.now();
		assert.deepStrictEqual(await reset.check(t1 + 30_000), []);
		await reset.check(t1 + 61_000);
		assert.strictEqual(store.states[`${P}.Power`], null);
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

	it("state lists contain no cumulative counters", () => {
		assert.ok(!LOCAL_PULSE_INSTANT_STATES.some(n => /total/i.test(n)));
		assert.ok(!LIVE_FEED_INSTANT_STATES.some(n => /accumulated|lastMeter|min|max|average/i.test(n)));
	});
});
