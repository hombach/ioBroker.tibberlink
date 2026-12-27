import assert from "node:assert";
import { ensureParentsOf, installParentObjectHooks, parentObjectType, repairMissingParentObjects } from "./parentObjects.ts";
import { getOfficialStateRole, migrateOfficialStateRoles } from "./tibberLocal.ts";
import { ProjectUtils } from "./projectUtils.ts";
import { createMockAdapter, type MockStore } from "./testHelpers.test.ts";

type Obj = { type: string; common: { name?: string; role?: string; icon?: string }; native?: object; custom?: object };

/**
 * Mock adapter with full object ids from getAdapterObjectsAsync and counted object DB calls.
 *
 * @param existing - Existing objects keyed by relative id.
 */
function setup(existing: Record<string, object> = {}): {
	adapter: ReturnType<typeof createMockAdapter>["adapter"] & Record<string, unknown>;
	store: MockStore;
	calls: { notExists: string[] };
} {
	const { adapter, store } = createMockAdapter();
	for (const [id, obj] of Object.entries(existing)) {
		store.objects[id] = obj;
	}
	const calls = { notExists: [] as string[] };
	const ad = adapter as unknown as Record<string, unknown>;
	const orig = (ad.setObjectNotExistsAsync as (id: string, obj: object) => Promise<void>).bind(adapter);
	ad.setObjectNotExistsAsync = (id: string, obj: object) => {
		calls.notExists.push(id);
		return orig(id, obj);
	};
	ad.getAdapterObjectsAsync = (): Promise<Record<string, object>> =>
		Promise.resolve(Object.fromEntries(Object.entries(store.objects).map(([id, obj]) => [`tibberlink.0.${id}`, obj])));
	return { adapter: adapter as never, store, calls };
}

const typeOf = (store: MockStore, id: string): string | undefined => (store.objects[id] as Obj | undefined)?.type;
const roleOf = (store: MockStore, id: string): string | undefined => (store.objects[id] as Obj | undefined)?.common?.role;

