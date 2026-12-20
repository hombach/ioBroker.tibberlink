const MS_PER_MINUTE = 60_000;
const MS_PER_HOUR = 3_600_000;

function pad2(n: number): string {
	return String(n).padStart(2, "0");
}

function pad3(n: number): string {
	return String(n).padStart(3, "0");
}

function assertValidDate(date: Date): void {
	if (Number.isNaN(date.getTime())) {
		throw new RangeError("Invalid time value");
	}
}

/**
 * Checks whether a Date object represents a valid point in time.
 *
 * @param date - Date instance to check.
 * @returns true if `date` is valid (not `Invalid Date`).
 */
export function isValidDate(date: Date): boolean {
	return !Number.isNaN(date.getTime());
}

/**
 * Parses an ISO-8601 date or timestamp string into a `Date`.
 * Date-only strings (`YYYY-MM-DD`) are interpreted in local time (matching `date-fns` `parseISO`)
 * and validated against calendar overflow (e.g. `2026-02-30` returns `Invalid Date`).
 *
 * @param value - ISO-8601 date or timestamp string.
 * @returns Parsed `Date` (or `Invalid Date` if unparseable).
 */
export function parseIsoDate(value: string): Date {
	if (!value) {
		return new Date(NaN);
	}
	const dateOnly = /^(\d{4})-(\d{2})-(\d{2})$/.exec(value);
	if (dateOnly) {
		const year = Number(dateOnly[1]);
		const month = Number(dateOnly[2]);
		const day = Number(dateOnly[3]);
		const parsed = new Date(year, month - 1, day, 0, 0, 0, 0);
		if (parsed.getFullYear() !== year || parsed.getMonth() !== month - 1 || parsed.getDate() !== day) {
			return new Date(NaN);
		}
		return parsed;
	}
	return new Date(value);
}

/**
 * Returns a new `Date` with the specified number of minutes added.
 *
 * @param date - Base date.
 * @param amount - Number of minutes to add (may be negative).
 * @returns New `Date` shifted by `amount` minutes.
 */
export function addMinutes(date: Date, amount: number): Date {
	return new Date(date.getTime() + amount * MS_PER_MINUTE);
}

/**
 * Returns a new `Date` with the specified number of hours added.
 *
 * @param date - Base date.
 * @param amount - Number of hours to add (may be negative).
 * @returns New `Date` shifted by `amount` hours.
 */
export function addHours(date: Date, amount: number): Date {
	return new Date(date.getTime() + amount * MS_PER_HOUR);
}

/**
 * Returns a new `Date` with the specified number of hours subtracted.
 *
 * @param date - Base date.
 * @param amount - Number of hours to subtract.
 * @returns New `Date` shifted backwards by `amount` hours.
 */
export function subHours(date: Date, amount: number): Date {
	return new Date(date.getTime() - amount * MS_PER_HOUR);
}

/**
 * Returns a new `Date` with the specified number of local calendar days added,
 * preserving local wall-clock time across DST transitions (matching `date-fns` `addDays`).
 *
 * @param date - Base date.
 * @param amount - Number of calendar days to add (may be negative).
 * @returns New `Date` shifted by `amount` calendar days.
 */
export function addDays(date: Date, amount: number): Date {
	if (!isValidDate(date) || Number.isNaN(amount)) {
		return new Date(NaN);
	}
	const result = new Date(date.getTime());
	if (amount !== 0) {
		result.setDate(result.getDate() + amount);
	}
	return result;
}

/**
 * Returns true if both dates fall on the same local calendar day.
 *
 * @param dateLeft - First date.
 * @param dateRight - Second date.
 * @returns true when local year, month, and day match.
 */
export function isSameDay(dateLeft: Date, dateRight: Date): boolean {
	return dateLeft.getFullYear() === dateRight.getFullYear() && dateLeft.getMonth() === dateRight.getMonth() && dateLeft.getDate() === dateRight.getDate();
}

/**
 * Returns true if both dates fall in the same local calendar year and month.
 *
 * @param dateLeft - First date.
 * @param dateRight - Second date.
 * @returns true when local year and month match.
 */
export function isSameMonth(dateLeft: Date, dateRight: Date): boolean {
	return dateLeft.getFullYear() === dateRight.getFullYear() && dateLeft.getMonth() === dateRight.getMonth();
}

/**
 * Returns true if `date` is strictly after `dateToCompare`.
 *
 * @param date - Date to check.
 * @param dateToCompare - Reference date.
 * @returns true when `date.getTime() > dateToCompare.getTime()`.
 */
export function isAfter(date: Date, dateToCompare: Date): boolean {
	return date.getTime() > dateToCompare.getTime();
}

/**
 * Returns true if `date` is strictly before `dateToCompare`.
 *
 * @param date - Date to check.
 * @param dateToCompare - Reference date.
 * @returns true when `date.getTime() < dateToCompare.getTime()`.
 */
