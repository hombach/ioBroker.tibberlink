import assert from "node:assert";
import { EnergyResolution } from "tibber-api";
import { statisticsKeys, statisticsScopeDue, type IStatsRunKeys } from "./projectUtils.ts";
import { isStatsResolutionInScope } from "./tibberAPICaller.ts";

describe("consumption/production statistics schedule (#983)", () => {
	describe("statisticsKeys", () => {
		it("hour key changes every full hour", () => {
			assert.strictEqual(statisticsKeys(new Date("2026-12-05T13:04:00")).hourKey, "2026-12-05T13");
			assert.strictEqual(statisticsKeys(new Date("2026-12-05T13:49:00")).hourKey, "2026-12-05T13");
			assert.strictEqual(statisticsKeys(new Date("2026-12-05T14:04:00")).hourKey, "2026-12-05T14");
		});
		it("day key changes at 01:00 local time, not at midnight", () => {
			assert.strictEqual(statisticsKeys(new Date("2026-12-05T00:49:00")).dayKey, "2026-12-04");
			assert.strictEqual(statisticsKeys(new Date("2026-12-05T01:00:00")).dayKey, "2026-12-05");
			assert.strictEqual(statisticsKeys(new Date("2026-12-05T23:49:00")).dayKey, "2026-12-05");
		});
	});

	describe("statisticsScopeDue", () => {
		const doneAt = (iso: string): IStatsRunKeys => {
			const keys = statisticsKeys(new Date(iso));
			return { hourKey: keys.hourKey, dayKey: keys.dayKey };
		};

		it("everything is due if nothing ran yet", () => {
			assert.strictEqual(statisticsScopeDue(new Date("2026-12-05T13:04:00"), {}), "all");
		});
		it("nothing is due on the following 15 minute ticks of the same hour", () => {
			const last = doneAt("2026-12-05T13:04:00");
			for (const t of ["13:19:00", "13:34:00", "13:49:00"]) {
				assert.strictEqual(statisticsScopeDue(new Date(`2026-12-05T${t}`), last), undefined, t);
			}
		});
		it("only hour/day are due at the next full hour", () => {
			assert.strictEqual(statisticsScopeDue(new Date("2026-12-05T14:04:00"), doneAt("2026-12-05T13:04:00")), "short");
		});
		it("week/month/year are not due at midnight, hour/day are", () => {
			assert.strictEqual(statisticsScopeDue(new Date("2026-12-06T00:04:00"), doneAt("2026-12-05T23:04:00")), "short");
		});
		it("everything is due with the first run after 01:00 of a new day", () => {
			assert.strictEqual(statisticsScopeDue(new Date("2026-12-06T01:04:00"), doneAt("2026-12-06T00:04:00")), "all");
		});
		it("a start shortly before 01:00 is repeated completely after 01:00", () => {
			assert.strictEqual(statisticsScopeDue(new Date("2026-12-06T01:04:00"), doneAt("2026-12-06T00:30:00")), "all");
		});
		it("a start after 01:00 covers the whole day", () => {
			const last = doneAt("2026-12-05T05:20:00");
			assert.strictEqual(statisticsScopeDue(new Date("2026-12-05T05:34:00"), last), undefined);
			assert.strictEqual(statisticsScopeDue(new Date("2026-12-05T06:04:00"), last), "short");
			assert.strictEqual(statisticsScopeDue(new Date("2026-12-05T23:04:00"), { ...last, hourKey: "2026-12-05T22" }), "short");
		});
		it("only week/month/year are due if just the hour part ran (failed daily run)", () => {
			assert.strictEqual(statisticsScopeDue(new Date("2026-12-06T01:19:00"), { hourKey: "2026-12-06T01", dayKey: "2026-12-05" }), "long");
		});
		it("a run per day is 24 short + 1 long: 96 ticks → 24 runs, 1 of them with week/month/year", () => {
			let last: IStatsRunKeys = doneAt("2026-12-05T01:04:00");
			let short = 0;
			let all = 0;
			for (let i = 0; i < 96; i++) {
				const t = new Date(2026, 11, 6, 1, 4 + i * 15); // 2026-12-06 01:04 ... +24 h
				const scope = statisticsScopeDue(t, last);
				if (scope) {
					short += scope === "long" ? 0 : 1;
					all += scope === "all" || scope === "long" ? 1 : 0;
					last = doneAt(t.toISOString());
				}
			}
			assert.strictEqual(short, 24);
			assert.strictEqual(all, 1);
		});
	});

	describe("isStatsResolutionInScope", () => {
		const shortRes = [EnergyResolution.HOURLY, EnergyResolution.DAILY];
		const longRes = [EnergyResolution.WEEKLY, EnergyResolution.MONTHLY, EnergyResolution.ANNUAL];
		it("all contains every resolution", () => {
			for (const r of [...shortRes, ...longRes]) {
				assert.strictEqual(isStatsResolutionInScope(r, "all"), true);
			}
		});
		it("short contains hour and day only", () => {
			assert.deepStrictEqual([...shortRes, ...longRes].filter(r => isStatsResolutionInScope(r, "short")), shortRes);
		});
		it("long contains week, month and year only", () => {
			assert.deepStrictEqual([...shortRes, ...longRes].filter(r => isStatsResolutionInScope(r, "long")), longRes);
		});
	});
});
