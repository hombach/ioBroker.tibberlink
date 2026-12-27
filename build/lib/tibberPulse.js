"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.TibberPulse = void 0;
const tibber_api_1 = require("tibber-api");
const projectUtils_js_1 = require("./projectUtils.js");
const staleValueReset_js_1 = require("./staleValueReset.js");
class TibberPulse extends projectUtils_js_1.ProjectUtils {
    tibberConfig;
    tibberQuery;
    tibberFeed;
    httpQueryUrl;
    countedFeedDisconnects = 0;
    lastFeedWarningTime = null;
    deltaFeedWarningTime = 0;
    feedUnauthenticated = false;
    feedClosed = false;
    onConnectionChange;
    staleValueReset;
    constructor(tibberConfig, adapter, onConnectionChange) {
        super(adapter);
        this.tibberConfig = tibberConfig;
        this.onConnectionChange = onConnectionChange;
        this.tibberQuery = new tibber_api_1.TibberQuery(this.tibberConfig);
        this.tibberFeed = TibberPulse.createFeed(this.tibberQuery);
        this.httpQueryUrl = tibberConfig.apiEndpoint.queryUrl;
        this.addEventHandlerOnFeed(this.tibberFeed);
    }
    static createFeed(tibberQuery) {
        return new tibber_api_1.TibberFeed(tibberQuery, 60000, false, 30000, true);
    }
    setConnected(connected) {
        if (this.feedClosed) {
            return;
        }
        if (this.onConnectionChange) {
            this.onConnectionChange(connected);
        }
        else {
            void this.adapter.setState("info.connection", connected, true);
        }
    }
    closePulseStream() {
        this.feedClosed = true;
        this.staleValueReset?.stop();
        try {
            this.tibberFeed.removeAllListeners();
            this.tibberFeed.active = false;
        }
        catch (error) {
            this.adapter.log.debug(`Error on feed close: ${error.message}`);
        }
    }
    async connectPulseStream() {
        if (this.feedClosed) {
            return;
        }
        this.startStaleValueWatch();
        if (this.feedUnauthenticated) {
            this.adapter.log.debug(`Skipping connect of Tibber feed - API token was rejected as unauthenticated`);
            return;
        }
        try {
            await this.tibberFeed.connect();
        }
        catch (error) {
            this.adapter.log.warn(`Error in connectPulseStream: ${error.message}`);
        }
    }
    disconnectPulseStream() {
        try {
            this.tibberFeed.removeAllListeners();
            this.tibberFeed.close();
        }
        catch (error) {
            this.adapter.log.warn(`Error on feed close: ${error.message}`);
        }
        this.tibberFeed = TibberPulse.createFeed(new tibber_api_1.TibberQuery(this.tibberConfig));
        this.addEventHandlerOnFeed(this.tibberFeed);
    }
    addEventHandlerOnFeed(currentFeed) {
        currentFeed.on("connected", data => {
            this.adapter.log.debug(`Tibber feed connected: ${data.toString()}`);
            this.setConnected(true);
        });
        currentFeed.on("disconnected", data => {
            this.setConnected(false);
            if (!this.adapter.config.HomesList.some(info => info.feedActive)) {
                return;
            }
            if (this.feedUnauthenticated) {
                return;
            }
            this.deltaFeedWarningTime = this.lastFeedWarningTime ? (Date.now() - this.lastFeedWarningTime.getTime()) / 60_000 : 0;
            if (this.countedFeedDisconnects < 25 && this.deltaFeedWarningTime > 60) {
                this.countedFeedDisconnects = 0;
                this.lastFeedWarningTime = null;
                this.deltaFeedWarningTime = 0;
            }
            this.countedFeedDisconnects++;
            const loggingTextBlock = `to reconnect with increasing delay - Error text sent by Tibber: ${data.toString()}`;
            if (this.deltaFeedWarningTime > 30) {
                this.countedFeedDisconnects = 0;
                this.lastFeedWarningTime = null;
                this.adapter.log.warn(`A feed was disconnected very often. I keep trying ${loggingTextBlock}`);
            }
            else {
                if (this.countedFeedDisconnects == 5) {
                    this.lastFeedWarningTime = new Date();
                    this.adapter.log.warn(`A feed was disconnected very often. I keep trying ${loggingTextBlock}`);
                }
                else if (this.countedFeedDisconnects == 25) {
                    this.adapter.log.error(`A feed was disconnected very often. I keep trying ${loggingTextBlock}`);
                }
                else {
                    this.adapter.log.debug(`A feed was disconnected. I try ${loggingTextBlock}`);
                }
            }
        });
        currentFeed.on("error", error => {
            if (TibberPulse.isUnauthenticatedError(error)) {
                this.handleUnauthenticated();
                return;
            }
            let errorMessage = "";
            if (error instanceof Error) {
                if (error.message) {
                    errorMessage = error.message;
                }
                else if (error.name) {
                    errorMessage = error.name;
                }
                else {
                    errorMessage = "Unspecified error";
                }
            }
            else if (typeof error === "string") {
                errorMessage = error;
            }
            else if (Array.isArray(error) && error.length > 0) {
                errorMessage = error.map(e => e?.message ?? JSON.stringify(e)).join(", ");
            }
            else {
                errorMessage = "Unknown error";
            }
            this.adapter.log.warn(`Error on Tibber feed: ${errorMessage}`);
        });
        currentFeed.on("data", data => {
            const receivedData = data;
            if (receivedData) {
                this.staleValueReset?.noteDataReceived();
            }
            this.fetchLiveMeasurement("LiveMeasurement", receivedData);
        });
    }
    startStaleValueWatch() {
        const homeId = this.tibberConfig.homeId;
        if (this.staleValueReset || homeId === undefined) {
            return;
        }
        this.staleValueReset = new staleValueReset_js_1.StaleValueReset(this.adapter, staleValueReset_js_1.LIVE_FEED_INSTANT_STATES.map(name => `Homes.${homeId}.LiveMeasurement.${name}`), staleValueReset_js_1.STALE_VALUES_TIMEOUT_MS, `Tibber live feed of home ${homeId}`, staleValueReset_js_1.LIVE_FEED_POWER_STATES.map(name => `Homes.${homeId}.LiveMeasurement.${name}`));
        this.staleValueReset.start();
    }
    static isUnauthenticatedError(error) {
        const hasUnauthCode = (list) => Array.isArray(list) && list.some(e => e?.extensions?.code === "UNAUTHENTICATED");
        if (typeof error === "string") {
            return /unauthenticated|invalid token/i.test(error);
        }
        if (error instanceof Error) {
            return /unauthenticated|invalid token/i.test(error.message);
        }
        if (Array.isArray(error)) {
            return hasUnauthCode(error);
        }
        if (error && typeof error === "object") {
            return hasUnauthCode(error.errors);
        }
        return false;
    }
    handleUnauthenticated() {
        this.setConnected(false);
        if (this.feedUnauthenticated) {
            return;
        }
        this.feedUnauthenticated = true;
        this.adapter.log.error(`Tibber feed for home ${this.tibberConfig.homeId ?? "unknown"} rejected the API token (unauthenticated) - reconnects stopped. Please verify your Tibber API token and restart the adapter.`);
        try {
            this.tibberFeed.active = false;
        }
        catch (error) {
            this.adapter.log.debug(`Error on feed close after unauthenticated: ${error.message}`);
        }
    }
    fetchLiveMeasurement(objectDestination, liveMeasurement) {
        if (!liveMeasurement) {
            this.adapter.log.warn(`[tibberPulse]: received null liveMeasurement from Tibber feed — skipping`);
            return;
        }
        liveMeasurement.powerProduction ??= 0;
        const power = liveMeasurement.power > 0 ? liveMeasurement.power : liveMeasurement.powerProduction > 0 ? -liveMeasurement.powerProduction : 0;
        if (this.tibberConfig.homeId !== undefined) {
            const basePath = `Homes.${this.tibberConfig.homeId}.${objectDestination}`;
            void this.checkAndSetValue(`${basePath}.timestamp`, liveMeasurement.timestamp, `Timestamp when usage occurred`, `date`);
            void this.checkAndSetValueNumber(`${basePath}.power`, power, `Powerlevel measured at the moment +/-`, "W", "value.power");
            void this.checkAndSetValueNumber(`${basePath}.lastMeterConsumption`, Math.round(1000 * liveMeasurement.lastMeterConsumption) / 1000, `Latest consumption meter state`, "kWh", "value.energy.consumed");
            if (this.adapter.config.FeedConfigAccumulatedConsumption) {
                void this.checkAndSetValueNumber(`${basePath}.accumulatedConsumption`, Math.round(1000 * liveMeasurement.accumulatedConsumption) / 1000, `Energy consumed since midnight`, "kWh", "value.energy.consumed");
            }
            if (this.adapter.config.FeedConfigAccumulatedProduction) {
                void this.checkAndSetValueNumber(`${basePath}.accumulatedProduction`, Math.round(1000 * liveMeasurement.accumulatedProduction) / 1000, `Energy feed into grid since midnight`, "kWh", "value.energy.produced");
            }
            if (this.adapter.config.FeedConfigAccumulatedConsumptionLastHour) {
                void this.checkAndSetValueNumber(`${basePath}.accumulatedConsumptionLastHour`, Math.round(1000 * liveMeasurement.accumulatedConsumptionLastHour) / 1000, `Energy consumed since since last hour shift`, "kWh", "value.energy.consumed");
            }
            if (this.adapter.config.FeedConfigAccumulatedProductionLastHour) {
                void this.checkAndSetValueNumber(`${basePath}.accumulatedProductionLastHour`, Math.round(1000 * liveMeasurement.accumulatedProductionLastHour) / 1000, `Energy produced since last hour shift`, "kWh", "value.energy.produced");
            }
            if (this.adapter.config.FeedConfigAccumulatedCost) {
                void this.checkAndSetValueNumber(`${basePath}.accumulatedCost`, liveMeasurement.accumulatedCost, `Accumulated cost since midnight; requires active Tibber power deal`);
            }
            if (this.adapter.config.FeedConfigAccumulatedReward) {
                void this.checkAndSetValueNumber(`${basePath}.accumulatedReward`, liveMeasurement.accumulatedReward, `Accumulated reward since midnight; requires active Tibber power deal`);
            }
            void this.checkAndSetValue(`${basePath}.currency`, liveMeasurement.currency, "Currency of displayed cost; requires active Tibber power deal");
            void this.checkAndSetValueNumber(`${basePath}.minPower`, liveMeasurement.minPower, "Min consumption since midnight", "W", "value.power");
            void this.checkAndSetValueNumber(`${basePath}.averagePower`, liveMeasurement.averagePower, "Average consumption since midnight", "W", "value.power");
            void this.checkAndSetValueNumber(`${basePath}.maxPower`, liveMeasurement.maxPower, "Peak consumption since midnight", "W", "value.power");
            void this.checkAndSetValueNumber(`${basePath}.powerConsumption`, liveMeasurement.power, "Net consumption (A+) at the moment", "W", "value.power");
            void this.checkAndSetValueNumber(`${basePath}.powerProduction`, liveMeasurement.powerProduction, "Net grid feed-in (A-) at the moment", "W", "value.power");
            void this.checkAndSetValueNumber(`${basePath}.minPowerProduction`, liveMeasurement.minPowerProduction, "Min net grid feed-in since midnight", "W", "value.power");
            void this.checkAndSetValueNumber(`${basePath}.maxPowerProduction`, liveMeasurement.maxPowerProduction, "Max net grid feed-in since midnight", "W", "value.power");
            void this.checkAndSetValueNumber(`${basePath}.lastMeterProduction`, Math.round(1000 * liveMeasurement.lastMeterProduction) / 1000, `Latest grid feed-in meter state`, "kWh", "value.energy.produced");
            void this.checkAndSetValueNumber(`${basePath}.powerFactor`, liveMeasurement.powerFactor, "Power factor (active power / apparent power)");
            if (this.adapter.config.FeedConfigPowerReactive) {
                void this.checkAndSetValueNumber(`${basePath}.powerReactive`, liveMeasurement.powerReactive, `Reactive power consumption (Q+) at the moment; on some meters this value is not part of every data frame therefore the value is null at some timestamps`, "kvar");
            }
            if (this.adapter.config.FeedConfigPowerProductionReactive) {
                void this.checkAndSetValueNumber(`${basePath}.powerProductionReactive`, liveMeasurement.powerProductionReactive, `Net reactive power production (Q-) at the moment; on some meters this value is not part of every data frame therefore the value is null at some timestamps`, "kvar");
            }
            void this.checkAndSetValueNumber(`${basePath}.signalStrength`, liveMeasurement.signalStrength, `Device signal strength (Pulse - dB; Watty - percent)`);
            void this.checkAndSetValueNumber(`${basePath}.voltagePhase1`, liveMeasurement.voltagePhase1, `Voltage on phase 1; on some meters this value is not part of every data frame therefore the value is null at some timestamps`, "V", "value.voltage");
            void this.checkAndSetValueNumber(`${basePath}.voltagePhase2`, liveMeasurement.voltagePhase2, `Voltage on phase 2; on some meters this value is not part of every data frame therefore the value is null at some timestamps`, "V", "value.voltage");
            void this.checkAndSetValueNumber(`${basePath}.voltagePhase3`, liveMeasurement.voltagePhase3, `Voltage on phase 3; on some meters this value is not part of every data frame therefore the value is null at some timestamps`, "V", "value.voltage");
            void this.checkAndSetValueNumber(`${basePath}.currentL1`, liveMeasurement.currentL1, `Current on L1; on some meters this value is not part of every data frame therefore the value is null at some timestamps`, "A", "value.current");
            void this.checkAndSetValueNumber(`${basePath}.currentL2`, liveMeasurement.currentL2, `Current on L2; on some meters this value is not part of every data frame therefore the value is null at some timestamps`, "A", "value.current");
            void this.checkAndSetValueNumber(`${basePath}.currentL3`, liveMeasurement.currentL3, `Current on L3; on some meters this value is not part of every data frame therefore the value is null at some timestamps`, "A", "value.current");
        }
    }
}
exports.TibberPulse = TibberPulse;
//# sourceMappingURL=tibberPulse.js.map