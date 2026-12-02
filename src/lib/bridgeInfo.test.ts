import assert from "node:assert";
import axios from "axios";
import { createMockAdapter } from "./testHelpers.test.ts";
import { findConfiguredNode, TibberLocal } from "./tibberLocal.ts";

// Real answers of a Tibber Bridge (FW esp 1811-97099eed / efr 835-942ac28e), reduced to the used fields.
const STATUS = {
	pairing_status: "idle",
	up_time: 1182273546,
	poll_time: 5000,
	firmware: { esp: "1811-97099eed", efr: "835-942ac28e" },
	wifi_status: { rssi: -50, connected: true },
	mqtt_status: { connected: true, subscribed: true },
	ota_update_running: false,
};
const NODES = [{ node_id: 2, product_model: "TFD01", available: true, paired: true, last_data_ms: 1274 }];

type Answers = Record<string, unknown | number>;

/**
 * Runs `fn` with axios.request answering from `answers` (number = HTTP error status).
 *
 * @param answers - Answer per Bridge path.
 * @param fn - Test body.
 * @returns The requested paths.
 */
async function withBridge(answers: Answers, fn: () => Promise<void>): Promise<string[]> {
	const requested: string[] = [];
	const original = axios.request;
	(axios as unknown as { request: (cfg: { url: string }) => Promise<unknown> }).request = cfg => {
		requested.push(cfg.url);
		const answer = answers[cfg.url];
		if (typeof answer === "number") {
			return Promise.reject(Object.assign(new Error(`HTTP ${answer}`), { response: { status: answer } }));
		}
		return Promise.resolve({ data: answer, status: 200 });
	};
	try {
		await fn();
	} finally {
		(axios as unknown as { request: typeof original }).request = original;
	}
	return requested;
}

function makeLocal(nodeId: number): {
	local: TibberLocal;
	store: ReturnType<typeof createMockAdapter>["store"];
	warnings: string[];
} {
	const { adapter, store } = createMockAdapter({
		UseLocalPulseData: true,
		PulseList: [{ puName: "Pulse", tibberBridgeUrl: "10.0.0.1", tibberBridgePassword: "pw", tibberPulseLocalNodeId: nodeId }],
	});
	const warnings: string[] = [];
	(adapter.log as { warn: (msg: string) => void }).warn = msg => warnings.push(msg);
	return { local: new TibberLocal(adapter), store, warnings };
}

describe("findConfiguredNode", () => {
	it("finds the configured node and reports its availability", () => {
		assert.deepStrictEqual(findConfiguredNode(NODES, 2), { found: true, available: true, knownNodeIds: [2] });
	});
	it("reports a missing node together with all known node IDs", () => {
		const nodes = [{ node_id: 3, available: true }, { node_id: 2, available: false }];
		assert.deepStrictEqual(findConfiguredNode(nodes, 1), { found: false, available: false, knownNodeIds: [2, 3] });
	});
	it("handles a node ID stored as string and an invalid answer", () => {
		assert.strictEqual(findConfiguredNode(NODES, "2" as unknown as number).found, true);
		assert.deepStrictEqual(findConfiguredNode({ error: "x" }, 2), { found: false, available: false, knownNodeIds: [] });
	});
});

describe("TibberLocal – Bridge info (#992)", () => {
	const P = "LocalPulse.0.BridgeInfo";

	it("writes Bridge status and node availability with official roles", async () => {
		const { local, store, warnings } = makeLocal(2);
		await withBridge({ "/status.json": STATUS, "/nodes.json": NODES }, () => local.updateBridgeInfo(0));

		assert.strictEqual(store.states[`${P}.firmware_esp`], "1811-97099eed");
		assert.strictEqual(store.states[`${P}.firmware_efr`], "835-942ac28e");
		assert.strictEqual(store.states[`${P}.wifi_rssi`], -50);
		assert.strictEqual(store.states[`${P}.cloud_connected`], true);
		assert.strictEqual(store.states[`${P}.uptime_ms`], 1182273546);
		assert.strictEqual(store.states[`${P}.ota_update_running`], false);
		assert.strictEqual(store.states[`${P}.node_available`], true);
		const role = (id: string): string | undefined => (store.objects[`${P}.${id}`] as { common?: { role?: string } })?.common?.role;
		assert.strictEqual(role("firmware_esp"), "info.firmware");
		assert.strictEqual(role("wifi_rssi"), "value.rssi");
		assert.strictEqual(role("cloud_connected"), "indicator.reachable");
		assert.strictEqual(role("uptime_ms"), "value.interval");
		assert.strictEqual(role("ota_update_running"), "indicator.working");
		assert.strictEqual(role("node_available"), "indicator.reachable");
		assert.deepStrictEqual(warnings, []);
	});

	it("warns once with the paired node IDs if the configured node ID is wrong", async () => {
		const { local, store, warnings } = makeLocal(1);
		await withBridge({ "/status.json": STATUS, "/nodes.json": NODES }, async () => {
			await local.updateBridgeInfo(0);
			await local.updateBridgeInfo(0);
		});
		assert.strictEqual(warnings.length, 1, "warning only once");
		assert.match(warnings[0], /node ID 1 is not paired with the Bridge - paired node IDs: 2/);
		assert.strictEqual(store.states[`${P}.node_available`], false);
	});

	it("does not request a path again that the Bridge firmware does not have (404)", async () => {
		const { local, store, warnings } = makeLocal(2);
		const requested = await withBridge({ "/status.json": 404, "/nodes.json": 404 }, async () => {
			await local.updateBridgeInfo(0);
			await local.updateBridgeInfo(0);
		});
		assert.deepStrictEqual(requested, ["/status.json", "/nodes.json"]);
		assert.strictEqual(store.states[`${P}.node_available`], undefined);
		assert.deepStrictEqual(warnings, [], "older firmware is no reason for a warning");
	});

	it("keeps quiet on other errors (Bridge offline) and tries again next time", async () => {
		const { local, warnings } = makeLocal(2);
		const requested = await withBridge({ "/status.json": 500, "/nodes.json": 500 }, async () => {
			await local.updateBridgeInfo(0);
			await local.updateBridgeInfo(0);
		});
		assert.strictEqual(requested.length, 4);
		assert.deepStrictEqual(warnings, []);
	});
});
