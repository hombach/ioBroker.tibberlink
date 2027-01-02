import * as assert from "node:assert";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import type { IConfig } from "tibber-api";
import { createMockAdapter, drainMicrotasks, type MockStore } from "./testHelpers.test.ts";
import { TibberAPICaller } from "./tibberAPICaller.ts";
import { installParentObjectHooks, repairMissingParentObjects } from "./parentObjects.ts";
import { isOwnerObjectId, isStoreOwnerDataEnabled, migrateStoreOwnerDataOption, type StoreOwnerDataHost } from "./ownerData.ts";

const HOME = "home-1";

const HOME_ANSWER = {
	id: HOME,
	appNickname: "Home",
	timeZone: "Europe/Berlin",
	features: { realTimeConsumptionEnabled: true },
	address: { address1: "Example Street 1", postalCode: "12345", city: "Sampletown", country: "DE", latitude: "51.1", longitude: "6.4" },
	owner: {
		id: "owner-1",
		firstName: "Erika",
		lastName: "Mustermann",
		name: "Erika Mustermann",
		isCompany: false,
		contactInfo: { email: "erika@example.com", mobile: "+49 170 0000000" },
		address: { address1: "Owner Street 2", postalCode: "54321", city: "Othertown" },
	},
};

/**
 * Caller whose getHomes() returns one home with address and owner.
 *
 * @param config - Adapter config overrides.
 * @returns Caller, mock adapter and store.
 */
function makeCaller(config: Record<string, unknown> = {}): { caller: TibberAPICaller; adapter: StoreOwnerDataHost; store: MockStore } {
	const { adapter, store } = createMockAdapter(config);
	const caller = new TibberAPICaller({ apiEndpoint: { apiKey: "test-key", queryUrl: "https://api.tibber.com/v1-beta/gql" }, homeId: HOME } as unknown as IConfig, adapter);
	(caller.tibberQuery as unknown as { getHomes: unknown }).getHomes = (): Promise<unknown> => Promise.resolve([structuredClone(HOME_ANSWER)]);
	return { caller, adapter: adapter as unknown as StoreOwnerDataHost, store };
}

function idsBelow(store: MockStore, prefix: string): string[] {
	return [...new Set([...Object.keys(store.objects), ...Object.keys(store.states)])].filter(id => id === prefix || id.startsWith(`${prefix}.`)).sort();
}

// ── option disabled / enabled ──────────────────────────────────────────────

describe("Store account owner data – updateHomesFromAPI (#1020)", () => {
	for (const [label, config] of [
		["option missing (default)", {}],
		["option false", { StoreOwnerData: false }],
	] as [string, Record<string, unknown>][]) {
		it(`does not create or write any Homes.<id>.Owner.* object when ${label}, but still writes Address.* and the other home states`, async () => {
			const { caller, store } = makeCaller(config);

			const homes = await caller.updateHomesFromAPI();
			await drainMicrotasks();

			assert.strictEqual(homes.length, 1);
			assert.deepStrictEqual(idsBelow(store, `Homes.${HOME}.Owner`), [], "no Owner objects or states expected");
			assert.ok(!Object.keys(store.objects).some(id => id.includes(".Owner")), "no Owner object expected");

			// Home address incl. coordinates stays untouched
			assert.strictEqual(store.states[`Homes.${HOME}.Address.address1`], "Example Street 1");
			assert.strictEqual(store.states[`Homes.${HOME}.Address.City`], "Sampletown");
			assert.strictEqual(store.states[`Homes.${HOME}.Address.PostalCode`], "12345");
			assert.strictEqual(store.states[`Homes.${HOME}.Address.Latitude`], "51.1");
			assert.strictEqual(store.states[`Homes.${HOME}.Address.Longitude`], "6.4");
			// Other home states are still written
			assert.strictEqual(store.states[`Homes.${HOME}.General.Id`], HOME);
			assert.strictEqual(store.states[`Homes.${HOME}.General.NameInApp`], "Home");
			assert.strictEqual(store.states[`Homes.${HOME}.Features.RealTimeConsumptionEnabled`], true);
		});
	}

	it("creates and writes the Homes.<id>.Owner.* states as before when the option is true", async () => {
		const { caller, store } = makeCaller({ StoreOwnerData: true });

		await caller.updateHomesFromAPI();
		await drainMicrotasks();

		assert.strictEqual(store.states[`Homes.${HOME}.Owner.FirstName`], "Erika");
		assert.strictEqual(store.states[`Homes.${HOME}.Owner.LastName`], "Mustermann");
		assert.strictEqual(store.states[`Homes.${HOME}.Owner.Name`], "Erika Mustermann");
		assert.strictEqual(store.states[`Homes.${HOME}.Owner.ContactInfo.Email`], "erika@example.com");
		assert.strictEqual(store.states[`Homes.${HOME}.Owner.ContactInfo.Mobile`], "+49 170 0000000");
		assert.strictEqual(store.states[`Homes.${HOME}.Owner.Address.address1`], "Owner Street 2");
		assert.strictEqual(store.states[`Homes.${HOME}.Address.address1`], "Example Street 1");
	});

	it("does not recreate Owner states via the missing-parent repair when the option is off", async () => {
		const { caller, adapter, store } = makeCaller({ StoreOwnerData: false });
		installParentObjectHooks(adapter as never);

		await caller.updateHomesFromAPI();
		await drainMicrotasks();
		await repairMissingParentObjects(adapter as never);

		assert.deepStrictEqual(idsBelow(store, `Homes.${HOME}.Owner`), []);
		// parents of the written states are still created
		assert.ok(store.objects[`Homes.${HOME}.Address`], "Address channel expected");
		assert.ok(store.objects[`Homes.${HOME}`], "home device expected");
	});
});

