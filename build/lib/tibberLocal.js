"use strict";
var __importDefault = (this && this.__importDefault) || function (mod) {
    return (mod && mod.__esModule) ? mod : { "default": mod };
};
Object.defineProperty(exports, "__esModule", { value: true });
exports.TibberLocal = exports.LIVE_MEASUREMENT_STATE_ROLES = exports.OBIS_STATE_ROLES = exports.BRIDGE_STATUS_INTERVAL_MS = exports.BRIDGE_REQUEST_TIMEOUT_MS = void 0;
exports.findConfiguredNode = findConfiguredNode;
exports.bridgeEndpointPath = bridgeEndpointPath;
exports.selectStalePulseInfoIds = selectStalePulseInfoIds;
exports.selectEmptyFolderIds = selectEmptyFolderIds;
exports.getObisStateRole = getObisStateRole;
exports.getPulseInfoStateRole = getPulseInfoStateRole;
exports.toRelativeStateId = toRelativeStateId;
exports.getOfficialStateRole = getOfficialStateRole;
exports.migrateOfficialStateRoles = migrateOfficialStateRoles;
exports.listObisCodeNames = listObisCodeNames;
const axios_1 = __importDefault(require("axios"));
const dateUtils_js_1 = require("./dateUtils.js");
const projectUtils_js_1 = require("./projectUtils.js");
const staleValueReset_js_1 = require("./staleValueReset.js");
exports.BRIDGE_REQUEST_TIMEOUT_MS = 10_000;
exports.BRIDGE_STATUS_INTERVAL_MS = 300_000;
function findConfiguredNode(nodes, nodeId) {
    const list = Array.isArray(nodes) ? nodes : [];
    const knownNodeIds = list
        .map(node => node?.node_id)
        .filter((id) => typeof id === "number")
        .sort((a, b) => a - b);
    const node = list.find(n => n?.node_id === Number(nodeId));
    return { found: node !== undefined, available: node?.available === true, knownNodeIds };
}
function bridgeEndpointPath(kind, mode, nodeId) {
    if (kind === "data") {
        return mode === "new" ? `/node_data.json?node_id=${nodeId}` : `/data.json?node_id=${nodeId}`;
    }
    return mode === "new" ? `/node_metrics.json?node_id=${nodeId}` : `/metrics.json?node_id=${nodeId}`;
}
function selectStalePulseInfoIds(states, now, maxAgeMs) {
    const stale = [];
    for (const [id, state] of Object.entries(states)) {
        const ts = state?.ts;
        if (typeof ts === "number" && ts > 0 && now - ts > maxAgeMs) {
            stale.push(id);
        }
    }
    return stale;
}
function selectEmptyFolderIds(remainingStateIds, folderIds) {
    const empty = folderIds.filter(folder => !remainingStateIds.some(id => id.startsWith(`${folder}.`)));
    return empty.sort((a, b) => b.split(".").length - a.split(".").length);
}
exports.OBIS_STATE_ROLES = {
    Power: "value.power",
    Power_L1: "value.power",
    Power_L2: "value.power",
    Power_L3: "value.power",
    Import_total: "value.energy.consumed",
    Import_total_tarif_1: "value.energy.consumed",
    Import_total_tarif_2: "value.energy.consumed",
    "Import_total_(kWh)": "value.energy.consumed",
    Export_total: "value.energy.produced",
    Export_total_tarif_1: "value.energy.produced",
    Export_total_tarif_2: "value.energy.produced",
    "Export_total_(kWh)": "value.energy.produced",
    Current_L1: "value.current",
    Current_L2: "value.current",
    Current_L3: "value.current",
    Voltage_L1: "value.voltage",
    Voltage_L2: "value.voltage",
    Voltage_L3: "value.voltage",
    Net_frequency: "value.frequency",
    "Potential_Phase_deviation_L1/L2": "value",
    "Potential_Phase_deviation_L1/L3": "value",
    "Current/Potential_L1_Phase_deviation": "value",
    "Current/Potential_L2_Phase_deviation": "value",
    "Current/Potential_L3_Phase_deviation": "value",
};
function getObisStateRole(name) {
    return exports.OBIS_STATE_ROLES[name];
}
function getPulseInfoStateRole(key, commonType) {
    if (key === "node_uptime_ms" || /^time_in_em\d+_ms$/.test(key)) {
        return "value.interval";
    }
    if (key === "node_uptime" || key === "timestamp") {
        return undefined;
    }
    if (key === "temperature" || key === "node_temperature") {
        return "value.temperature";
    }
    if (key === "battery_voltage" || key === "node_battery_voltage") {
        return "value.voltage";
    }
    if (key === "meter_mode") {
        return "value";
    }
    if (commonType === "number") {
        return "value";
    }
    if (commonType === "boolean") {
        return "indicator";
    }
    return undefined;
}
function toRelativeStateId(stateId, namespace) {
    if (namespace && (stateId === namespace || stateId.startsWith(`${namespace}.`))) {
        return stateId.slice(namespace.length).replace(/^\./, "");
    }
    const match = stateId.match(/(?:^|\.)(LocalPulse\.\d+\..+|Homes\..+|(?:Vehicles|Chargers)\..+)$/);
    return match ? match[1] : stateId;
}
exports.LIVE_MEASUREMENT_STATE_ROLES = {
    timestamp: "date",
    power: "value.power",
    minPower: "value.power",
    averagePower: "value.power",
    maxPower: "value.power",
    powerConsumption: "value.power",
    powerProduction: "value.power",
    minPowerProduction: "value.power",
    maxPowerProduction: "value.power",
    lastMeterConsumption: "value.energy.consumed",
    accumulatedConsumption: "value.energy.consumed",
    accumulatedConsumptionLastHour: "value.energy.consumed",
    lastMeterProduction: "value.energy.produced",
    accumulatedProduction: "value.energy.produced",
    accumulatedProductionLastHour: "value.energy.produced",
    voltagePhase1: "value.voltage",
    voltagePhase2: "value.voltage",
    voltagePhase3: "value.voltage",
    currentL1: "value.current",
    currentL2: "value.current",
    currentL3: "value.current",
};
function getOfficialStateRole(stateId, commonType, namespace) {
    const id = toRelativeStateId(stateId, namespace);
    if (/^Homes\.[^.]+\.Prices(Today|Tomorrow|History)\.lastUpdate$/.test(id)) {
        return "date";
    }
    if (/^Homes\.[^.]+\.Calculations\.\d+\.Block(Start|End)FullHour$/.test(id)) {
        return "text";
    }
    if (/^Homes\.[^.]+\.Calculations\.\d+\.Output2?$/.test(id)) {
        return "indicator";
    }
    if (/^Homes\.[^.]+\.Prices(Yesterday|Today|Tomorrow)\.(json|jsonBYpriceASC)$/.test(id)) {
        return "json";
    }
    if (/^Homes\.[^.]+\.(Prices(Yesterday|Today|Tomorrow|History)(\.(\d+|average|maximum|minimum))?|CurrentPrice)\.startsAt$/.test(id)) {
        return "date";
    }
    if (/^(Vehicles|Chargers)\.[^.]+\.LastUpdated$/.test(id)) {
        return "date";
    }
    const live = id.match(/^Homes\.[^.]+\.LiveMeasurement\.([^.]+)$/);
    if (live) {
        return exports.LIVE_MEASUREMENT_STATE_ROLES[live[1]];
    }
    const pulseMeasure = id.match(/^LocalPulse\.\d+\.([^.]+)$/);
    if (pulseMeasure) {
        return getObisStateRole(pulseMeasure[1]);
    }
    const pulseInfo = id.match(/^LocalPulse\.\d+\.PulseInfo\.(.+)$/);
    if (pulseInfo) {
        const key = pulseInfo[1].split(".").pop() ?? pulseInfo[1];
        return getPulseInfoStateRole(key, commonType);
    }
    return undefined;
}
async function migrateOfficialStateRoles(adapter) {
    const objects = await adapter.getAdapterObjectsAsync();
    let updated = 0;
    for (const [fullId, obj] of Object.entries(objects)) {
        if (!obj || obj.type !== "state") {
            continue;
        }
        const common = obj.common;
        const target = getOfficialStateRole(fullId, common?.type, adapter.namespace);
        if (!target || common?.role === target) {
            continue;
        }
        const relativeId = toRelativeStateId(fullId, adapter.namespace);
        await adapter.extendObject(relativeId, { common: { role: target } });
        updated++;
    }
    if (updated > 0) {
        adapter.log.info(`[tibberLocal]: updated official state roles on ${updated} existing object(s)`);
    }
    else {
        adapter.log.debug(`[tibberLocal]: official state roles migration: no objects needed an update`);
    }
    return updated;
}
class TibberLocal extends projectUtils_js_1.ProjectUtils {
    intervalList;
    bridgeEndpointMode = new Map();
    stalePulseInfoChecked = new Set();
    TestData = "";
    TestMode = false;
    MetricsDataInterval = 300_000;
    meterModes = new Map();
    pollsInFlight = new Set();
    missingNodeWarned = new Set();
    unsupportedBridgePaths = new Set();
    staleValueResets = new Map();
    constructor(adapter) {
        super(adapter);
        this.intervalList = [];
    }
    setupOnePulseLocal(pulse) {
        try {
            this.adapter.config.PulseList[pulse].puName ??= `Pulse Local`;
            const interval = this.adapter.config.PulseList[pulse].tibberBridgeRawDataInterval;
            if (interval === undefined || interval === null || isNaN(interval) || interval < 1000) {
                this.adapter.config.PulseList[pulse].tibberBridgeRawDataInterval = 2000;
            }
            if (!this.staleValueResets.has(pulse)) {
                const staleReset = new staleValueReset_js_1.StaleValueReset(this.adapter, staleValueReset_js_1.LOCAL_PULSE_INSTANT_STATES.map(name => `LocalPulse.${pulse}.${name}`), (0, staleValueReset_js_1.staleTimeoutForPollInterval)(this.adapter.config.PulseList[pulse].tibberBridgeRawDataInterval), `local Pulse ${pulse}`, staleValueReset_js_1.LOCAL_PULSE_POWER_STATES.map(name => `LocalPulse.${pulse}.${name}`));
                staleReset.start();
                this.staleValueResets.set(pulse, staleReset);
            }
            if (!this.TestMode) {
                let firstMetricsRun = true;
                let firstDataRun = true;
                this.getPulseData(pulse)
                    .then(response => {
                    if ((0, projectUtils_js_1.isDebugLogEnabled)(this.adapter.log)) {
                        this.adapter.log.debug(`[tibberLocal]: Polled local Tibber Bridge metrics${firstMetricsRun ? " for the first time" : ""}: ${JSON.stringify(response)}`);
                    }
                    this.fetchPulseInfo(pulse, response, "", firstMetricsRun);
                    firstMetricsRun = false;
                    this.scheduleStalePulseInfoCleanup(pulse);
                })
                    .catch(e => {
                    this.adapter.log.error(`[tibberLocal]: Error while polling and parsing Tibber Bridge metrics: ${e}`);
                });
                const jobBridgeMetrics = this.adapter.setInterval(() => {
                    const jobKey = `${pulse}.metrics`;
                    if (!this.tryStartPoll(jobKey)) {
                        return;
                    }
                    this.getPulseData(pulse)
                        .then(response => {
                        if ((0, projectUtils_js_1.isDebugLogEnabled)(this.adapter.log)) {
                            this.adapter.log.debug(`[tibberLocal]: Polled local Tibber Bridge metrics: ${JSON.stringify(response)}`);
                        }
                        this.fetchPulseInfo(pulse, response, "", firstMetricsRun);
                        firstMetricsRun = false;
                        this.scheduleStalePulseInfoCleanup(pulse);
                    })
                        .catch(e => {
                        this.adapter.log.error(`[tibberLocal]: Error polling and parsing Tibber Bridge metrics: ${e}`);
                    })
                        .finally(() => this.pollsInFlight.delete(jobKey));
                }, this.MetricsDataInterval);
                if (jobBridgeMetrics) {
                    this.intervalList.push(jobBridgeMetrics);
                }
                void this.updateBridgeInfo(pulse);
                const jobBridgeStatus = this.adapter.setInterval(() => {
                    const jobKey = `${pulse}.bridge`;
                    if (!this.tryStartPoll(jobKey)) {
                        return;
                    }
                    void this.updateBridgeInfo(pulse).finally(() => this.pollsInFlight.delete(jobKey));
                }, exports.BRIDGE_STATUS_INTERVAL_MS);
                if (jobBridgeStatus) {
                    this.intervalList.push(jobBridgeStatus);
                }
                const jobPulseLocal = this.adapter.setInterval(() => {
                    const jobKey = `${pulse}.data`;
                    if (!this.tryStartPoll(jobKey)) {
                        return;
                    }
                    this.getDataAsHexString(pulse)
                        .then(hexString => {
                        if (typeof hexString === "string" && hexString.trim().length > 0) {
                            this.staleValueResets.get(pulse)?.noteDataReceived();
                        }
                        this.adapter.log.debug(`[tibberLocal]: got HEX data from local pulse: ${hexString}`);
                        void this.checkAndSetValue(`LocalPulse.${pulse}.SMLDataHEX`, hexString, this.adapter.config.PulseList[pulse].puName);
                        const meterMode = this.meterModes.get(pulse) ?? 0;
                        this.adapter.log.debug(`[tibberLocal]: trying to parse meter mode ${meterMode}`);
                        switch (meterMode) {
                            case 1:
                                this.extractAndParseAsciiMessages(pulse, hexString, firstDataRun);
                                break;
                            case 3:
                                this.extractAndParseSMLMessages(pulse, hexString, firstDataRun);
                                break;
                            case 4:
                            case 5:
                                if (hexString.toLowerCase().startsWith("1b1b1b1b")) {
                                    this.adapter.log.debug(`[tibberLocal]: meter_mode ${meterMode} but binary SML detected — using mode 3 parser`);
                                    this.extractAndParseSMLMessages(pulse, hexString, firstDataRun);
                                }
                                else {
                                    this.extractAndParseAsciiMessages(pulse, hexString, firstDataRun);
                                }
                                break;
                            default:
                                this.extractAndParseSMLMessages(pulse, hexString, firstDataRun);
                        }
                        firstDataRun = false;
                    })
                        .catch(error => {
                        this.adapter.log.warn(`[tibberLocal]: Error local polling of Tibber Pulse RAW data: ${error}`);
                    })
                        .finally(() => this.pollsInFlight.delete(jobKey));
                }, this.adapter.config.PulseList[pulse].tibberBridgeRawDataInterval);
                if (jobPulseLocal) {
                    this.intervalList.push(jobPulseLocal);
                }
            }
            else {
                this.adapter.log.error(`tibberLocal RUNNING IN TEST MODE`);
                const parsedMessages = void this.extractAndParseSMLMessages(0, this.TestData);
                this.adapter.log.warn(`Parsed messages from test data ${parsedMessages}`);
            }
        }
        catch (error) {
            this.adapter.log.warn(this.generateErrorMessage(error, `setup of Bridge / Pulse local poll`));
        }
    }
    clearIntervals() {
        try {
            for (const intervalJob of this.intervalList) {
                this.adapter.clearInterval(intervalJob);
            }
            for (const staleReset of this.staleValueResets.values()) {
                staleReset.stop();
            }
        }
        catch (e) {
            this.adapter.log.warn(e.message);
        }
    }
    tryStartPoll(jobKey) {
        if (this.pollsInFlight.has(jobKey)) {
            this.adapter.log.debug(`[tibberLocal]: previous poll ${jobKey} still running - skipping this interval`);
            return false;
        }
        this.pollsInFlight.add(jobKey);
        return true;
    }
    async updateBridgeInfo(pulse) {
        const prefix = `LocalPulse.${pulse}.BridgeInfo`;
        const status = await this.getBridgeJson(pulse, "/status.json");
        if (status && typeof status === "object") {
            await this.checkAndSetChannel(prefix, "Bridge info");
            if (status.firmware?.esp) {
                await this.checkAndSetValue(`${prefix}.firmware_esp`, String(status.firmware.esp), "Firmware of the Bridge (Wi-Fi part)", "info.firmware");
            }
            if (status.firmware?.efr) {
                await this.checkAndSetValue(`${prefix}.firmware_efr`, String(status.firmware.efr), "Firmware of the Bridge (radio part)", "info.firmware");
            }
            if (typeof status.wifi_status?.rssi === "number") {
                await this.checkAndSetValueNumber(`${prefix}.wifi_rssi`, status.wifi_status.rssi, "Wi-Fi signal strength of the Bridge", "dBm", "value.rssi");
            }
            if (typeof status.mqtt_status?.connected === "boolean") {
                await this.checkAndSetValueBoolean(`${prefix}.cloud_connected`, status.mqtt_status.connected, "Bridge is connected to the Tibber cloud (needed for the live feed and the Tibber app)", "indicator.reachable");
            }
            if (typeof status.up_time === "number") {
                await this.checkAndSetValueNumber(`${prefix}.uptime_ms`, status.up_time, "Time since the last Bridge restart", "ms", "value.interval");
            }
            if (typeof status.ota_update_running === "boolean") {
                await this.checkAndSetValueBoolean(`${prefix}.ota_update_running`, status.ota_update_running, "Bridge firmware update is running", "indicator.working");
            }
        }
        const nodes = await this.getBridgeJson(pulse, "/nodes.json");
        if (Array.isArray(nodes)) {
            const nodeId = this.adapter.config.PulseList[pulse].tibberPulseLocalNodeId;
            const result = findConfiguredNode(nodes, nodeId);
            if (!result.found) {
                if (!this.missingNodeWarned.has(pulse)) {
                    this.missingNodeWarned.add(pulse);
                    const known = result.knownNodeIds.length ? result.knownNodeIds.join(", ") : "none";
                    this.adapter.log.warn(`[tibberLocal]: Pulse ${pulse}: node ID ${nodeId} is not paired with the Bridge - paired node IDs: ${known}. Please check the node ID in the instance settings.`);
                }
            }
            else if (this.missingNodeWarned.delete(pulse)) {
                this.adapter.log.info(`[tibberLocal]: Pulse ${pulse}: node ID ${nodeId} found on the Bridge again`);
            }
            await this.checkAndSetChannel(prefix, "Bridge info");
            await this.checkAndSetValueBoolean(`${prefix}.node_available`, result.available, "Pulse is paired with the Bridge and currently reachable", "indicator.reachable");
        }
    }
    async getBridgeJson(pulse, path) {
        const bridgeUrl = this.adapter.config.PulseList[pulse].tibberBridgeUrl;
        const pathKey = `${bridgeUrl}${path}`;
        if (this.unsupportedBridgePaths.has(pathKey)) {
            return undefined;
        }
        try {
            const response = await axios_1.default.request({
                method: "GET",
                baseURL: `http://${bridgeUrl}`,
                url: path,
                timeout: exports.BRIDGE_REQUEST_TIMEOUT_MS,
                headers: {
                    Authorization: `Basic ${Buffer.from(`admin:${this.adapter.config.PulseList[pulse].tibberBridgePassword}`).toString("base64")}`,
                },
            });
            return response.data;
        }
        catch (error) {
            const status = error?.response?.status;
            if (status === 404) {
                this.unsupportedBridgePaths.add(pathKey);
                this.adapter.log.debug(`[tibberLocal]: Bridge has no ${path} (older firmware) - not requested again`);
            }
            else {
                this.adapter.log.debug(`[tibberLocal]: reading ${path} from the Bridge failed: ${error.message}`);
            }
            return undefined;
        }
    }
    async getPulseData(pulse) {
        const auth = `Basic ${Buffer.from(`admin:${this.adapter.config.PulseList[pulse].tibberBridgePassword}`).toString("base64")}`;
        try {
            const response = await this.axiosWithBridgeFallback(pulse, "metrics", {
                method: "GET",
                headers: {
                    Authorization: auth,
                    Host: this.adapter.config.PulseList[pulse].tibberBridgeUrl,
                    lang: "de-de",
                    "content-type": "application/json",
                    "user-agent": "okhttp/3.14.9",
                },
            });
            if (response.data) {
                response.data = JSON.parse(JSON.stringify(response.data).replace(/\$type/g, "type"));
            }
            return response.data;
        }
        catch (error) {
            this.adapter.log.error(`Error while polling metrics (getPulseData). ${error}`);
            throw error;
        }
    }
    scheduleStalePulseInfoCleanup(pulse) {
        if (this.stalePulseInfoChecked.has(pulse)) {
            return;
        }
        this.stalePulseInfoChecked.add(pulse);
        this.adapter.setTimeout(() => void this.cleanupStalePulseInfo(pulse), 15000);
    }
    async cleanupStalePulseInfo(pulse) {
        const MAX_AGE_MS = 14 * 24 * 60 * 60 * 1000;
        try {
            const states = await this.adapter.getStatesAsync(`LocalPulse.${pulse}.PulseInfo.*`);
            const staleIds = selectStalePulseInfoIds(states, Date.now(), MAX_AGE_MS);
            if (staleIds.length === 0) {
                return;
            }
            for (const id of staleIds) {
                await this.adapter.delForeignObjectAsync(id);
            }
            this.adapter.log.info(`[tibberLocal]: removed ${staleIds.length} stale PulseInfo state(s) not updated for >14 days for Pulse ${pulse} (e.g. firmware-renamed orphans)`);
            const remainingIds = Object.keys(states).filter(id => !staleIds.includes(id));
            const objects = await this.adapter.getForeignObjectsAsync(`${this.adapter.namespace}.LocalPulse.${pulse}.PulseInfo.*`);
            const folderIds = Object.values(objects)
                .filter((o) => !!o && (o.type === "folder" || o.type === "channel" || o.type === "device"))
                .map(o => o._id);
            for (const id of selectEmptyFolderIds(remainingIds, folderIds)) {
                await this.adapter.delForeignObjectAsync(id);
            }
        }
        catch (error) {
            this.adapter.log.warn(this.generateErrorMessage(error, `[tibberLocal]: cleanup of stale PulseInfo states`));
        }
    }
    fetchPulseInfo(pulse, obj, prefix = "", firstTime = false) {
        if (!obj || typeof obj !== "object") {
            this.adapter.log.warn(`Got bad Pulse info data to fetch!: ${obj}`);
        }
        for (const key in obj) {
            if (typeof obj[key] === "object") {
                this.fetchPulseInfo(pulse, obj[key], `${prefix}${key}.`, firstTime);
            }
            else {
                switch (key) {
                    case "timestamp":
                        const TimeValue = this.isValidUnixTimestampAndConvert(obj[key]);
                        if (TimeValue) {
                            obj[key] = TimeValue;
                            void this.checkAndSetValue(`LocalPulse.${pulse}.PulseInfo.${prefix}${key}`, obj[key], this.adapter.config.PulseList[pulse].puName, `state`, false, false, firstTime);
                        }
                        break;
                    case "temperature":
                    case "node_temperature":
                        if (typeof obj[key] === "number") {
                            void this.checkAndSetValueNumber(`LocalPulse.${pulse}.PulseInfo.${prefix}node_temperature`, Math.round(obj[key] * 10) / 10, `Temperature of this Tibber Pulse unit`, "°C", `value.temperature`, false, false, firstTime);
                        }
                        break;
                    case "meter_mode":
                        if (typeof obj[key] === "number") {
                            void this.checkAndSetValueNumber(`LocalPulse.${pulse}.PulseInfo.${prefix}${key}`, Math.round(obj[key] * 10) / 10, `Mode of your Pulse to grid-meter communication`, ``, `value`, false, false, firstTime);
                            this.meterModes.set(pulse, obj[key]);
                            if (![1, 3, 4, 5].includes(obj[key])) {
                                this.adapter.log.warn(`Potential problems with Pulse meter mode ${obj[key]}`);
                            }
                        }
                        break;
                    case "battery_voltage":
                    case "node_battery_voltage":
                        if (typeof obj[key] === "number") {
                            void this.checkAndSetValueNumber(`LocalPulse.${pulse}.PulseInfo.${prefix}node_battery_voltage`, Math.round(obj[key] * 100) / 100, `Battery voltage of this Tibber Pulse unit`, "V", `value.voltage`, false, false, firstTime);
                        }
                        break;
                    case "node_uptime_ms":
                    case "node_uptime":
                        if (typeof obj[key] === "number") {
                            void this.checkAndSetValueNumber(`LocalPulse.${pulse}.PulseInfo.${prefix}node_uptime_ms`, obj[key], `Uptime of your Tibber Pulse in ms`, "ms", `value.interval`, false, false, firstTime);
                            void this.checkAndSetValue(`LocalPulse.${pulse}.PulseInfo.${prefix}node_uptime`, (0, dateUtils_js_1.formatUptimeDuration)(obj[key]), `Uptime of your Tibber Pulse`, `text`, false, false, firstTime);
                        }
                        break;
                    case "time_in_em0_ms":
                        if (typeof obj[key] === "number") {
                            void this.checkAndSetValueNumber(`LocalPulse.${pulse}.PulseInfo.${prefix}${key}`, obj[key], this.adapter.config.PulseList[pulse].puName, "ms", `value.interval`, false, false, firstTime);
                        }
                        break;
                    case "time_in_em1_ms":
                        if (typeof obj[key] === "number") {
                            void this.checkAndSetValueNumber(`LocalPulse.${pulse}.PulseInfo.${prefix}${key}`, obj[key], this.adapter.config.PulseList[pulse].puName, "ms", `value.interval`, false, false, firstTime);
                        }
                        break;
                    case "time_in_em2_ms":
                        if (typeof obj[key] === "number") {
                            void this.checkAndSetValueNumber(`LocalPulse.${pulse}.PulseInfo.${prefix}${key}`, obj[key], this.adapter.config.PulseList[pulse].puName, "ms", `value.interval`, false, false, firstTime);
                        }
                        break;
                    default:
                        if (typeof obj[key] === "string") {
                            void this.checkAndSetValue(`LocalPulse.${pulse}.PulseInfo.${prefix}${key}`, obj[key], this.adapter.config.PulseList[pulse].puName, `info.name`, false, false, firstTime);
                        }
                        else if (typeof obj[key] === "boolean") {
                            void this.checkAndSetValueBoolean(`LocalPulse.${pulse}.PulseInfo.${prefix}${key}`, obj[key], this.adapter.config.PulseList[pulse].puName, `indicator`, false, false, firstTime);
                        }
                        else {
                            void this.checkAndSetValueNumber(`LocalPulse.${pulse}.PulseInfo.${prefix}${key}`, obj[key], this.adapter.config.PulseList[pulse].puName, "", `value`, false, false, firstTime);
                        }
                }
            }
        }
    }
    async getDataAsHexString(pulse) {
        const auth = `Basic ${Buffer.from(`admin:${this.adapter.config.PulseList[pulse].tibberBridgePassword}`).toString("base64")}`;
        try {
            const response = await this.axiosWithBridgeFallback(pulse, "data", {
                method: "GET",
                headers: {
                    Authorization: auth,
                },
                responseType: "arraybuffer",
            });
            const buffer = Buffer.from(response.data);
            return buffer.toString("hex");
        }
        catch (error) {
            this.adapter.log.error(`An error occured during local poll of Pulse data (getDataAsHexString)`);
            throw error;
        }
    }
    async axiosWithBridgeFallback(pulse, kind, config) {
        const remembered = this.bridgeEndpointMode.get(pulse);
        const modeEstablished = remembered !== undefined;
        const order = (remembered ?? "new") === "new" ? ["new", "legacy"] : ["legacy", "new"];
        const nodeId = this.adapter.config.PulseList[pulse].tibberPulseLocalNodeId;
        const baseURL = `http://${this.adapter.config.PulseList[pulse].tibberBridgeUrl}`;
        let lastError;
        for (let i = 0; i < order.length; i++) {
            const mode = order[i];
            const isLastAttempt = i === order.length - 1;
            const endpointPath = bridgeEndpointPath(kind, mode, nodeId);
            try {
                const response = await axios_1.default.request({
                    timeout: exports.BRIDGE_REQUEST_TIMEOUT_MS,
                    ...config,
                    baseURL,
                    url: endpointPath,
                });
                if (this.bridgeEndpointMode.get(pulse) !== mode) {
                    this.bridgeEndpointMode.set(pulse, mode);
                    this.adapter.log.info(`[tibberLocal]: Pulse ${pulse} Bridge ${kind} endpoint: ${mode} (${endpointPath})`);
                }
                return response;
            }
            catch (error) {
                lastError = error;
                if (isLastAttempt) {
                    break;
                }
                const status = error?.response?.status;
                if (status === 404 || !modeEstablished) {
                    this.adapter.log.debug(`[tibberLocal]: ${endpointPath} failed (${status ?? "no response"}), trying alternate endpoint`);
                    continue;
                }
                throw error;
            }
        }
        throw lastError;
    }
    extractAndParseSMLMessages(pulse, transfer, forceMode = false) {
        const messages = transfer.matchAll(/7707(0100[0-9a-fA-F].{5}?ff).{4,28}62([0-9a-fA-F]{2})52([0-9a-fA-F]{2})([0-9a-fA-F]{2})((?:[0-9a-fA-F]{2}|[0-9a-fA-F]{4}|[0-9a-fA-F]{6}|[0-9a-fA-F]{8}|[0-9a-fA-F]{10}|[0-9a-fA-F]{8}|[0-9a-fA-F]{16}))01(?=(77)|(0101)|(\n))/g);
        const output = [];
        for (const match of messages) {
            const result = { name: "", value: 0 };
            if (this.TestMode) {
                this.adapter.log.debug(`[tibberLocal]: parse SML overall compliance: ${match[0]}`);
                this.adapter.log.debug(`[tibberLocal]: parse SML group 1: ${match[1]}`);
                this.adapter.log.debug(`[tibberLocal]: parse SML group 2: ${match[2]}`);
                this.adapter.log.debug(`[tibberLocal]: parse SML group 3: ${match[3]}`);
                this.adapter.log.debug(`[tibberLocal]: parse SML group 4: ${match[4]}`);
                this.adapter.log.debug(`[tibberLocal]: parse SML group 5: ${match[5]}`);
            }
            result.name = findObisCodeName(match[1]);
            if (result.name.startsWith(`Found invalid OBIS-Code:`)) {
                this.adapter.log.debug(`[tibberLocal]: ${result.name}`);
                continue;
            }
            if (result.name.startsWith(`Found unknown OBIS-Code:`)) {
                this.adapter.log.info(result.name);
                continue;
            }
            result.value = match[1] === "0100020800ff" ? parseInt(match[5], 16) : parseSignedHex(match[5]);
            const decimalCode = parseInt(match[2], 16);
            result.unit = findDlmsUnitByCode(decimalCode);
            const scalingFactors = { ff: 10, fe: 100, fd: 1000, fc: 10000 };
            const key = match[3].toLowerCase();
            if (key in scalingFactors) {
                const scaleFactor = scalingFactors[key];
                result.value /= scaleFactor;
            }
            if (result.value < -1000000000) {
                if ((0, projectUtils_js_1.isDebugLogEnabled)(this.adapter.log)) {
                    this.adapter.log.debug(`[tibberLocal]: Result.value < -1.000.000.000 skiped!`);
                    this.adapter.log.debug(JSON.stringify(result));
                    this.adapter.log.debug(`[tibberLocal]: overall compliance: ${match[0]}`);
                    this.adapter.log.debug(`[tibberLocal]: RAW: ${transfer}`);
                }
                continue;
            }
            if (result.value > 1000000000) {
                if ((0, projectUtils_js_1.isDebugLogEnabled)(this.adapter.log)) {
                    this.adapter.log.debug(`[tibberLocal]: Result.value > 1.000.000.000 skiped!`);
                    this.adapter.log.debug(JSON.stringify(result));
                    this.adapter.log.debug(`[tibberLocal]: overall compliance: ${match[0]}`);
                    this.adapter.log.debug(`[tibberLocal]: RAW: ${transfer}`);
                }
                continue;
            }
            if (result.unit == "Wh") {
                result.unit = "kWh";
                result.value = Math.round(result.value) / 1000;
            }
            void this.checkAndSetValueNumber(`LocalPulse.${pulse}.${result.name}`, result.value, this.adapter.config.PulseList[pulse].puName, result.unit, getObisStateRole(result.name) ?? `value`, false, false, forceMode);
            if ((0, projectUtils_js_1.isDebugLogEnabled)(this.adapter.log)) {
                this.adapter.log.debug(`[tibberLocal]: Pulse mode 3 parse result: ${JSON.stringify(result)}`);
                const formattedMatch = match[0].replace(/(..)/g, "$1 ").trim();
                output.push(`${(0, dateUtils_js_1.formatTimeWithMs)(new Date())}: ${formattedMatch}\n`);
            }
        }
        if ((0, projectUtils_js_1.isDebugLogEnabled)(this.adapter.log) && output.length > 0) {
            this.adapter.log.debug(`[tibberLocal]: Format for https://tasmota-sml-parser.dicp.net :\n ${output.join("")}`);
        }
    }
    extractAndParseAsciiMessages(pulse, transfer, forceMode = false) {
        const PulseParseResults = [];
        const asciTransfer = hexToAscii(transfer);
        const lines = asciTransfer.split("\r\n");
        for (const line of lines) {
            if (line.trim() !== "") {
                const match = line.match(/1-0:([0-9.]+)\*255\(([^*]+)\*([^*]+)\)/);
                if (match) {
                    const name = findObisCodeName(match[1]);
                    if (name.startsWith(`Found invalid OBIS-Code:`)) {
                        this.adapter.log.debug(name);
                        continue;
                    }
                    if (name.startsWith(`Found unknown OBIS-Code:`)) {
                        this.adapter.log.info(name);
                        continue;
                    }
                    const value = Math.round(Number(match[2]) * 10) / 10;
                    const unit = match[3];
                    PulseParseResults.push({ name, value, unit });
                    void this.checkAndSetValueNumber(`LocalPulse.${pulse}.${name}`, value, this.adapter.config.PulseList[pulse].puName, unit, getObisStateRole(name) ?? `value`, false, false, forceMode);
                }
            }
        }
        if ((0, projectUtils_js_1.isDebugLogEnabled)(this.adapter.log)) {
            this.adapter.log.debug(`[tibberLocal]: Pulse ASCII/OBIS (mode 1/4/5) parse result: ${JSON.stringify(PulseParseResults)}`);
        }
    }
    isValidUnixTimestampAndConvert(n) {
        const currentTime = Math.floor(Date.now() / 1000);
        if (typeof n !== "number" || n < 0 || n > currentTime || !Number.isInteger(n)) {
            return false;
        }
        const date = new Date(n * 1000);
        return date.toLocaleString("de-DE");
    }
}
exports.TibberLocal = TibberLocal;
function hexToAscii(hex) {
    let str = "";
    for (let i = 0; i < hex.length; i += 2) {
        str += String.fromCharCode(parseInt(hex.substring(i, i + 2), 16));
    }
    return str;
}
function parseSignedHex(hexStr) {
    let num = BigInt(`0x${hexStr}`);
    const bitLength = hexStr.length * 4;
    if (bitLength <= 4) {
        if (num > 0x7) {
            num = num - 0x1n;
        }
    }
    else if (bitLength <= 8) {
        if (num > 0x7f) {
            num = num - 0x100n;
        }
    }
    else if (bitLength <= 16) {
        if (num > 0x7fff) {
            num = num - 0x10000n;
        }
    }
    else if (bitLength <= 24) {
        if (num > 0x7fffff) {
            num = num - 0x1000000n;
        }
    }
    else if (bitLength <= 32) {
        if (num > 0x7fffffff) {
            num = num - 0x100000000n;
        }
    }
    else {
        if (num > 0x7fffffffffffffffn) {
            num = num - 0x10000000000000000n;
        }
    }
    return Number(num.toString());
}
function findDlmsUnitByCode(decimalCode) {
    const dlmsUnits = [
        { code: 0x1, unit: "a", quantity: "time", unitName: "year", siDefinition: "365.25*24*60*60 s" },
        { code: 0x2, unit: "mo", quantity: "time", unitName: "month", siDefinition: "30.44*24*60*60 s" },
        { code: 0x3, unit: "wk", quantity: "time", unitName: "week", siDefinition: "7*24*60*60 s" },
        { code: 0x4, unit: "d", quantity: "time", unitName: "day", siDefinition: "24*60*60 s" },
        { code: 0x5, unit: "h", quantity: "time", unitName: "hour", siDefinition: "60*60 s" },
        { code: 0x6, unit: "min", quantity: "time", unitName: "minute", siDefinition: "60 s" },
        { code: 0x7, unit: "s", quantity: "time", unitName: "second", siDefinition: "s" },
        { code: 0x8, unit: "°", quantity: "phase angle", unitName: "degree", siDefinition: "rad*180/π" },
        { code: 0x9, unit: "°C", quantity: "temperature", unitName: "degree celsius", siDefinition: "K-273.15" },
        { code: 0xa, unit: "currency", quantity: "local currency", unitName: "", siDefinition: "" },
        { code: 0xb, unit: "m", quantity: "length", unitName: "metre", siDefinition: "m" },
        { code: 0xc, unit: "m/s", quantity: "speed", unitName: "metre per second", siDefinition: "m/s" },
        { code: 0xd, unit: "m³", quantity: "volume", unitName: "cubic metre", siDefinition: "m³" },
        { code: 0xe, unit: "m³", quantity: "corrected volume", unitName: "cubic metre", siDefinition: "m³" },
        { code: 0xf, unit: "m³/h", quantity: "volume flux", unitName: "cubic metre per hour", siDefinition: "m³/(60*60s)" },
        { code: 0x10, unit: "m³/h", quantity: "corrected volume flux", unitName: "cubic metre per hour", siDefinition: "m³/(60*60s)" },
        { code: 0x11, unit: "m³/d", quantity: "volume flux", unitName: "cubic metre per day", siDefinition: "m³/(24*60*60s)" },
        { code: 0x12, unit: "m³/d", quantity: "corrected volume flux", unitName: "cubic metre per day", siDefinition: "m³/(24*60*60s)" },
        { code: 0x13, unit: "l", quantity: "volume", unitName: "liter", siDefinition: "10^-3 m³" },
        { code: 0x14, unit: "kg", quantity: "mass", unitName: "kilogram", siDefinition: "kg" },
        { code: 0x15, unit: "N", quantity: "force", unitName: "newton", siDefinition: "N" },
        { code: 0x16, unit: "Nm", quantity: "energy", unitName: "newtonmeter", siDefinition: "J = Nm = Ws" },
        { code: 0x17, unit: "Pa", quantity: "pressure", unitName: "pascal", siDefinition: "N/m²" },
        { code: 0x18, unit: "bar", quantity: "pressure", unitName: "bar", siDefinition: "10^5 N/m²" },
        { code: 0x19, unit: "J", quantity: "energy", unitName: "joule", siDefinition: "J = Nm = Ws" },
        { code: 0x1a, unit: "J/h", quantity: "thermal power", unitName: "joule per hour", siDefinition: "J/(60*60s)" },
        { code: 0x1b, unit: "W", quantity: "active power", unitName: "watt", siDefinition: "W = J/s" },
        { code: 0x1c, unit: "VA", quantity: "apparent power", unitName: "volt-ampere", siDefinition: "" },
        { code: 0x1d, unit: "var", quantity: "reactive power", unitName: "var", siDefinition: "" },
        { code: 0x1e, unit: "Wh", quantity: "active energy", unitName: "watt-hour", siDefinition: "W*(60*60s)" },
        { code: 0x1f, unit: "VAh", quantity: "apparent energy", unitName: "volt-ampere-hour", siDefinition: "VA*(60*60s)" },
        { code: 0x20, unit: "varh", quantity: "reactive energy", unitName: "var-hour", siDefinition: "var*(60*60s)" },
        { code: 0x21, unit: "A", quantity: "current", unitName: "ampere", siDefinition: "A" },
        { code: 0x22, unit: "C", quantity: "electrical charge", unitName: "coulomb", siDefinition: "C = As" },
        { code: 0x23, unit: "V", quantity: "voltage", unitName: "volt", siDefinition: "V" },
        { code: 0x24, unit: "V/m", quantity: "electric field strength", unitName: "volt per metre", siDefinition: "" },
        { code: 0x25, unit: "F", quantity: "capacitance", unitName: "farad", siDefinition: "C/V = As/V" },
        { code: 0x26, unit: "Ω", quantity: "resistance", unitName: "ohm", siDefinition: "Ω = V/A" },
        { code: 0x27, unit: "Ωm²/m", quantity: "resistivity", unitName: "Ωm", siDefinition: "" },
        { code: 0x28, unit: "Wb", quantity: "magnetic flux", unitName: "weber", siDefinition: "Wb = Vs" },
        { code: 0x29, unit: "T", quantity: "magnetic flux density", unitName: "tesla", siDefinition: "Wb/m²" },
        { code: 0x2a, unit: "A/m", quantity: "magnetic field strength", unitName: "ampere per metre", siDefinition: "A/m" },
        { code: 0x2b, unit: "H", quantity: "inductance", unitName: "henry", siDefinition: "H = Wb/A" },
        { code: 0x2c, unit: "Hz", quantity: "frequency", unitName: "hertz", siDefinition: "1/s" },
        { code: 0x2d, unit: "1/(Wh)", quantity: "R_W", unitName: "Active energy meter constant or pulse value", siDefinition: "" },
        { code: 0x2e, unit: "1/(varh)", quantity: "R_B", unitName: "reactive energy meter constant or pulse value", siDefinition: "" },
        { code: 0x2f, unit: "1/(VAh)", quantity: "R_S", unitName: "apparent energy meter constant or pulse value", siDefinition: "" },
        { code: 0x30, unit: "V²h", quantity: "volt-squared hour", unitName: "volt-squared hour", siDefinition: "V²*(60*60s)" },
        { code: 0x31, unit: "A²h", quantity: "ampere-squared hour", unitName: "ampere-squared hour", siDefinition: "A²*(60*60s)" },
        { code: 0x32, unit: "kg/s", quantity: "mass flux", unitName: "kilogram per second", siDefinition: "kg/s" },
        { code: 0x33, unit: "S, mho", quantity: "conductance siemens", unitName: "siemens", siDefinition: "1/Ω" },
        { code: 0x34, unit: "K", quantity: "temperature", unitName: "kelvin", siDefinition: "K" },
        { code: 0x35, unit: "1/(V²h)", quantity: "", unitName: "Volt-squared hour meter constant or pulse value", siDefinition: "" },
        { code: 0x36, unit: "1/(A²h)", quantity: "", unitName: "Ampere-squared hour meter constant or pulse value", siDefinition: "" },
        { code: 0x37, unit: "1/m³", quantity: "R_V", unitName: "meter constant or pulse value (volume)", siDefinition: "" },
        { code: 0x38, unit: "%", quantity: "percentage", unitName: "%", siDefinition: "" },
        { code: 0x39, unit: "Ah", quantity: "ampere-hours", unitName: "ampere-hour", siDefinition: "" },
        { code: 0x3c, unit: "Wh/m³", quantity: "energy per volume", unitName: "", siDefinition: "3.6*10^3 J/m³" },
        { code: 0x3d, unit: "J/m³", quantity: "calorific value, wobbe", unitName: "", siDefinition: "" },
        { code: 0x3e, unit: "Mol %", quantity: "molar fraction of", unitName: "mole percent", siDefinition: "Basic gas composition unit" },
        { code: 0x3f, unit: "Wh/m³", quantity: "energy per volume", unitName: "", siDefinition: "3.6*10^3 J/m³" },
        { code: 0x40, unit: "(reserved)", quantity: "", unitName: "", siDefinition: "" },
        { code: 0x41, unit: "(other)", quantity: "", unitName: "", siDefinition: "" },
        { code: 0x42, unit: "(unitless)", quantity: "no unit, unitless, count", unitName: "", siDefinition: "" },
        { code: 0x0, unit: "", quantity: "", unitName: "", siDefinition: "stop condition for iterator" },
    ];
    const found = dlmsUnits.find(item => item.code === decimalCode);
    return found ? found.unit : "";
}
const obisCodesWithNames = [
    { code: "0100100700ff", name: "Power" },
    { code: "16.7.0", name: "Power" },
    { code: "01000f0700ff", name: "Power", checkSign: true },
    { code: "0100010800ff", name: "Import_total" },
    { code: "1.8.0", name: "Import_total" },
    { code: "0100010801ff", name: "Import_total_tarif_1" },
    { code: "1.8.1", name: "Import_total_tarif_1" },
    { code: "0100010802ff", name: "Import_total_tarif_2" },
    { code: "1.8.2", name: "Import_total_tarif_2" },
    { code: "0100020800ff", name: "Export_total" },
    { code: "2.8.0", name: "Export_total" },
    { code: "0100020801ff", name: "Export_total_tarif_1" },
    { code: "2.8.1", name: "Export_total_tarif_1" },
    { code: "0100020802ff", name: "Export_total_tarif_2" },
    { code: "2.8.2", name: "Export_total_tarif_2" },
    { code: "0100010800ff_in_k", name: "Import_total_(kWh)" },
    { code: "0100020800ff_in_k", name: "Export_total_(kWh)" },
    { code: "0100240700ff", name: "Power_L1" },
    { code: "36.7.0", name: "Power_L1" },
    { code: "0100380700ff", name: "Power_L2" },
    { code: "56.7.0", name: "Power_L2" },
    { code: "01004c0700ff", name: "Power_L3" },
    { code: "76.7.0", name: "Power_L3" },
    { code: "0100200700ff", name: "Voltage_L1" },
    { code: "32.7.0", name: "Voltage_L1" },
    { code: "0100340700ff", name: "Voltage_L2" },
    { code: "52.7.0", name: "Voltage_L2" },
    { code: "0100480700ff", name: "Voltage_L3" },
    { code: "72.7.0", name: "Voltage_L3" },
    { code: "01001f0700ff", name: "Current_L1" },
    { code: "31.7.0", name: "Current_L1" },
    { code: "0100330700ff", name: "Current_L2" },
    { code: "51.7.0", name: "Current_L2" },
    { code: "0100470700ff", name: "Current_L3" },
    { code: "71.7.0", name: "Current_L3" },
    { code: "01000e0700ff", name: "Net_frequency" },
    { code: "14.7.0", name: "Net_frequency" },
    { code: "0100510701ff", name: "Potential_Phase_deviation_L1/L2" },
    { code: "81.7.1", name: "Potential_Phase_deviation_L1/L2" },
    { code: "0100510702ff", name: "Potential_Phase_deviation_L1/L3" },
    { code: "81.7.2", name: "Potential_Phase_deviation_L1/L3" },
    { code: "0100510704ff", name: "Current/Potential_L1_Phase_deviation" },
    { code: "81.7.4", name: "Current/Potential_L1_Phase_deviation" },
    { code: "010051070fff", name: "Current/Potential_L2_Phase_deviation" },
    { code: "81.7.15", name: "Current/Potential_L2_Phase_deviation" },
    { code: "010051071aff", name: "Current/Potential_L3_Phase_deviation" },
    { code: "81.7.26", name: "Current/Potential_L3_Phase_deviation" },
];
function listObisCodeNames() {
    return [...new Set(obisCodesWithNames.map(item => item.name))];
}
function findObisCodeName(code) {
    if (!isValidObisCode(code)) {
        return `Found invalid OBIS-Code: ${code}`;
    }
    const found = obisCodesWithNames.find(item => item.code === code);
    return found ? found.name : `Found unknown OBIS-Code: ${code}`;
}
function isValidObisCode(code) {
    const hexRegex = /^[0-9a-f]{12}$/;
    const decRegex = /^\d{1,2}\.\d\.\d{1,2}$/;
    return hexRegex.test(code) || decRegex.test(code);
}
//# sourceMappingURL=tibberLocal.js.map