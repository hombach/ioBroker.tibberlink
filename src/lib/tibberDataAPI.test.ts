import assert from "node:assert";
import axios, { AxiosError, AxiosHeaders } from "axios";
import { createMockAdapter, drainMicrotasks } from "./testHelpers.test.ts";
import { TibberDataAPI } from "./tibberDataAPI.ts";

// Real capability payload of a go-e charger ("go-e Garage Ost") from issue #925 debug output.
const GOE_CHARGER = {
	id: "device-goe-1",
	externalId: "goe:0123456",
	info: { name: "go-e Garage Ost", brand: "go-e", model: "Charger" },
	status: { lastSeen: "2026-07-30T06:25:23.770Z" },
	capabilities: [
		{ id: "grid.phaseCount", description: "number of phases being used for charging", value: 1, unit: "" },
		{ id: "connector.status", description: "charger connector status", value: "connected", availableValues: ["connected", "disconnected", "unknown"] },
		{ id: "charging.status", description: "charger charging status", value: "idle", availableValues: ["charging", "idle", "unknown"] },
		{ id: "charging.current.max", description: "maximum allowed charge current", value: 8, unit: "A" },
		{ id: "charging.current.offlineFallback", description: "fallback current if charger goes offline", value: 0, unit: "A" },
	],
};

type ChargerWriter = { writeChargerStates(d: unknown, homeId: string): Promise<void> };
type Detector = { isVehicle(d: unknown): boolean; isCharger(d: unknown): boolean };

function makeDataApi(): ReturnType<typeof createMockAdapter> {
	return createMockAdapter();
}

describe("TibberDataAPI – writeChargerStates (#925)", () => {
	it("writes every go-e charger capability as a typed state", async () => {
		const { adapter, store } = makeDataApi();
		const api = new TibberDataAPI(adapter);

		await (api as unknown as ChargerWriter).writeChargerStates(GOE_CHARGER, "home-1");
		await drainMicrotasks();

		const base = "Chargers.0123456";
		// numeric capabilities (dots sanitized to underscores)
		assert.strictEqual(store.states[`${base}.grid_phaseCount`], 1);
		assert.strictEqual(store.states[`${base}.charging_current_max`], 8);
		assert.strictEqual(store.states[`${base}.charging_current_offlineFallback`], 0);
		// enum/string capabilities
		assert.strictEqual(store.states[`${base}.connector_status`], "connected");
		assert.strictEqual(store.states[`${base}.charging_status`], "idle");
		// metadata
		assert.strictEqual(store.states[`${base}.HomeId`], "home-1");
		assert.strictEqual(store.states[`${base}.Brand`], "go-e");
		assert.strictEqual(store.states[`${base}.Model`], "Charger");
		// device-reported last-seen timestamp (status.lastSeen)
		assert.strictEqual(store.states[`${base}.LastSeen`], "2026-07-30T06:25:23.770Z");
	});

	it("types numeric capabilities as number and string enums as string", async () => {
		const { adapter, store } = makeDataApi();
		const api = new TibberDataAPI(adapter);

		await (api as unknown as ChargerWriter).writeChargerStates(GOE_CHARGER, "home-1");
		await drainMicrotasks();

		const base = "Chargers.0123456";
		assert.strictEqual(typeof store.states[`${base}.charging_current_max`], "number");
		assert.strictEqual(typeof store.states[`${base}.connector_status`], "string");
		// the state object for a numeric capability must be typed "number"
		assert.strictEqual((store.objects[`${base}.charging_current_max`] as { common?: { type?: string } })?.common?.type, "number");
	});

	it("classifies the go-e as a charger, not a vehicle", () => {
		const { adapter } = makeDataApi();
		const api = new TibberDataAPI(adapter);
		// charger has charging.current.* but no range.remaining
		assert.strictEqual((api as unknown as Detector).isCharger(GOE_CHARGER), true);
		assert.strictEqual((api as unknown as Detector).isVehicle(GOE_CHARGER), false);
	});

	// Wallbox Pulsar Plus reports an EMPTY externalId (#925 tester feedback) → must fall back to the
	// device id instead of producing an invalid state path "Chargers." (id ending in ".").
	it("falls back to the device id when externalId is empty", async () => {
		const { adapter, store } = makeDataApi();
		const api = new TibberDataAPI(adapter);
		const pulsar = {
			id: "wallbox-abc-123",
			externalId: "",
			info: { name: "PulsarPlus SN 161722" },
			capabilities: [
				{ id: "connector.status", description: "charger connector status", value: "connected", availableValues: ["connected", "disconnected", "unknown"] },
				{ id: "charging.status", description: "charger charging status", value: "idle", availableValues: ["charging", "idle", "unknown"] },
				{ id: "charging.current.max", description: "maximum allowed charge current", value: 16, unit: "A" },
				{ id: "charging.current.offlineFallback", description: "fallback current if charger goes offline", value: 0, unit: "A" },
			],
		};

		await (api as unknown as ChargerWriter).writeChargerStates(pulsar, "home-1");
		await drainMicrotasks();

		const base = "Chargers.wallbox-abc-123";
		assert.strictEqual(store.states[`${base}.charging_current_max`], 16);
		assert.strictEqual(store.states[`${base}.connector_status`], "connected");
		assert.strictEqual(store.states[`${base}.HomeId`], "home-1");
		// no invalid "Chargers." channel must be created
		assert.strictEqual(store.objects["Chargers."], undefined);
	});
});