describe("Store account owner data – helpers", () => {
	it("isStoreOwnerDataEnabled is true only for an explicit true", () => {
		assert.strictEqual(isStoreOwnerDataEnabled(undefined), false);
		assert.strictEqual(isStoreOwnerDataEnabled({}), false);
		assert.strictEqual(isStoreOwnerDataEnabled({ StoreOwnerData: false }), false);
		assert.strictEqual(isStoreOwnerDataEnabled({ StoreOwnerData: true }), true);
	});

	it("isOwnerObjectId matches only Homes.<homeId>.Owner and its children", () => {
		assert.strictEqual(isOwnerObjectId("tibberlink.0", "Homes.h1.Owner"), true);
		assert.strictEqual(isOwnerObjectId("tibberlink.0", "tibberlink.0.Homes.h1.Owner.ContactInfo.Email"), true);
		assert.strictEqual(isOwnerObjectId("tibberlink.0", "Homes.h1.Address.City"), false);
		assert.strictEqual(isOwnerObjectId("tibberlink.0", "Homes.h1.OwnerX.Name"), false);
		assert.strictEqual(isOwnerObjectId("tibberlink.0", "Homes.Owner"), false);
		assert.strictEqual(isOwnerObjectId("tibberlink.0", "LocalPulse.0.Owner"), false);
	});

	it("StoreOwnerData is not a native default in io-package.json (otherwise upgrades would store false before the one-time check)", () => {
		const ioPack = JSON.parse(readFileSync(join(__dirname, "..", "..", "io-package.json"), "utf8")) as { native: Record<string, unknown> };
		assert.ok(!Object.prototype.hasOwnProperty.call(ioPack.native, "StoreOwnerData"));
	});
});

// ── one-time startup check ─────────────────────────────────────────────────

interface MigrationMock {
	host: StoreOwnerDataHost;
	config: Record<string, unknown>;
	/** Stored native part of system.adapter.tibberlink.0. */
	storedNative: Record<string, unknown>;
	updates: Partial<ioBroker.AdapterConfig>[];
	infos: string[];
}

/**
 * Mock adapter with a stored instance configuration and stored adapter objects.
 *
 * @param storedNative - Stored native configuration of the instance.
 * @param objectIds - Full ids of stored adapter objects.
 * @returns Mock and recorded calls.
 */
