import * as assert from "node:assert";
import {
	addDays,
	addHours,
	addMinutes,
	differenceInMinutes,
	floorToNearestMinutes,
	formatHour,
	formatIsoWithOffset,
	formatTimeWithMs,
	formatUptimeDuration,
	isAfter,
	isBefore,
	isSameDay,
	isSameMonth,
	isValidDate,
	parseIsoDate,
	subHours,
} from "./dateUtils.ts";

describe("dateUtils", () => {
	describe("isValidDate", () => {
		it("returns true for valid dates and false for Invalid Date", () => {
			assert.strictEqual(isValidDate(new Date("2026-12-20T12:00:00.000Z")), true);
			assert.strictEqual(isValidDate(new Date(0)), true);
			assert.strictEqual(isValidDate(new Date(NaN)), false);
			assert.strictEqual(isValidDate(new Date("not-a-date")), false);
		});
	});

	describe("parseIsoDate", () => {
		it("parses full ISO timestamps with timezone offset or Z", () => {
			const utc = parseIsoDate("2026-12-20T10:15:00.000Z");
			assert.strictEqual(isValidDate(utc), true);
			assert.strictEqual(utc.toISOString(), "2026-12-20T10:15:00.000Z");

			const withOffset = parseIsoDate("2026-12-20T11:15:00.000+01:00");
			assert.strictEqual(withOffset.getTime(), utc.getTime());
		});

		it("parses date-only ISO strings as local midnight and rejects invalid calendar dates", () => {
			const d = parseIsoDate("2026-03-15");
			assert.strictEqual(isValidDate(d), true);
			assert.strictEqual(d.getFullYear(), 2026);
			assert.strictEqual(d.getMonth(), 2);
			assert.strictEqual(d.getDate(), 15);
			assert.strictEqual(d.getHours(), 0);
			assert.strictEqual(d.getMinutes(), 0);

			// Leap year valid vs non-leap year invalid
			assert.strictEqual(isValidDate(parseIsoDate("2024-02-29")), true);
			assert.strictEqual(isValidDate(parseIsoDate("2026-02-29")), false);
			assert.strictEqual(isValidDate(parseIsoDate("2026-02-30")), false);
			assert.strictEqual(isValidDate(parseIsoDate("2026-13-01")), false);
			assert.strictEqual(isValidDate(parseIsoDate("")), false);
		});
	});

	describe("addMinutes / addHours / subHours", () => {
		it("adds and subtracts minutes and hours without mutating input", () => {
			const base = new Date("2026-12-20T23:45:00.000Z");
			assert.strictEqual(addMinutes(base, 15).toISOString(), "2026-12-21T00:00:00.000Z");
			assert.strictEqual(addMinutes(base, -45).toISOString(), "2026-12-20T23:00:00.000Z");
			assert.strictEqual(addHours(base, 2).toISOString(), "2026-12-21T01:45:00.000Z");
			assert.strictEqual(subHours(base, 24).toISOString(), "2026-12-19T23:45:00.000Z");
			assert.strictEqual(base.toISOString(), "2026-12-20T23:45:00.000Z");
		});

		it("propagates Invalid Date", () => {
			assert.strictEqual(isValidDate(addMinutes(new Date(NaN), 15)), false);
			assert.strictEqual(isValidDate(addHours(new Date(NaN), 1)), false);
			assert.strictEqual(isValidDate(subHours(new Date(NaN), 1)), false);
		});
	});

	describe("addDays", () => {
		it("handles month, year, and leap-year rollovers without mutating input", () => {
			const dec31 = new Date(2026, 11, 31, 14, 30, 0, 0);
			const next = addDays(dec31, 1);
			assert.strictEqual(next.getFullYear(), 2027);
			assert.strictEqual(next.getMonth(), 0);
			assert.strictEqual(next.getDate(), 1);
			assert.strictEqual(next.getHours(), 14);
			assert.strictEqual(next.getMinutes(), 30);
			assert.strictEqual(dec31.getDate(), 31);

			const feb28Leap = new Date(2024, 1, 28, 8, 0, 0, 0);
			const feb29 = addDays(feb28Leap, 1);
			assert.strictEqual(feb29.getMonth(), 1);
			assert.strictEqual(feb29.getDate(), 29);

			const feb28NonLeap = new Date(2026, 1, 28, 8, 0, 0, 0);
			const mar1 = addDays(feb28NonLeap, 1);
			assert.strictEqual(mar1.getMonth(), 2);
			assert.strictEqual(mar1.getDate(), 1);
		});

		it("preserves local wall-clock time across DST transitions", () => {
			// Spring forward (2026-03-29 in Europe/Berlin) and fall back (2026-10-25)
			const beforeSpring = new Date(2026, 2, 29, 0, 0, 0, 0);
			const afterSpring = addDays(beforeSpring, 1);
			assert.strictEqual(afterSpring.getFullYear(), 2026);
			assert.strictEqual(afterSpring.getMonth(), 2);
			assert.strictEqual(afterSpring.getDate(), 30);
			assert.strictEqual(afterSpring.getHours(), 0);
			assert.strictEqual(afterSpring.getMinutes(), 0);

			const beforeFall = new Date(2026, 9, 25, 0, 0, 0, 0);
			const afterFall = addDays(beforeFall, 1);
			assert.strictEqual(afterFall.getFullYear(), 2026);
			assert.strictEqual(afterFall.getMonth(), 9);
			assert.strictEqual(afterFall.getDate(), 26);
			assert.strictEqual(afterFall.getHours(), 0);
			assert.strictEqual(afterFall.getMinutes(), 0);
		});

		it("returns Invalid Date for invalid inputs", () => {
			assert.strictEqual(isValidDate(addDays(new Date(NaN), 1)), false);
			assert.strictEqual(isValidDate(addDays(new Date(), NaN)), false);
		});
	});

	describe("isSameDay / isSameMonth / isAfter / isBefore / differenceInMinutes", () => {
		it("compares local calendar day and month accurately", () => {
			const morning = new Date(2026, 5, 10, 0, 0, 0, 0);
			const evening = new Date(2026, 5, 10, 23, 59, 59, 999);
			const nextDay = new Date(2026, 5, 11, 0, 0, 0, 0);
			const nextYear = new Date(2027, 5, 10, 12, 0, 0, 0);

			assert.strictEqual(isSameDay(morning, evening), true);
			assert.strictEqual(isSameDay(morning, nextDay), false);
			assert.strictEqual(isSameDay(morning, nextYear), false);
			assert.strictEqual(isSameDay(morning, new Date(NaN)), false);

			assert.strictEqual(isSameMonth(morning, nextDay), true);
			assert.strictEqual(isSameMonth(morning, nextYear), false);
			assert.strictEqual(isSameMonth(morning, new Date(NaN)), false);
		});

		it("evaluates isAfter, isBefore, and truncated differenceInMinutes", () => {
			const a = new Date("2026-12-20T10:00:00.000Z");
			const b = new Date("2026-12-20T10:15:00.000Z");
			const c = new Date("2026-12-20T10:14:59.999Z");

			assert.strictEqual(isAfter(b, a), true);
			assert.strictEqual(isAfter(a, a), false);
			assert.strictEqual(isAfter(a, new Date(NaN)), false);

			assert.strictEqual(isBefore(a, b), true);
			assert.strictEqual(isBefore(a, a), false);
			assert.strictEqual(isBefore(a, new Date(NaN)), false);

			assert.strictEqual(differenceInMinutes(b, a), 15);
			assert.strictEqual(differenceInMinutes(c, a), 14);
			assert.strictEqual(differenceInMinutes(a, c), -14);
			assert.strictEqual(Number.isNaN(differenceInMinutes(new Date(NaN), a)), true);
		});
	});

	describe("floorToNearestMinutes", () => {
		it("floors to 15-minute boundaries and zeroes seconds and milliseconds", () => {
			const d1 = floorToNearestMinutes(new Date(2026, 0, 15, 10, 14, 59, 999), 15);
			assert.strictEqual(d1.getHours(), 10);
			assert.strictEqual(d1.getMinutes(), 0);
			assert.strictEqual(d1.getSeconds(), 0);
			assert.strictEqual(d1.getMilliseconds(), 0);

			const d2 = floorToNearestMinutes(new Date(2026, 0, 15, 10, 15, 0, 0), 15);
			assert.strictEqual(d2.getMinutes(), 15);

			const d3 = floorToNearestMinutes(new Date(2026, 0, 15, 23, 59, 59, 999), 15);
			assert.strictEqual(d3.getHours(), 23);
			assert.strictEqual(d3.getMinutes(), 45);

			assert.strictEqual(isValidDate(floorToNearestMinutes(new Date(NaN), 15)), false);
			assert.strictEqual(isValidDate(floorToNearestMinutes(new Date(), 0)), false);
		});
	});

	describe("formatIsoWithOffset / formatHour / formatTimeWithMs", () => {
		it("formats local ISO-8601 with milliseconds and valid offset (round-trips exact instant)", () => {
			for (const iso of ["2026-01-15T10:23:45.678Z", "2026-07-15T10:23:45.005Z"]) {
				const d = new Date(iso);
				const formatted = formatIsoWithOffset(d);
				assert.match(formatted, /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}(Z|[+-]\d{2}:\d{2})$/);
				assert.strictEqual(new Date(formatted).getTime(), d.getTime());
			}
			assert.throws(() => formatIsoWithOffset(new Date(NaN)), RangeError);
		});

		it("formats local hour without leading zero and local time with ms", () => {
			const morning = new Date(2026, 0, 15, 5, 7, 9, 4);
			assert.strictEqual(formatHour(morning), "5");
			assert.strictEqual(formatTimeWithMs(morning), "05:07:09.004");

			const midnight = new Date(2026, 0, 15, 0, 0, 0, 0);
			assert.strictEqual(formatHour(midnight), "0");
			assert.strictEqual(formatTimeWithMs(midnight), "00:00:00.000");

			assert.throws(() => formatHour(new Date(NaN)), RangeError);
			assert.throws(() => formatTimeWithMs(new Date(NaN)), RangeError);
		});
	});

	describe("formatUptimeDuration", () => {
		it("formats uptime into up to 3 non-zero calendar units matching previous output", () => {
			assert.strictEqual(formatUptimeDuration(0), "");
			assert.strictEqual(formatUptimeDuration(-1000), "");
			assert.strictEqual(formatUptimeDuration(500), "");
			assert.strictEqual(formatUptimeDuration(NaN), "");
			assert.strictEqual(formatUptimeDuration(1000), "1 second");
			assert.strictEqual(formatUptimeDuration(61_000), "1 minute 1 second");
			assert.strictEqual(formatUptimeDuration(3_661_000), "1 hour 1 minute 1 second");
			assert.strictEqual(formatUptimeDuration(90_061_000), "1 day 1 hour 1 minute");
			assert.strictEqual(formatUptimeDuration(1_182_273_546), "13 days 16 hours 24 minutes");
			assert.strictEqual(formatUptimeDuration(3_027_661_000), "1 month 4 days 1 hour");
			assert.strictEqual(formatUptimeDuration(19_797_422_000), "7 months 17 days 3 hours");
		});
	});
});
