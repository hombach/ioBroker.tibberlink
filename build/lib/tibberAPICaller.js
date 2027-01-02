"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.TibberAPICaller = void 0;
exports.isStatsResolutionInScope = isStatsResolutionInScope;
const dateUtils_js_1 = require("./dateUtils.js");
const tibber_api_1 = require("tibber-api");
const ownerData_js_1 = require("./ownerData.js");
const projectUtils_js_1 = require("./projectUtils.js");
const PRICE_SLOTS_REGULAR_DAY = 96;
const PRICE_SLOTS_MAX = 100;
function isStatsResolutionInScope(type, scope) {
    if (scope === "all") {
        return true;
    }
    const isShort = type === tibber_api_1.EnergyResolution.HOURLY || type === tibber_api_1.EnergyResolution.DAILY;
    return scope === "short" ? isShort : !isShort;
}
class TibberAPICaller extends projectUtils_js_1.ProjectUtils {
    tibberConfig;
    tibberQuery;
    constructor(tibberConfig, adapter) {
        super(adapter);
        this.tibberConfig = tibberConfig;
        this.tibberQuery = new tibber_api_1.TibberQuery(this.tibberConfig, 60000);
    }
    async updateHomesFromAPI() {
        try {
            const Homes = await this.tibberQuery.getHomes();
            if ((0, projectUtils_js_1.isDebugLogEnabled)(this.adapter.log)) {
                this.adapter.log.debug(`[tibberAPICaller]: Got ${Homes.length} home(s) from tibber api: ${JSON.stringify(Homes.map(home => ({ id: home.id, appNickname: home.appNickname, features: home.features })))}`);
            }
            const homeInfoList = [];
            for (const currentHome of Homes) {
                if (!currentHome.id) {
                    continue;
                }
                homeInfoList.push({
                    ID: currentHome.id,
                    NameInApp: currentHome.appNickname ?? `not set`,
                    RealTime: currentHome.features?.realTimeConsumptionEnabled ?? false,
                    FeedActive: false,
                    PriceDataPollActive: true,
                });
                this.tibberConfig.homeId = currentHome.id;
                const basePath = `Homes.${currentHome.id}`;
                void this.checkAndSetValue(`${basePath}.General.Id`, currentHome.id, "ID of your home");
                void this.checkAndSetValue(`${basePath}.General.Timezone`, currentHome.timeZone ?? `not set`, "The time zone the home resides in");
                void this.checkAndSetValue(`${basePath}.General.NameInApp`, currentHome.appNickname ?? `not set`, "The nickname given to the home");
                void this.checkAndSetValue(`${basePath}.General.AvatarInApp`, currentHome.appAvatar ?? `not set`, "The chosen app avatar for the home");
                void this.checkAndSetValue(`${basePath}.General.Type`, currentHome.type ?? `not set`, "The type of home.");
                void this.checkAndSetValue(`${basePath}.General.PrimaryHeatingSource`, currentHome.primaryHeatingSource ?? `not set`, `The primary form of heating in the home`);
                void this.checkAndSetValueNumber(`${basePath}.General.Size`, currentHome.size ?? 0, "The size of the home in square meters");
                void this.checkAndSetValueNumber(`${basePath}.General.NumberOfResidents`, currentHome.numberOfResidents ?? 0, `The number of people living in the home`);
                void this.checkAndSetValueNumber(`${basePath}.General.MainFuseSize`, currentHome.mainFuseSize ?? 0, "The main fuse size");
                void this.checkAndSetValueBoolean(`${basePath}.General.HasVentilationSystem`, currentHome.hasVentilationSystem ?? false, `Whether the home has a ventilation system`);
                if (currentHome.address) {
                    this.fetchAddress(currentHome.id, "Address", currentHome.address);
                }
                if (currentHome.owner && (0, ownerData_js_1.isStoreOwnerDataEnabled)(this.adapter.config)) {
                    this.fetchLegalEntity(currentHome.id, "Owner", currentHome.owner);
                }
                void this.checkAndSetValueBoolean(`${basePath}.Features.RealTimeConsumptionEnabled`, currentHome.features?.realTimeConsumptionEnabled ?? false, `Whether Tibber server will send consumption data by API`);
            }
            return homeInfoList;
        }
        catch (error) {
            this.adapter.log.error(this.generateErrorMessage(error, `fetching homes from Tibber API`));
            return [];
        }
    }
    async updateCurrentPriceAllHomes(homeInfoList) {
        let okprice = true;
        for (const curHomeInfo of homeInfoList) {
            if (!curHomeInfo.PriceDataPollActive) {
                continue;
            }
            if (!(await this.updateCurrentPrice(curHomeInfo.ID))) {
                okprice = false;
            }
        }
        return okprice;
    }
    async updateCurrentPrice(homeId) {
        if (!homeId) {
            return false;
        }
        try {
            const now = new Date();
            const pricesStr = await this.getStateValue(`Homes.${homeId}.PricesToday.json`);
            if (!pricesStr) {
                this.adapter.log.debug(`[tibberAPICaller]: No PricesToday data found for home ${homeId}`);
                return false;
            }
            const pricesToday = JSON.parse(pricesStr);
            if (!Array.isArray(pricesToday) || pricesToday.length === 0) {
                this.adapter.log.debug(`[tibberAPICaller]: PricesToday array empty for home ${homeId}`);
                return false;
            }
            const currentPrice = pricesToday.find(p => {
                const start = new Date(p.startsAt ?? ``);
                const end = (0, dateUtils_js_1.addMinutes)(start, 15);
                return now >= start && now < end;
            });
            if (!currentPrice) {
                this.adapter.log.warn(`[tibberAPICaller]: No matching price found for current time in home ${homeId}`);
                return false;
            }
            await this.fetchPrice(homeId, "CurrentPrice", currentPrice);
            await this.fetchPriceRemainingAverage(homeId, "PricesToday.averageRemaining", pricesToday);
            if ((0, projectUtils_js_1.isDebugLogEnabled)(this.adapter.log)) {
                this.adapter.log.debug(`[tibberAPICaller]: Updated current price and remaining average for home ${homeId} from PricesToday: ${JSON.stringify(currentPrice)}`);
            }
            return true;
        }
        catch (error) {
            const msg = this.generateErrorMessage(error, `update of current price from PricesToday`);
            this.adapter.log.error(msg);
            return false;
        }
    }
    async dailyPriceRolloverAllHomes(homeInfoList) {
        for (const curHomeInfo of homeInfoList) {
            if (!curHomeInfo.PriceDataPollActive) {
                continue;
            }
            await this.dailyPriceRollover(curHomeInfo.ID);
        }
    }
    async dailyPriceRollover(homeId) {
        try {
            let currentPricesToday = [];
            let currentPricesTomorrow = [];
            try {
                currentPricesToday = JSON.parse((await this.getStateValue(`Homes.${homeId}.PricesToday.json`)) || "[]");
                currentPricesTomorrow = JSON.parse((await this.getStateValue(`Homes.${homeId}.PricesTomorrow.json`)) || "[]");
            }
            catch {
                currentPricesToday = [];
                currentPricesTomorrow = [];
            }
            this.adapter.log.info(`Performing daily price rollover for home ${homeId}`);
            await this.checkAndSetValue(`Homes.${homeId}.PricesYesterday.json`, JSON.stringify(currentPricesToday), `The prices yesterday as json`, `json`);
            const newPricesToday = currentPricesTomorrow.length > 0 ? currentPricesTomorrow : [];
            await this.checkAndSetValue(`Homes.${homeId}.PricesToday.json`, JSON.stringify(newPricesToday), `The prices today as json`, `json`);
            await this.checkAndSetValue(`Homes.${homeId}.PricesTomorrow.json`, JSON.stringify([]), `The prices tomorrow as json`, `json`);
            if (Array.isArray(currentPricesToday) && currentPricesToday.length > 0) {
                await this.checkAndSetValue(`Homes.${homeId}.PricesYesterday.jsonBYpriceASC`, JSON.stringify([...currentPricesToday].sort((a, b) => (a.total ?? 0) - (b.total ?? 0))), `prices yesterday sorted by cost ascending as json`, `json`);
                this.fetchPriceAverage(homeId, `PricesYesterday.average`, currentPricesToday);
                this.fetchPriceMaximum(homeId, `PricesYesterday.maximum`, currentPricesToday);
                this.fetchPriceMinimum(homeId, `PricesYesterday.minimum`, currentPricesToday);
            }
            if (Array.isArray(newPricesToday) && newPricesToday.length > 0) {
                await this.checkAndSetValue(`Homes.${homeId}.PricesToday.jsonBYpriceASC`, JSON.stringify([...newPricesToday].sort((a, b) => (a.total ?? 0) - (b.total ?? 0))), `prices today sorted by cost ascending as json`, `json`);
                this.fetchPriceAverage(homeId, `PricesToday.average`, newPricesToday);
                await this.fetchPriceRemainingAverage(homeId, `PricesToday.averageRemaining`, newPricesToday);
                this.fetchPriceMaximum(homeId, `PricesToday.maximum`, newPricesToday);
                this.fetchPriceMinimum(homeId, `PricesToday.minimum`, newPricesToday);
                for (let i = 0; i < newPricesToday.length; i++) {
                    await this.fetchPrice(homeId, `PricesToday.${i}`, newPricesToday[i]);
                }
                await this.deleteSurplusPriceStates(homeId, `PricesToday`, newPricesToday.length);
            }
            this.adapter.log.debug(`[tibberAPICaller]: Emptying prices tomorrow and average cause existing ones are obsolete after rollover`);
            await this.emptyingPriceSlots(homeId, `PricesTomorrow`);
            this.emptyingPriceAverage(homeId, `PricesTomorrow.average`);
            this.emptyingPriceMaximum(homeId, `PricesTomorrow.maximum`);
            this.emptyingPriceMinimum(homeId, `PricesTomorrow.minimum`);
            await this.checkAndSetValue(`Homes.${homeId}.PricesTomorrow.jsonBYpriceASC`, JSON.stringify([]), `prices tomorrow sorted by cost ascending as json`, `json`);
            this.adapter.log.debug(`[tibberAPICaller]: daily price rollover completed for home ${homeId}`);
        }
        catch (error) {
            this.adapter.log.error(this.generateErrorMessage(error, `[tibberAPICaller]: daily price rollover for home ${homeId}`));
        }
    }
    async updatePricesTodayAllHomes(homeInfoList, resolution, forceUpdate = false) {
        let okprice = true;
        for (const curHomeInfo of homeInfoList) {
            if (!curHomeInfo.PriceDataPollActive) {
                continue;
            }
            if (!(await this.updatePricesToday(curHomeInfo.ID, resolution, forceUpdate))) {
                okprice = false;
            }
            else {
                const now = new Date();
                void this.checkAndSetValue(`Homes.${curHomeInfo.ID}.PricesToday.lastUpdate`, now.toISOString(), `last update of prices today`, `date`);
            }
        }
        return okprice;
    }
    async updatePricesToday(homeId, resolution, forceUpdate = false) {
        try {
            let exDate = null;
            let exPricesToday = [];
            if (!forceUpdate) {
                exPricesToday = JSON.parse(await this.getStateValue(`Homes.${homeId}.PricesToday.json`));
            }
            if (Array.isArray(exPricesToday) && exPricesToday[2]?.startsAt) {
                exDate = new Date(exPricesToday[2].startsAt);
            }
            const today = new Date();
            today.setHours(0, 0, 0, 0);
            if (!exDate || exDate < today || forceUpdate || !Array.isArray(exPricesToday) || exPricesToday.length === 0) {
                const pricesToday = await this.tibberQuery.getTodaysEnergyPrices(homeId, resolution);
                if (!(Array.isArray(pricesToday) && pricesToday.length > 0 && pricesToday[2]?.total)) {
                    throw new Error(`[tibberAPICaller]: Got invalid data structure from Tibber [you might not have a valid (or fully confirmed) contract]`);
                }
                if ((0, projectUtils_js_1.isDebugLogEnabled)(this.adapter.log)) {
                    this.adapter.log.debug(`[tibberAPICaller]: Got prices today from tibber api: ${JSON.stringify(pricesToday)} Force: ${forceUpdate}`);
                }
                void this.checkAndSetValue(`Homes.${homeId}.PricesToday.json`, JSON.stringify(pricesToday), `The prices today as json`, `json`);
                this.fetchPriceAverage(homeId, `PricesToday.average`, pricesToday);
                await this.fetchPriceRemainingAverage(homeId, `PricesToday.averageRemaining`, pricesToday);
                this.fetchPriceMaximum(homeId, `PricesToday.maximum`, pricesToday);
                this.fetchPriceMinimum(homeId, `PricesToday.minimum`, pricesToday);
                for (let i = 0; i < pricesToday.length; i++) {
                    await this.fetchPrice(homeId, `PricesToday.${i}`, pricesToday[i]);
                }
                await this.deleteSurplusPriceStates(homeId, `PricesToday`, pricesToday.length);
                void this.checkAndSetValue(`Homes.${homeId}.PricesToday.jsonBYpriceASC`, JSON.stringify([...pricesToday].sort((a, b) => (a.total ?? 0) - (b.total ?? 0))), `prices sorted by cost ascending as json`, `json`);
                if (pricesToday[2]?.startsAt) {
                    const newDate = new Date(pricesToday[2].startsAt);
                    if (newDate >= today) {
                        return true;
                    }
                }
                return false;
            }
            this.adapter.log.debug(`[tibberAPICaller]: Existing date of price info is already the today date, polling of prices today from Tibber skipped`);
            return true;
        }
        catch (error) {
            if (forceUpdate) {
                this.adapter.log.error(this.generateErrorMessage(error, `force pull of prices today`));
            }
            else {
                this.adapter.log.warn(this.generateErrorMessage(error, `pull of prices today`));
            }
            return false;
        }
    }
    async updatePricesTomorrowAllHomes(homeInfoList, resolution, forceUpdate = false) {
        let okprice = true;
        for (const curHomeInfo of homeInfoList) {
            if (!curHomeInfo.PriceDataPollActive) {
                continue;
            }
            if (!(await this.updatePricesTomorrow(curHomeInfo.ID, resolution, forceUpdate))) {
                okprice = false;
            }
            else {
                const now = new Date();
                void this.checkAndSetValue(`Homes.${curHomeInfo.ID}.PricesTomorrow.lastUpdate`, now.toISOString(), `last update of prices tomorrow`, `date`);
            }
        }
        return okprice;
    }
    async updatePricesTomorrow(homeId, resolution, forceUpdate = false) {
        try {
            let exDate = null;
            let exPricesTomorrow = [];
            if (!forceUpdate) {
                exPricesTomorrow = JSON.parse(await this.getStateValue(`Homes.${homeId}.PricesTomorrow.json`));
            }
            if (Array.isArray(exPricesTomorrow) && exPricesTomorrow[2]?.startsAt) {
                exDate = new Date(exPricesTomorrow[2].startsAt);
            }
            const morgen = new Date();
            morgen.setDate(morgen.getDate() + 1);
            morgen.setHours(0, 0, 0, 0);
            if (!exDate || exDate < morgen || forceUpdate) {
                const pricesTomorrow = await this.tibberQuery.getTomorrowsEnergyPrices(homeId, resolution);
                if ((0, projectUtils_js_1.isDebugLogEnabled)(this.adapter.log)) {
                    this.adapter.log.debug(`[tibberAPICaller]: Got prices tomorrow from tibber api: ${JSON.stringify(pricesTomorrow)} Force: ${forceUpdate}`);
                }
                if (pricesTomorrow.length === 0 && !forceUpdate && Array.isArray(exPricesTomorrow) && exPricesTomorrow.length === 0) {
                    this.adapter.log.debug(`[tibberAPICaller]: Prices tomorrow still not available, states are already empty`);
                    return false;
                }
                void this.checkAndSetValue(`Homes.${homeId}.PricesTomorrow.json`, JSON.stringify(pricesTomorrow), `The prices tomorrow as json`, `json`);
                if (pricesTomorrow.length === 0) {
                    this.adapter.log.debug(`[tibberAPICaller]: Emptying prices tomorrow and average cause existing ones are obsolete...`);
                    await this.emptyingPriceSlots(homeId, `PricesTomorrow`);
                    this.emptyingPriceAverage(homeId, `PricesTomorrow.average`);
                    this.emptyingPriceMaximum(homeId, `PricesTomorrow.maximum`);
                    this.emptyingPriceMinimum(homeId, `PricesTomorrow.minimum`);
                    void this.checkAndSetValue(`Homes.${homeId}.PricesTomorrow.jsonBYpriceASC`, JSON.stringify(pricesTomorrow), `prices tomorrow sorted by cost ascending as json`, `json`);
                    return false;
                }
                else if (Array.isArray(pricesTomorrow)) {
                    for (let i = 0; i < pricesTomorrow.length; i++) {
                        const price = pricesTomorrow[i];
                        await this.fetchPrice(homeId, `PricesTomorrow.${i}`, price);
                    }
                    await this.deleteSurplusPriceStates(homeId, `PricesTomorrow`, pricesTomorrow.length);
                    this.fetchPriceAverage(homeId, `PricesTomorrow.average`, pricesTomorrow);
                    this.fetchPriceMaximum(homeId, `PricesTomorrow.maximum`, pricesTomorrow);
                    this.fetchPriceMinimum(homeId, `PricesTomorrow.minimum`, pricesTomorrow);
                    void this.checkAndSetValue(`Homes.${homeId}.PricesTomorrow.jsonBYpriceASC`, JSON.stringify([...pricesTomorrow].sort((a, b) => (a.total ?? 0) - (b.total ?? 0))), `prices sorted by cost ascending as json`, `json`);
                    exDate = new Date(pricesTomorrow[2].startsAt ?? ``);
                    if (exDate && exDate >= morgen) {
                        return true;
                    }
                    return false;
                }
            }
            else if (exDate && exDate >= morgen) {
                this.adapter.log.debug(`[tibberAPICaller]: Existing date of price info is already the tomorrow date, polling of prices tomorrow from Tibber skipped`);
                return true;
            }
            return false;
        }
        catch (error) {
            if (forceUpdate) {
                this.adapter.log.error(this.generateErrorMessage(error, `[tibberAPICaller]: force pull of prices tomorrow`));
            }
            else {
                this.adapter.log.warn(this.generateErrorMessage(error, `[tibberAPICaller]: pull of prices tomorrow`));
            }
            return false;
        }
    }
    async updateConsumptionAllHomes(scope = "all") {
        try {
            for (const home of this.adapter.config.HomesList) {
                if (!home.statsActive || !home.homeID) {
                    continue;
                }
                const homeID = home.homeID;
                const resolutions = [
                    {
                        type: tibber_api_1.EnergyResolution.HOURLY,
                        state: `jsonHourly`,
                        numCons: home.numberConsHourly,
                        description: `hour`,
                    },
                    {
                        type: tibber_api_1.EnergyResolution.DAILY,
                        state: `jsonDaily`,
                        numCons: home.numberConsDaily,
                        description: `day`,
                    },
                    {
                        type: tibber_api_1.EnergyResolution.WEEKLY,
                        state: `jsonWeekly`,
                        numCons: home.numberConsWeekly,
                        description: `week`,
                    },
                    {
                        type: tibber_api_1.EnergyResolution.MONTHLY,
                        state: `jsonMonthly`,
                        numCons: home.numberConsMonthly,
                        description: `month`,
                    },
                    {
                        type: tibber_api_1.EnergyResolution.ANNUAL,
                        state: `jsonAnnual`,
                        numCons: home.numberConsAnnual,
                        description: `year`,
                    },
                ];
                for (const { type, state, numCons, description } of resolutions) {
                    if (!isStatsResolutionInScope(type, scope)) {
                        continue;
                    }
                    if (numCons && numCons > 0) {
                        const consumption = this.fixConsumptionEndDates(await this.tibberQuery.getConsumption(type, numCons, homeID), type);
                        void this.checkAndSetValue(`Homes.${homeID}.Consumption.${state}`, JSON.stringify(consumption), `Historical consumption last ${description}s as json)`, `json`);
                        if (description == `day`) {
                            const currentMonthConsumption = this.getCurrentMonthConsumption(consumption);
                            await this.checkAndSetValueNumber(`Homes.${homeID}.Consumption.currentMonthConsumption`, currentMonthConsumption ?? 0, `Total consumption for the current month`, `kWh`, `value.energy.consumed`);
                        }
                    }
                    else {
                        void this.checkAndSetValue(`Homes.${homeID}.Consumption.${state}`, `[]`);
                    }
                }
                this.adapter.log.debug(`[tibberAPICaller]: Got consumption data (${scope}) from Tibber Server for home: ${homeID}`);
            }
            return true;
        }
        catch (error) {
            this.adapter.log.error(this.generateErrorMessage(error, `[tibberAPICaller]: pull of consumption data`));
            return false;
        }
    }
    async updatePriceHistoryAllHomes(homeInfoList) {
        if (!this.adapter.config.PriceHistoryActive) {
            return true;
        }
        const days = TibberAPICaller.getPriceHistoryDays(this.adapter.config.PriceHistoryDays);
        let okprice = true;
        for (const curHomeInfo of homeInfoList) {
            if (!curHomeInfo.PriceDataPollActive) {
                continue;
            }
            if (!(await this.updatePriceHistory(curHomeInfo.ID, days))) {
                okprice = false;
            }
        }
        return okprice;
    }
    static getPriceHistoryDays(configured) {
        const days = Math.floor(Number(configured));
        if (!Number.isFinite(days) || days < 1) {
            return 7;
        }
        return Math.min(days, 31);
    }
    async updatePriceHistory(homeId, days) {
        if (!homeId) {
            return false;
        }
        try {
            const startOfToday = new Date();
            startOfToday.setHours(0, 0, 0, 0);
            const range = await this.tibberQuery.getEnergyPriceRange(homeId, tibber_api_1.PriceRangeResolution.HOURLY, { last: days * 24, before: startOfToday });
            const prices = Array.isArray(range?.nodes) ? range.nodes.filter(p => typeof p?.total === "number") : [];
            if (prices.length === 0) {
                throw new Error(`[tibberAPICaller]: Got no price history from Tibber [you might not have a valid (or fully confirmed) contract]`);
            }
            this.adapter.log.debug(`[tibberAPICaller]: Got ${prices.length} hourly history prices for home ${homeId} (requested ${days} days)`);
            const basePath = `Homes.${homeId}.PricesHistory`;
            await this.checkAndSetValue(`${basePath}.json`, JSON.stringify(prices), `Hourly prices of the last ${days} days before today as json`, `json`, false, false, true);
            const round = (value) => Math.round(1000 * value) / 1000;
            const avg = (key) => round(prices.reduce((sum, p) => sum + (p[key] ?? 0), 0) / prices.length);
            await this.checkAndSetValueNumber(`${basePath}.average.total`, avg("total"), `Average total price of the price history`);
            await this.checkAndSetValueNumber(`${basePath}.average.energy`, avg("energy"), `Average spot market price of the price history`);
            await this.checkAndSetValueNumber(`${basePath}.average.tax`, avg("tax"), `Average tax price of the price history`);
            const minEntry = prices.reduce((min, cur) => ((cur.total ?? 0) < (min.total ?? 0) ? cur : min));
            const maxEntry = prices.reduce((max, cur) => ((cur.total ?? 0) > (max.total ?? 0) ? cur : max));
            await this.checkAndSetValueNumber(`${basePath}.minimum.total`, round(minEntry.total ?? 0), `Lowest total price of the price history`);
            await this.checkAndSetValue(`${basePath}.minimum.startsAt`, minEntry.startsAt ?? `---`, `Start time of the lowest price of the price history`, `date`);
            await this.checkAndSetValueNumber(`${basePath}.maximum.total`, round(maxEntry.total ?? 0), `Highest total price of the price history`);
            await this.checkAndSetValue(`${basePath}.maximum.startsAt`, maxEntry.startsAt ?? `---`, `Start time of the highest price of the price history`, `date`);
            await this.checkAndSetValueNumber(`${basePath}.days`, days, `Number of days covered by the price history`);
            await this.checkAndSetValue(`${basePath}.lastUpdate`, new Date().toISOString(), `last update of price history`, `date`);
            return true;
        }
        catch (error) {
            this.adapter.log.warn(this.generateErrorMessage(error, `[tibberAPICaller]: pull of price history`));
            return false;
        }
    }
    async updateProductionAllHomes(scope = "all") {
        if (!this.adapter.config.ProductionDataActive) {
            return true;
        }
        try {
            for (const home of this.adapter.config.HomesList) {
                if (!home.statsActive || !home.homeID) {
                    continue;
                }
                const homeID = home.homeID;
                const resolutions = [
                    { type: tibber_api_1.EnergyResolution.HOURLY, state: `jsonHourly`, numProd: home.numberConsHourly, description: `hour` },
                    { type: tibber_api_1.EnergyResolution.DAILY, state: `jsonDaily`, numProd: home.numberConsDaily, description: `day` },
                    { type: tibber_api_1.EnergyResolution.WEEKLY, state: `jsonWeekly`, numProd: home.numberConsWeekly, description: `week` },
                    { type: tibber_api_1.EnergyResolution.MONTHLY, state: `jsonMonthly`, numProd: home.numberConsMonthly, description: `month` },
                    { type: tibber_api_1.EnergyResolution.ANNUAL, state: `jsonAnnual`, numProd: home.numberConsAnnual, description: `year` },
                ];
                for (const { type, state, numProd, description } of resolutions) {
                    if (!isStatsResolutionInScope(type, scope)) {
                        continue;
                    }
                    if (numProd && numProd > 0) {
                        const production = this.fixConsumptionEndDates(await this.tibberQuery.getProduction(type, numProd, homeID), type);
                        void this.checkAndSetValue(`Homes.${homeID}.Production.${state}`, JSON.stringify(production), `Historical production (grid feed-in) last ${description}s as json`, `json`);
                        if (description == `day`) {
                            const { production: monthProduction, profit: monthProfit } = this.getCurrentMonthProduction(production);
                            await this.checkAndSetValueNumber(`Homes.${homeID}.Production.currentMonthProduction`, monthProduction, `Total production (grid feed-in) for the current month`, `kWh`, `value.energy.produced`);
                            await this.checkAndSetValueNumber(`Homes.${homeID}.Production.currentMonthProfit`, monthProfit, `Total profit (feed-in revenue) for the current month`, production.find(p => p?.currency)?.currency);
                        }
                    }
                    else {
                        void this.checkAndSetValue(`Homes.${homeID}.Production.${state}`, `[]`);
                    }
                }
                this.adapter.log.debug(`[tibberAPICaller]: Got production data (${scope}) from Tibber Server for home: ${homeID}`);
            }
            return true;
        }
        catch (error) {
            this.adapter.log.error(this.generateErrorMessage(error, `[tibberAPICaller]: pull of production data`));
            return false;
        }
    }
    getCurrentMonthProduction(production) {
        const now = new Date();
        let sumProduction = 0;
        let sumProfit = 0;
        for (const entry of production ?? []) {
            const dateStr = entry?.from ?? entry?.to;
            if (!dateStr) {
                continue;
            }
            const entryDate = (0, dateUtils_js_1.parseIsoDate)(dateStr);
            if (!(0, dateUtils_js_1.isValidDate)(entryDate) || !(0, dateUtils_js_1.isSameMonth)(entryDate, now)) {
                continue;
            }
            if (typeof entry.production === "number" && isFinite(entry.production) && entry.production >= 0) {
                sumProduction += entry.production;
            }
            if (typeof entry.profit === "number" && isFinite(entry.profit) && entry.profit >= 0) {
                sumProfit += entry.profit;
            }
        }
        return { production: Math.round(1000 * sumProduction) / 1000, profit: Math.round(100 * sumProfit) / 100 };
    }
    getCurrentMonthConsumption(consumption) {
        if (!consumption || consumption.length === 0) {
            return undefined;
        }
        const now = new Date();
        let sum = 0;
        for (const entry of consumption) {
            const dateStr = entry.from ?? entry.to;
            if (!dateStr) {
                continue;
            }
            const entryDate = (0, dateUtils_js_1.parseIsoDate)(dateStr);
            if (!(0, dateUtils_js_1.isValidDate)(entryDate)) {
                continue;
            }
            if ((0, dateUtils_js_1.isSameMonth)(entryDate, now)) {
                const value = entry.consumption;
                if (typeof value === "number" && isFinite(value) && value >= 0) {
                    sum += value;
                }
            }
        }
        return sum > 0 ? sum : undefined;
    }
    fixConsumptionEndDates(consumption, resolution) {
        if (!Array.isArray(consumption)) {
            return consumption;
        }
        for (let i = 0; i < consumption.length; i++) {
            const entry = consumption[i];
            if (!entry?.from || entry.to !== entry.from) {
                continue;
            }
            const next = consumption[i + 1];
            entry.to = next?.from && next.from !== entry.from ? next.from : this.addPeriodKeepingOffset(entry.from, resolution);
        }
        return consumption;
    }
    addPeriodKeepingOffset(fromIso, resolution) {
        const match = fromIso.match(/^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2}):(\d{2})(\.\d+)?(Z|[+-]\d{2}:\d{2})$/);
        if (!match) {
            return fromIso;
        }
        const [, year, month, day, hour, minute, second, fraction = ``, offset] = match;
        const dt = new Date(Date.UTC(Number(year), Number(month) - 1, Number(day), Number(hour), Number(minute), Number(second)));
        switch (resolution) {
            case tibber_api_1.EnergyResolution.HOURLY:
                dt.setUTCHours(dt.getUTCHours() + 1);
                break;
            case tibber_api_1.EnergyResolution.DAILY:
                dt.setUTCDate(dt.getUTCDate() + 1);
                break;
            case tibber_api_1.EnergyResolution.WEEKLY:
                dt.setUTCDate(dt.getUTCDate() + 7);
                break;
            case tibber_api_1.EnergyResolution.MONTHLY:
                dt.setUTCMonth(dt.getUTCMonth() + 1);
                break;
            case tibber_api_1.EnergyResolution.ANNUAL:
                dt.setUTCFullYear(dt.getUTCFullYear() + 1);
                break;
        }
        const pad = (n) => String(n).padStart(2, `0`);
        const date = `${dt.getUTCFullYear()}-${pad(dt.getUTCMonth() + 1)}-${pad(dt.getUTCDate())}`;
        const time = `${pad(dt.getUTCHours())}:${pad(dt.getUTCMinutes())}:${pad(dt.getUTCSeconds())}`;
        return `${date}T${time}${fraction}${offset}`;
    }
    async fetchPrice(homeId, objectDestination, price) {
        const basePath = `Homes.${homeId}.${objectDestination}`;
        const date = new Date(price.startsAt ?? ``);
        const timeLabel = `${date.getHours().toString().padStart(2, "0")}:${date.getMinutes().toString().padStart(2, "0")}`;
        await this.checkAndSetFolder(basePath, `valid from ${timeLabel}`);
        await this.checkAndSetValueNumber(`${basePath}.total`, price.total ?? 0, `Total price (energy + taxes)`);
        void this.checkAndSetValueNumber(`${basePath}.energy`, price.energy ?? 0, `Spotmarket energy price`);
        void this.checkAndSetValueNumber(`${basePath}.tax`, price.tax ?? 0, `Tax part of the price (energy, tax, VAT...)`);
        void this.checkAndSetValue(`${basePath}.startsAt`, price.startsAt ?? `---`, `Start time of the price`, `date`);
        void this.checkAndSetValue(`${basePath}.level`, price.level ?? `---`, `Price level compared to recent price values`);
    }
    fetchPriceAverage(homeId, objectDestination, priceInput) {
        const price = this.validPrices(priceInput);
        if (price.length === 0) {
            return;
        }
        const sumValues = (key) => price.reduce((sum, item) => (item && typeof item[key] === "number" ? sum + item[key] : sum), 0);
        const basePath = `Homes.${homeId}.${objectDestination}`;
        void this.checkAndSetValueNumber(`${basePath}.total`, Math.round(1000 * (sumValues("total") / price.length)) / 1000, `Todays total price average`);
        void this.checkAndSetValueNumber(`${basePath}.energy`, Math.round(1000 * (sumValues("energy") / price.length)) / 1000, `Todays average spotmarket price`);
        void this.checkAndSetValueNumber(`${basePath}.tax`, Math.round(1000 * (sumValues("tax") / price.length)) / 1000, `Todays average tax price`);
    }
    async fetchPriceRemainingAverage(homeId, objectDestination, priceInput) {
        const price = this.validPrices(priceInput);
        if (price.length === 0) {
            return;
        }
        const now = new Date();
        const filteredPrices = price.filter(item => {
            const start = new Date(item.startsAt ?? ``);
            return start >= now;
        });
        if (!filteredPrices.length) {
            this.adapter.log.debug(`[tibberAPICaller]: No remaining prices for today in home ${homeId}`);
            return;
        }
        const totalSum = filteredPrices.reduce((sum, item) => sum + (item.total ?? 0), 0);
        const energySum = filteredPrices.reduce((sum, item) => sum + (item.energy ?? 0), 0);
        const taxSum = filteredPrices.reduce((sum, item) => sum + (item.tax ?? 0), 0);
        const count = filteredPrices.length;
        const basePath = `Homes.${homeId}.${objectDestination}`;
        const date = new Date(filteredPrices[0].startsAt ?? ``);
        const timeLabel = `${date.getHours().toString().padStart(2, "0")}:${date.getMinutes().toString().padStart(2, "0")}`;
        await this.checkAndSetFolder(basePath, `valid from ${timeLabel}`);
        await this.checkAndSetValueNumber(`${basePath}.total`, Math.round((totalSum / count) * 1000) / 1000, `Todays total price remaining average`);
        await this.checkAndSetValueNumber(`${basePath}.energy`, Math.round((energySum / count) * 1000) / 1000, `Todays remaining average spot market price`);
        await this.checkAndSetValueNumber(`${basePath}.tax`, Math.round((taxSum / count) * 1000) / 1000, `Todays remaining average tax price`);
    }
    fetchPriceMaximum(homeId, objectDestination, priceInput) {
        const price = this.validPrices(priceInput);
        if (price.length === 0) {
            return;
        }
        const maxEntry = price.reduce((max, current) => ((current.total ?? 0) > (max.total ?? 0) ? current : max));
        const basePath = `Homes.${homeId}.${objectDestination}`;
        void this.checkAndSetValueNumber(`${basePath}.total`, Math.round(1000 * (maxEntry.total ?? 0)) / 1000, `Todays total price maximum`);
        void this.checkAndSetValueNumber(`${basePath}.energy`, Math.round(1000 * (maxEntry.energy ?? 0)) / 1000, `Todays spotmarket price at total price maximum`);
        void this.checkAndSetValueNumber(`${basePath}.tax`, Math.round(1000 * (maxEntry.tax ?? 0)) / 1000, `Todays tax price at total price maximum`);
        void this.checkAndSetValue(`${basePath}.level`, maxEntry.level ?? `---`, `Price level compared to recent price values`);
        void this.checkAndSetValue(`${basePath}.startsAt`, maxEntry.startsAt ?? `---`, `Start time of the price maximum`, `date`);
    }
    fetchPriceMinimum(homeId, objectDestination, priceInput) {
        const price = this.validPrices(priceInput);
        if (price.length === 0) {
            return;
        }
        const minEntry = price.reduce((min, current) => ((current.total ?? 0) < (min.total ?? 0) ? current : min));
        const basePath = `Homes.${homeId}.${objectDestination}`;
        void this.checkAndSetValueNumber(`${basePath}.total`, Math.round(1000 * (minEntry.total ?? 0)) / 1000, `Todays total price minimum`);
        void this.checkAndSetValueNumber(`${basePath}.energy`, Math.round(1000 * (minEntry.energy ?? 0)) / 1000, `Todays spotmarket price at total price minimum`);
        void this.checkAndSetValueNumber(`${basePath}.tax`, Math.round(1000 * (minEntry.tax ?? 0)) / 1000, `Todays tax price at total price minimum`);
        void this.checkAndSetValue(`${basePath}.level`, minEntry.level ?? `---`, `Price level compared to recent price values`);
        void this.checkAndSetValue(`${basePath}.startsAt`, minEntry.startsAt ?? `---`, `Start time of the price minimum`, `date`);
    }
    emptyingPrice(homeId, objectDestination) {
        const basePath = `Homes.${homeId}.${objectDestination}`;
        void this.checkAndSetValueNumber(`${basePath}.total`, 0, "The total price (energy + taxes)");
        void this.checkAndSetValueNumber(`${basePath}.energy`, 0, "Spotmarket price");
        void this.checkAndSetValueNumber(`${basePath}.tax`, 0, "Tax part of the price (energy tax, VAT, etc.)");
        void this.checkAndSetValue(`${basePath}.level`, "Not known now", "Price level compared to recent price values");
        void this.checkAndSetValue(`${basePath}.startsAt`, "Not known now", "Start time of the price", `date`);
    }
    async emptyingPriceSlots(homeId, folder) {
        for (let slot = 0; slot < PRICE_SLOTS_REGULAR_DAY; slot++) {
            this.emptyingPrice(homeId, `${folder}.${slot}`);
        }
        await this.deleteSurplusPriceStates(homeId, folder, PRICE_SLOTS_REGULAR_DAY);
    }
    async deleteSurplusPriceStates(homeId, folder, count) {
        for (let slot = Math.max(0, count); slot < PRICE_SLOTS_MAX; slot++) {
            const id = `Homes.${homeId}.${folder}.${slot}`;
            try {
                if ((await this.adapter.getObjectAsync(id)) || (await this.adapter.getObjectAsync(`${id}.total`))) {
                    await this.deleteObject(id, { recursive: true });
                    this.adapter.log.debug(`[tibberAPICaller]: deleted obsolete price slot ${id}`);
                }
            }
            catch (error) {
                this.adapter.log.warn(this.generateErrorMessage(error, `deletion of obsolete price slot ${id}`));
            }
        }
    }
    validPrices(price) {
        if (!Array.isArray(price)) {
            return [];
        }
        return price.filter(item => item && typeof item.total === "number" && Number.isFinite(item.total));
    }
    emptyingPriceAverage(homeId, objectDestination) {
        const basePath = `Homes.${homeId}.${objectDestination}`;
        void this.checkAndSetValueNumber(`${basePath}.total`, 0, "The todays total price average");
        void this.checkAndSetValueNumber(`${basePath}.energy`, 0, "The todays avarage spotmarket price");
        void this.checkAndSetValueNumber(`${basePath}.tax`, 0, "The todays avarage tax price");
    }
    emptyingPriceMaximum(homeId, objectDestination) {
        const basePath = `Homes.${homeId}.${objectDestination}`;
        void this.checkAndSetValueNumber(`${basePath}.total`, 0, "Todays total price maximum");
        void this.checkAndSetValueNumber(`${basePath}.energy`, 0, "Todays spotmarket price at total price maximum");
        void this.checkAndSetValueNumber(`${basePath}.tax`, 0, "Todays tax price at total price maximum");
        void this.checkAndSetValue(`${basePath}.level`, "Not known now", "Price level compared to recent price values");
        void this.checkAndSetValue(`${basePath}.startsAt`, "Not known now", "Start time of the price maximum", `date`);
    }
    emptyingPriceMinimum(homeId, objectDestination) {
        const basePath = `Homes.${homeId}.${objectDestination}`;
        void this.checkAndSetValueNumber(`${basePath}.total`, 0, "Todays total price minimum");
        void this.checkAndSetValueNumber(`${basePath}.energy`, 0, "Todays spotmarket price at total price minimum");
        void this.checkAndSetValueNumber(`${basePath}.tax`, 0, "Todays tax price at total price minimum");
        void this.checkAndSetValue(`${basePath}.level`, "Not known now", "Price level compared to recent price values");
        void this.checkAndSetValue(`${basePath}.startsAt`, "Not known now", "Start time of the price minimum", `date`);
    }
    fetchLegalEntity(homeId, objectDestination, legalEntity) {
        if (objectDestination === "Owner" && !(0, ownerData_js_1.isStoreOwnerDataEnabled)(this.adapter.config)) {
            return;
        }
        const basePath = `Homes.${homeId}.${objectDestination}`;
        void this.checkAndSetValue(`${basePath}.Id`, legalEntity.id);
        void this.checkAndSetValue(`${basePath}.FirstName`, legalEntity.firstName);
        void this.checkAndSetValueBoolean(`${basePath}.IsCompany`, legalEntity.isCompany);
        void this.checkAndSetValue(`${basePath}.Name`, legalEntity.name);
        void this.checkAndSetValue(`${basePath}.MiddleName`, legalEntity.middleName);
        void this.checkAndSetValue(`${basePath}.LastName`, legalEntity.lastName);
        void this.checkAndSetValue(`${basePath}.OrganizationNo`, legalEntity.organizationNo);
        void this.checkAndSetValue(`${basePath}.Language`, legalEntity.language);
        if (legalEntity.contactInfo) {
            this.fetchContactInfo(homeId, `${objectDestination}.ContactInfo`, legalEntity.contactInfo);
        }
        if (legalEntity.address) {
            this.fetchAddress(homeId, `${objectDestination}.Address`, legalEntity.address);
        }
    }
    fetchContactInfo(homeId, objectDestination, contactInfo) {
        const basePath = `Homes.${homeId}.${objectDestination}`;
        void this.checkAndSetValue(`${basePath}.Email`, contactInfo.email);
        void this.checkAndSetValue(`${basePath}.Mobile`, contactInfo.mobile);
    }
    fetchAddress(homeId, objectDestination, address) {
        const basePath = `Homes.${homeId}.${objectDestination}`;
        void this.checkAndSetValue(`${basePath}.address1`, address.address1);
        void this.checkAndSetValue(`${basePath}.address2`, address.address2);
        void this.checkAndSetValue(`${basePath}.address3`, address.address3);
        void this.checkAndSetValue(`${basePath}.City`, address.city);
        void this.checkAndSetValue(`${basePath}.PostalCode`, address.postalCode);
        void this.checkAndSetValue(`${basePath}.Country`, address.country);
        void this.checkAndSetValue(`${basePath}.Latitude`, address.latitude);
        void this.checkAndSetValue(`${basePath}.Longitude`, address.longitude);
    }
}
exports.TibberAPICaller = TibberAPICaller;
//# sourceMappingURL=tibberAPICaller.js.map