function makeMigrationMock(storedNative: Record<string, unknown>, objectIds: string[]): MigrationMock {
	const config: Record<string, unknown> = { ...storedNative };
	const mock: MigrationMock = { host: undefined as unknown as StoreOwnerDataHost, config, storedNative: { ...storedNative }, updates: [], infos: [] };
	objectIds = [...objectIds];
	mock.host = {
		namespace: "tibberlink.0",
		config: config as unknown as ioBroker.AdapterConfig,
		log: {
			debug: () => {},
			info: (m: string) => mock.infos.push(m),
			warn: () => {},
			error: () => {},
		} as unknown as ioBroker.Logger,
		getForeignObjectAsync: (id: string) =>
			Promise.resolve(id === "system.adapter.tibberlink.0" ? ({ _id: id, type: "instance", native: { ...mock.storedNative } } as unknown as ioBroker.Object) : null),
		getAdapterObjectsAsync: () => Promise.resolve(Object.fromEntries(objectIds.map(id => [id, { type: "state" } as unknown as ioBroker.AnyObject]))),
		delObjectAsync: (id: string, options?: ioBroker.DelObjectOptions) => {
			for (let i = objectIds.length - 1; i >= 0; i--) {
				const full = `tibberlink.0.${id}`;
				if (objectIds[i] === full || (options?.recursive && objectIds[i].startsWith(`${full}.`))) {
					objectIds.splice(i, 1);
				}
			}
			return Promise.resolve();
		},
		updateConfig: (newConfig: Partial<ioBroker.AdapterConfig>) => {
			mock.updates.push(newConfig);
			Object.assign(mock.storedNative, newConfig);
			return Promise.resolve();
		},
	};
	return mock;
}

const EXISTING_OWNER_OBJECTS = [
	"tibberlink.0.Homes.h1.General.Id",
	"tibberlink.0.Homes.h1.Address.City",
	"tibberlink.0.Homes.h1.Owner",
	"tibberlink.0.Homes.h1.Owner.FirstName",
	"tibberlink.0.Homes.h1.Owner.ContactInfo.Email",
];
const FRESH_OBJECTS = ["tibberlink.0.info.connection", "tibberlink.0.Homes.h1.General.Id", "tibberlink.0.Homes.h1.Address.City"];

