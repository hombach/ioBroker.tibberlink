"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.isValidDate = isValidDate;
exports.parseIsoDate = parseIsoDate;
exports.addMinutes = addMinutes;
exports.addHours = addHours;
exports.subHours = subHours;
exports.addDays = addDays;
exports.isSameDay = isSameDay;
exports.isSameMonth = isSameMonth;
exports.isAfter = isAfter;
exports.isBefore = isBefore;
exports.differenceInMinutes = differenceInMinutes;
exports.floorToNearestMinutes = floorToNearestMinutes;
exports.formatIsoWithOffset = formatIsoWithOffset;
exports.formatHour = formatHour;
exports.formatTimeWithMs = formatTimeWithMs;
exports.formatUptimeDuration = formatUptimeDuration;
const MS_PER_MINUTE = 60_000;
const MS_PER_HOUR = 3_600_000;
function pad2(n) {
    return String(n).padStart(2, "0");
}
function pad3(n) {
    return String(n).padStart(3, "0");
}
function assertValidDate(date) {
    if (Number.isNaN(date.getTime())) {
        throw new RangeError("Invalid time value");
    }
}
function isValidDate(date) {
    return !Number.isNaN(date.getTime());
}
function parseIsoDate(value) {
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
function addMinutes(date, amount) {
    return new Date(date.getTime() + amount * MS_PER_MINUTE);
}
function addHours(date, amount) {
    return new Date(date.getTime() + amount * MS_PER_HOUR);
}
function subHours(date, amount) {
    return new Date(date.getTime() - amount * MS_PER_HOUR);
}
function addDays(date, amount) {
    if (!isValidDate(date) || Number.isNaN(amount)) {
        return new Date(NaN);
    }
    const result = new Date(date.getTime());
    if (amount !== 0) {
        result.setDate(result.getDate() + amount);
    }
    return result;
}
function isSameDay(dateLeft, dateRight) {
    return dateLeft.getFullYear() === dateRight.getFullYear() && dateLeft.getMonth() === dateRight.getMonth() && dateLeft.getDate() === dateRight.getDate();
}
function isSameMonth(dateLeft, dateRight) {
    return dateLeft.getFullYear() === dateRight.getFullYear() && dateLeft.getMonth() === dateRight.getMonth();
}
function isAfter(date, dateToCompare) {
    return date.getTime() > dateToCompare.getTime();
}
function isBefore(date, dateToCompare) {
    return date.getTime() < dateToCompare.getTime();
}
function differenceInMinutes(dateLeft, dateRight) {
    const diff = (dateLeft.getTime() - dateRight.getTime()) / MS_PER_MINUTE;
    return Math.trunc(diff);
}
function floorToNearestMinutes(date, nearestTo) {
    if (!isValidDate(date) || !Number.isFinite(nearestTo) || nearestTo <= 0) {
        return new Date(NaN);
    }
    const result = new Date(date.getTime());
    result.setMinutes(Math.floor(result.getMinutes() / nearestTo) * nearestTo, 0, 0);
    return result;
}
function formatIsoWithOffset(date) {
    assertValidDate(date);
    const year = String(date.getFullYear()).padStart(4, "0");
    const month = pad2(date.getMonth() + 1);
    const day = pad2(date.getDate());
    const hours = pad2(date.getHours());
    const minutes = pad2(date.getMinutes());
    const seconds = pad2(date.getSeconds());
    const ms = pad3(date.getMilliseconds());
    const offsetMinutes = -date.getTimezoneOffset();
    let tz;
    if (offsetMinutes === 0) {
        tz = "Z";
    }
    else {
        const sign = offsetMinutes > 0 ? "+" : "-";
        const absOffset = Math.abs(offsetMinutes);
        tz = `${sign}${pad2(Math.floor(absOffset / 60))}:${pad2(absOffset % 60)}`;
    }
    return `${year}-${month}-${day}T${hours}:${minutes}:${seconds}.${ms}${tz}`;
}
function formatHour(date) {
    assertValidDate(date);
    return String(date.getHours());
}
function formatTimeWithMs(date) {
    assertValidDate(date);
    return `${pad2(date.getHours())}:${pad2(date.getMinutes())}:${pad2(date.getSeconds())}.${pad3(date.getMilliseconds())}`;
}
function formatUptimeDuration(ms) {
    if (!Number.isFinite(ms) || ms < 1000) {
        return "";
    }
    const end = new Date(ms);
    const units = [
        [(end.getUTCFullYear() - 1970) * 12 + end.getUTCMonth(), "month", "months"],
        [end.getUTCDate() - 1, "day", "days"],
        [end.getUTCHours(), "hour", "hours"],
        [end.getUTCMinutes(), "minute", "minutes"],
        [end.getUTCSeconds(), "second", "seconds"],
    ];
    const blocks = [];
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
//# sourceMappingURL=dateUtils.js.map