// The Data API init failed with only "Request failed with status code 400" logged, hiding the actual
// OAuth error (e.g. invalid_grant) that Tibber returns in the response body (#940). describeError must
// surface HTTP status + body so the reason is visible in the log.
type ErrorDescriber = { describeError(e: unknown): string };

function makeAxiosError(status: number, data: unknown): AxiosError {
	return new AxiosError("Request failed with status code " + status, "ERR_BAD_REQUEST", undefined, undefined, {
		status,
		statusText: "Bad Request",
		data,
		headers: new AxiosHeaders(),
		config: { headers: new AxiosHeaders() },
	});
}

describe("TibberDataAPI – describeError (#940)", () => {
	const describe_ = (e: unknown): string => (TibberDataAPI as unknown as ErrorDescriber).describeError(e);

	it("surfaces HTTP status and the OAuth error body from an axios error", () => {
		const err = makeAxiosError(400, { error: "invalid_grant", error_description: "The authorization code is invalid or expired." });
		const msg = describe_(err);
		assert.ok(msg.includes("HTTP 400"), `expected HTTP 400 in "${msg}"`);
		assert.ok(msg.includes("invalid_grant"), `expected invalid_grant in "${msg}"`);
		assert.ok(msg.includes("invalid or expired"), `expected error_description in "${msg}"`);
	});

	it("passes through a plain string response body", () => {
		const err = makeAxiosError(401, "unauthorized_client");
		const msg = describe_(err);
		assert.ok(msg.includes("HTTP 401"), `expected HTTP 401 in "${msg}"`);
		assert.ok(msg.includes("unauthorized_client"), `expected body in "${msg}"`);
	});

	it("falls back to the axios message when there is no response (network/timeout)", () => {
		const err = new AxiosError("timeout of 30000ms exceeded", "ECONNABORTED");
		const msg = describe_(err);
		assert.ok(msg.includes("no response"), `expected network hint in "${msg}"`);
		assert.ok(msg.includes("timeout"), `expected original message in "${msg}"`);
	});

	it("uses the plain message for a non-axios Error", () => {
		assert.strictEqual(describe_(new Error("boom")), "boom");
	});
});