describe("Store account owner data – one-time startup check (#1020)", () => {
	it("existing installation with Owner.* objects and unset option: switches the option on and saves it", async () => {
		const mock = makeMigrationMock({ TibberAPIToken: "x" }, EXISTING_OWNER_OBJECTS);

		const result = await migrateStoreOwnerDataOption(mock.host);

		assert.strictEqual(result, "enabled-for-existing-owner-states");
		assert.deepStrictEqual(mock.updates, [{ StoreOwnerData: true }]);
		assert.strictEqual(mock.storedNative.StoreOwnerData, true);
		assert.strictEqual(mock.config.StoreOwnerData, true, "used in the current run as well");
	});

	it("fresh installation without Owner.* objects: stays off and saves nothing (no restart)", async () => {
		const mock = makeMigrationMock({ TibberAPIToken: "x" }, FRESH_OBJECTS);

		const result = await migrateStoreOwnerDataOption(mock.host);

		assert.strictEqual(result, "kept-off");
		assert.deepStrictEqual(mock.updates, []);
		assert.strictEqual(mock.storedNative.StoreOwnerData, undefined);
		assert.strictEqual(isStoreOwnerDataEnabled(mock.host.config), false);

		// next start: still nothing stored, still off
		assert.strictEqual(await migrateStoreOwnerDataOption(mock.host), "kept-off");
		assert.deepStrictEqual(mock.updates, []);
	});

	it("completely new installation without any objects: stays off", async () => {
		const mock = makeMigrationMock({}, []);
		assert.strictEqual(await migrateStoreOwnerDataOption(mock.host), "kept-off");
		assert.deepStrictEqual(mock.updates, []);
	});

	it("user explicitly set false while old Owner.* objects still exist: does not switch it back on", async () => {
		const mock = makeMigrationMock({ TibberAPIToken: "x", StoreOwnerData: false }, EXISTING_OWNER_OBJECTS);

		for (let start = 0; start < 3; start++) {
			assert.strictEqual(await migrateStoreOwnerDataOption(mock.host), "already-decided");
		}

		assert.deepStrictEqual(mock.updates, []);
		assert.strictEqual(mock.storedNative.StoreOwnerData, false);
		assert.strictEqual(mock.config.StoreOwnerData, false);
	});

	it("after the one-time switch-on, the restarted run keeps the stored true and saves nothing again", async () => {
		const mock = makeMigrationMock({ TibberAPIToken: "x" }, EXISTING_OWNER_OBJECTS);
		await migrateStoreOwnerDataOption(mock.host);
		assert.strictEqual(mock.updates.length, 1);

		// restart: config is loaded from the stored instance object
		mock.config.StoreOwnerData = mock.storedNative.StoreOwnerData;
		assert.strictEqual(await migrateStoreOwnerDataOption(mock.host), "already-decided");
		assert.strictEqual(mock.updates.length, 1, "no second save, so no restart loop");
		assert.strictEqual(mock.config.StoreOwnerData, true);
	});

	it("stored true is kept even if the Owner.* objects were deleted", async () => {
		const mock = makeMigrationMock({ StoreOwnerData: true }, FRESH_OBJECTS);
		assert.strictEqual(await migrateStoreOwnerDataOption(mock.host), "already-decided");
		assert.strictEqual(mock.config.StoreOwnerData, true);
		assert.deepStrictEqual(mock.updates, []);
	});

	it("does not change anything if the instance configuration cannot be read", async () => {
		const mock = makeMigrationMock({}, EXISTING_OWNER_OBJECTS);
		mock.host.getForeignObjectAsync = () => Promise.reject(new Error("db closed"));
		assert.strictEqual(await migrateStoreOwnerDataOption(mock.host), "skipped");
		assert.deepStrictEqual(mock.updates, []);
	});

	it("end to end: existing installation is migrated once, then writes Owner states again; after the user disables it, a restart keeps it off", async () => {
		const { caller, adapter, store } = makeCaller();
		const host = adapter as unknown as StoreOwnerDataHost & { config: Record<string, unknown> };
		const storedNative: Record<string, unknown> = { TibberAPIToken: "x" };
		const updates: Partial<ioBroker.AdapterConfig>[] = [];
		host.getForeignObjectAsync = () => Promise.resolve({ native: { ...storedNative } } as unknown as ioBroker.Object);
		host.getAdapterObjectsAsync = () =>
			Promise.resolve(Object.fromEntries(Object.keys(store.objects).map(id => [`tibberlink.0.${id}`, store.objects[id] as ioBroker.AnyObject])));
		host.updateConfig = newConfig => {
			updates.push(newConfig);
			Object.assign(storedNative, newConfig);
			return Promise.resolve();
		};

		// old version wrote Owner states
		host.config.StoreOwnerData = true;
		await caller.updateHomesFromAPI();
		await drainMicrotasks();
		assert.strictEqual(store.states[`Homes.${HOME}.Owner.FirstName`], "Erika");

		// upgrade to the new version: option not stored yet
		delete host.config.StoreOwnerData;
		assert.strictEqual(await migrateStoreOwnerDataOption(host), "enabled-for-existing-owner-states");
		assert.deepStrictEqual(updates, [{ StoreOwnerData: true }]);
		await caller.updateHomesFromAPI();
		await drainMicrotasks();
		assert.strictEqual(store.states[`Homes.${HOME}.Owner.ContactInfo.Email`], "erika@example.com");

		// restarted after saving: stored true
		assert.strictEqual(await migrateStoreOwnerDataOption(host), "already-decided");
		assert.strictEqual(updates.length, 1);

		// user disables the option in Admin; the next start deletes the Owner objects
		storedNative.StoreOwnerData = false;
		host.config.StoreOwnerData = false;
		delete store.states[`Homes.${HOME}.Owner.FirstName`];
		assert.strictEqual(await migrateStoreOwnerDataOption(host), "already-decided");
		await caller.updateHomesFromAPI();
		await drainMicrotasks();
		assert.strictEqual(updates.length, 1);
		assert.strictEqual(host.config.StoreOwnerData, false);
		assert.strictEqual(store.states[`Homes.${HOME}.Owner.FirstName`], undefined, "Owner states are not written anymore");
		assert.deepStrictEqual(idsBelow(store, `Homes.${HOME}.Owner`), []);
	});
});