describe("parentObjects – missing parent folders, devices and channels", () => {
	it("chooses folder, device or channel for each parent level", () => {
		assert.strictEqual(parentObjectType("Homes"), "folder");
		assert.strictEqual(parentObjectType("Homes.h1"), "device");
		for (const ch of ["General", "Features", "Address", "Owner", "PricesToday", "PricesTomorrow", "PricesYesterday", "CurrentPrice", "Consumption", "Production", "PricesHistory", "PricesTotal", "LiveMeasurement", "Calculations"]) {
			assert.strictEqual(parentObjectType(`Homes.h1.${ch}`), "channel", ch);
		}
		assert.strictEqual(parentObjectType("Homes.h1.Owner.ContactInfo"), "channel");
		for (const day of ["PricesToday", "PricesTomorrow", "PricesYesterday", "PricesHistory"]) {
			for (const sub of ["average", "maximum", "minimum"]) {
				assert.strictEqual(parentObjectType(`Homes.h1.${day}.${sub}`), "channel", `${day}.${sub}`);
			}
		}
		assert.strictEqual(parentObjectType("Homes.h1.PricesToday.averageRemaining"), "channel");
		assert.strictEqual(parentObjectType("Homes.h1.PricesToday.3"), "folder");
		assert.strictEqual(parentObjectType("Homes.h1.Calculations.0"), "channel");
		assert.strictEqual(parentObjectType("LocalPulse"), "folder");
		assert.strictEqual(parentObjectType("LocalPulse.0"), "device");
		assert.strictEqual(parentObjectType("LocalPulse.0.PulseInfo"), "channel");
		assert.strictEqual(parentObjectType("LocalPulse.0.BridgeInfo"), "channel");
		assert.strictEqual(parentObjectType("LocalPulse.0.PulseInfo.node_status"), "folder");
		assert.strictEqual(parentObjectType("Vehicles"), "device");
		assert.strictEqual(parentObjectType("Chargers.abc"), "channel");
		assert.strictEqual(parentObjectType("info"), "channel");
	});

	it("creates all missing parents when a state is created through setObjectNotExistsAsync", async () => {
		const { adapter, store } = setup();
		installParentObjectHooks(adapter);
		const utils = new ProjectUtils(adapter);
		await utils.checkAndSetValueNumber("Homes.h1.PricesToday.average.total", 0.2, "avg");
		assert.strictEqual(typeOf(store, "Homes"), "folder");
		assert.strictEqual(typeOf(store, "Homes.h1"), "device");
		assert.strictEqual(typeOf(store, "Homes.h1.PricesToday"), "channel");
		assert.strictEqual(typeOf(store, "Homes.h1.PricesToday.average"), "channel");
		assert.strictEqual(typeOf(store, "Homes.h1.PricesToday.average.total"), "state");
	});

	it("creates nested PulseInfo parents and parents of directly created objects", async () => {
		const { adapter, store } = setup();
		installParentObjectHooks(adapter);
		const utils = new ProjectUtils(adapter);
		await utils.checkAndSetValue("LocalPulse.0.PulseInfo.node_status.product_id", "x");
		await adapter.setObjectNotExistsAsync("Homes.h1.Calculations.0", { type: "channel", common: { name: "calc" }, native: {} });
		await utils.checkAndSetValue("Homes.h1.Owner.ContactInfo.email", "a@b.c");
		for (const id of ["LocalPulse", "LocalPulse.0", "LocalPulse.0.PulseInfo", "LocalPulse.0.PulseInfo.node_status"]) {
			assert.ok(store.objects[id], id);
		}
		assert.strictEqual(typeOf(store, "LocalPulse.0.PulseInfo.node_status"), "folder");
		assert.strictEqual(typeOf(store, "Homes.h1.Calculations"), "channel");
		assert.strictEqual(typeOf(store, "Homes.h1.Owner.ContactInfo"), "channel");
		assert.strictEqual(typeOf(store, "Homes.h1.Owner"), "channel");
	});

	it("checks each parent id at most once per adapter run", async () => {
		const { adapter, calls } = setup();
		installParentObjectHooks(adapter);
		const utils = new ProjectUtils(adapter);
		for (let i = 0; i < 5; i++) {
			await utils.checkAndSetValueNumber("Homes.h1.LiveMeasurement.power", i, "p", "W");
			await utils.checkAndSetValueNumber("Homes.h1.LiveMeasurement.minPower", i, "p", "W");
		}
		await utils.checkAndSetValueNumber("Homes.h1.LiveMeasurement.power", 99, "p", "W");
		const parents = calls.notExists.filter(id => id !== "Homes.h1.LiveMeasurement.power" && id !== "Homes.h1.LiveMeasurement.minPower");
		assert.deepStrictEqual(parents.sort(), ["Homes", "Homes.h1", "Homes.h1.LiveMeasurement"]);
	});

	it("shares one creation for concurrent writes below the same parents", async () => {
		const { adapter, calls } = setup();
		installParentObjectHooks(adapter);
		const utils = new ProjectUtils(adapter);
		await Promise.all([
			utils.checkAndSetValueNumber("Homes.h1.LiveMeasurement.power", 1, "p", "W"),
			utils.checkAndSetValueNumber("Homes.h1.LiveMeasurement.minPower", 1, "p", "W"),
			utils.checkAndSetValue("Homes.h1.LiveMeasurement.timestamp", "2026-12-27T10:00:00+01:00", "t", "date"),
		]);
		assert.strictEqual(calls.notExists.filter(id => id === "Homes.h1").length, 1);
	});

	it("never overwrites existing or user-customized parent objects", async () => {
		const custom = { type: "folder", common: { name: "My home", icon: "custom.png" }, native: {}, custom: { x: 1 } };
		const { adapter, store } = setup({ "Homes.h1": custom });
		installParentObjectHooks(adapter);
		await new ProjectUtils(adapter).checkAndSetValue("Homes.h1.General.Id", "h1");
		assert.deepStrictEqual(store.objects["Homes.h1"], custom);
		assert.strictEqual(typeOf(store, "Homes.h1.General"), "channel");
	});

	it("repairs existing installations once on start, including states that are not updated", async () => {
		const state = { type: "state", common: { name: "s", type: "string", role: "text" }, native: {} };
		const { adapter, store, calls } = setup({
			info: { type: "channel", common: { name: "Information" }, native: {} },
			"info.connection": state,
			"Homes.h1.PricesToday.json": state,
			"Homes.h1.PricesYesterday.minimum.startsAt": state,
			"Homes.h2.Owner.ContactInfo.email": state,
			"LocalPulse.0.PulseInfo.node.timestamp": state,
			"LocalPulse.0.BridgeInfo.x": { type: "channel", common: {}, native: {} },
			"Vehicles.VIN1.LastUpdated": state,
			Vehicles: { type: "device", common: {}, native: {} },
			"Vehicles.VIN1": { type: "channel", common: {}, native: {} },
		});
		const created = await repairMissingParentObjects(adapter);
		const expected = [
			"Homes",
			"Homes.h1",
			"Homes.h1.PricesToday",
			"Homes.h1.PricesYesterday",
			"Homes.h1.PricesYesterday.minimum",
			"Homes.h2",
			"Homes.h2.Owner",
			"Homes.h2.Owner.ContactInfo",
			"LocalPulse",
			"LocalPulse.0",
			"LocalPulse.0.PulseInfo",
			"LocalPulse.0.PulseInfo.node",
			"LocalPulse.0.BridgeInfo",
		];
		assert.strictEqual(created, expected.length);
		for (const id of expected) {
			assert.ok(store.objects[id], id);
		}
		assert.strictEqual(typeOf(store, "Homes.h1.PricesYesterday.minimum"), "channel");
		assert.strictEqual(typeOf(store, "LocalPulse.0"), "device");
		// second start: nothing missing, no further object DB calls
		const before = calls.notExists.length;
		assert.strictEqual(await repairMissingParentObjects(adapter), 0);
		assert.strictEqual(calls.notExists.length, before);
	});

	it("ensureParentsOf accepts full ids and ignores the instance object", async () => {
		const { adapter, store } = setup();
		installParentObjectHooks(adapter);
		await ensureParentsOf(adapter, "tibberlink.0");
		await ensureParentsOf(adapter, "tibberlink.0.Homes.h1.CurrentPrice.total");
		assert.deepStrictEqual(Object.keys(store.objects).sort(), ["Homes", "Homes.h1", "Homes.h1.CurrentPrice"]);
	});
});