export function isBefore(date: Date, dateToCompare: Date): boolean {
	return date.getTime() < dateToCompare.getTime();
}

/**
 * Returns the truncated number of full minutes between `dateLeft` and `dateRight`
 * (`dateLeft - dateRight`, truncated toward zero, matching `date-fns` `differenceInMinutes`).
 *
 * @param dateLeft - Later date.
 * @param dateRight - Earlier date.
 * @returns Truncated minute difference (or `NaN` if either date is invalid).
 */
export function differenceInMinutes(dateLeft: Date, dateRight: Date): number {
	const diff = (dateLeft.getTime() - dateRight.getTime()) / MS_PER_MINUTE;
	return Math.trunc(diff);
}

/**
 * Floors a `Date` down to the nearest multiple of `nearestTo` local minutes,
 * setting seconds and milliseconds to zero (matching `roundToNearestMinutes(..., { roundingMethod: "floor" })`).
 *
 * @param date - Date to floor.
 * @param nearestTo - Minute interval (e.g. 15).
 * @returns New floored `Date` (or `Invalid Date` if inputs are invalid).
 */
export function floorToNearestMinutes(date: Date, nearestTo: number): Date {
	if (!isValidDate(date) || !Number.isFinite(nearestTo) || nearestTo <= 0) {
		return new Date(NaN);
	}
	const result = new Date(date.getTime());
	result.setMinutes(Math.floor(result.getMinutes() / nearestTo) * nearestTo, 0, 0);
	return result;
}

/**
 * Formats a `Date` as local ISO-8601 with milliseconds and timezone offset
 * (`yyyy-MM-dd'T'HH:mm:ss.SSSXXX`, using `Z` when the local UTC offset is zero).
 *
 * @param date - Date to format.
 * @returns Formatted local ISO-8601 timestamp string.
 */
export function formatIsoWithOffset(date: Date): string {
	assertValidDate(date);
	const year = String(date.getFullYear()).padStart(4, "0");
	const month = pad2(date.getMonth() + 1);
	const day = pad2(date.getDate());
	const hours = pad2(date.getHours());
	const minutes = pad2(date.getMinutes());
	const seconds = pad2(date.getSeconds());
	const ms = pad3(date.getMilliseconds());

	const offsetMinutes = -date.getTimezoneOffset();
	let tz: string;
	if (offsetMinutes === 0) {
		tz = "Z";
	} else {
		const sign = offsetMinutes > 0 ? "+" : "-";
		const absOffset = Math.abs(offsetMinutes);
		tz = `${sign}${pad2(Math.floor(absOffset / 60))}:${pad2(absOffset % 60)}`;
	}
	return `${year}-${month}-${day}T${hours}:${minutes}:${seconds}.${ms}${tz}`;
}

/**
 * Formats the local hour of a `Date` without leading zero (`0`..`23`, matching `format(date, "H")`).
 *
 * @param date - Date to format.
 * @returns Local hour string.
 */
export function formatHour(date: Date): string {
	assertValidDate(date);
	return String(date.getHours());
}

/**
 * Formats the local time of a `Date` as `HH:mm:ss.SSS`.
 *
 * @param date - Date to format.
 * @returns Formatted local time string with milliseconds.
 */
export function formatTimeWithMs(date: Date): string {
	assertValidDate(date);
	return `${pad2(date.getHours())}:${pad2(date.getMinutes())}:${pad2(date.getSeconds())}.${pad3(date.getMilliseconds())}`;
}

/**
 * Formats an uptime duration in milliseconds into up to the first 3 non-zero
 * calendar units (`months`, `days`, `hours`, `minutes`, `seconds`),
 * e.g. `"13 days 16 hours 24 minutes"`.
 *
 * @param ms - Duration in milliseconds.
 * @returns Human-readable duration string, or `""` for durations under 1 second / invalid values.
 */
export function formatUptimeDuration(ms: number): string {
	if (!Number.isFinite(ms) || ms < 1000) {
		return "";
	}
	const end = new Date(ms);
	const units: Array<[number, string, string]> = [
		[(end.getUTCFullYear() - 1970) * 12 + end.getUTCMonth(), "month", "months"],
		[end.getUTCDate() - 1, "day", "days"],
		[end.getUTCHours(), "hour", "hours"],
		[end.getUTCMinutes(), "minute", "minutes"],
		[end.getUTCSeconds(), "second", "seconds"],
	];
	const blocks: string[] = [];
	for (const [value, singular, plural] of units) {
		if (value > 0) {
			blocks.push(`${value} ${value === 1 ? singular : plural}`);
			if (blocks.length === 3) {
				break;
			}
		}
	}
	return blocks.join(" ");
}
