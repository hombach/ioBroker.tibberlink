import type * as utils from "@iobroker/adapter-core";
import { addMinutes, isSameMonth, isValidDate, parseIsoDate } from "./dateUtils.js";
import {
	EnergyResolution,
	TibberQuery,
	type IAddress,
	type IConfig,
	type IConsumption,
	type IContactInfo,
	type ILegalEntity,
	type IPrice,
	type IProduction,
	PriceRangeResolution,
	type PriceResolution,
} from "tibber-api";
import { isStoreOwnerDataEnabled } from "./ownerData.js";
import { isDebugLogEnabled, ProjectUtils, type IHomeInfo, type StatsScope } from "./projectUtils.js";

/** Number of quarter-hour price slots on a regular day. */
const PRICE_SLOTS_REGULAR_DAY = 96;
/** Maximum number of quarter-hour price slots per day (DST fall-back day has 25 h = 100 slots). */
const PRICE_SLOTS_MAX = 100;

/**
 * Whether a consumption/production resolution belongs to the requested statistics scope:
 * HOURLY and DAILY are `short` (hourly refresh), WEEKLY, MONTHLY and ANNUAL are `long` (daily refresh).
 *
 * @param type - Energy resolution of the statistics.
 * @param scope - Requested scope.
 * @returns true if the resolution is part of the scope.
 */
export function isStatsResolutionInScope(type: EnergyResolution, scope: StatsScope): boolean {
	if (scope === "all") {
		return true;
	}
	const isShort = type === EnergyResolution.HOURLY || type === EnergyResolution.DAILY;
	return scope === "short" ? isShort : !isShort;
}

/**
 * TibberAPICaller
 */
export class TibberAPICaller extends ProjectUtils {
	tibberConfig: IConfig;
	tibberQuery: TibberQuery;

	/**
	 * constructor
	 *
	 * @param tibberConfig - the Tibber configuration object
	 * @param adapter - ioBroker adapter instance
	 */
	constructor(tibberConfig: IConfig, adapter: utils.AdapterInstance) {
		super(adapter);
		this.tibberConfig = tibberConfig;
		this.tibberQuery = new TibberQuery(this.tibberConfig, 60000); // WiP - 60s timeout for API calls, can be adapted later if needed
		// this.tibberQuery = new TibberQuery(this.tibberConfig, this.adapter.config.TibberRequestTimeout); // WiP - 60s timeout for API calls, can be adapted later if needed
	}