// ── deletion when switched off ─────────────────────────────────────────────

function makeDeletionMock(storedNative: Record<string, unknown>, objectIds: string[]): {
	host: StoreOwnerDataHost;
	objects: Record<string, object>;
	states: Record<string, unknown>;
	deletes: { id: string; options?: ioBroker.DelObjectOptions }[];
	logs: string[];
} {
	const { adapter, store } = createMockAdapter({ ...storedNative, HomesList: [] });
	for (const id of objectIds) {
		const isState = id.split(".").length > 3 || id === "info.connection";
		store.objects[id] = { type: isState ? "state" : "channel", common: {}, native: {} };
		if (isState) {
			store.states[id] = `value of ${id}`;
		}
	}
	const deletes: { id: string; options?: ioBroker.DelObjectOptions }[] = [];
	const logs: string[] = [];
	const host = adapter as unknown as StoreOwnerDataHost;
	host.getForeignObjectAsync = () => Promise.resolve({ native: { ...storedNative } } as unknown as ioBroker.Object);
	host.getAdapterObjectsAsync = () =>
		Promise.resolve(Object.fromEntries(Object.keys(store.objects).map(id => [`tibberlink.0.${id}`, store.objects[id] as ioBroker.AnyObject])));
	const originalDelete = adapter.delObjectAsync.bind(adapter);
	host.delObjectAsync = (id, options) => {
		deletes.push({ id, options });
		return originalDelete(id, options);
	};
	host.log = {
		silly: (m: string) => logs.push(m),
		debug: (m: string) => logs.push(m),
		info: (m: string) => logs.push(m),
		warn: (m: string) => logs.push(m),
		error: (m: string) => logs.push(m),
	} as unknown as ioBroker.Logger;
	return { host, objects: store.objects, states: store.states, deletes, logs };
}

const DELETION_KEEP = [
	"info.connection",
	"Homes",
	"Homes.h1",
	"Homes.h1.General.Id",
	"Homes.h1.Address",
	"Homes.h1.Address.City",
	"Homes.h1.Address.Latitude",
	"Homes.h1.OwnerX.Name",
	"Homes.removed-home.Address.City",
	"LocalPulse.0.Owner.Name",
];
const DELETION_OWNER = [
	"Homes.h1.Owner",
	"Homes.h1.Owner.Name",
	"Homes.h1.Owner.ContactInfo",
	"Homes.h1.Owner.ContactInfo.Email",
	"Homes.h1.Owner.ContactInfo.Mobile",
	// Older installation: Owner channel is missing; this home is no longer configured.
	"Homes.removed-home.Owner.Name",
];

