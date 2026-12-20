"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.ProjectUtils = exports.KNOWN_OBJECTS_TTL_MS = exports.enCalcType = void 0;
exports.getCalcTypeDescription = getCalcTypeDescription;
exports.isAfternoonPricesTomorrowRetryWindow = isAfternoonPricesTomorrowRetryWindow;
exports.pricesTomorrowExpected = pricesTomorrowExpected;
exports.statisticsKeys = statisticsKeys;
exports.statisticsScopeDue = statisticsScopeDue;
exports.pricesTomorrowStateNeedsFetch = pricesTomorrowStateNeedsFetch;
exports.toBoolean = toBoolean;
exports.isIso8601WithOffset = isIso8601WithOffset;
exports.buildUserAgent = buildUserAgent;
exports.hashInstallationId = hashInstallationId;
exports.isDebugLogEnabled = isDebugLogEnabled;
exports.pricesTomorrowAttemptDelayMs = pricesTomorrowAttemptDelayMs;
const node_crypto_1 = require("node:crypto");
var enCalcType;
(function (enCalcType) {
    enCalcType[enCalcType["BestCost"] = 1] = "BestCost";
    enCalcType[enCalcType["BestSingleHours"] = 2] = "BestSingleHours";
    enCalcType[enCalcType["BestHoursBlock"] = 3] = "BestHoursBlock";
    enCalcType[enCalcType["BestCostLTF"] = 4] = "BestCostLTF";
    enCalcType[enCalcType["BestSingleHoursLTF"] = 5] = "BestSingleHoursLTF";
    enCalcType[enCalcType["BestHoursBlockLTF"] = 6] = "BestHoursBlockLTF";
    enCalcType[enCalcType["SmartBatteryBuffer"] = 7] = "SmartBatteryBuffer";
    enCalcType[enCalcType["BestPercentage"] = 8] = "BestPercentage";
    enCalcType[enCalcType["BestPercentageLTF"] = 9] = "BestPercentageLTF";
    enCalcType[enCalcType["SmartBatteryBufferLTF"] = 10] = "SmartBatteryBufferLTF";
})(enCalcType || (exports.enCalcType = enCalcType = {}));
function getCalcTypeDescription(calcType) {
    const descriptions = {
        [enCalcType.BestCost]: `best cost`,
        [enCalcType.BestSingleHours]: `best single hours`,
        [enCalcType.BestHoursBlock]: `best hours block`,
        [enCalcType.BestCostLTF]: `best cost LTF`,
        [enCalcType.BestSingleHoursLTF]: `best single hours LTF`,
        [enCalcType.BestHoursBlockLTF]: `best hours block LTF`,
        [enCalcType.SmartBatteryBuffer]: `smart battery buffer`,
        [enCalcType.BestPercentage]: `best percentage`,
        [enCalcType.BestPercentageLTF]: `best percentage LTF`,
        [enCalcType.SmartBatteryBufferLTF]: `smart battery buffer LTF`,
    };
    return descriptions[calcType] || `Unknown`;
}
function isAfternoonPricesTomorrowRetryWindow(now = new Date()) {
    const hour = now.getHours();
    return hour >= 13 && hour < 20;
}
function pricesTomorrowExpected(now = new Date()) {
    return now.getHours() >= 13;
}
function statisticsKeys(now = new Date()) {
    const pad = (n) => String(n).padStart(2, "0");
    const dateOf = (d) => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
    return {
        hourKey: `${dateOf(now)}T${pad(now.getHours())}`,
        dayKey: dateOf(new Date(now.getTime() - 3_600_000)),
    };
}
function statisticsScopeDue(now, last) {
    const keys = statisticsKeys(now);
    const shortDue = last.hourKey !== keys.hourKey;
    const longDue = last.dayKey !== keys.dayKey;
    if (shortDue && longDue) {
        return "all";
    }
    if (shortDue) {
        return "short";
    }
    return longDue ? "long" : undefined;
}
function pricesTomorrowStateNeedsFetch(jsonVal, now = new Date()) {
    const morgen = new Date(now);
    morgen.setDate(morgen.getDate() + 1);
    morgen.setHours(0, 0, 0, 0);
    if (jsonVal == null || jsonVal === "") {
        return true;
    }
    try {
        const prices = typeof jsonVal === "string" ? JSON.parse(jsonVal) : jsonVal;
        if (!Array.isArray(prices) || prices.length === 0) {
            return true;
        }
        const startsAt = prices[2]?.startsAt;
        if (!startsAt) {
            return true;
        }
        return new Date(startsAt) < morgen;
    }
    catch {
        return true;
    }
}
function toBoolean(value) {
    if (typeof value === "boolean") {
        return value;
    }
    if (typeof value === "string") {
        const normalized = value.trim().toLowerCase();
        if (normalized === "true") {
            return true;
        }
        if (normalized === "false") {
            return false;
        }
    }
    return undefined;
}
function isIso8601WithOffset(value) {
    return /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}(Z|[+-]\d{2}:\d{2})$/.test(value) && !isNaN(new Date(value).getTime());
}
function buildUserAgent(adapterVersion, controllerVersion, installationId) {
    const base = `ioBroker/${controllerVersion || "unknown"} ioBroker.tibberlink/${adapterVersion || "unknown"}`;
    return installationId ? `${base} (${installationId})` : base;
}
function hashInstallationId(systemUuid) {
    if (!systemUuid) {
        return undefined;
    }
    return (0, node_crypto_1.createHash)("sha256").update(`ioBroker.tibberlink:${systemUuid}`).digest("hex").slice(0, 16);
}
function isDebugLogEnabled(log) {
    return log?.level === "debug" || log?.level === "silly";
}
exports.KNOWN_OBJECTS_TTL_MS = 3_600_000;
const knownObjects = new WeakMap();
class ProjectUtils {
    adapter;
    constructor(adapter) {
        this.adapter = adapter;
    }
    cacheEntry() {
        let entry = knownObjects.get(this.adapter);
        if (!entry || Date.now() - entry.since > exports.KNOWN_OBJECTS_TTL_MS) {
            entry = { ids: new Set(), values: new Map(), since: Date.now() };
            knownObjects.set(this.adapter, entry);
        }
        return entry;
    }
    knownObjectIds() {
        return this.cacheEntry().ids;
    }
    async ensureObject(id, obj, forceMode = false) {
        const ids = this.knownObjectIds();
        if (forceMode) {
            await this.adapter.extendObject(id, obj);
        }
        else if (!ids.has(id)) {
            await this.adapter.setObjectNotExistsAsync(id, obj);
        }
        ids.add(id);
    }
    async writeValue(id, value, writeable) {
        const values = this.cacheEntry().values;
        if (!writeable && values.has(id) && Object.is(values.get(id), value)) {
            return;
        }
        await this.adapter.setState(id, { val: value, ack: true });
        if (writeable) {
            values.delete(id);
        }
        else {
            values.set(id, value);
        }
    }
    forgetValue(idOrPrefix) {
        const values = this.cacheEntry().values;
        if (idOrPrefix.endsWith(".")) {
            for (const id of [...values.keys()]) {
                if (id.startsWith(idOrPrefix)) {
                    values.delete(id);
                }
            }
        }
        else {
            values.delete(idOrPrefix);
        }
    }
    async deleteObject(id, options) {
        const { ids, values } = this.cacheEntry();
        for (const known of [...ids]) {
            if (known === id || known.startsWith(`${id}.`)) {
                ids.delete(known);
            }
        }
        for (const known of [...values.keys()]) {
            if (known === id || known.startsWith(`${id}.`)) {
                values.delete(known);
            }
        }
        await this.adapter.delObjectAsync(id, options);
    }
    sanitizeIdSegment(text) {
        return text.replace(this.adapter.FORBIDDEN_CHARS, "_").trim();
    }
    async getStateValue(stateName) {
        try {
            const stateObject = await this.getState(stateName);
            return stateObject?.val ?? null;
        }
        catch (error) {
            this.adapter.log.error(`[getStateValue](${stateName}): ${error}`);
            return null;
        }
    }
    async getState(stateName) {
        try {
            if (await this.verifyStateAvailable(stateName)) {
                const stateValueObject = await this.adapter.getStateAsync(stateName);
                if (!this.isLikeEmpty(stateValueObject)) {
                    return stateValueObject;
                }
                throw new Error(`Unable to retrieve info from state '${stateName}'.`);
            }
        }
        catch (error) {
            this.adapter.log.error(`[asyncGetState](${stateName}): ${error}`);
            return null;
        }
    }
    async verifyStateAvailable(stateName) {
        const ids = this.knownObjectIds();
        if (ids.has(stateName)) {
            return true;
        }
        const stateObject = await this.adapter.getObjectAsync(stateName);
        if (!stateObject) {
            this.adapter.log.debug(`[verifyStateAvailable](${stateName}): State does not exist.`);
            return false;
        }
        ids.add(stateName);
        return true;
    }
    async asyncGetForeignStateVal(stateName) {
        try {
            const stateObject = await this.asyncGetForeignState(stateName);
            if (stateObject == null) {
                return null;
            }
            return stateObject.val;
        }
        catch (error) {
            this.adapter.log.error(`[asyncGetForeignStateValue](${stateName}): ${error}`);
            return null;
        }
    }
    async asyncGetForeignState(stateName) {
        try {
            const stateObject = await this.adapter.getForeignObjectAsync(stateName);
            if (!stateObject) {
                throw new Error(`State '${stateName}' does not exist.`);
            }
            else {
                const stateValueObject = await this.adapter.getForeignStateAsync(stateName);
                if (!this.isLikeEmpty(stateValueObject)) {
                    return stateValueObject ?? null;
                }
                throw new Error(`Unable to retrieve info from state '${stateName}'.`);
            }
        }
        catch (error) {
            this.adapter.log.error(`[asyncGetForeignState](${stateName}): ${error}`);
            return null;
        }
    }
    isLikeEmpty(inputVar) {
        if (inputVar === undefined || inputVar === null) {
            return true;
        }
        switch (typeof inputVar) {
            case "string":
                return isEmptyText(inputVar);
            case "object":
                if (Array.isArray(inputVar)) {
                    return inputVar.every(item => this.isLikeEmpty(item));
                }
                for (const key in inputVar) {
                    if (Object.prototype.hasOwnProperty.call(inputVar, key) && !isEmptyText(key)) {
                        return false;
                    }
                }
                return true;
            default:
                return false;
        }
    }
    async checkAndSetValue(stateName, value, description = "-", role = "text", writeable = false, dontUpdate = false, forceMode = false) {
        if (value?.trim()?.length) {
            const commonObj = {
                name: stateName.split(".").pop() ?? stateName,
                type: "string",
                role: role,
                desc: description,
                read: true,
                write: writeable,
            };
            await this.ensureObject(stateName, { type: "state", common: commonObj, native: {} }, forceMode);
            if (!dontUpdate || !(await this.adapter.getStateAsync(stateName))) {
                await this.writeValue(stateName, value, writeable);
            }
        }
    }
    async checkAndSetValueNumber(stateName, value, description = "-", unit, role = "value", writeable = false, dontUpdate = false, forceMode = false, min, max, step) {
        if (value !== undefined) {
            const commonObj = {
                name: stateName.split(".").pop() ?? stateName,
                type: "number",
                role: role,
                desc: description,
                read: true,
                write: writeable,
                ...(unit != null ? { unit } : {}),
                ...(min != null ? { min } : {}),
                ...(max != null ? { max } : {}),
                ...(step != null ? { step } : {}),
            };
            await this.ensureObject(stateName, { type: "state", common: commonObj, native: {} }, forceMode);
            if (!dontUpdate || !(await this.adapter.getStateAsync(stateName))) {
                await this.writeValue(stateName, value, writeable);
            }
        }
    }
    async checkAndSetValueBoolean(stateName, value, description = "-", role = "indicator", writeable = false, dontUpdate = false, forceMode = false) {
        if (value !== undefined && value !== null) {
            const commonObj = {
                name: stateName.split(".").pop() ?? stateName,
                type: "boolean",
                role: role,
                desc: description,
                read: true,
                write: writeable,
            };
            await this.ensureObject(stateName, { type: "state", common: commonObj, native: {} }, forceMode);
            if (!dontUpdate || !(await this.adapter.getStateAsync(stateName))) {
                await this.writeValue(stateName, value, writeable);
            }
        }
    }
    async checkAndSetFolder(folderObjectName, name, icon = "", forceMode = false) {
        const commonObj = {
            type: "meta.folder",
            name: name ?? folderObjectName.split(".").pop() ?? folderObjectName,
            desc: "",
        };
        if (icon) {
            commonObj.icon = icon;
        }
        await this.ensureObject(folderObjectName, {
            type: "folder",
            common: commonObj,
            native: {},
        }, forceMode);
    }
    async checkAndSetDevice(deviceObjectName, name, onlineId = "", icon = "", forceMode = false) {
        const commonObj = {
            name: name ?? deviceObjectName.split(".").pop() ?? deviceObjectName,
            desc: "",
        };
        if (onlineId) {
            commonObj.statusStates = {
                onlineId,
            };
        }
        if (icon) {
            commonObj.icon = icon;
        }
        await this.ensureObject(deviceObjectName, {
            type: "device",
            common: commonObj,
            native: {},
        }, forceMode);
    }
    async checkAndSetChannel(channelObjectName, name, icon = "", forceMode = false) {
        const commonObj = {
            name: name ?? channelObjectName.split(".").pop() ?? channelObjectName,
            desc: "",
        };
        if (icon) {
            commonObj.icon = icon;
        }
        await this.ensureObject(channelObjectName, {
            type: "channel",
            common: commonObj,
            native: {},
        }, forceMode);
    }
    generateErrorMessage(error, context) {
        let errorMessages = "";
        const err = (error ?? {});
        if (err.errors && Array.isArray(err.errors)) {
            for (const e of err.errors) {
                if (errorMessages) {
                    errorMessages += ", ";
                }
                errorMessages += e.message;
            }
        }
        else if (err.message) {
            errorMessages = err.message;
        }
        else {
            errorMessages = "Unknown error";
        }
        return `Error (${err.statusMessage || err.statusText || "Unknown Status"}) occurred during: -${context}- : ${errorMessages}`;
    }
}
exports.ProjectUtils = ProjectUtils;
function isEmptyText(text) {
    for (let i = 0; i < text.length; i++) {
        const c = text[i];
        if (!(c === '"' || c === "'" || c === "[" || c === "]" || c === "{" || c === "}" || c.trim() === "")) {
            return false;
        }
    }
    return true;
}
function pricesTomorrowAttemptDelayMs(attempt, rand = Math.random) {
    const [min, max] = attempt <= 1 ? [0, 3] : [4, 6];
    return Math.floor((min + rand() * (max - min)) * 60 * 1000);
}
//# sourceMappingURL=projectUtils.js.map