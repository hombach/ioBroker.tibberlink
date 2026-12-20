import assert from "node:assert";
import { KNOWN_OBJECTS_TTL_MS, ProjectUtils } from "./projectUtils.ts";
import { createMockAdapter } from "./testHelpers.test.ts";

type Helper = ProjectUtils & {
	deleteObject(id: string, options?: { recursive?: boolean }): Promise<void>;
};

function setup(): {
	a: Helper;
	b: Helper;
	store: ReturnType<typeof createMockAdapter>["store"];
	calls: { setState: number; setObjectNotExists: number };
} {
	const { adapter, store } = createMockAdapter();
	const calls = { setState: 0, setObjectNotExists: 0 };
	const ad = adapter as unknown as {
		setState: (id: string, val: unknown, ack?: boolean) => Promise<void>;
		setObjectNotExistsAsync: (id: string, obj: object) => Promise<void>;
	};
	const origSetState = ad.setState.bind(adapter);
	const origNotExists = ad.setObjectNotExistsAsync.bind(adapter);
	ad.setState = (id, val, ack) => {
		calls.setState++;
		return origSetState(id, val, ack);
	};
	ad.setObjectNotExistsAsync = (id, obj) => {
		calls.setObjectNotExists++;
		return origNotExists(id, obj);
	};
	return { a: new ProjectUtils(adapter) as Helper, b: new ProjectUtils(adapter) as Helper, store, calls };
}

