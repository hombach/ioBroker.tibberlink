import assert from "node:assert";
import { isAfternoonPricesTomorrowRetryWindow, pricesTomorrowAttemptDelayMs, pricesTomorrowExpected, pricesTomorrowStateNeedsFetch } from "./projectUtils.ts";

describe("afternoon PricesTomorrow retry helpers (#973)", () => {
	describe("isAfternoonPricesTomorrowRetryWindow", () => {
		it("is false before 13:00", () => {
			assert.strictEqual(isAfternoonPricesTomorrowRetryWindow(new Date("2026-11-05T12:59:00")), false);
		});
		it("is true from 13:00 inclusive", () => {
			assert.strictEqual(isAfternoonPricesTomorrowRetryWindow(new Date("2026-11-05T13:00:00")), true);
		});
		it("is true during mid-afternoon", () => {
			assert.strictEqual(isAfternoonPricesTomorrowRetryWindow(new Date("2026-11-05T16:30:00")), true);
		});
		it("is false from 20:00 inclusive", () => {
			assert.strictEqual(isAfternoonPricesTomorrowRetryWindow(new Date("2026-11-05T20:00:00")), false);
		});
	});

	describe("pricesTomorrowStateNeedsFetch", () => {
		const now = new Date("2026-11-05T15:00:00");

		it("needs fetch for null/empty/[]", () => {
			assert.strictEqual(pricesTomorrowStateNeedsFetch(null, now), true);
			assert.strictEqual(pricesTomorrowStateNeedsFetch("", now), true);
			assert.strictEqual(pricesTomorrowStateNeedsFetch("[]", now), true);
			assert.strictEqual(pricesTomorrowStateNeedsFetch([], now), true);
		});

		it("needs fetch when slot[2] is missing or not tomorrow", () => {
			assert.strictEqual(
				pricesTomorrowStateNeedsFetch(
					JSON.stringify([{ startsAt: "2026-11-06T00:00:00" }, { startsAt: "2026-11-06T00:15:00" }]),
					now,
				),
				true,
			);
			assert.strictEqual(
				pricesTomorrowStateNeedsFetch(
					JSON.stringify([
						{ startsAt: "2026-11-05T00:00:00" },
						{ startsAt: "2026-11-05T00:15:00" },
						{ startsAt: "2026-11-05T00:30:00" },
					]),
					now,
				),
				true,
			);
		});

		it("does not need fetch when slot[2] is tomorrow", () => {
			assert.strictEqual(
				pricesTomorrowStateNeedsFetch(
					JSON.stringify([
						{ startsAt: "2026-11-06T00:00:00" },
						{ startsAt: "2026-11-06T00:15:00" },
						{ startsAt: "2026-11-06T00:30:00" },
					]),
					now,
				),
				false,
			);
		});

		it("needs fetch for unparsable JSON", () => {
			assert.strictEqual(pricesTomorrowStateNeedsFetch("{not-json", now), true);
		});
	});
});

describe("pricesTomorrowExpected – no startup retries before publication", () => {
	it("is false in the morning (Tibber has no prices for tomorrow yet)", () => {
		assert.strictEqual(pricesTomorrowExpected(new Date(2026, 10, 30, 0, 5)), false);
		assert.strictEqual(pricesTomorrowExpected(new Date(2026, 10, 30, 12, 59)), false);
	});
	it("is true from 13:00 local time on", () => {
		assert.strictEqual(pricesTomorrowExpected(new Date(2026, 10, 30, 13, 0)), true);
		assert.strictEqual(pricesTomorrowExpected(new Date(2026, 10, 30, 23, 59)), true);
	});
});

describe("pricesTomorrowAttemptDelayMs (13:01-13:04 spread)", () => {
	it("first attempt starts at 13:01:00 at the earliest", () => {
		assert.strictEqual(pricesTomorrowAttemptDelayMs(1, () => 0), 0);
	});
	it("first attempt stays before 13:04:00", () => {
		const ms = pricesTomorrowAttemptDelayMs(1, () => 0.999999);
		assert.ok(ms < 3 * 60000 && ms > 179000);
	});
	it("first attempt is uniform in between", () => {
		assert.strictEqual(pricesTomorrowAttemptDelayMs(1, () => 0.5), 90000);
	});
	it("first attempt lands inside the afternoon window and after 13:00", () => {
		const cron = new Date("2026-11-05T13:01:00");
		for (const r of [0, 0.5, 0.999]) {
			const t = new Date(cron.getTime() + pricesTomorrowAttemptDelayMs(1, () => r));
			assert.ok(pricesTomorrowExpected(t));
			assert.ok(isAfternoonPricesTomorrowRetryWindow(t));
			assert.ok(t.getHours() === 13 && t.getMinutes() >= 1 && t.getMinutes() < 4);
		}
	});
	it("retries keep the 4-6 min delay", () => {
		assert.strictEqual(pricesTomorrowAttemptDelayMs(2, () => 0), 240000);
		assert.ok(pricesTomorrowAttemptDelayMs(8, () => 0.999999) < 360000);
	});
});