describe("TibberDataAPI – User-Agent", () => {
	const adapterUserAgent = "ioBroker/7.2.5 ioBroker.tibberlink/7.4.3 (0123456789abcdef)";

	type DataApiPrivate = {
		exchangeCode(clientId: string, clientSecret: string, code: string): Promise<unknown>;
		refreshTokens(clientId: string, clientSecret: string, refreshToken: string): Promise<unknown>;
		fetchHomes(token: string): Promise<unknown>;
		fetchDevices(token: string, homeId: string): Promise<unknown>;
		fetchDevice(token: string, homeId: string, deviceId: string): Promise<unknown>;
	};

	const tokenData = { access_token: "access-token", refresh_token: "refresh-token", expires_in: 3600 };

	async function capturedHeaders(
		method: "get" | "post",
		invoke: (api: DataApiPrivate) => Promise<unknown>,
		userAgent?: string,
	): Promise<Record<string, string>> {
		const { adapter } = createMockAdapter();
		const api = new TibberDataAPI(adapter);
		if (userAgent !== undefined) {
			api.setUserAgent(userAgent);
		}
		let headers: Record<string, string> = {};
		const original = axios[method];
		const stub = (...args: unknown[]): Promise<unknown> => {
			const cfg = (method === "get" ? args[1] : args[2]) as { headers: Record<string, string> };
			headers = cfg.headers;
			return Promise.resolve(method === "post" ? { data: tokenData } : { data: [] });
		};
		(axios as unknown as Record<"get" | "post", unknown>)[method] = stub;
		try {
			await invoke(api as unknown as DataApiPrivate);
		} finally {
			(axios as unknown as Record<"get" | "post", typeof original>)[method] = original;
		}
		return headers;
	}

	it("sends the adapter User-Agent together with the request headers", async () => {
		const headers = await capturedHeaders("get", api => api.fetchHomes("token-123"), adapterUserAgent);
		assert.strictEqual(headers["User-Agent"], adapterUserAgent);
		assert.strictEqual(headers.Authorization, "Bearer token-123");
	});

	it("keeps the axios default when no User-Agent was set", async () => {
		const headers = await capturedHeaders("get", api => api.fetchHomes("token-123"));
		assert.strictEqual(headers["User-Agent"], undefined);
		assert.strictEqual(headers.Authorization, "Bearer token-123");
	});

	it("sends the adapter User-Agent with the token exchange POST", async () => {
		const headers = await capturedHeaders(
			"post",
			api => api.exchangeCode("client-id", "client-secret", "auth-code"),
			adapterUserAgent,
		);
		assert.strictEqual(headers["User-Agent"], adapterUserAgent);
		assert.strictEqual(headers["Content-Type"], "application/x-www-form-urlencoded");
	});

	it("keeps the axios default on token exchange when no User-Agent was set", async () => {
		const headers = await capturedHeaders("post", api => api.exchangeCode("client-id", "client-secret", "auth-code"));
		assert.strictEqual(headers["User-Agent"], undefined);
		assert.strictEqual(headers["Content-Type"], "application/x-www-form-urlencoded");
	});

	it("sends the adapter User-Agent with the token refresh POST", async () => {
		const headers = await capturedHeaders(
			"post",
			api => api.refreshTokens("client-id", "client-secret", "refresh-token"),
			adapterUserAgent,
		);
		assert.strictEqual(headers["User-Agent"], adapterUserAgent);
		assert.strictEqual(headers["Content-Type"], "application/x-www-form-urlencoded");
	});

	it("keeps the axios default on token refresh when no User-Agent was set", async () => {
		const headers = await capturedHeaders(
			"post",
			api => api.refreshTokens("client-id", "client-secret", "refresh-token"),
		);
		assert.strictEqual(headers["User-Agent"], undefined);
		assert.strictEqual(headers["Content-Type"], "application/x-www-form-urlencoded");
	});

	it("sends the adapter User-Agent with the devices and device GET requests", async () => {
		const devices = await capturedHeaders("get", api => api.fetchDevices("token-123", "home-1"), adapterUserAgent);
		assert.strictEqual(devices["User-Agent"], adapterUserAgent);
		assert.strictEqual(devices.Authorization, "Bearer token-123");

		const device = await capturedHeaders("get", api => api.fetchDevice("token-123", "home-1", "device-1"), adapterUserAgent);
		assert.strictEqual(device["User-Agent"], adapterUserAgent);
		assert.strictEqual(device.Authorization, "Bearer token-123");
	});

	it("keeps the axios default on devices and device GET requests when no User-Agent was set", async () => {
		const devices = await capturedHeaders("get", api => api.fetchDevices("token-123", "home-1"));
		assert.strictEqual(devices["User-Agent"], undefined);
		assert.strictEqual(devices.Authorization, "Bearer token-123");

		const device = await capturedHeaders("get", api => api.fetchDevice("token-123", "home-1", "device-1"));
		assert.strictEqual(device["User-Agent"], undefined);
		assert.strictEqual(device.Authorization, "Bearer token-123");
	});
});