describe("official state roles – Mio role fixes", () => {
	it("maps calculator outputs, price JSON, startsAt, LastUpdated and LiveMeasurement fields", () => {
		assert.strictEqual(getOfficialStateRole("Homes.h1.Calculations.0.Output", "boolean"), "indicator");
		assert.strictEqual(getOfficialStateRole("tibberlink.0.Homes.h1.Calculations.3.Output2", "boolean", "tibberlink.0"), "indicator");
		assert.strictEqual(getOfficialStateRole("Homes.h1.Calculations.0.OutputJSON", "string"), undefined);
		assert.strictEqual(getOfficialStateRole("Homes.h1.Calculations.0.Active", "boolean"), undefined);
		for (const day of ["Yesterday", "Today", "Tomorrow"]) {
			assert.strictEqual(getOfficialStateRole(`Homes.h1.Prices${day}.json`, "string"), "json");
			assert.strictEqual(getOfficialStateRole(`Homes.h1.Prices${day}.jsonBYpriceASC`, "string"), "json");
			assert.strictEqual(getOfficialStateRole(`Homes.h1.Prices${day}.5.startsAt`, "string"), "date");
			assert.strictEqual(getOfficialStateRole(`Homes.h1.Prices${day}.maximum.startsAt`, "string"), "date");
			assert.strictEqual(getOfficialStateRole(`Homes.h1.Prices${day}.minimum.startsAt`, "string"), "date");
		}
		assert.strictEqual(getOfficialStateRole("Homes.h1.PricesHistory.minimum.startsAt", "string"), "date");
		assert.strictEqual(getOfficialStateRole("Homes.h1.CurrentPrice.startsAt", "string"), "date");
		assert.strictEqual(getOfficialStateRole("Vehicles.VIN1.LastUpdated", "string"), "date");
		assert.strictEqual(getOfficialStateRole("tibberlink.0.Chargers.c1.LastUpdated", "string"), "date");

		const live: Record<string, string> = {
			timestamp: "date",
			power: "value.power",
			minPower: "value.power",
			averagePower: "value.power",
			maxPower: "value.power",
			powerConsumption: "value.power",
			powerProduction: "value.power",
			minPowerProduction: "value.power",
			maxPowerProduction: "value.power",
			lastMeterConsumption: "value.energy.consumed",
			accumulatedConsumption: "value.energy.consumed",
			accumulatedConsumptionLastHour: "value.energy.consumed",
			lastMeterProduction: "value.energy.produced",
			accumulatedProduction: "value.energy.produced",
			accumulatedProductionLastHour: "value.energy.produced",
			voltagePhase1: "value.voltage",
			voltagePhase2: "value.voltage",
			voltagePhase3: "value.voltage",
			currentL1: "value.current",
			currentL2: "value.current",
			currentL3: "value.current",
		};
		for (const [field, role] of Object.entries(live)) {
			assert.strictEqual(getOfficialStateRole(`Homes.h1.LiveMeasurement.${field}`), role, field);
		}
		for (const field of ["currency", "accumulatedCost", "accumulatedReward", "powerFactor", "powerReactive", "powerProductionReactive", "signalStrength"]) {
			assert.strictEqual(getOfficialStateRole(`Homes.h1.LiveMeasurement.${field}`), undefined, field);
		}
	});

	it("updates roles of existing objects on start via extendObject and keeps custom settings", async () => {
		const { adapter, store } = setup({
			"Homes.h1.Calculations.0.Output": { type: "state", common: { name: "Output", type: "boolean", role: "switch.enable", write: false }, native: {}, custom: { history: {} } },
			"Homes.h1.PricesToday.json": { type: "state", common: { name: "json", type: "string", role: "text" }, native: {} },
			"Homes.h1.CurrentPrice.startsAt": { type: "state", common: { name: "startsAt", type: "string", role: "text" }, native: {} },
			"Vehicles.VIN1.LastUpdated": { type: "state", common: { name: "LastUpdated", type: "string", role: "text" }, native: {} },
			"Homes.h1.LiveMeasurement.voltagePhase2": { type: "state", common: { name: "v", type: "number", role: "value", unit: "V" }, native: {} },
			"Homes.h1.LiveMeasurement.currency": { type: "state", common: { name: "c", type: "string", role: "text" }, native: {} },
		});
		// mock extendObject does a shallow merge; emulate js-controller merge of common
		const ad = adapter as unknown as Record<string, unknown>;
		ad.extendObject = (id: string, obj: Obj): Promise<void> => {
			const cur = store.objects[id] as Obj;
			store.objects[id] = { ...cur, ...obj, common: { ...cur.common, ...obj.common } };
			return Promise.resolve();
		};
		const updated = await migrateOfficialStateRoles(adapter);
		assert.strictEqual(updated, 5);
		assert.strictEqual(roleOf(store, "Homes.h1.Calculations.0.Output"), "indicator");
		assert.deepStrictEqual((store.objects["Homes.h1.Calculations.0.Output"] as Obj).custom, { history: {} });
		assert.strictEqual(roleOf(store, "Homes.h1.PricesToday.json"), "json");
		assert.strictEqual(roleOf(store, "Homes.h1.CurrentPrice.startsAt"), "date");
		assert.strictEqual(roleOf(store, "Vehicles.VIN1.LastUpdated"), "date");
		assert.strictEqual(roleOf(store, "Homes.h1.LiveMeasurement.voltagePhase2"), "value.voltage");
		assert.strictEqual(roleOf(store, "Homes.h1.LiveMeasurement.currency"), "text");
		assert.strictEqual(await migrateOfficialStateRoles(adapter), 0);
	});
});
