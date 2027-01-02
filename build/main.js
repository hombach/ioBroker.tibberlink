"use strict";
var __createBinding = (this && this.__createBinding) || (Object.create ? (function(o, m, k, k2) {
    if (k2 === undefined) k2 = k;
    var desc = Object.getOwnPropertyDescriptor(m, k);
    if (!desc || ("get" in desc ? !m.__esModule : desc.writable || desc.configurable)) {
      desc = { enumerable: true, get: function() { return m[k]; } };
    }
    Object.defineProperty(o, k2, desc);
}) : (function(o, m, k, k2) {
    if (k2 === undefined) k2 = k;
    o[k2] = m[k];
}));
var __setModuleDefault = (this && this.__setModuleDefault) || (Object.create ? (function(o, v) {
    Object.defineProperty(o, "default", { enumerable: true, value: v });
}) : function(o, v) {
    o["default"] = v;
});
var __importStar = (this && this.__importStar) || (function () {
    var ownKeys = function(o) {
        ownKeys = Object.getOwnPropertyNames || function (o) {
            var ar = [];
            for (var k in o) if (Object.prototype.hasOwnProperty.call(o, k)) ar[ar.length] = k;
            return ar;
        };
        return ownKeys(o);
    };
    return function (mod) {
        if (mod && mod.__esModule) return mod;
        var result = {};
        if (mod != null) for (var k = ownKeys(mod), i = 0; i < k.length; i++) if (k[i] !== "default") __createBinding(result, mod, k[i]);
        __setModuleDefault(result, mod);
        return result;
    };
})();
Object.defineProperty(exports, "__esModule", { value: true });
const utils = __importStar(require("@iobroker/adapter-core"));
const cron_1 = require("cron");
const node_fs_1 = require("node:fs");
const node_path_1 = require("node:path");
const dateUtils_js_1 = require("./lib/dateUtils.js");
const tibber_api_1 = require("tibber-api");
const projectUtils_js_1 = require("./lib/projectUtils.js");
const tibberAPICaller_js_1 = require("./lib/tibberAPICaller.js");
const tibberCalculator_js_1 = require("./lib/tibberCalculator.js");
const tibberCharts_js_1 = require("./lib/tibberCharts.js");
const tibberDataAPI_js_1 = require("./lib/tibberDataAPI.js");
const tibberLocal_js_1 = require("./lib/tibberLocal.js");
const parentObjects_js_1 = require("./lib/parentObjects.js");
const ownerData_js_1 = require("./lib/ownerData.js");
const tibberPulse_js_1 = require("./lib/tibberPulse.js");
class Tibberlink extends utils.Adapter {
    constructor(options = {}) {
        super({
            ...options,
            name: "tibberlink",
        });
        this.on("ready", this.onReady.bind(this));
        this.on("stateChange", this.onStateChange.bind(this));
        this.on("message", this.onMessage.bind(this));
        this.on("unload", this.onUnload.bind(this));
        this.homeInfoList = [];
        this.cronList = [];
        this.queryUrl = "https://api.tibber.com/v1-beta/gql";
    }
    cronList;
    afternoonPricesTomorrowTimer;
    pricesTomorrowCronRunning = false;
    statisticsRunning = false;
    statisticsRunKeys = {};
    homeInfoList = [];
    queryUrl = "";
    userAgent = "";
    tibberPulseInstances = [];
    feedConnections = new Map();
    tibberCalculator = new tibberCalculator_js_1.TibberCalculator(this);
    tibberCharts = new tibberCharts_js_1.TibberCharts(this);
    tibberDataAPI = new tibberDataAPI_js_1.TibberDataAPI(this);
    tibberLocal = new tibberLocal_js_1.TibberLocal(this);
    async onReady() {
        (0, parentObjects_js_1.installParentObjectHooks)(this);
        try {
            await (0, parentObjects_js_1.repairMissingParentObjects)(this);
        }
        catch (error) {
            this.log.warn(`Error while creating missing parent objects: ${error}`);
        }
        try {
            await (0, tibberLocal_js_1.migrateOfficialStateRoles)(this);
        }
        catch (error) {
            this.log.warn(`Error while updating official state roles: ${error}`);
        }
        try {
            await (0, ownerData_js_1.migrateStoreOwnerDataOption)(this);
        }
        catch (error) {
            this.log.warn(`Error while checking the option "Store account owner data": ${error}`);
        }
        if (!this.config.TibberAPIToken && !this.config.UseLocalPulseData) {
            this.log.error(`Missing API Token - please check configuration`);
            void this.setState(`info.connection`, false, true);
        }
        if (this.config.UseLocalPulseData) {
            try {
                this.log.info(`Setting up local poll of consumption data for ${this.config.PulseList.length} pulse module(s)`);
                this.config.PulseList.forEach((_pulse, index) => {
                    this.tibberLocal.setupOnePulseLocal(index);
                });
            }
            catch (error) {
                this.log.warn(`Error in setup of local Pulse data poll: ${error}`);
            }
        }
        this.userAgent = (0, projectUtils_js_1.buildUserAgent)(this.version, this.getControllerVersion(), await this.getInstallationId());
        if (this.config.TibberAPIToken) {
            const tibberConfigAPI = {
                active: true,
                apiEndpoint: {
                    apiKey: this.config.TibberAPIToken,
                    queryUrl: this.queryUrl,
                    userAgent: this.userAgent,
                },
            };
            const tibberAPICaller = new tibberAPICaller_js_1.TibberAPICaller(tibberConfigAPI, this);
            try {
                this.homeInfoList = await tibberAPICaller.updateHomesFromAPI();
                if (this.config.HomesList.length > 0) {
                    if (this.homeInfoList.length > 0) {
                        const result = [];
                        for (const home of this.config.HomesList) {
                            const matchingHomeInfo = this.homeInfoList.find(info => info.ID === home.homeID);
                            if (!matchingHomeInfo) {
                                this.log.error(`Configured feed for Home ID: ${home.homeID} not found in current data from Tibber server - delete the configuration line or verify any faults in your Tibber connection`);
                                continue;
                            }
                            if (result.some(info => info.ID === matchingHomeInfo.ID)) {
                                this.log.warn(`Double configuration of Home ID: ${home.homeID} found - please remove obsolete line in config - data of first instance will be used`);
                                continue;
                            }
                            matchingHomeInfo.FeedActive = home.feedActive;
                            matchingHomeInfo.PriceDataPollActive = home.priceDataPollActive;
                            result.push(matchingHomeInfo);
                        }
                        for (const homeInfo of this.homeInfoList) {
                            this.log.debug(`Feed Config for Home: ${homeInfo.NameInApp} (${homeInfo.ID}) - realtime data available: ${homeInfo.RealTime} - feed configured as active: ${homeInfo.FeedActive}`);
                            this.log.debug(`Price Poll Config for Home: ${homeInfo.NameInApp} (${homeInfo.ID}) - poll configured as active: ${homeInfo.PriceDataPollActive}`);
                        }
                    }
                }
                else {
                    this.log.warn(`No configuration of Tibber Pulse feeds found! Please configure to get live data - or configure your home(s) to discard live data`);
                }
            }
            catch (error) {
                this.log.error(tibberAPICaller.generateErrorMessage(error, `pull of homes from Tibber-Server`));
            }
            if (this.config.HomesList?.every(info => !info.feedActive)) {
                if (this.homeInfoList.length > 0) {
                    void this.setState("info.connection", true, true);
                    this.log.debug(`Connection Check: Feed not enabled but received a home list from api - good connection`);
                }
                else {
                    void this.setState("info.connection", false, true);
                    this.log.debug(`Connection Check: Feed not enabled and not got a home list from api - bad connection`);
                }
            }
            if (this.supportsFeature && this.supportsFeature("PLUGINS")) {
                const sentryInstance = this.getPluginInstance("sentry");
                const pulseLocal = this.config.UseLocalPulseData ? 1 : 0;
                this.delObject("info.LastSentryLogDay");
                const last = await this.getStateAsync("info.LastSentryLogMonth");
                const lastMonth = Number(last?.val) || 0;
                const today = new Date();
                const currentMonth = today.getMonth() + 1;
                const isNewMonth = currentMonth !== lastMonth;
                if (isNewMonth) {
                    this.tibberCalculator.updateCalculatorUsageStats();
                    if (sentryInstance) {
                        const Sentry = sentryInstance.getSentryObject();
                        Sentry &&
                            Sentry.withScope((scope) => {
                                scope.setLevel("info");
                                scope.setTag("SentryDay", today.getDate());
                                scope.setTag("HomeIDs", this.homeInfoList.length);
                                scope.setTag("LocalPulse", pulseLocal);
                                scope.setTag("numBestCost", this.tibberCalculator.numBestCost);
                                scope.setTag("numBestCostLTF", this.tibberCalculator.numBestCostLTF);
                                scope.setTag("numBestHoursBlock", this.tibberCalculator.numBestHoursBlock);
                                scope.setTag("numBestHoursBlockLTF", this.tibberCalculator.numBestHoursBlockLTF);
                                scope.setTag("numBestSingleHours", this.tibberCalculator.numBestSingleHours);
                                scope.setTag("numBestSingleHoursLTF", this.tibberCalculator.numBestSingleHoursLTF);
                                scope.setTag("numSmartBatteryBuffer", this.tibberCalculator.numSmartBatteryBuffer);
                                scope.setTag("numBestPercentage", this.tibberCalculator.numBestPercentage);
                                scope.setTag("numBestPercentageLTF", this.tibberCalculator.numBestPercentageLTF);
                                Sentry.captureMessage("Adapter TibberLink started", "info");
                            });
                    }
                    await this.setState("info.LastSentryLogMonth", { val: currentMonth, ack: true });
                }
            }
            if (this.homeInfoList.length === 0) {
                this.log.warn(`Got no homes in your account - possibly by a Tibber server error - adapter restarts in 5 minutes`);
                await this.delay(5 * 60000);
                this.restart();
            }
            if (this.homeInfoList.length > 0) {
                const tibberCalculator = new tibberCalculator_js_1.TibberCalculator(this);
                await tibberCalculator.deleteRemovedChannels(this.homeInfoList.map(home => home.ID));
                if (this.config.UseCalculator) {
                    try {
                        this.log.info(`Setting up calculator states for ${this.config.CalculatorList.length} channels`);
                        for (const [index, channel] of this.config.CalculatorList.entries()) {
                            await tibberCalculator.setupCalculatorStates(channel.chHomeID, index);
                        }
                    }
                    catch (error) {
                        this.log.warn(tibberAPICaller.generateErrorMessage(error, `setup of calculator states`));
                    }
                }
                void tibberCalculator.startCalculatorTasks(false, true);
                void this.jobPricesTodayLOOP(tibberAPICaller).then(ok => ok && this.refreshCalculatorAndCharts(tibberCalculator));
                void this.jobPricesTomorrowLOOP(tibberAPICaller).then(ok => ok && this.refreshCalculatorAndCharts(tibberCalculator));
                void this.runStatistics(tibberAPICaller, "all");
                void this.tibberCharts.generateFlexChartJSONAllHomes(this.homeInfoList);
                const jobCurrentPrice = cron_1.CronJob.from({
                    cronTime: "4 */15 * * * *",
                    onTick: async () => {
                        await tibberAPICaller.updateCurrentPriceAllHomes(this.homeInfoList);
                        await tibberCalculator.startCalculatorTasks();
                        void this.tibberCharts.generateFlexChartJSONAllHomes(this.homeInfoList);
                        await this.delay(this.getRandomDelay(2, 4));
                        const statisticsScope = (0, projectUtils_js_1.statisticsScopeDue)(new Date(), this.statisticsRunKeys);
                        if (statisticsScope) {
                            void this.runStatistics(tibberAPICaller, statisticsScope);
                        }
                        void this.maybeScheduleAfternoonPricesTomorrowRetry(tibberAPICaller);
                    },
                    start: true,
                    runOnInit: false,
                });
                if (jobCurrentPrice) {
                    this.cronList.push(jobCurrentPrice);
                }
                const jobPricesToday = cron_1.CronJob.from({
                    cronTime: "20 56 23 * * *",
                    onTick: async () => {
                        let okPrice = false;
                        let attempt = 0;
                        do {
                            attempt++;
                            await this.delay(this.getRandomDelay(4, 6));
                            await tibberAPICaller.updatePricesTomorrowAllHomes(this.homeInfoList, tibber_api_1.PriceResolution.QUARTER_HOURLY);
                            okPrice = await tibberAPICaller.updatePricesTodayAllHomes(this.homeInfoList, tibber_api_1.PriceResolution.QUARTER_HOURLY);
                            this.log.debug(`Cron job PricesToday - attempt ${attempt}, okPrice: ${okPrice}`);
                        } while (!okPrice && attempt < 15);
                        void tibberCalculator.startCalculatorTasks();
                        void this.tibberCharts.generateFlexChartJSONAllHomes(this.homeInfoList);
                    },
                    start: true,
                    runOnInit: false,
                });
                if (jobPricesToday) {
                    this.cronList.push(jobPricesToday);
                }
                const jobPricesTomorrow = cron_1.CronJob.from({
                    cronTime: "0 1 13 * * *",
                    onTick: async () => {
                        this.pricesTomorrowCronRunning = true;
                        try {
                            let okPrice = false;
                            let attempt = 0;
                            do {
                                attempt++;
                                await this.delay((0, projectUtils_js_1.pricesTomorrowAttemptDelayMs)(attempt));
                                okPrice = await tibberAPICaller.updatePricesTomorrowAllHomes(this.homeInfoList, tibber_api_1.PriceResolution.QUARTER_HOURLY);
                                this.log.debug(`Cron job PricesTomorrow - attempt ${attempt}, okPrice: ${okPrice}`);
                            } while (!okPrice && attempt < 8);
                        }
                        finally {
                            this.pricesTomorrowCronRunning = false;
                        }
                        void tibberCalculator.startCalculatorTasks();
                        void this.tibberCharts.generateFlexChartJSONAllHomes(this.homeInfoList);
                    },
                    start: true,
                    runOnInit: false,
                });
                if (jobPricesTomorrow) {
                    this.cronList.push(jobPricesTomorrow);
                }
                const jobDailyPriceRollover = cron_1.CronJob.from({
                    cronTime: "01 0 0 * * *",
                    onTick: async () => {
                        await tibberAPICaller.dailyPriceRolloverAllHomes(this.homeInfoList);
                        this.log.debug(`Cron job DailyPriceRollover done`);
                    },
                    start: true,
                    runOnInit: false,
                });
                if (jobDailyPriceRollover) {
                    this.cronList.push(jobDailyPriceRollover);
                }
                if (this.config.PriceHistoryActive) {
                    void tibberAPICaller.updatePriceHistoryAllHomes(this.homeInfoList);
                    const jobPriceHistory = cron_1.CronJob.from({
                        cronTime: "30 5 0 * * *",
                        onTick: async () => {
                            await this.delay(this.getRandomDelay(4, 6));
                            const okHistory = await tibberAPICaller.updatePriceHistoryAllHomes(this.homeInfoList);
                            this.log.debug(`Cron job PriceHistory done, okHistory: ${okHistory}`);
                        },
                        start: true,
                        runOnInit: false,
                    });
                    if (jobPriceHistory) {
                        this.cronList.push(jobPriceHistory);
                    }
                }
                if (this.homeInfoList.some(info => info.FeedActive)) {
                    const tibberFeedConfigs = Array.from({ length: this.homeInfoList.length }, () => {
                        return {
                            active: true,
                            apiEndpoint: {
                                apiKey: this.config.TibberAPIToken,
                                queryUrl: this.queryUrl,
                                userAgent: this.userAgent,
                            },
                            timestamp: true,
                        };
                    });
                    if (!this.homeInfoList.some(homeInfo => homeInfo.ID == `None available - restart adapter after entering token`)) {
                        await this.delObjectAsync(`Homes.None available - restart adapter after entering token`, { recursive: true });
                    }
                    this.homeInfoList.forEach((homeInfo, index) => {
                        if (!homeInfo.ID || !homeInfo.RealTime) {
                            this.log.warn(`skipping feed of live data - no Pulse configured for this home ${homeInfo.ID} according to Tibber server`);
                            return;
                        }
                        this.log.debug(`Trying to establish feed of live data for home: ${homeInfo.ID}`);
                        try {
                            tibberFeedConfigs[index].homeId = homeInfo.ID;
                            tibberFeedConfigs[index].power = true;
                            tibberFeedConfigs[index].powerProduction = true;
                            if (this.config.FeedConfigLastMeterConsumption) {
                                tibberFeedConfigs[index].lastMeterConsumption = true;
                            }
                            if (this.config.FeedConfigAccumulatedConsumption) {
                                tibberFeedConfigs[index].accumulatedConsumption = true;
                            }
                            if (this.config.FeedConfigAccumulatedProduction) {
                                tibberFeedConfigs[index].accumulatedProduction = true;
                            }
                            if (this.config.FeedConfigAccumulatedConsumptionLastHour) {
                                tibberFeedConfigs[index].accumulatedConsumptionLastHour = true;
                            }
                            if (this.config.FeedConfigAccumulatedProductionLastHour) {
                                tibberFeedConfigs[index].accumulatedProductionLastHour = true;
                            }
                            if (this.config.FeedConfigAccumulatedCost) {
                                tibberFeedConfigs[index].accumulatedCost = true;
                            }
                            if (this.config.FeedConfigAccumulatedReward) {
                                tibberFeedConfigs[index].accumulatedReward = true;
                            }
                            if (this.config.FeedConfigCurrency) {
                                tibberFeedConfigs[index].currency = true;
                            }
                            if (this.config.FeedConfigMinPower) {
                                tibberFeedConfigs[index].minPower = true;
                            }
                            if (this.config.FeedConfigAveragePower) {
                                tibberFeedConfigs[index].averagePower = true;
                            }
                            if (this.config.FeedConfigMaxPower) {
                                tibberFeedConfigs[index].maxPower = true;
                            }
                            if (this.config.FeedConfigMinPowerProduction) {
                                tibberFeedConfigs[index].minPowerProduction = true;
                            }
                            if (this.config.FeedConfigMaxPowerProduction) {
                                tibberFeedConfigs[index].maxPowerProduction = true;
                            }
                            if (this.config.FeedConfigLastMeterProduction) {
                                tibberFeedConfigs[index].lastMeterProduction = true;
                            }
                            if (this.config.FeedConfigPowerFactor) {
                                tibberFeedConfigs[index].powerFactor = true;
                            }
                            if (this.config.FeedConfigPowerReactive) {
                                tibberFeedConfigs[index].powerReactive = true;
                            }
                            if (this.config.FeedConfigPowerProductionReactive) {
                                tibberFeedConfigs[index].powerProductionReactive = true;
                            }
                            if (this.config.FeedConfigVoltagePhase1) {
                                tibberFeedConfigs[index].voltagePhase1 = true;
                            }
                            if (this.config.FeedConfigVoltagePhase2) {
                                tibberFeedConfigs[index].voltagePhase2 = true;
                            }
                            if (this.config.FeedConfigVoltagePhase3) {
                                tibberFeedConfigs[index].voltagePhase3 = true;
                            }
                            if (this.config.FeedConfigCurrentL1) {
                                tibberFeedConfigs[index].currentL1 = true;
                            }
                            if (this.config.FeedConfigCurrentL2) {
                                tibberFeedConfigs[index].currentL2 = true;
                            }
                            if (this.config.FeedConfigCurrentL3) {
                                tibberFeedConfigs[index].currentL3 = true;
                            }
                            if (this.config.FeedConfigSignalStrength) {
                                tibberFeedConfigs[index].signalStrength = true;
                            }
                            const tibberPulse = new tibberPulse_js_1.TibberPulse(tibberFeedConfigs[index], this, connected => this.updateFeedConnection(index, connected));
                            this.feedConnections.set(index, false);
                            this.tibberPulseInstances.push(tibberPulse);
                            void tibberPulse.connectPulseStream();
                        }
                        catch (error) {
                            this.log.warn(error.message);
                        }
                    });
                }
            }
        }
        if (this.config.TibberClientId && this.config.TibberClientSecret) {
            this.tibberDataAPI.setUserAgent(this.userAgent);
            const initialized = await this.tibberDataAPI.initialize();
            if (initialized) {
                void this.tibberDataAPI.updateVehicleData();
                const intervalMinutes = Math.max(1, this.config.TibberDataApiInterval || 5);
                const jobVehicleData = cron_1.CronJob.from({
                    cronTime: `0 */${intervalMinutes} * * * *`,
                    onTick: async () => {
                        await this.tibberDataAPI.updateVehicleData();
                    },
                    start: true,
                    runOnInit: false,
                });
                if (jobVehicleData) {
                    this.cronList.push(jobVehicleData);
                }
                this.log.info(`Tibber Data API: vehicle polling started every ${intervalMinutes} minute(s)`);
            }
        }
    }
    async getInstallationId() {
        try {
            const uuidObj = await this.getForeignObjectAsync("system.meta.uuid");
            const uuid = uuidObj?.native?.uuid;
            return (0, projectUtils_js_1.hashInstallationId)(typeof uuid === "string" ? uuid : undefined);
        }
        catch {
            return undefined;
        }
    }
    getControllerVersion() {
        try {
            const pkg = JSON.parse((0, node_fs_1.readFileSync)((0, node_path_1.join)(utils.controllerDir, "package.json"), "utf8"));
            return typeof pkg.version === "string" ? pkg.version : undefined;
        }
        catch {
            return undefined;
        }
    }
    async jobPricesTodayLOOP(tibberAPICaller) {
        let okPrice = false;
        for (let attempt = 1; attempt <= 10; attempt++) {
            if (attempt > 1) {
                await this.delay(this.getRandomDelay(4, 6));
            }
            okPrice = await tibberAPICaller.updatePricesTodayAllHomes(this.homeInfoList, tibber_api_1.PriceResolution.QUARTER_HOURLY, true);
            this.log.debug(`Loop job PricesToday - attempt ${attempt}, okPrice: ${okPrice}`);
            if (okPrice) {
                break;
            }
        }
        if (okPrice) {
            await tibberAPICaller.updateCurrentPriceAllHomes(this.homeInfoList);
        }
        return okPrice;
    }
    async jobPricesTomorrowLOOP(tibberAPICaller) {
        const maxAttempts = (0, projectUtils_js_1.pricesTomorrowExpected)() ? 8 : 1;
        let okPrice = false;
        for (let attempt = 1; attempt <= maxAttempts; attempt++) {
            if (attempt > 1) {
                await this.delay(this.getRandomDelay(4, 6));
            }
            okPrice = await tibberAPICaller.updatePricesTomorrowAllHomes(this.homeInfoList, tibber_api_1.PriceResolution.QUARTER_HOURLY, true);
            this.log.debug(`Loop job PricesTomorrow - attempt ${attempt}/${maxAttempts}, okPrice: ${okPrice}`);
            if (okPrice) {
                break;
            }
        }
        return okPrice;
    }
    async runStatistics(tibberAPICaller, scope) {
        if (this.statisticsRunning) {
            this.log.debug(`Statistics run (${scope}) skipped - previous run still active`);
            return;
        }
        this.statisticsRunning = true;
        try {
            const keys = (0, projectUtils_js_1.statisticsKeys)();
            const okConsumption = await tibberAPICaller.updateConsumptionAllHomes(scope);
            const okProduction = await tibberAPICaller.updateProductionAllHomes(scope);
            if (okConsumption && okProduction) {
                if (scope !== "long") {
                    this.statisticsRunKeys.hourKey = keys.hourKey;
                }
                if (scope !== "short") {
                    this.statisticsRunKeys.dayKey = keys.dayKey;
                }
            }
        }
        catch (error) {
            this.log.warn(`Statistics run (${scope}) failed: ${error.message}`);
        }
        finally {
            this.statisticsRunning = false;
        }
    }
    refreshCalculatorAndCharts(tibberCalculator) {
        void tibberCalculator.startCalculatorTasks();
        void this.tibberCharts.generateFlexChartJSONAllHomes(this.homeInfoList);
    }
    async maybeScheduleAfternoonPricesTomorrowRetry(tibberAPICaller) {
        if (!(0, projectUtils_js_1.isAfternoonPricesTomorrowRetryWindow)()) {
            return;
        }
        if (this.afternoonPricesTomorrowTimer !== undefined) {
            return;
        }
        if (this.pricesTomorrowCronRunning) {
            return;
        }
        if (!(await this.anyHomeNeedsPricesTomorrowFetch())) {
            return;
        }
        const delayMs = this.getRandomDelay(2, 12);
        this.log.debug(`Afternoon PricesTomorrow retry scheduled in ~${Math.round(delayMs / 60000)} min (${delayMs} ms)`);
        this.afternoonPricesTomorrowTimer = this.setTimeout(() => {
            this.afternoonPricesTomorrowTimer = undefined;
            void (async () => {
                try {
                    const okPrice = await tibberAPICaller.updatePricesTomorrowAllHomes(this.homeInfoList, tibber_api_1.PriceResolution.QUARTER_HOURLY);
                    this.log.debug(`Afternoon PricesTomorrow retry done, okPrice: ${okPrice}`);
                    if (okPrice) {
                        void this.tibberCalculator.startCalculatorTasks();
                        void this.tibberCharts.generateFlexChartJSONAllHomes(this.homeInfoList);
                    }
                }
                catch (error) {
                    this.log.warn(`Afternoon PricesTomorrow retry failed: ${error.message}`);
                }
            })();
        }, delayMs);
    }
    async anyHomeNeedsPricesTomorrowFetch() {
        const now = new Date();
        for (const home of this.homeInfoList) {
            if (!home.PriceDataPollActive) {
                continue;
            }
            try {
                const state = await this.getStateAsync(`Homes.${home.ID}.PricesTomorrow.json`);
                if ((0, projectUtils_js_1.pricesTomorrowStateNeedsFetch)(state?.val, now)) {
                    return true;
                }
            }
            catch {
                return true;
            }
        }
        return false;
    }
    getRandomDelay = (minMinutes, maxMinutes) => {
        if (minMinutes >= maxMinutes) {
            throw new Error("minMinutes should be less than maxMinutes");
        }
        const randomMinutes = Math.random() * (maxMinutes - minMinutes) + minMinutes;
        return Math.floor(randomMinutes * 60 * 1000);
    };
    onMessage(obj) {
        if (obj) {
            switch (obj.command) {
                case "HomesForConfig":
                    if (obj.callback) {
                        try {
                            if (this.homeInfoList.length > 0) {
                                this.sendTo(obj.from, obj.command, this.homeInfoList.map(item => ({
                                    label: `${item.NameInApp} (${item.ID})`,
                                    value: item.ID,
                                })), obj.callback);
                            }
                            else {
                                this.log.warn(`No Homes available to config TibberLink`);
                                this.sendTo(obj.from, obj.command, [{ label: "None available", value: "None available" }], obj.callback);
                            }
                        }
                        catch {
                            this.sendTo(obj.from, obj.command, [{ label: "None available", value: "None available" }], obj.callback);
                        }
                    }
                    break;
                case "HomesForCalculator":
                    if (obj.callback) {
                        try {
                            if (this.homeInfoList.length > 0) {
                                this.sendTo(obj.from, obj.command, this.homeInfoList.map(item => ({
                                    label: `${item.NameInApp} (...${item.ID.slice(-8)})`,
                                    value: item.ID,
                                })), obj.callback);
                            }
                            else {
                                this.log.warn(`No Homes available to config TibberLink Calculator`);
                                this.sendTo(obj.from, obj.command, [{ label: "None available", value: "None available" }], obj.callback);
                            }
                        }
                        catch {
                            this.sendTo(obj.from, obj.command, [{ label: "None available", value: "None available" }], obj.callback);
                        }
                    }
                    break;
            }
        }
    }
    updateFeedConnection(index, connected) {
        this.feedConnections.set(index, connected);
        const allConnected = [...this.feedConnections.values()].every(Boolean);
        void this.setState("info.connection", allConnected, true);
    }
    async onUnload(callback) {
        try {
            if (this.afternoonPricesTomorrowTimer !== undefined) {
                this.clearTimeout(this.afternoonPricesTomorrowTimer);
                this.afternoonPricesTomorrowTimer = undefined;
            }
            for (const cronJob of this.cronList) {
                await cronJob.stop();
            }
            if (this.config.UseLocalPulseData) {
                this.tibberLocal.clearIntervals();
            }
            for (const tibberPulse of this.tibberPulseInstances) {
                tibberPulse.closePulseStream();
            }
            this.tibberPulseInstances = [];
            await this.setState("info.connection", false, true);
            callback();
        }
        catch (error) {
            this.log.warn(error.message);
            callback();
        }
    }
    onStateChange(id, state) {
        try {
            if (state) {
                if (!state.ack) {
                    this.log.debug(`state change detected and parsing for id: ${id} - state: ${state.val}`);
                    if (id.includes(`.Calculations.`)) {
                        const statePath = id.split(".");
                        const homeIDToMatch = statePath[3];
                        const calcChannel = parseInt(statePath[5]);
                        const settingType = statePath[6];
                        if (!isNaN(calcChannel) && calcChannel < this.config.CalculatorList.length && settingType !== undefined) {
                            if (this.config.CalculatorList[calcChannel].chHomeID === homeIDToMatch) {
                                switch (settingType) {
                                    case "Active": {
                                        const activeValue = (0, projectUtils_js_1.toBoolean)(state.val);
                                        if (activeValue !== undefined) {
                                            this.config.CalculatorList[calcChannel].chActive = activeValue;
                                            this.log.debug(`calculator settings state in home: ${homeIDToMatch} - channel: ${calcChannel} - changed to Active: ${this.config.CalculatorList[calcChannel].chActive}`);
                                            void this.setState(id, activeValue, true);
                                        }
                                        else {
                                            this.log.warn(`Wrong type for channel: ${calcChannel} - chActive: ${state.val}`);
                                        }
                                        break;
                                    }
                                    case "TriggerPrice":
                                        if (typeof state.val === "number") {
                                            this.config.CalculatorList[calcChannel].chTriggerPrice = state.val;
                                            this.log.debug(`calculator settings state in home: ${homeIDToMatch} - channel: ${calcChannel} - changed to TriggerPrice: ${this.config.CalculatorList[calcChannel].chTriggerPrice}`);
                                            void this.setState(id, state.val, true);
                                        }
                                        else {
                                            this.log.warn(`Wrong type for channel: ${calcChannel} - chTriggerPrice: ${state.val}`);
                                        }
                                        break;
                                    case "AmountHours":
                                        if (typeof state.val === "number") {
                                            const roundedValue = Math.round(state.val * 4) / 4;
                                            this.config.CalculatorList[calcChannel].chAmountHours = roundedValue * 4;
                                            this.log.debug(`calculator settings state in home: ${homeIDToMatch} - channel: ${calcChannel} - changed to AmountHours-15min-blocks: ${this.config.CalculatorList[calcChannel].chAmountHours}`);
                                            void this.setState(id, roundedValue, true);
                                        }
                                        else {
                                            this.log.warn(`Wrong type for channel: ${calcChannel} - chAmountHours: ${state.val}`);
                                        }
                                        break;
                                    case "StartTime":
                                        if (typeof state.val === "string") {
                                            if ((0, projectUtils_js_1.isIso8601WithOffset)(state.val)) {
                                                const dateWithTimeZone = new Date(state.val);
                                                const roundedDate = (0, dateUtils_js_1.floorToNearestMinutes)(dateWithTimeZone, 15);
                                                this.config.CalculatorList[calcChannel].chStartTime = roundedDate;
                                                const formattedStart = (0, dateUtils_js_1.formatIsoWithOffset)(roundedDate);
                                                this.log.debug(`calculator settings state in home: ${homeIDToMatch} - channel: ${calcChannel} - changed to StartTime: ${formattedStart}`);
                                                void this.setState(id, formattedStart, true);
                                            }
                                            else {
                                                this.log.warn(`Invalid ISO-8601 format or missing timezone offset for channel: ${calcChannel} - chStartTime: ${state.val}`);
                                            }
                                        }
                                        else {
                                            this.log.warn(`Wrong type for channel: ${calcChannel} - chStartTime: ${state.val}`);
                                        }
                                        break;
                                    case "StopTime":
                                        if (typeof state.val === "string") {
                                            if ((0, projectUtils_js_1.isIso8601WithOffset)(state.val)) {
                                                const dateWithTimeZone = new Date(state.val);
                                                const roundedDate = (0, dateUtils_js_1.floorToNearestMinutes)(dateWithTimeZone, 15);
                                                this.config.CalculatorList[calcChannel].chStopTime = roundedDate;
                                                const startTime = this.config.CalculatorList[calcChannel].chStartTime;
                                                if (!(0, dateUtils_js_1.isSameDay)(roundedDate, startTime) && !(0, dateUtils_js_1.isSameDay)(roundedDate, (0, dateUtils_js_1.addDays)(startTime, 1))) {
                                                    this.log.warn(`StopTime for channel ${calcChannel} is not the same or next day as StartTime! StartTime: ${startTime.toISOString()}, StopTime: ${roundedDate.toISOString()}`);
                                                    this.log.warn(`Setting StopTime outside the feasible range (same or next day as StartTime) can lead to errors in calculations or unexpected behavior. Please verify your configuration.`);
                                                }
                                                const formattedStop = (0, dateUtils_js_1.formatIsoWithOffset)(roundedDate);
                                                this.log.debug(`calculator settings state in home: ${homeIDToMatch} - channel: ${calcChannel} - changed to StopTime: ${formattedStop}`);
                                                void this.setState(id, formattedStop, true);
                                            }
                                            else {
                                                this.log.warn(`Invalid ISO-8601 format or missing timezone offset for channel: ${calcChannel} - chStopTime: ${state.val}`);
                                            }
                                        }
                                        else {
                                            this.log.warn(`Wrong type for channel: ${calcChannel} - chStopTime: ${state.val}`);
                                        }
                                        break;
                                    case "RepeatDays":
                                        if (typeof state.val === "number") {
                                            this.config.CalculatorList[calcChannel].chRepeatDays = state.val;
                                            this.log.debug(`calculator settings state in home: ${homeIDToMatch} - channel: ${calcChannel} - changed to RepeatDays: ${this.config.CalculatorList[calcChannel].chRepeatDays}`);
                                            void this.setState(id, state.val, true);
                                        }
                                        else {
                                            this.log.warn(`Wrong type for channel: ${calcChannel} - chRepeatDays: ${state.val}`);
                                        }
                                        break;
                                    case "EfficiencyLoss":
                                        if (typeof state.val === "number") {
                                            this.config.CalculatorList[calcChannel].chEfficiencyLoss = state.val;
                                            this.log.debug(`calculator settings state in home: ${homeIDToMatch} - channel: ${calcChannel} - changed to EfficiencyLoss: ${this.config.CalculatorList[calcChannel].chEfficiencyLoss}`);
                                            void this.setState(id, state.val, true);
                                        }
                                        else {
                                            this.log.warn(`Wrong type for channel: ${calcChannel} - chEfficiencyLoss: ${state.val}`);
                                        }
                                        break;
                                    case "Percentage":
                                        if (typeof state.val === "number") {
                                            this.config.CalculatorList[calcChannel].chPercentage = state.val;
                                            this.log.debug(`calculator settings state in home: ${homeIDToMatch} - channel: ${calcChannel} - changed to Percentage: ${this.config.CalculatorList[calcChannel].chPercentage}`);
                                            void this.setState(id, state.val, true);
                                        }
                                        else {
                                            this.log.warn(`Wrong type for channel: ${calcChannel} - chPercentage: ${state.val}`);
                                        }
                                        break;
                                    default:
                                        this.log.debug(`unknown value for setting type: ${settingType}`);
                                }
                                this.tibberCalculator
                                    .startCalculatorTasks(true)
                                    .then(() => this.tibberCharts.generateFlexChartJSONAllHomes(this.homeInfoList))
                                    .catch(error => this.log.error(`unknown error calling tasks after parameter update: ${error}`));
                            }
                            else {
                                this.log.debug(`wrong index values in state ID or missing value for settingType`);
                            }
                        }
                    }
                }
            }
            else {
                this.log.warn(`state ${id} deleted`);
            }
        }
        catch (error) {
            this.log.error(`Unhandled exception processing onstateChange: ${error}`);
        }
    }
}
if (require.main !== module) {
    module.exports = (options) => new Tibberlink(options);
}
else {
    (() => new Tibberlink())();
}
//# sourceMappingURL=main.js.map