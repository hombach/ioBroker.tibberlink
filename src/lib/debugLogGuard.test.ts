import * as assert from "node:assert";
import { isDebugLogEnabled } from "./projectUtils.ts";
import { TibberAPICaller } from "./tibberAPICaller.ts";
import { createMockAdapter, drainMicrotasks } from "./testHelpers.test.ts";
import type { IConfig } from "tibber-api";

describe("isDebugLogEnabled", () => {
	it("returns true only for debug and silly log levels", () => {
		assert.strictEqual(isDebugLogEnabled({ level: "silly" }), true);
		assert.strictEqual(isDebugLogEnabled({ level: "debug" }), true);
		assert.strictEqual(isDebugLogEnabled({ level: "info" }), false);
		assert.strictEqual(isDebugLogEnabled({ level: "warn" }), false);
		assert.strictEqual(isDebugLogEnabled({ level: "error" }), false);
		assert.strictEqual(isDebugLogEnabled(undefined), false);
	});

	it("skips JSON.stringify in guarded log.debug calls when log.level is info and executes it when debug/silly", async () => {
		const origStringify = JSON.stringify;
		let stringifyCalls = 0;

		const runWithLevel = async (level: ioBroker.LogLevel): Promise<{ debugMessages: string[]; stringifyCount: number }> => {
			const { adapter } = createMockAdapter();
			const debugMessages: string[] = [];
			(adapter.log as { level: ioBroker.LogLevel }).level = level;
			adapter.log.debug = (msg: string): void => {
				debugMessages.push(msg);
			};

			const caller = new TibberAPICaller({ apiEndpoint: { apiKey: "test", queryUrl: "https://api.tibber.com/v1-beta/gql" } } as IConfig, adapter);
			(caller.tibberQuery as unknown as { getHomes: unknown }).getHomes = (): Promise<unknown> =>
				Promise.resolve([{ id: "home-1", appNickname: "Home", features: { realTimeConsumptionEnabled: true } }]);

			stringifyCalls = 0;
			JSON.stringify = ((...args: Parameters<typeof JSON.stringify>): string => {
				stringifyCalls++;
				return origStringify(...args);
			}) as typeof JSON.stringify;

			try {
				await caller.updateHomesFromAPI();
				await drainMicrotasks();
			} finally {
				JSON.stringify = origStringify;
			}
			return { debugMessages, stringifyCount: stringifyCalls };
		};

		const infoResult = await runWithLevel("info");
		assert.strictEqual(infoResult.stringifyCount, 0, "JSON.stringify must not be called at info level");
		assert.strictEqual(infoResult.debugMessages.length, 0);

		const debugResult = await runWithLevel("debug");
		assert.ok(debugResult.stringifyCount >= 1, "JSON.stringify should be called at debug level");
		assert.ok(debugResult.debugMessages.some(m => m.includes("home(s) from tibber api")));

		const sillyResult = await runWithLevel("silly");
		assert.ok(sillyResult.stringifyCount >= 1, "JSON.stringify should be called at silly level");
		assert.ok(sillyResult.debugMessages.some(m => m.includes("home(s) from tibber api")));
	});
});