describe("Store account owner data – delete existing Owner states (#1020)", () => {
	it("explicit false deletes every Owner subtree recursively and keeps Address.* and other states", async () => {
		const m = makeDeletionMock({ StoreOwnerData: false }, [...DELETION_KEEP, ...DELETION_OWNER]);
		m.host.config.StoreOwnerData = true; // the stored instance configuration decides
		const keptObjects = Object.fromEntries(DELETION_KEEP.map(id => [id, m.objects[id]]));
		const keptStates = Object.fromEntries(Object.entries(m.states).filter(([id]) => DELETION_KEEP.includes(id)));

		assert.strictEqual(await migrateStoreOwnerDataOption(m.host), "already-decided");

		assert.deepStrictEqual(m.deletes, [
			{ id: "Homes.h1.Owner", options: { recursive: true } },
			{ id: "Homes.removed-home.Owner", options: { recursive: true } },
		]);
		assert.deepStrictEqual(m.objects, keptObjects);
		assert.deepStrictEqual(m.states, keptStates);
		assert.strictEqual(m.host.config.StoreOwnerData, false);
		assert.strictEqual(m.logs.length, 1);
		assert.match(m.logs[0], /deleted the account owner data of 2 home\(s\)/);
	});

	it("missing key with existing Owner objects migrates to true and deletes nothing", async () => {
		const m = makeDeletionMock({}, [...DELETION_KEEP, ...DELETION_OWNER]);
		m.host.updateConfig = () => Promise.resolve();
		m.host.config.StoreOwnerData = false; // in-memory false must not cause deletion
		const before = structuredClone({ objects: m.objects, states: m.states });

		assert.strictEqual(await migrateStoreOwnerDataOption(m.host), "enabled-for-existing-owner-states");

		assert.deepStrictEqual(m.deletes, []);
		assert.deepStrictEqual({ objects: m.objects, states: m.states }, before);
	});

	it("missing key without existing Owner objects deletes nothing", async () => {
		const m = makeDeletionMock({}, DELETION_KEEP);
		const before = structuredClone({ objects: m.objects, states: m.states });
		assert.strictEqual(await migrateStoreOwnerDataOption(m.host), "kept-off");
		assert.deepStrictEqual(m.deletes, []);
		assert.deepStrictEqual({ objects: m.objects, states: m.states }, before);
		assert.deepStrictEqual(m.logs, []);
	});

	it("stored true deletes nothing", async () => {
		const m = makeDeletionMock({ StoreOwnerData: true }, [...DELETION_KEEP, ...DELETION_OWNER]);
		m.host.config.StoreOwnerData = false;
		const before = structuredClone({ objects: m.objects, states: m.states });
		assert.strictEqual(await migrateStoreOwnerDataOption(m.host), "already-decided");
		assert.deepStrictEqual(m.deletes, []);
		assert.deepStrictEqual({ objects: m.objects, states: m.states }, before);
		assert.deepStrictEqual(m.logs, []);
	});

	it("explicit false without Owner objects does nothing and logs nothing", async () => {
		const m = makeDeletionMock({ StoreOwnerData: false }, DELETION_KEEP);
		const before = structuredClone({ objects: m.objects, states: m.states });
		assert.strictEqual(await migrateStoreOwnerDataOption(m.host), "already-decided");
		assert.deepStrictEqual(m.deletes, []);
		assert.deepStrictEqual({ objects: m.objects, states: m.states }, before);
		assert.deepStrictEqual(m.logs, []);
	});

	it("deletes nothing if the stored instance configuration cannot be read", async () => {
		const m = makeDeletionMock({ StoreOwnerData: false }, [...DELETION_KEEP, ...DELETION_OWNER]);
		m.host.getForeignObjectAsync = () => Promise.reject(new Error("db closed"));
		assert.strictEqual(await migrateStoreOwnerDataOption(m.host), "skipped");
		assert.deepStrictEqual(m.deletes, []);
	});

	it("continues deleting other homes if one deletion fails", async () => {
		const m = makeDeletionMock({ StoreOwnerData: false }, [...DELETION_KEEP, ...DELETION_OWNER]);
		const del = m.host.delObjectAsync;
		m.host.delObjectAsync = (id, options) => (id === "Homes.h1.Owner" ? Promise.reject(new Error("failed")) : del(id, options));
		assert.strictEqual(await migrateStoreOwnerDataOption(m.host), "already-decided");
		assert.ok(m.objects["Homes.h1.Owner"]);
		assert.strictEqual(m.objects["Homes.removed-home.Owner.Name"], undefined);
		assert.strictEqual(m.logs.length, 2);
		assert.match(m.logs[1], /deleted the account owner data of 1 home\(s\)/);
	});

	it("end to end: migrate to true, user switches off, restart deletes Owner data, further restart is a no-op", async () => {
		const storedNative: Record<string, unknown> = { TibberAPIToken: "x" };
		const logs: string[] = [];
		const deletes: string[] = [];
		const { store } = createMockAdapter();

		async function start(initial = false): Promise<ReturnType<typeof makeCaller>> {
			const run = makeCaller({ ...storedNative });
			// Share the persisted objects and states across simulated adapter restarts.
			Object.assign(run.store.objects, store.objects);
			Object.assign(run.store.states, store.states);
			for (const key of [...Object.keys(store.objects)]) {
				delete store.objects[key];
			}
			for (const key of [...Object.keys(store.states)]) {
				delete store.states[key];
			}
			const host = run.adapter;
			host.getForeignObjectAsync = () => Promise.resolve({ native: { ...storedNative } } as unknown as ioBroker.Object);
			host.getAdapterObjectsAsync = () =>
				Promise.resolve(Object.fromEntries(Object.keys(run.store.objects).map(id => [`tibberlink.0.${id}`, run.store.objects[id] as ioBroker.AnyObject])));
			host.updateConfig = newConfig => {
				Object.assign(storedNative, newConfig);
				return Promise.resolve();
			};
			const del = host.delObjectAsync;
			host.delObjectAsync = (id, options) => {
				deletes.push(id);
				return del(id, options);
			};
			host.log.info = ((message: unknown) => {
				logs.push(String(message));
			}) as ioBroker.Logger["info"];
			if (initial) {
				host.config.StoreOwnerData = true; // simulate an older version that always stored owner data
			} else {
				await repairMissingParentObjects(host as never);
				await migrateStoreOwnerDataOption(host);
			}
			await run.caller.updateHomesFromAPI();
			await drainMicrotasks();
			return run;
		}

		function persist(run: ReturnType<typeof makeCaller>): void {
			for (const key of Object.keys(store.objects)) {
				delete store.objects[key];
			}
			for (const key of Object.keys(store.states)) {
				delete store.states[key];
			}
			Object.assign(store.objects, structuredClone(run.store.objects));
			Object.assign(store.states, structuredClone(run.store.states));
		}

		let run = await start(true);
		assert.strictEqual(run.store.states[`Homes.${HOME}.Owner.Name`], "Erika Mustermann");
		persist(run);

		// Upgrade: option missing -> migration switches it on and keeps the data.
		run = await start();
		assert.strictEqual(storedNative.StoreOwnerData, true);
		assert.deepStrictEqual(deletes, []);
		persist(run);

		run = await start();
		assert.strictEqual(run.store.states[`Homes.${HOME}.Owner.ContactInfo.Email`], "erika@example.com");
		assert.deepStrictEqual(deletes, []);
		persist(run);

		// User switches the option off; restart deletes the whole Owner subtree.
		storedNative.StoreOwnerData = false;
		logs.length = 0;
		run = await start();
		assert.deepStrictEqual(deletes, [`Homes.${HOME}.Owner`]);
		assert.deepStrictEqual(idsBelow(run.store, `Homes.${HOME}.Owner`), []);
		assert.strictEqual(run.store.states[`Homes.${HOME}.Address.address1`], "Example Street 1");
		assert.strictEqual(run.store.states[`Homes.${HOME}.General.Id`], HOME);
		assert.strictEqual(logs.length, 1);
		persist(run);

		// Further restart: nothing to delete, no log, and Owner data stays deleted.
		logs.length = 0;
		run = await start();
		await repairMissingParentObjects(run.adapter as never);
		assert.deepStrictEqual(deletes, [`Homes.${HOME}.Owner`]);
		assert.deepStrictEqual(idsBelow(run.store, `Homes.${HOME}.Owner`), []);
		assert.deepStrictEqual(logs, []);
		assert.strictEqual(storedNative.StoreOwnerData, false);
		assert.strictEqual(run.store.states[`Homes.${HOME}.Address.address1`], "Example Street 1");
	});

	it("parent repair does not recreate Owner parents when the option is explicitly off", async () => {
		const m = makeDeletionMock({ StoreOwnerData: false }, [...DELETION_KEEP, "Homes.h1.Owner.ContactInfo.Email"]);
		await repairMissingParentObjects(m.host as never);
		assert.strictEqual(m.objects["Homes.h1.Owner"], undefined);
		assert.strictEqual(m.objects["Homes.h1.Owner.ContactInfo"], undefined);
		await migrateStoreOwnerDataOption(m.host);
		assert.deepStrictEqual(Object.keys(m.objects).filter(id => isOwnerObjectId("tibberlink.0", id)), []);
	});
});
