"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.StaleValueReset = exports.LIVE_FEED_POWER_STATES = exports.LIVE_FEED_INSTANT_STATES = exports.LOCAL_PULSE_POWER_STATES = exports.LOCAL_PULSE_INSTANT_STATES = exports.STALE_VALUES_CHECK_INTERVAL_MS = exports.STATE_QUALITY_CONNECTION_PROBLEM = exports.LOCAL_POLL_STALE_MARGIN_MS = exports.STALE_VALUES_TIMEOUT_MS = void 0;
exports.staleTimeoutForPollInterval = staleTimeoutForPollInterval;
const projectUtils_js_1 = require("./projectUtils.js");
exports.STALE_VALUES_TIMEOUT_MS = 60_000;
exports.LOCAL_POLL_STALE_MARGIN_MS = 15_000;
exports.STATE_QUALITY_CONNECTION_PROBLEM = 0x02;
exports.STALE_VALUES_CHECK_INTERVAL_MS = 5_000;
exports.LOCAL_PULSE_INSTANT_STATES = [
    "Power",
    "Power_L1",
    "Power_L2",
    "Power_L3",
    "Current_L1",
    "Current_L2",
    "Current_L3",
    "Voltage_L1",
    "Voltage_L2",
    "Voltage_L3",
    "Net_frequency",
    "Potential_Phase_deviation_L1/L2",
    "Potential_Phase_deviation_L1/L3",
    "Current/Potential_L1_Phase_deviation",
    "Current/Potential_L2_Phase_deviation",
    "Current/Potential_L3_Phase_deviation",
];
exports.LOCAL_PULSE_POWER_STATES = ["Power", "Power_L1", "Power_L2", "Power_L3"];
exports.LIVE_FEED_INSTANT_STATES = [
    "power",
    "powerConsumption",
    "powerProduction",
    "powerFactor",
    "powerReactive",
    "powerProductionReactive",
    "voltagePhase1",
    "voltagePhase2",
    "voltagePhase3",
    "currentL1",
    "currentL2",
    "currentL3",
];
exports.LIVE_FEED_POWER_STATES = ["power", "powerConsumption", "powerProduction"];
function staleTimeoutForPollInterval(pollIntervalMs) {
    const interval = Number.isFinite(pollIntervalMs) && pollIntervalMs > 0 ? pollIntervalMs : 0;
    return Math.max(exports.STALE_VALUES_TIMEOUT_MS, interval + exports.LOCAL_POLL_STALE_MARGIN_MS);
}
class StaleValueReset {
    adapter;
    projectUtils;
    stateIds;
    powerStateIds;
    timeoutMs;
    label;
    lastDataAt;
    resetDone = false;
    timer;
    stopped = false;
    constructor(adapter, stateIds, timeoutMs, label, powerStateIds = []) {
        this.adapter = adapter;
        this.projectUtils = new projectUtils_js_1.ProjectUtils(adapter);
        this.stateIds = stateIds;
        this.powerStateIds = new Set(powerStateIds);
        this.timeoutMs = timeoutMs;
        this.label = label;
        this.lastDataAt = Date.now();
    }
    start() {
        if (this.timer !== undefined || this.stopped) {
            return;
        }
        this.lastDataAt = Date.now();
        this.timer = this.adapter.setInterval(() => {
            void this.check();
        }, exports.STALE_VALUES_CHECK_INTERVAL_MS);
        this.timer?.unref?.();
    }
    stop() {
        this.stopped = true;
        if (this.timer !== undefined) {
            this.adapter.clearInterval(this.timer);
            this.timer = undefined;
        }
    }
    noteDataReceived() {
        this.lastDataAt = Date.now();
        this.resetDone = false;
    }
    async check(now = Date.now()) {
        if (this.stopped || this.resetDone || now - this.lastDataAt < this.timeoutMs) {
            return [];
        }
        this.resetDone = true;
        const checkedAt = this.lastDataAt;
        const reset = [];
        for (const id of this.stateIds) {
            try {
                const state = await this.adapter.getStateAsync(id);
                if (!state) {
                    continue;
                }
                const isPower = this.powerStateIds.has(id);
                if (isPower) {
                    if (state.val === 0 && state.q === exports.STATE_QUALITY_CONNECTION_PROBLEM) {
                        continue;
                    }
                }
                else if (state.val === null || state.val === undefined) {
                    continue;
                }
                if (this.lastDataAt !== checkedAt) {
                    return reset;
                }
                if (isPower) {
                    await this.adapter.setStateAsync(id, { val: 0, ack: true, q: exports.STATE_QUALITY_CONNECTION_PROBLEM });
                }
                else {
                    await this.adapter.setStateAsync(id, { val: null, ack: true });
                }
                this.projectUtils.forgetValue(id);
                reset.push(id);
            }
            catch (error) {
                this.adapter.log.debug(`[staleValues]: could not reset ${id}: ${error.message}`);
            }
        }
        if (reset.length > 0) {
            this.adapter.log.info(`[staleValues]: no new data from ${this.label} for ${Math.round((now - checkedAt) / 1000)} s - reset ${reset.length} instantaneous value(s) (power to 0 with q=2, others to null)`);
        }
        return reset;
    }
}
exports.StaleValueReset = StaleValueReset;
//# sourceMappingURL=staleValueReset.js.map