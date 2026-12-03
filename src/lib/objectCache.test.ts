import assert from "node:assert";
import { KNOWN_OBJECTS_TTL_MS, ProjectUtils } from "./projectUtils.ts";
import { createMockAdapter } from "./testHelpers.test.ts";

type Helper = ProjectUtils & {
	deleteObject(id: string, options?: { recursive?: boolean }): Promise<void>;
	getStateValue(id: string): Promise<unknown>;
};

/**
 * Mock adapter that counts object DB calls.
 *
 * @returns Two helpers sharing one adapter, the store and the counters.
 */
function setup(): {
	a: Helper;
	b: Helper;
	store: ReturnType<typeof createMockAdapter>["store"];
	calls: { notExists: number; getObject: number };
} {
	const { adapter, store } = createMockAdapter();
	const calls = { notExists: 0, getObject: 0 };
	const ad = adapter as unknown as {
		setObjectNotExistsAsync: (id: string, obj: object) => Promise<void>;
		getObjectAsync: (id: string) => Promise<unknown>;
	};
	const origNotExists = ad.setObjectNotExistsAsync.bind(adapter);
	const origGetObject = ad.getObjectAsync.bind(adapter);
	ad.setObjectNotExistsAsync = (id, obj) => {
		calls.notExists++;
		return origNotExists(id, obj);
	};
	ad.getObjectAsync = id => {
		calls.getObject++;
		return origGetObject(id);
	};
	return { a: new ProjectUtils(adapter) as Helper, b: new ProjectUtils(adapter) as Helper, store, calls };
}

describe("ProjectUtils – known objects cache (#1007)", () => {
	it("checks the object DB only on the first write of a state", async () => {
		const { a, store, calls } = setup();
		for (let i = 0; i < 10; i++) {
			await a.checkAndSetValueNumber("Homes.h1.CurrentPrice.total", i, "total");
		}
		assert.strictEqual(calls.notExists, 1);
		assert.strictEqual(store.states["Homes.h1.CurrentPrice.total"], 9);
	});

	it("shares the cache between helpers of the same adapter (e.g. API caller and calculator)", async () => {
		const { a, b, calls } = setup();
		await a.checkAndSetValue("Homes.h1.PricesToday.json", "[]");
		await b.checkAndSetValue("Homes.h1.PricesToday.json", "[1]");
		assert.strictEqual(calls.notExists, 1);
	});

	it("still merges the object in forceMode (e.g. role updates on start)", async () => {
		const { a, store } = setup();
		await a.checkAndSetValue("Homes.h1.x", "v", "d", "text");
		await a.checkAndSetValue("Homes.h1.x", "v", "d", "json", false, false, true);
		assert.strictEqual((store.objects["Homes.h1.x"] as { common: { role: string } }).common.role, "json");
	});

	it("creates an object again after it was deleted with deleteObject()", async () => {
		const { a, store, calls } = setup();
		await a.checkAndSetValue("Homes.h1.Calculations.0.Output", "true");
		await a.deleteObject("Homes.h1.Calculations.0", { recursive: true });
		assert.strictEqual(store.objects["Homes.h1.Calculations.0.Output"], undefined);
		await a.checkAndSetValue("Homes.h1.Calculations.0.Output", "false");
		assert.strictEqual(calls.notExists, 2);
		assert.ok(store.objects["Homes.h1.Calculations.0.Output"], "object exists again");
	});

	it("reads a known state without an extra object DB read", async () => {
		const { a, calls } = setup();
		await a.checkAndSetValue("Homes.h1.y", "abc");
		const before = calls.getObject;
		assert.strictEqual(await a.getStateValue("Homes.h1.y"), "abc");
		assert.strictEqual(calls.getObject, before);
	});

	it("forgets everything after the TTL, so objects deleted by the user are created again", async () => {
		const { a, calls } = setup();
		const realNow = Date.now;
		try {
			await a.checkAndSetValue("Homes.h1.z", "1");
			const start = realNow();
			Date.now = () => start + KNOWN_OBJECTS_TTL_MS + 1;
			await a.checkAndSetValue("Homes.h1.z", "2");
			assert.strictEqual(calls.notExists, 2);
		} finally {
			Date.now = realNow;
		}
	});
});