	/**
	 * updateHomesFromAPI
	 */
	async updateHomesFromAPI(): Promise<IHomeInfo[]> {
		try {
			const Homes = await this.tibberQuery.getHomes();
			// Log only technical data: the full answer contains name, e-mail, phone and address of the account owner,
			// and debug logs are often posted publicly in issues and forum threads.
			if (isDebugLogEnabled(this.adapter.log)) {
				this.adapter.log.debug(
					`[tibberAPICaller]: Got ${Homes.length} home(s) from tibber api: ${JSON.stringify(
						Homes.map(home => ({ id: home.id, appNickname: home.appNickname, features: home.features })),
					)}`,
				);
			}
			const homeInfoList: IHomeInfo[] = [];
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
				// Set HomeId in tibberConfig for further API Calls
				this.tibberConfig.homeId = currentHome.id;

				const basePath = `Homes.${currentHome.id}`;
				// Home GENERAL
				void this.checkAndSetValue(`${basePath}.General.Id`, currentHome.id, "ID of your home");
				void this.checkAndSetValue(`${basePath}.General.Timezone`, currentHome.timeZone ?? `not set`, "The time zone the home resides in");
				void this.checkAndSetValue(`${basePath}.General.NameInApp`, currentHome.appNickname ?? `not set`, "The nickname given to the home");
				void this.checkAndSetValue(`${basePath}.General.AvatarInApp`, currentHome.appAvatar ?? `not set`, "The chosen app avatar for the home");
				// Values: APARTMENT, ROWHOUSE, FLOORHOUSE1, FLOORHOUSE2, FLOORHOUSE3, COTTAGE, CASTLE
				void this.checkAndSetValue(`${basePath}.General.Type`, currentHome.type ?? `not set`, "The type of home.");
				// Values: APARTMENT, ROWHOUSE, HOUSE, COTTAGE
				void this.checkAndSetValue(
					`${basePath}.General.PrimaryHeatingSource`,
					currentHome.primaryHeatingSource ?? `not set`,
					`The primary form of heating in the home`,
				);
				// Values: AIR2AIR_HEATPUMP, ELECTRICITY, GROUND, DISTRICT_HEATING, ELECTRIC_BOILER, AIR2WATER_HEATPUMP, OTHER
				void this.checkAndSetValueNumber(`${basePath}.General.Size`, currentHome.size ?? 0, "The size of the home in square meters");
				void this.checkAndSetValueNumber(
					`${basePath}.General.NumberOfResidents`,
					currentHome.numberOfResidents ?? 0,
					`The number of people living in the home`,
				);
				void this.checkAndSetValueNumber(`${basePath}.General.MainFuseSize`, currentHome.mainFuseSize ?? 0, "The main fuse size");
				void this.checkAndSetValueBoolean(
					`${basePath}.General.HasVentilationSystem`,
					currentHome.hasVentilationSystem ?? false,
					`Whether the home has a ventilation system`,
				);

				if (currentHome.address) {
					this.fetchAddress(currentHome.id, "Address", currentHome.address);
				}
				// Personal data of the account owner is only stored if the option "Store account owner data" is on (#1020).
				if (currentHome.owner && isStoreOwnerDataEnabled(this.adapter.config)) {
					this.fetchLegalEntity(currentHome.id, "Owner", currentHome.owner);
				}

				void this.checkAndSetValueBoolean(
					`${basePath}.Features.RealTimeConsumptionEnabled`,
					currentHome.features?.realTimeConsumptionEnabled ?? false,
					`Whether Tibber server will send consumption data by API`,
				);
			}
			return homeInfoList;
		} catch (error) {
			this.adapter.log.error(this.generateErrorMessage(error, `fetching homes from Tibber API`));
			return [];
		}
	}

	/**
	 * updates current prices of all homes
	 *
	 * @param homeInfoList - homeInfo list object
	 * @returns okprice - got correct data
	 */
	async updateCurrentPriceAllHomes(homeInfoList: IHomeInfo[]): Promise<boolean> {
		let okprice = true;
		for (const curHomeInfo of homeInfoList) {
			if (!curHomeInfo.PriceDataPollActive) {
				continue;
			}
			if (!(await this.updateCurrentPrice(curHomeInfo.ID))) {
				okprice = false;
			} // single fault sets all false
		}
		return okprice;
	}
	/**
	 * updates current price of one home based on already fetched PricesToday
	 *
	 * @param homeId - homeId string
	 * @returns okprice - got new data
	 */
	private async updateCurrentPrice(homeId: string): Promise<boolean> {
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
			const pricesToday: IPrice[] = JSON.parse(pricesStr);
			if (!Array.isArray(pricesToday) || pricesToday.length === 0) {
				this.adapter.log.debug(`[tibberAPICaller]: PricesToday array empty for home ${homeId}`);
				return false;
			}

			// get price object for current 15 minute period
			const currentPrice = pricesToday.find(p => {
				const start = new Date(p.startsAt ?? ``);
				const end = addMinutes(start, 15); // 15 minutes interval
				return now >= start && now < end;
			});
			if (!currentPrice) {
				this.adapter.log.warn(`[tibberAPICaller]: No matching price found for current time in home ${homeId}`);
				return false;
			}

			// use found price info
			await this.fetchPrice(homeId, "CurrentPrice", currentPrice);
			await this.fetchPriceRemainingAverage(homeId, "PricesToday.averageRemaining", pricesToday);
			if (isDebugLogEnabled(this.adapter.log)) {
				this.adapter.log.debug(
					`[tibberAPICaller]: Updated current price and remaining average for home ${homeId} from PricesToday: ${JSON.stringify(currentPrice)}`,
				);
			}
			return true;
		} catch (error: unknown) {
			const msg = this.generateErrorMessage(error, `update of current price from PricesToday`);
			this.adapter.log.error(msg);
			return false;
		}
	}

	/**
	 * daily rollover at exactly 00:00:00
	 * copies current PricesToday → PricesYesterday & current PricesTomorrow → PricesToday (if available)
	 * clears PricesTomorrow afterwards
	 * this ensures Yesterday is always filled, even if Tibber API fails shortly after midnight
	 *
	 * @param homeInfoList - homeInfo list object
	 */
	async dailyPriceRolloverAllHomes(homeInfoList: IHomeInfo[]): Promise<void> {
		for (const curHomeInfo of homeInfoList) {
			if (!curHomeInfo.PriceDataPollActive) {
				continue;
			}
			await this.dailyPriceRollover(curHomeInfo.ID);
		}
	}

	/**
	 * daily rollover at exactly 00:00:00 of one home
	 *
	 * @param homeId - homeId string
	 */
	private async dailyPriceRollover(homeId: string): Promise<void> {
		try {
			let currentPricesToday: IPrice[] = [];
			let currentPricesTomorrow: IPrice[] = [];
			try {
				currentPricesToday = JSON.parse((await this.getStateValue(`Homes.${homeId}.PricesToday.json`)) || "[]");
				currentPricesTomorrow = JSON.parse((await this.getStateValue(`Homes.${homeId}.PricesTomorrow.json`)) || "[]");
			} catch {
				currentPricesToday = [];
				currentPricesTomorrow = [];
			}

			this.adapter.log.info(`Performing daily price rollover for home ${homeId}`);

			// yesterday = old today
			await this.checkAndSetValue(`Homes.${homeId}.PricesYesterday.json`, JSON.stringify(currentPricesToday), `The prices yesterday as json`, `json`);

			// new today = old tomorrow (if available, otherwise keep current)
			const newPricesToday = currentPricesTomorrow.length > 0 ? currentPricesTomorrow : []; // fallback empty
			await this.checkAndSetValue(`Homes.${homeId}.PricesToday.json`, JSON.stringify(newPricesToday), `The prices today as json`, `json`);

			// empty PricesTomorrow (will be filled later if available)
			await this.checkAndSetValue(`Homes.${homeId}.PricesTomorrow.json`, JSON.stringify([]), `The prices tomorrow as json`, `json`);

			// recalculate sorted variants and statistics (for yesterday and today)
			if (Array.isArray(currentPricesToday) && currentPricesToday.length > 0) {
				await this.checkAndSetValue(
					`Homes.${homeId}.PricesYesterday.jsonBYpriceASC`,
					JSON.stringify([...currentPricesToday].sort((a, b) => (a.total ?? 0) - (b.total ?? 0))),
					`prices yesterday sorted by cost ascending as json`,
					`json`,
				);
				this.fetchPriceAverage(homeId, `PricesYesterday.average`, currentPricesToday);
				this.fetchPriceMaximum(homeId, `PricesYesterday.maximum`, currentPricesToday);
				this.fetchPriceMinimum(homeId, `PricesYesterday.minimum`, currentPricesToday);
			}
			if (Array.isArray(newPricesToday) && newPricesToday.length > 0) {
				await this.checkAndSetValue(
					`Homes.${homeId}.PricesToday.jsonBYpriceASC`,
					JSON.stringify([...newPricesToday].sort((a, b) => (a.total ?? 0) - (b.total ?? 0))),
					`prices today sorted by cost ascending as json`,
					`json`,
				);
				this.fetchPriceAverage(homeId, `PricesToday.average`, newPricesToday);
				await this.fetchPriceRemainingAverage(homeId, `PricesToday.averageRemaining`, newPricesToday);
				this.fetchPriceMaximum(homeId, `PricesToday.maximum`, newPricesToday);
				this.fetchPriceMinimum(homeId, `PricesToday.minimum`, newPricesToday);
				for (let i = 0; i < newPricesToday.length; i++) {
					await this.fetchPrice(homeId, `PricesToday.${i}`, newPricesToday[i]);
				}
				// remove index folders left over from days with more slots (e.g. DST day with 100 quarter hours)
				await this.deleteSurplusPriceStates(homeId, `PricesToday`, newPricesToday.length);
			}

			// emptying PricesTomorrow states
			this.adapter.log.debug(`[tibberAPICaller]: Emptying prices tomorrow and average cause existing ones are obsolete after rollover`);
			await this.emptyingPriceSlots(homeId, `PricesTomorrow`);
			this.emptyingPriceAverage(homeId, `PricesTomorrow.average`);
			this.emptyingPriceMaximum(homeId, `PricesTomorrow.maximum`);
			this.emptyingPriceMinimum(homeId, `PricesTomorrow.minimum`);
			await this.checkAndSetValue(
				`Homes.${homeId}.PricesTomorrow.jsonBYpriceASC`,
				JSON.stringify([]),
				`prices tomorrow sorted by cost ascending as json`,
				`json`,
			);

			this.adapter.log.debug(`[tibberAPICaller]: daily price rollover completed for home ${homeId}`);
		} catch (error: unknown) {
			this.adapter.log.error(this.generateErrorMessage(error, `[tibberAPICaller]: daily price rollover for home ${homeId}`));
		}
	}

	/**
	 * Updates the list of today's prices for all homes.
	 *
	 * @param homeInfoList - List of home information objects.
	 * @param resolution - The resolution of the price data (e.g., HOURLY or QUARTER_HOURLY).
	 * @param forceUpdate - Optional flag to force update even if existing data is valid. Default is false.
	 * @returns A promise that resolves to a boolean indicating whether the update was successful.
	 */
	async updatePricesTodayAllHomes(homeInfoList: IHomeInfo[], resolution: PriceResolution, forceUpdate = false): Promise<boolean> {
		let okprice = true;
		for (const curHomeInfo of homeInfoList) {
			if (!curHomeInfo.PriceDataPollActive) {
				continue;
			}
			if (!(await this.updatePricesToday(curHomeInfo.ID, resolution, forceUpdate))) {
				okprice = false;
			} else {
				const now = new Date();
				void this.checkAndSetValue(`Homes.${curHomeInfo.ID}.PricesToday.lastUpdate`, now.toISOString(), `last update of prices today`, `date`);
			}
		}
		return okprice;
	}
	/**
	 * updates list of todays prices of one home
	 *
	 * @param homeId - homeId string
	 * @param resolution Either HOURLY or QUARTER_HOURLY
	 * @param forceUpdate - OPTIONAL: force mode, without verification if existing data is fitting to current date, default: false
	 * @returns okprice - got correct data
	 */
	private async updatePricesToday(homeId: string, resolution: PriceResolution, forceUpdate = false): Promise<boolean> {
		try {
			let exDate: Date | null = null;
			let exPricesToday: IPrice[] = [];
			if (!forceUpdate) {
				exPricesToday = JSON.parse(await this.getStateValue(`Homes.${homeId}.PricesToday.json`));
			}
			if (Array.isArray(exPricesToday) && exPricesToday[2]?.startsAt) {
				exDate = new Date(exPricesToday[2].startsAt);
			}
			const today = new Date();
			today.setHours(0, 0, 0, 0); // sets clock to 0:00

			if (!exDate || exDate < today || forceUpdate || !Array.isArray(exPricesToday) || exPricesToday.length === 0) {
				const pricesToday = await this.tibberQuery.getTodaysEnergyPrices(homeId, resolution);
				if (!(Array.isArray(pricesToday) && pricesToday.length > 0 && pricesToday[2]?.total)) {
					throw new Error(`[tibberAPICaller]: Got invalid data structure from Tibber [you might not have a valid (or fully confirmed) contract]`);
				}
				if (isDebugLogEnabled(this.adapter.log)) {
					this.adapter.log.debug(`[tibberAPICaller]: Got prices today from tibber api: ${JSON.stringify(pricesToday)} Force: ${forceUpdate}`);
				}
				void this.checkAndSetValue(`Homes.${homeId}.PricesToday.json`, JSON.stringify(pricesToday), `The prices today as json`, `json`);
				this.fetchPriceAverage(homeId, `PricesToday.average`, pricesToday);
				await this.fetchPriceRemainingAverage(homeId, `PricesToday.averageRemaining`, pricesToday);
				this.fetchPriceMaximum(homeId, `PricesToday.maximum`, pricesToday);
				this.fetchPriceMinimum(homeId, `PricesToday.minimum`, pricesToday);
				for (let i = 0; i < pricesToday.length; i++) {
					// states as 0, 1, 2 ... for hourly resolution or 0,1,2...95 for 15 minutes resolution
					await this.fetchPrice(homeId, `PricesToday.${i}`, pricesToday[i]);
				}
				// remove index folders left over from days with more slots (e.g. DST day with 100 quarter hours)
				await this.deleteSurplusPriceStates(homeId, `PricesToday`, pricesToday.length);
				void this.checkAndSetValue(
					`Homes.${homeId}.PricesToday.jsonBYpriceASC`,
					JSON.stringify([...pricesToday].sort((a, b) => (a.total ?? 0) - (b.total ?? 0))), // copy - the date check below uses pricesToday[2]
					`prices sorted by cost ascending as json`,
					`json`,
				);
				// verify if data is for this day
				if (pricesToday[2]?.startsAt) {
					const newDate = new Date(pricesToday[2].startsAt);
					if (newDate >= today) {
						return true;
					}
				}
				return false;
			} // else if (exDate && exDate >= today) {
			this.adapter.log.debug(`[tibberAPICaller]: Existing date of price info is already the today date, polling of prices today from Tibber skipped`);
			return true;
		} catch (error: unknown) {
			if (forceUpdate) {
				this.adapter.log.error(this.generateErrorMessage(error, `force pull of prices today`));
			} else {
				this.adapter.log.warn(this.generateErrorMessage(error, `pull of prices today`));
			}
			return false;
		}
	}

	/**
	 * updates lists of tomorrows prices of all homes
	 *
	 * @param homeInfoList - homeInfo list object
	 * @param resolution Either HOURLY or QUARTER_HOURLY
	 * @param forceUpdate - OPTIONAL: force mode, without verification if existing data is fitting to current date, default: false
	 * @returns okprice - got correct data
	 */
	async updatePricesTomorrowAllHomes(homeInfoList: IHomeInfo[], resolution: PriceResolution, forceUpdate = false): Promise<boolean> {
		let okprice = true;
		for (const curHomeInfo of homeInfoList) {
			if (!curHomeInfo.PriceDataPollActive) {
				continue;
			}
			if (!(await this.updatePricesTomorrow(curHomeInfo.ID, resolution, forceUpdate))) {
				okprice = false; // single fault sets all false
			} else {
				const now = new Date();
				void this.checkAndSetValue(`Homes.${curHomeInfo.ID}.PricesTomorrow.lastUpdate`, now.toISOString(), `last update of prices tomorrow`, `date`);
			}
		}
		return okprice;
	}
	/**
	 * updates list of tomorrows prices of one home
	 *
	 * @param homeId - homeId string
	 * @param resolution Either HOURLY or QUARTER_HOURLY
	 * @param forceUpdate - OPTIONAL: force mode, without verification if existing data is fitting to current date, default: false
	 * @returns okprice - got new data
	 */
	private async updatePricesTomorrow(homeId: string, resolution: PriceResolution, forceUpdate = false): Promise<boolean> {
		try {
			let exDate: Date | null = null;
			let exPricesTomorrow: IPrice[] = [];
			if (!forceUpdate) {
				exPricesTomorrow = JSON.parse(await this.getStateValue(`Homes.${homeId}.PricesTomorrow.json`));
			}
			if (Array.isArray(exPricesTomorrow) && exPricesTomorrow[2]?.startsAt) {
				exDate = new Date(exPricesTomorrow[2].startsAt);
			}
			const morgen = new Date();
			morgen.setDate(morgen.getDate() + 1);
			morgen.setHours(0, 0, 0, 0); // sets clock to 0:00
			if (!exDate || exDate < morgen || forceUpdate) {
				const pricesTomorrow = await this.tibberQuery.getTomorrowsEnergyPrices(homeId, resolution);
				if (isDebugLogEnabled(this.adapter.log)) {
					this.adapter.log.debug(`[tibberAPICaller]: Got prices tomorrow from tibber api: ${JSON.stringify(pricesTomorrow)} Force: ${forceUpdate}`);
				}
				if (pricesTomorrow.length === 0 && !forceUpdate && Array.isArray(exPricesTomorrow) && exPricesTomorrow.length === 0) {
					// Already emptied by an earlier poll today: rewriting ~500 empty slot states on every retry
					// (13:01 loop, afternoon retry) would only cause state writes without any change.
					this.adapter.log.debug(`[tibberAPICaller]: Prices tomorrow still not available, states are already empty`);
					return false;
				}
				void this.checkAndSetValue(`Homes.${homeId}.PricesTomorrow.json`, JSON.stringify(pricesTomorrow), `The prices tomorrow as json`, `json`); // write also it might be empty
				if (pricesTomorrow.length === 0) {
					// pricing not known, before about 13:00 - delete all the states
					this.adapter.log.debug(`[tibberAPICaller]: Emptying prices tomorrow and average cause existing ones are obsolete...`);
					await this.emptyingPriceSlots(homeId, `PricesTomorrow`);
					this.emptyingPriceAverage(homeId, `PricesTomorrow.average`);
					this.emptyingPriceMaximum(homeId, `PricesTomorrow.maximum`);
					this.emptyingPriceMinimum(homeId, `PricesTomorrow.minimum`);
					void this.checkAndSetValue(
						`Homes.${homeId}.PricesTomorrow.jsonBYpriceASC`,
						JSON.stringify(pricesTomorrow),
						`prices tomorrow sorted by cost ascending as json`,
						`json`,
					);
					return false;
				} else if (Array.isArray(pricesTomorrow)) {
					// pricing known, after about 13:00 - write the states
					for (let i = 0; i < pricesTomorrow.length; i++) {
						// states as 0, 1, 2 ... for hourly resolution or 0,1,2...95 for 15 minutes resolution
						const price = pricesTomorrow[i];
						await this.fetchPrice(homeId, `PricesTomorrow.${i}`, price);
					}
					// remove index folders left over from days with more slots (e.g. DST day with 100 quarter hours)
					await this.deleteSurplusPriceStates(homeId, `PricesTomorrow`, pricesTomorrow.length);
					this.fetchPriceAverage(homeId, `PricesTomorrow.average`, pricesTomorrow);
					this.fetchPriceMaximum(homeId, `PricesTomorrow.maximum`, pricesTomorrow);
					this.fetchPriceMinimum(homeId, `PricesTomorrow.minimum`, pricesTomorrow);
					void this.checkAndSetValue(
						`Homes.${homeId}.PricesTomorrow.jsonBYpriceASC`,
						JSON.stringify([...pricesTomorrow].sort((a, b) => (a.total ?? 0) - (b.total ?? 0))), // copy - the date check below uses pricesTomorrow[2]
						`prices sorted by cost ascending as json`,
						`json`,
					);
					exDate = new Date(pricesTomorrow[2].startsAt ?? ``);
					if (exDate && exDate >= morgen) {
						return true;
					}
					return false;
				}
			} else if (exDate && exDate >= morgen) {
				this.adapter.log.debug(
					`[tibberAPICaller]: Existing date of price info is already the tomorrow date, polling of prices tomorrow from Tibber skipped`,
				);
				return true;
			}
			return false;
		} catch (error: unknown) {
			if (forceUpdate) {
				this.adapter.log.error(this.generateErrorMessage(error, `[tibberAPICaller]: force pull of prices tomorrow`));
			} else {
				this.adapter.log.warn(this.generateErrorMessage(error, `[tibberAPICaller]: pull of prices tomorrow`));
			}
			return false;
		}
	}

	/**
	 * updates historical consumption data of all homes
	 *
	 * @param scope - OPTIONAL: which resolutions to fetch, default `all` (adapter start); `short` = hour/day, `long` = week/month/year
	 * @returns true if the data was fetched without error - data will be written to ioBroker objects as JSON
	 */
	async updateConsumptionAllHomes(scope: StatsScope = "all"): Promise<boolean> {
		try {
			for (const home of this.adapter.config.HomesList) {
				if (!home.statsActive || !home.homeID) {
					continue;
				}
				const homeID = home.homeID;
				const resolutions = [
					// TODO: add EnergyResolution.QuarterHourly when Tibber API supports it
					{
						type: EnergyResolution.HOURLY,
						state: `jsonHourly`,
						numCons: home.numberConsHourly,
						description: `hour`,
					},
					{
						type: EnergyResolution.DAILY,
						state: `jsonDaily`,
						numCons: home.numberConsDaily,
						description: `day`,
					},
					{
						type: EnergyResolution.WEEKLY,
						state: `jsonWeekly`,
						numCons: home.numberConsWeekly,
						description: `week`,
					},
					{
						type: EnergyResolution.MONTHLY,
						state: `jsonMonthly`,
						numCons: home.numberConsMonthly,
						description: `month`,
					},
					{
						type: EnergyResolution.ANNUAL,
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
						/* Obsolete stats again part of tibber-api
						let consumption: IConsumption[];
						if (this.adapter.config.UseObsoleteStats) {
							consumption = await this.getConsumptionObs(type, numCons, homeID);
						} else {
							consumption = await this.tibberQuery.getConsumption(type, numCons, homeID);
						}
						*/
						const consumption: IConsumption[] = this.fixConsumptionEndDates(await this.tibberQuery.getConsumption(type, numCons, homeID), type);

						void this.checkAndSetValue(
							`Homes.${homeID}.Consumption.${state}`,
							JSON.stringify(consumption),
							`Historical consumption last ${description}s as json)`,
							`json`,
						);

						if (description == `day`) {
							const currentMonthConsumption = this.getCurrentMonthConsumption(consumption);
							await this.checkAndSetValueNumber(
								`Homes.${homeID}.Consumption.currentMonthConsumption`,
								currentMonthConsumption ?? 0,
								`Total consumption for the current month`,
								`kWh`,
								`value.energy.consumed`,
							);
						}
					} else {
						void this.checkAndSetValue(`Homes.${homeID}.Consumption.${state}`, `[]`);
					}
				}
				this.adapter.log.debug(`[tibberAPICaller]: Got consumption data (${scope}) from Tibber Server for home: ${homeID}`);
			}
			return true;
		} catch (error: unknown) {
			this.adapter.log.error(this.generateErrorMessage(error, `[tibberAPICaller]: pull of consumption data`));
			return false;
		}
	}

	/**
	 * updates the price history (last N full days before today) of all homes with active price poll,
	 * if the price history is activated in the adapter configuration.
	 *
	 * @param homeInfoList - homeInfo list object
	 * @returns okprice - got valid data for all homes
	 */
	async updatePriceHistoryAllHomes(homeInfoList: IHomeInfo[]): Promise<boolean> {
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

	/**
	 * Normalizes the configured number of price history days to the range supported by Tibber
	 * (hourly resolution, max. 744 records per request = 31 days).
	 *
	 * @param configured - configured number of days (may be undefined / invalid)
	 * @returns number of days between 1 and 31, default 7
	 */
	static getPriceHistoryDays(configured: unknown): number {
		const days = Math.floor(Number(configured));
		if (!Number.isFinite(days) || days < 1) {
			return 7;
		}
		return Math.min(days, 31);
	}

	/**
	 * updates the price history of one home with hourly prices of the last N full days before today
	 *
	 * @param homeId - homeId string
	 * @param days - number of past days (1..31)
	 * @returns okprice - got valid data
	 */
	private async updatePriceHistory(homeId: string, days: number): Promise<boolean> {
		if (!homeId) {
			return false;
		}
		try {
			const startOfToday = new Date();
			startOfToday.setHours(0, 0, 0, 0);
			const range = await this.tibberQuery.getEnergyPriceRange(homeId, PriceRangeResolution.HOURLY, { last: days * 24, before: startOfToday });
			const prices: IPrice[] = Array.isArray(range?.nodes) ? range.nodes.filter(p => typeof p?.total === "number") : [];
			if (prices.length === 0) {
				throw new Error(`[tibberAPICaller]: Got no price history from Tibber [you might not have a valid (or fully confirmed) contract]`);
			}
			this.adapter.log.debug(`[tibberAPICaller]: Got ${prices.length} hourly history prices for home ${homeId} (requested ${days} days)`);
			const basePath = `Homes.${homeId}.PricesHistory`;
			await this.checkAndSetValue(
				`${basePath}.json`,
				JSON.stringify(prices),
				`Hourly prices of the last ${days} days before today as json`,
				`json`,
				false,
				false,
				true,
			);
			const round = (value: number): number => Math.round(1000 * value) / 1000;
			const avg = (key: "total" | "energy" | "tax"): number => round(prices.reduce((sum, p) => sum + (p[key] ?? 0), 0) / prices.length);
			await this.checkAndSetValueNumber(`${basePath}.average.total`, avg("total"), `Average total price of the price history`);
			await this.checkAndSetValueNumber(`${basePath}.average.energy`, avg("energy"), `Average spot market price of the price history`);
			await this.checkAndSetValueNumber(`${basePath}.average.tax`, avg("tax"), `Average tax price of the price history`);
			const minEntry = prices.reduce((min, cur) => ((cur.total ?? 0) < (min.total ?? 0) ? cur : min));
			const maxEntry = prices.reduce((max, cur) => ((cur.total ?? 0) > (max.total ?? 0) ? cur : max));
			await this.checkAndSetValueNumber(`${basePath}.minimum.total`, round(minEntry.total ?? 0), `Lowest total price of the price history`);
			await this.checkAndSetValue(
				`${basePath}.minimum.startsAt`,
				minEntry.startsAt ?? `---`,
				`Start time of the lowest price of the price history`,
				`date`,
			);
			await this.checkAndSetValueNumber(`${basePath}.maximum.total`, round(maxEntry.total ?? 0), `Highest total price of the price history`);
			await this.checkAndSetValue(
				`${basePath}.maximum.startsAt`,
				maxEntry.startsAt ?? `---`,
				`Start time of the highest price of the price history`,
				`date`,
			);
			await this.checkAndSetValueNumber(`${basePath}.days`, days, `Number of days covered by the price history`);
			await this.checkAndSetValue(`${basePath}.lastUpdate`, new Date().toISOString(), `last update of price history`, `date`);
			return true;
		} catch (error: unknown) {
			this.adapter.log.warn(this.generateErrorMessage(error, `[tibberAPICaller]: pull of price history`));
			return false;
		}
	}

	/**
	 * updates historical production (grid feed-in) data of all homes with enabled statistics,
	 * if production data is activated in the adapter configuration.
	 * Uses the same resolutions and record counts as the consumption statistics.
	 *
	 * @param scope - OPTIONAL: which resolutions to fetch, default `all` (adapter start); `short` = hour/day, `long` = week/month/year
	 * @returns true if the data was fetched without error (or production data is disabled) - data will be written to ioBroker objects as JSON
	 */
	async updateProductionAllHomes(scope: StatsScope = "all"): Promise<boolean> {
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
					{ type: EnergyResolution.HOURLY, state: `jsonHourly`, numProd: home.numberConsHourly, description: `hour` },
					{ type: EnergyResolution.DAILY, state: `jsonDaily`, numProd: home.numberConsDaily, description: `day` },
					{ type: EnergyResolution.WEEKLY, state: `jsonWeekly`, numProd: home.numberConsWeekly, description: `week` },
					{ type: EnergyResolution.MONTHLY, state: `jsonMonthly`, numProd: home.numberConsMonthly, description: `month` },
					{ type: EnergyResolution.ANNUAL, state: `jsonAnnual`, numProd: home.numberConsAnnual, description: `year` },
				];
				for (const { type, state, numProd, description } of resolutions) {
					if (!isStatsResolutionInScope(type, scope)) {
						continue;
					}
					if (numProd && numProd > 0) {
						const production: IProduction[] = this.fixConsumptionEndDates(await this.tibberQuery.getProduction(type, numProd, homeID), type);

						void this.checkAndSetValue(
							`Homes.${homeID}.Production.${state}`,
							JSON.stringify(production),
							`Historical production (grid feed-in) last ${description}s as json`,
							`json`,
						);

						if (description == `day`) {
							const { production: monthProduction, profit: monthProfit } = this.getCurrentMonthProduction(production);
							await this.checkAndSetValueNumber(
								`Homes.${homeID}.Production.currentMonthProduction`,
								monthProduction,
								`Total production (grid feed-in) for the current month`,
								`kWh`,
								`value.energy.produced`,
							);
							await this.checkAndSetValueNumber(
								`Homes.${homeID}.Production.currentMonthProfit`,
								monthProfit,
								`Total profit (feed-in revenue) for the current month`,
								production.find(p => p?.currency)?.currency,
							);
						}
					} else {
						void this.checkAndSetValue(`Homes.${homeID}.Production.${state}`, `[]`);
					}
				}
				this.adapter.log.debug(`[tibberAPICaller]: Got production data (${scope}) from Tibber Server for home: ${homeID}`);
			}
			return true;
		} catch (error: unknown) {
			this.adapter.log.error(this.generateErrorMessage(error, `[tibberAPICaller]: pull of production data`));
			return false;
		}
	}

	/**
	 * Calculates the total production (grid feed-in) and profit for the current month.
	 * Entries with missing, invalid or negative values are ignored.
	 *
	 * @param production - List of production entries to evaluate.
	 * @returns The summed production (kWh) and profit for the current calendar month (0 if none).
	 */
	private getCurrentMonthProduction(production: IProduction[]): { production: number; profit: number } {
		const now = new Date();
		let sumProduction = 0;
		let sumProfit = 0;
		for (const entry of production ?? []) {
			const dateStr = entry?.from ?? entry?.to;
			if (!dateStr) {
				continue;
			}
			const entryDate = parseIsoDate(dateStr);
			if (!isValidDate(entryDate) || !isSameMonth(entryDate, now)) {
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

	/**
	 * Calculates the total consumption for the current month.
	 *
	 * Iterates through all provided consumption entries, validates the
	 * available date (`from` or `to`), and sums up all valid, non-negative
	 * consumption values that belong to the current calendar month.
	 *
	 * @param consumption - List of consumption entries to evaluate.
	 * @returns The summed consumption for the current month, or `undefined`
	 * if no valid consumption values are available.
	 */
	private getCurrentMonthConsumption(consumption: IConsumption[]): number | undefined {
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
			const entryDate = parseIsoDate(dateStr);
			if (!isValidDate(entryDate)) {
				continue;
			}
			if (isSameMonth(entryDate, now)) {
				const value = entry.consumption;
				if (typeof value === "number" && isFinite(value) && value >= 0) {
					sum += value;
				}
			}
		}
		return sum > 0 ? sum : undefined;
	}

	/**
	 * Works around a Tibber server quirk where aggregated consumption resolutions (currently WEEKLY)
	 * return `to` equal to `from` instead of the end of the period (#890). Only entries where
	 * `to === from` are corrected; correctly-filled entries (e.g. hourly/daily) are left untouched.
	 *
	 * The end of bucket `i` equals the start of bucket `i+1` (DST-safe, no reformatting); the most
	 * recent bucket has no successor, so its end is derived by advancing `from` by one period.
	 *
	 * @param consumption - Consumption entries as returned by the Tibber API, in chronological order.
	 * @param resolution - The energy resolution the entries were requested with.
	 * @returns The same array with corrected `to` timestamps.
	 */
	private fixConsumptionEndDates<T extends { from: string; to: string }>(consumption: T[], resolution: EnergyResolution): T[] {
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

	/**
	 * Advances an ISO-8601 timestamp by exactly one period of the given resolution while preserving
	 * the literal UTC offset suffix (e.g. `+02:00`). Calendar math is done on the wall-clock
	 * components so month/year boundaries are handled correctly regardless of the host time zone.
	 *
	 * @param fromIso - ISO-8601 timestamp with offset, e.g. `2026-04-20T00:00:00.000+02:00`.
	 * @param resolution - The energy resolution defining the period length.
	 * @returns The advanced timestamp string, or the input unchanged if it cannot be parsed.
	 */
	private addPeriodKeepingOffset(fromIso: string, resolution: EnergyResolution): string {
		const match = fromIso.match(/^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2}):(\d{2})(\.\d+)?(Z|[+-]\d{2}:\d{2})$/);
		if (!match) {
			return fromIso;
		}
		const [, year, month, day, hour, minute, second, fraction = ``, offset] = match;
		const dt = new Date(Date.UTC(Number(year), Number(month) - 1, Number(day), Number(hour), Number(minute), Number(second)));
		switch (resolution) {
			case EnergyResolution.HOURLY:
				dt.setUTCHours(dt.getUTCHours() + 1);
				break;
			case EnergyResolution.DAILY:
				dt.setUTCDate(dt.getUTCDate() + 1);
				break;
			case EnergyResolution.WEEKLY:
				dt.setUTCDate(dt.getUTCDate() + 7);
				break;
			case EnergyResolution.MONTHLY:
				dt.setUTCMonth(dt.getUTCMonth() + 1);
				break;
			case EnergyResolution.ANNUAL:
				dt.setUTCFullYear(dt.getUTCFullYear() + 1);
				break;
		}
		const pad = (n: number): string => String(n).padStart(2, `0`);
		const date = `${dt.getUTCFullYear()}-${pad(dt.getUTCMonth() + 1)}-${pad(dt.getUTCDate())}`;
		const time = `${pad(dt.getUTCHours())}:${pad(dt.getUTCMinutes())}:${pad(dt.getUTCSeconds())}`;
		return `${date}T${time}${fraction}${offset}`;
	}

	/**
	 * Updates the list of tomorrow's prices for one home.
	 *
	 * @param homeId - The unique identifier of the home.
	 * @param objectDestination - The destination object for storing price data.
	 * @param price - The price object containing price information.
	 * @returns Promise<void> - Resolves when the price data is successfully fetched and updated.
	 */
	private async fetchPrice(homeId: string, objectDestination: string, price: IPrice): Promise<void> {
		const basePath = `Homes.${homeId}.${objectDestination}`;
		const date = new Date(price.startsAt ?? ``);
		const timeLabel = `${date.getHours().toString().padStart(2, "0")}:${date.getMinutes().toString().padStart(2, "0")}`;
		await this.checkAndSetFolder(basePath, `valid from ${timeLabel}`);
		await this.checkAndSetValueNumber(`${basePath}.total`, price.total ?? 0, `Total price (energy + taxes)`);
		void this.checkAndSetValueNumber(`${basePath}.energy`, price.energy ?? 0, `Spotmarket energy price`);
		void this.checkAndSetValueNumber(`${basePath}.tax`, price.tax ?? 0, `Tax part of the price (energy, tax, VAT...)`);
		void this.checkAndSetValue(`${basePath}.startsAt`, price.startsAt ?? `---`, `Start time of the price`, `date`);
		//void this.checkAndSetValue(`${basePath}.currency`, price.currency, `The price currency`);
		void this.checkAndSetValue(`${basePath}.level`, price.level ?? `---`, `Price level compared to recent price values`);
	}

	/**
	 * Calculates and writes the average total, energy, and tax prices from the given price array to adapter states.
	 *
	 * @param homeId - Home ID string used to build the state path.
	 * @param objectDestination - Sub-path appended to `Homes.<homeId>.` for the target state folder.
	 * @param priceInput - Array of IPrice objects to average (entries without numeric total are ignored).
	 */
	private fetchPriceAverage(homeId: string, objectDestination: string, priceInput: IPrice[]): void {
		const price = this.validPrices(priceInput);
		if (price.length === 0) {
			return;
		}

		const sumValues = (key: keyof IPrice): number => price.reduce((sum, item) => (item && typeof item[key] === "number" ? sum + item[key] : sum), 0);

		const basePath = `Homes.${homeId}.${objectDestination}`;
		void this.checkAndSetValueNumber(`${basePath}.total`, Math.round(1000 * (sumValues("total") / price.length)) / 1000, `Todays total price average`);
		void this.checkAndSetValueNumber(
			`${basePath}.energy`,
			Math.round(1000 * (sumValues("energy") / price.length)) / 1000,
			`Todays average spotmarket price`,
		);
		void this.checkAndSetValueNumber(`${basePath}.tax`, Math.round(1000 * (sumValues("tax") / price.length)) / 1000, `Todays average tax price`);
	}

	/**
	 * calculates the average of remaining prices for today based on 15-minute intervals
	 *
	 * @param homeId - homeId string
	 * @param objectDestination - destination state path
	 * @param priceInput - array of IPrice for today (entries without numeric total are ignored)
	 */
	private async fetchPriceRemainingAverage(homeId: string, objectDestination: string, priceInput: IPrice[]): Promise<void> {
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

	/**
	 * Finds the entry with the highest total price in the given array and writes its values to adapter states.
	 *
	 * @param homeId - Home ID string used to build the state path.
	 * @param objectDestination - Sub-path appended to `Homes.<homeId>.` for the target state folder.
	 * @param priceInput - Array of IPrice objects to search (entries without numeric total are ignored).
	 */
	private fetchPriceMaximum(homeId: string, objectDestination: string, priceInput: IPrice[]): void {
		const price = this.validPrices(priceInput);
		if (price.length === 0) {
			return;
		}
		// find maximum entry
		const maxEntry = price.reduce((max, current) => ((current.total ?? 0) > (max.total ?? 0) ? current : max));

		const basePath = `Homes.${homeId}.${objectDestination}`;
		void this.checkAndSetValueNumber(`${basePath}.total`, Math.round(1000 * (maxEntry.total ?? 0)) / 1000, `Todays total price maximum`);
		void this.checkAndSetValueNumber(
			`${basePath}.energy`,
			Math.round(1000 * (maxEntry.energy ?? 0)) / 1000,
			`Todays spotmarket price at total price maximum`,
		);
		void this.checkAndSetValueNumber(`${basePath}.tax`, Math.round(1000 * (maxEntry.tax ?? 0)) / 1000, `Todays tax price at total price maximum`);
		void this.checkAndSetValue(`${basePath}.level`, maxEntry.level ?? `---`, `Price level compared to recent price values`);
		void this.checkAndSetValue(`${basePath}.startsAt`, maxEntry.startsAt ?? `---`, `Start time of the price maximum`, `date`);
	}
	/**
	 * Finds the entry with the lowest total price in the given array and writes its values to adapter states.
	 *
	 * @param homeId - Home ID string used to build the state path.
	 * @param objectDestination - Sub-path appended to `Homes.<homeId>.` for the target state folder.
	 * @param priceInput - Array of IPrice objects to search (entries without numeric total are ignored).
	 */
	private fetchPriceMinimum(homeId: string, objectDestination: string, priceInput: IPrice[]): void {
		const price = this.validPrices(priceInput);
		if (price.length === 0) {
			return;
		}
		// find minimum entry
		const minEntry = price.reduce((min, current) => ((current.total ?? 0) < (min.total ?? 0) ? current : min));

		const basePath = `Homes.${homeId}.${objectDestination}`;
		void this.checkAndSetValueNumber(`${basePath}.total`, Math.round(1000 * (minEntry.total ?? 0)) / 1000, `Todays total price minimum`);
		void this.checkAndSetValueNumber(
			`${basePath}.energy`,
			Math.round(1000 * (minEntry.energy ?? 0)) / 1000,
			`Todays spotmarket price at total price minimum`,
		);
		void this.checkAndSetValueNumber(`${basePath}.tax`, Math.round(1000 * (minEntry.tax ?? 0)) / 1000, `Todays tax price at total price minimum`);
		void this.checkAndSetValue(`${basePath}.level`, minEntry.level ?? `---`, `Price level compared to recent price values`);
		void this.checkAndSetValue(`${basePath}.startsAt`, minEntry.startsAt ?? `---`, `Start time of the price minimum`, `date`);
	}

	/**
	 * Resets all price sub-states (total, energy, tax, level) to neutral/zero values.
	 * Used to clear stale data e.g. when tomorrow's prices are not yet available.
	 *
	 * @param homeId - Home ID string used to build the state path.
	 * @param objectDestination - Sub-path appended to `Homes.<homeId>.` for the target state folder.
	 */
	private emptyingPrice(homeId: string, objectDestination: string): void {
		const basePath = `Homes.${homeId}.${objectDestination}`;
		void this.checkAndSetValueNumber(`${basePath}.total`, 0, "The total price (energy + taxes)");
		void this.checkAndSetValueNumber(`${basePath}.energy`, 0, "Spotmarket price");
		void this.checkAndSetValueNumber(`${basePath}.tax`, 0, "Tax part of the price (energy tax, VAT, etc.)");
		void this.checkAndSetValue(`${basePath}.level`, "Not known now", "Price level compared to recent price values");
		void this.checkAndSetValue(`${basePath}.startsAt`, "Not known now", "Start time of the price", `date`);
	}

	/**
	 * Empties the per-slot price folders of a day (e.g. PricesTomorrow) when no prices are known.
	 * Slots 0..95 of a regular day are kept as (emptied) objects, so existing bindings stay valid;
	 * surplus slots 96..99 (only used on a DST fall-back day) are deleted.
	 *
	 * @param homeId - Home ID string used to build the state path.
	 * @param folder - Price folder below `Homes.<homeId>.`, e.g. `PricesTomorrow`.
	 */
	private async emptyingPriceSlots(homeId: string, folder: string): Promise<void> {
		for (let slot = 0; slot < PRICE_SLOTS_REGULAR_DAY; slot++) {
			this.emptyingPrice(homeId, `${folder}.${slot}`);
		}
		await this.deleteSurplusPriceStates(homeId, folder, PRICE_SLOTS_REGULAR_DAY);
	}

	/**
	 * Deletes per-slot price folders (`Homes.<homeId>.<folder>.<N>`) for all N from `count` up to 99, if they exist.
	 * Needed because the number of quarter-hour slots per day varies with DST (92 / 96 / 100), and otherwise
	 * stale slots of a longer day would remain visible forever.
	 *
	 * @param homeId - Home ID string used to build the state path.
	 * @param folder - Price folder below `Homes.<homeId>.`, e.g. `PricesToday` or `PricesTomorrow`.
	 * @param count - Number of valid slots of the current data; all slots with index >= count are removed.
	 */
	private async deleteSurplusPriceStates(homeId: string, folder: string, count: number): Promise<void> {
		for (let slot = Math.max(0, count); slot < PRICE_SLOTS_MAX; slot++) {
			const id = `Homes.${homeId}.${folder}.${slot}`;
			try {
				// check folder and its total state, so also slots without folder object (older versions) get cleaned up
				if ((await this.adapter.getObjectAsync(id)) || (await this.adapter.getObjectAsync(`${id}.total`))) {
					await this.deleteObject(id, { recursive: true });
					this.adapter.log.debug(`[tibberAPICaller]: deleted obsolete price slot ${id}`);
				}
			} catch (error: unknown) {
				this.adapter.log.warn(this.generateErrorMessage(error, `deletion of obsolete price slot ${id}`));
			}
		}
	}

	/**
	 * Returns only price entries with a numeric total price (Tibber may deliver null for unknown slots).
	 *
	 * @param price - Array of IPrice objects.
	 * @returns Filtered array containing only entries with a numeric `total`.
	 */
	private validPrices(price: IPrice[] | null | undefined): IPrice[] {
		if (!Array.isArray(price)) {
			return [];
		}
		return price.filter(item => item && typeof item.total === "number" && Number.isFinite(item.total));
	}
	/**
	 * Resets average price sub-states (total, energy, tax) to zero.
	 *
	 * @param homeId - Home ID string used to build the state path.
	 * @param objectDestination - Sub-path appended to `Homes.<homeId>.` for the target state folder.
	 */
	private emptyingPriceAverage(homeId: string, objectDestination: string): void {
		const basePath = `Homes.${homeId}.${objectDestination}`;
		void this.checkAndSetValueNumber(`${basePath}.total`, 0, "The todays total price average");
		void this.checkAndSetValueNumber(`${basePath}.energy`, 0, "The todays avarage spotmarket price");
		void this.checkAndSetValueNumber(`${basePath}.tax`, 0, "The todays avarage tax price");
	}
	/**
	 * Resets maximum price sub-states (total, energy, tax, level, startsAt) to neutral/zero values.
	 *
	 * @param homeId - Home ID string used to build the state path.
	 * @param objectDestination - Sub-path appended to `Homes.<homeId>.` for the target state folder.
	 */
	private emptyingPriceMaximum(homeId: string, objectDestination: string): void {
		const basePath = `Homes.${homeId}.${objectDestination}`;
		void this.checkAndSetValueNumber(`${basePath}.total`, 0, "Todays total price maximum");
		void this.checkAndSetValueNumber(`${basePath}.energy`, 0, "Todays spotmarket price at total price maximum");
		void this.checkAndSetValueNumber(`${basePath}.tax`, 0, "Todays tax price at total price maximum");
		void this.checkAndSetValue(`${basePath}.level`, "Not known now", "Price level compared to recent price values");
		void this.checkAndSetValue(`${basePath}.startsAt`, "Not known now", "Start time of the price maximum", `date`);
	}
	/**
	 * Resets minimum price sub-states (total, energy, tax, level, startsAt) to neutral/zero values.
	 *
	 * @param homeId - Home ID string used to build the state path.
	 * @param objectDestination - Sub-path appended to `Homes.<homeId>.` for the target state folder.
	 */
	private emptyingPriceMinimum(homeId: string, objectDestination: string): void {
		const basePath = `Homes.${homeId}.${objectDestination}`;
		void this.checkAndSetValueNumber(`${basePath}.total`, 0, "Todays total price minimum");
		void this.checkAndSetValueNumber(`${basePath}.energy`, 0, "Todays spotmarket price at total price minimum");
		void this.checkAndSetValueNumber(`${basePath}.tax`, 0, "Todays tax price at total price minimum");
		void this.checkAndSetValue(`${basePath}.level`, "Not known now", "Price level compared to recent price values");
		void this.checkAndSetValue(`${basePath}.startsAt`, "Not known now", "Start time of the price minimum", `date`);
	}

	/**
	 * Writes all fields of a legal entity (owner or subscriber) to adapter states,
	 * including nested contact info and address if present.
	 *
	 * @param homeId - Home ID string used to build the state path.
	 * @param objectDestination - Sub-path appended to `Homes.<homeId>.` for the target state folder.
	 * @param legalEntity - The ILegalEntity object returned by the Tibber API.
	 */
	private fetchLegalEntity(homeId: string, objectDestination: string, legalEntity: ILegalEntity): void {
		if (objectDestination === "Owner" && !isStoreOwnerDataEnabled(this.adapter.config)) {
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
	/**
	 * Writes the email and mobile fields of a contact info object to adapter states.
	 *
	 * @param homeId - Home ID string used to build the state path.
	 * @param objectDestination - Sub-path appended to `Homes.<homeId>.` for the target state folder.
	 * @param contactInfo - The IContactInfo object returned by the Tibber API.
	 */
	private fetchContactInfo(homeId: string, objectDestination: string, contactInfo: IContactInfo): void {
		const basePath = `Homes.${homeId}.${objectDestination}`;
		void this.checkAndSetValue(`${basePath}.Email`, contactInfo.email);
		void this.checkAndSetValue(`${basePath}.Mobile`, contactInfo.mobile);
	}
	/**
	 * Writes all address fields (street, city, postal code, country, coordinates) to adapter states.
	 *
	 * @param homeId - Home ID string used to build the state path.
	 * @param objectDestination - Sub-path appended to `Homes.<homeId>.` for the target state folder.
	 * @param address - The IAddress object returned by the Tibber API.
	 */
	private fetchAddress(homeId: string, objectDestination: string, address: IAddress): void {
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

	//#region *** obsolete data poll for consumption data ***

	/**
	 * Get energy consumption for one or more homes.
	 * Returns an array of IConsumption
	 *
	 * @param resolution EnergyResolution. Valid values: HOURLY, DAILY, WEEKLY, MONTHLY, ANNUAL
	 * @param lastCount Return the last number of records
	 * @param homeId Tibber home ID.
	 * @returns Array of IConsumption
	 */
	/*
	async getConsumptionObs(resolution: EnergyResolution, lastCount: number, homeId: string): Promise<IConsumption[]> {
		const gqlHomeConsumptionObs = `
			query getConsumption($homeId:ID! $resolution: EnergyResolution! $lastCount:Int!){
				viewer {
					home(id:$homeId) {
						id
							consumption(resolution: $resolution, last: $lastCount) {
								nodes {
									from
									to
									totalCost
									cost
									unitPrice
									unitPriceVAT
									consumption
									consumptionUnit
									currency
								}
							}
					}
				}
			}
		`;

		const variables = { homeId, resolution, lastCount };
		const result = await this.tibberQuery.query(gqlHomeConsumptionObs, variables);
		if (result?.viewer && result.viewer.home) {
			const home: IHome = result.viewer.home;
			return Object.assign([] as IConsumption[], home.consumption ? home.consumption.nodes : []);
		}
		return result && result.error ? result : { error: "An error occurred while loading obsolete consumption data." };
	}
	*/
	//#endregion
}