describe("ProjectUtils – write-on-change, forgetValue and isLikeEmpty", () => {
	it("skips unchanged writes for read-only string, number and boolean states", async () => {
		const { a, store, calls } = setup();
		await a.checkAndSetValue("Homes.h1.LiveMeasurement.currency", "EUR");
		await a.checkAndSetValue("Homes.h1.LiveMeasurement.currency", "EUR");
		await a.checkAndSetValueNumber("Homes.h1.LiveMeasurement.powerProduction", 0, "prod", "W");
		await a.checkAndSetValueNumber("Homes.h1.LiveMeasurement.powerProduction", 0, "prod", "W");
		await a.checkAndSetValueBoolean("LocalPulse.0.BridgeInfo.online", true);
		await a.checkAndSetValueBoolean("LocalPulse.0.BridgeInfo.online", true);
		assert.strictEqual(calls.setState, 3);
		assert.strictEqual(store.states["Homes.h1.LiveMeasurement.currency"], "EUR");
		assert.strictEqual(store.states["Homes.h1.LiveMeasurement.powerProduction"], 0);
		assert.strictEqual(store.states["LocalPulse.0.BridgeInfo.online"], true);
	});

	it("writes again as soon as the value changes", async () => {
		const { a, store, calls } = setup();
		await a.checkAndSetValueNumber("Homes.h1.LiveMeasurement.power", 100, "p", "W");
		await a.checkAndSetValueNumber("Homes.h1.LiveMeasurement.power", 100, "p", "W");
		await a.checkAndSetValueNumber("Homes.h1.LiveMeasurement.power", 150, "p", "W");
		await a.checkAndSetValueNumber("Homes.h1.LiveMeasurement.power", 150, "p", "W");
		await a.checkAndSetValueNumber("Homes.h1.LiveMeasurement.power", 100, "p", "W");
		assert.strictEqual(calls.setState, 3);
		assert.strictEqual(store.states["Homes.h1.LiveMeasurement.power"], 100);
	});

	it("always writes writeable states unconditionally so ack=false inputs are acknowledged", async () => {
		const { a, calls } = setup();
		await a.checkAndSetValue("Homes.h1.Calculations.0.StartTime", "2026-12-20T00:00:00.000+01:00", "start", "date", true);
		await a.checkAndSetValue("Homes.h1.Calculations.0.StartTime", "2026-12-20T00:00:00.000+01:00", "start", "date", true);
		await a.checkAndSetValueNumber("Homes.h1.Calculations.0.TriggerPrice", 0.25, "tp", undefined, "level.max", true);
		await a.checkAndSetValueNumber("Homes.h1.Calculations.0.TriggerPrice", 0.25, "tp", undefined, "level.max", true);
		await a.checkAndSetValueBoolean("Homes.h1.Calculations.0.Active", true, "active", "switch.enable", true);
		await a.checkAndSetValueBoolean("Homes.h1.Calculations.0.Active", true, "active", "switch.enable", true);
		assert.strictEqual(calls.setState, 6);
	});

	it("shares the value cache between helpers of the same adapter", async () => {
		const { a, b, calls } = setup();
		await a.checkAndSetValueNumber("Homes.h1.LiveMeasurement.minPower", 250, "min", "W");
		await b.checkAndSetValueNumber("Homes.h1.LiveMeasurement.minPower", 250, "min", "W");
		assert.strictEqual(calls.setState, 1);
	});

	it("forgetValue(id) forces the next checkAndSet* to write even for the same value", async () => {
		const { a, calls } = setup();
		await a.checkAndSetValueNumber("Homes.h1.LiveMeasurement.power", 0, "p", "W");
		a.forgetValue("Homes.h1.LiveMeasurement.power");
		await a.checkAndSetValueNumber("Homes.h1.LiveMeasurement.power", 0, "p", "W");
		assert.strictEqual(calls.setState, 2);
	});

	it("forgetValue(prefix.) clears all cached values under that prefix without affecting siblings", async () => {
		const { a, calls } = setup();
		await a.checkAndSetValueNumber("LocalPulse.0.Power", 10, "p", "W");
		await a.checkAndSetValueNumber("LocalPulse.0.Voltage_L1", 230, "v", "V");
		await a.checkAndSetValueNumber("LocalPulse.1.Power", 20, "p", "W");
		assert.strictEqual(calls.setState, 3);

		a.forgetValue("LocalPulse.0.");
		await a.checkAndSetValueNumber("LocalPulse.0.Power", 10, "p", "W");
		await a.checkAndSetValueNumber("LocalPulse.0.Voltage_L1", 230, "v", "V");
		await a.checkAndSetValueNumber("LocalPulse.1.Power", 20, "p", "W");
		assert.strictEqual(calls.setState, 5);
	});

	it("deleteObject() forgets cached values too, so recreating with the same value writes again", async () => {
		const { a, store, calls } = setup();
		await a.checkAndSetValue("Homes.h1.Calculations.0.Output", "true");
		assert.strictEqual(calls.setState, 1);

		await a.deleteObject("Homes.h1.Calculations.0", { recursive: true });
		delete store.states["Homes.h1.Calculations.0.Output"];

		await a.checkAndSetValue("Homes.h1.Calculations.0.Output", "true");
		assert.strictEqual(calls.setState, 2);
		assert.strictEqual(calls.setObjectNotExists, 2);
		assert.strictEqual(store.states["Homes.h1.Calculations.0.Output"], "true");
	});

	it("writes unchanged values again after KNOWN_OBJECTS_TTL_MS expires", async () => {
		const { a, calls } = setup();
		const realNow = Date.now;
		try {
			await a.checkAndSetValue("Homes.h1.LiveMeasurement.currency", "EUR");
			const start = realNow();
			Date.now = () => start + KNOWN_OBJECTS_TTL_MS + 1;
			await a.checkAndSetValue("Homes.h1.LiveMeasurement.currency", "EUR");
			assert.strictEqual(calls.setState, 2);
		} finally {
			Date.now = realNow;
		}
	});

	it("isLikeEmpty() matches the former JSON.stringify semantics without allocating", () => {
		const { a } = setup();
		// empty cases
		assert.strictEqual(a.isLikeEmpty(undefined), true);
		assert.strictEqual(a.isLikeEmpty(null), true);
		assert.strictEqual(a.isLikeEmpty(""), true);
		assert.strictEqual(a.isLikeEmpty("   \t\n "), true);
		assert.strictEqual(a.isLikeEmpty("{}"), true);
		assert.strictEqual(a.isLikeEmpty("[]"), true);
		assert.strictEqual(a.isLikeEmpty("'\"[]{} '"), true);
		assert.strictEqual(a.isLikeEmpty([]), true);
		assert.strictEqual(a.isLikeEmpty([null, undefined, "", {}]), true);
		assert.strictEqual(a.isLikeEmpty({}), true);
		assert.strictEqual(a.isLikeEmpty({ "": 1 }), true);

		// non-empty cases
		assert.strictEqual(a.isLikeEmpty(0), false);
		assert.strictEqual(a.isLikeEmpty(false), false);
		assert.strictEqual(a.isLikeEmpty("EUR"), false);
		assert.strictEqual(a.isLikeEmpty({ val: 0, ack: true }), false);
		assert.strictEqual(a.isLikeEmpty({ val: false, ack: true }), false);
		assert.strictEqual(a.isLikeEmpty({ val: "", ack: true }), false);
		assert.strictEqual(a.isLikeEmpty([0]), false);
		assert.strictEqual(a.isLikeEmpty([{ val: null }]), false);
	});
});
