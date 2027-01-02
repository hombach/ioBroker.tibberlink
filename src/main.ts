// The adapter-core module gives you access to the core ioBroker functions you need to create an adapter
import * as utils from "@iobroker/adapter-core";
import { CronJob } from "cron";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { addDays, floorToNearestMinutes, formatIsoWithOffset, isSameDay } from "./lib/dateUtils.js";
import { PriceResolution, type IConfig } from "tibber-api";
import {
	buildUserAgent,
	hashInstallationId,
	isAfternoonPricesTomorrowRetryWindow,
	isIso8601WithOffset,
	pricesTomorrowExpected,
	pricesTomorrowStateNeedsFetch,
	toBoolean,
	type IHomeInfo,
	pricesTomorrowAttemptDelayMs,
	statisticsKeys,
	statisticsScopeDue,
	type IStatsRunKeys,
	type StatsScope,
} from "./lib/projectUtils.js";
import { TibberAPICaller } from "./lib/tibberAPICaller.js";
import { TibberCalculator } from "./lib/tibberCalculator.js";
import { TibberCharts } from "./lib/tibberCharts.js";
import { TibberDataAPI } from "./lib/tibberDataAPI.js";
import { migrateOfficialStateRoles, TibberLocal } from "./lib/tibberLocal.js";
import { installParentObjectHooks, repairMissingParentObjects } from "./lib/parentObjects.js";
import { migrateStoreOwnerDataOption } from "./lib/ownerData.js";
import { TibberPulse } from "./lib/tibberPulse.js";

class Tibberlink extends utils.Adapter {
	/**
	 * Creates a new Tibberlink adapter instance and registers all ioBroker lifecycle event handlers.
	 *
	 * @param options - Optional adapter configuration options passed through to the base class.
	 */
	public constructor(options: Partial<utils.AdapterOptions> = {}) {
		super({
			...options,
			name: "tibberlink",
		});
		this.on("ready", this.onReady.bind(this));
		this.on("stateChange", this.onStateChange.bind(this));
		// this.on("objectChange", this.onObjectChange.bind(this));
		this.on("message", this.onMessage.bind(this));
		this.on("unload", this.onUnload.bind(this));
		this.homeInfoList = [];
		this.cronList = [];
		this.queryUrl = "https://api.tibber.com/v1-beta/gql";
	}

	private cronList: CronJob[];
	/** Pending afternoon PricesTomorrow follow-up (#973); cleared on fire/unload. */
	private afternoonPricesTomorrowTimer: ioBroker.Timeout | undefined;
	/** true while the 13:01 PricesTomorrow cron loop is retrying; blocks the afternoon retry (#973) from firing in parallel */
	private pricesTomorrowCronRunning = false;
	/** true while a consumption/production statistics run is active; prevents parallel runs (#983) */
	private statisticsRunning = false;
	/** hour/day of the last successful statistics runs, decides which statistics are due (#983) */
	private statisticsRunKeys: IStatsRunKeys = {};
	private homeInfoList: IHomeInfo[] = [];
	private queryUrl = "";
	private userAgent = "";
	/** Live feeds of all homes - kept to close them on unload. */
	private tibberPulseInstances: TibberPulse[] = [];
	/** Connection state per live feed (index = home index), combined into info.connection. */
	private feedConnections = new Map<number, boolean>();
	private tibberCalculator = new TibberCalculator(this);
	private tibberCharts = new TibberCharts(this);
	private tibberDataAPI = new TibberDataAPI(this);
	private tibberLocal = new TibberLocal(this);
	/**
	 * Is called when databases are connected and adapter received configuration.
	 */
	private async onReady(): Promise<void> {
		// Create missing parent folders/devices/channels above newly created objects (Admin health check "missingParents").
		installParentObjectHooks(this);
		// Repair objects stored by earlier versions once on start, even if they are not updated again soon.
		try {
			await repairMissingParentObjects(this);
		} catch (error: unknown) {
			this.log.warn(`Error while creating missing parent objects: ${error as Error}`);
		}

		// Update official roles of existing states once on start (#984). Idempotent; skips matching roles.
		try {
			await migrateOfficialStateRoles(this);
		} catch (error: unknown) {
			this.log.warn(`Error while updating official state roles: ${error as Error}`);
		}

		// One-time check: switch "Store account owner data" on for installations that already have Owner states (#1020).
		// If the stored option is explicitly false, delete existing Owner subtrees.
		// Must run before the homes are read from the API.
		try {
			await migrateStoreOwnerDataOption(this);
		} catch (error: unknown) {
			this.log.warn(`Error while checking the option "Store account owner data": ${error as Error}`);
		}

		// Reset the connection indicator during startup;
		if (!this.config.TibberAPIToken && !this.config.UseLocalPulseData) {
			// No Token defined in configuration
			this.log.error(`Missing API Token - please check configuration`);
			void this.setState(`info.connection`, false, true);
		}

		// Local Bridge Call ... could be used without Tibber contract
		if (this.config.UseLocalPulseData) {
			// Set up Pulse local polls if configured
			try {
				this.log.info(`Setting up local poll of consumption data for ${this.config.PulseList.length} pulse module(s)`);
				this.config.PulseList.forEach((_pulse, index) => {
					this.tibberLocal.setupOnePulseLocal(index);
				});
			} catch (error: unknown) {
				this.log.warn(`Error in setup of local Pulse data poll: ${error as Error}`);
			}
		}

		// Tibber requires a User-Agent with platform and driver version (developer.tibber.com/docs/guides/calling-api);
		// tibber-api appends its own "bisand/tibber-api/x.y.z". Built before the token check - the Data API works without the token.
		this.userAgent = buildUserAgent(this.version, this.getControllerVersion(), await this.getInstallationId());

		if (this.config.TibberAPIToken) {
			// Need 2 configs - API and Feed (feed changed query url)
			const tibberConfigAPI: IConfig = {
				active: true,
				apiEndpoint: {
					apiKey: this.config.TibberAPIToken,
					queryUrl: this.queryUrl,
					userAgent: this.userAgent,
				},
			};
			// Now read homes list from API
			const tibberAPICaller = new TibberAPICaller(tibberConfigAPI, this);
			try {
				this.homeInfoList = await tibberAPICaller.updateHomesFromAPI();
				if (this.config.HomesList.length > 0) {
					//are there feeds configured to be used??
					if (this.homeInfoList.length > 0) {
						//set data in homeinfolist according to config data
						const result: any[] = [];
						for (const home of this.config.HomesList) {
							const matchingHomeInfo = this.homeInfoList.find(info => info.ID === home.homeID);
							if (!matchingHomeInfo) {
								this.log.error(
									`Configured feed for Home ID: ${home.homeID} not found in current data from Tibber server - delete the configuration line or verify any faults in your Tibber connection`,
								);
								continue;
							}
							if (result.some(info => info.ID === matchingHomeInfo.ID)) {
								this.log.warn(
									`Double configuration of Home ID: ${home.homeID} found - please remove obsolete line in config - data of first instance will be used`,
								);
								continue;
							}
							matchingHomeInfo.FeedActive = home.feedActive;
							matchingHomeInfo.PriceDataPollActive = home.priceDataPollActive;
							result.push(matchingHomeInfo);
						}
						for (const homeInfo of this.homeInfoList) {
							this.log.debug(
								`Feed Config for Home: ${homeInfo.NameInApp} (${homeInfo.ID}) - realtime data available: ${homeInfo.RealTime} - feed configured as active: ${homeInfo.FeedActive}`,
							);
							this.log.debug(
								`Price Poll Config for Home: ${homeInfo.NameInApp} (${homeInfo.ID}) - poll configured as active: ${homeInfo.PriceDataPollActive}`,
							);
						}
					}
				} else {
					this.log.warn(
						`No configuration of Tibber Pulse feeds found! Please configure to get live data - or configure your home(s) to discard live data`,
					);
				}
			} catch (error: unknown) {
				this.log.error(tibberAPICaller.generateErrorMessage(error, `pull of homes from Tibber-Server`));
			}

			// if feed is not used - set info.connection if data received
			if (this.config.HomesList?.every(info => !info.feedActive)) {
				if (this.homeInfoList.length > 0) {
					void this.setState("info.connection", true, true);
					this.log.debug(`Connection Check: Feed not enabled but received a home list from api - good connection`);
				} else {
					void this.setState("info.connection", false, true);
					this.log.debug(`Connection Check: Feed not enabled and not got a home list from api - bad connection`);
				}
			}

			// sentry.io ping
			if (this.supportsFeature && this.supportsFeature("PLUGINS")) {
				const sentryInstance = this.getPluginInstance("sentry");
				const pulseLocal = this.config.UseLocalPulseData ? 1 : 0;

				// DEL state info.LastSentryLogDay from old releases
				this.delObject("info.LastSentryLogDay");

				// Fetch the last logged month from state
				const last = await this.getStateAsync("info.LastSentryLogMonth");
				const lastMonth = Number(last?.val) || 0;
				const today = new Date();
				const currentMonth = today.getMonth() + 1; // 1-12

				// Check if a new month has started
				const isNewMonth = currentMonth !== lastMonth;

				// If no month transition, check normal difference
				// If month transition, check if difference is >= 10 days
				if (isNewMonth) {
					// Verified if new month
					this.tibberCalculator.updateCalculatorUsageStats();
					if (sentryInstance) {
						const Sentry = sentryInstance.getSentryObject();
						Sentry &&
							Sentry.withScope((scope: { setLevel: (arg0: string) => void; setTag: (arg0: string, arg1: number) => void }) => {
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

			// if no homeIDs available - adapter can't do that much and restarts
			if (this.homeInfoList.length === 0) {
				this.log.warn(`Got no homes in your account - possibly by a Tibber server error - adapter restarts in 5 minutes`);
				await this.delay(5 * 60000);
				this.restart();
			}

			// if there are any homes the adapter will do something
			// Init load data and calculator for all homes
			if (this.homeInfoList.length > 0) {
				const tibberCalculator = new TibberCalculator(this);
				await tibberCalculator.deleteRemovedChannels(this.homeInfoList.map(home => home.ID));
				// Set up calculation channel states if configured
				if (this.config.UseCalculator) {
					try {
						this.log.info(`Setting up calculator states for ${this.config.CalculatorList.length} channels`);

						// sequential and awaited - the first calculator run below needs all channel states,
						// and forEach(async) would neither wait nor let the surrounding try/catch see errors
						for (const [index, channel] of this.config.CalculatorList.entries()) {
							await tibberCalculator.setupCalculatorStates(channel.chHomeID, index);
						}
					} catch (error: unknown) {
						this.log.warn(tibberAPICaller.generateErrorMessage(error, `setup of calculator states`));
					}
				}

				// (force) get current prices and start calculator tasks once for the FIRST time
				// the startup loops are the only startup price fetch (the price cron jobs no longer use runOnInit,
				// which fetched the same prices again 4-6 minutes later); calculator and charts are refreshed as soon as prices arrive
				void tibberCalculator.startCalculatorTasks(false, true);
				void this.jobPricesTodayLOOP(tibberAPICaller).then(ok => ok && this.refreshCalculatorAndCharts(tibberCalculator));
				void this.jobPricesTomorrowLOOP(tibberAPICaller).then(ok => ok && this.refreshCalculatorAndCharts(tibberCalculator));
				// Get consumption and production data for the first time (all resolutions)
				void this.runStatistics(tibberAPICaller, "all");
				void this.tibberCharts.generateFlexChartJSONAllHomes(this.homeInfoList);

				//#region *** jobCurrentPrice - "4 */15 * * * *", // jede 15. Minute, Sekunde 4
				const jobCurrentPrice = CronJob.from({
					cronTime: "4 */15 * * * *",
					onTick: async () => {
						// get current price from existing (?) PricesToday
						await tibberAPICaller.updateCurrentPriceAllHomes(this.homeInfoList);
						await tibberCalculator.startCalculatorTasks();
						void this.tibberCharts.generateFlexChartJSONAllHomes(this.homeInfoList);
						await this.delay(this.getRandomDelay(2, 4)); // random delay to avoid too many requests at the same time if many users
						// consumption/production data is not real time: hour/day once per hour, week/month/year once per day (#983)
						const statisticsScope = statisticsScopeDue(new Date(), this.statisticsRunKeys);
						if (statisticsScope) {
							void this.runStatistics(tibberAPICaller, statisticsScope);
						}
						// #973: do NOT poll PricesTomorrow on this busy tick; maybe schedule a delayed afternoon retry
						void this.maybeScheduleAfternoonPricesTomorrowRetry(tibberAPICaller);
					},
					start: true,
					runOnInit: false,
				});
				if (jobCurrentPrice) {
					this.cronList.push(jobCurrentPrice);
				}
				//#endregion

				//#region *** jobPricesToday - "20 56 23 * * *" = 23:56:20, every day 5 minutes before 00:01:20 => 00:00:20 - 00:02:20 for first try
				const jobPricesToday = CronJob.from({
					cronTime: "20 56 23 * * *",
					onTick: async () => {
						let okPrice = false;
						let attempt = 0;
						do {
							attempt++;
							await this.delay(this.getRandomDelay(4, 6));
							await tibberAPICaller.updatePricesTomorrowAllHomes(this.homeInfoList, PriceResolution.QUARTER_HOURLY);
							okPrice = await tibberAPICaller.updatePricesTodayAllHomes(this.homeInfoList, PriceResolution.QUARTER_HOURLY);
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
				//#endregion

				//#region *** jobPricesTomorrow - "0 1 13 * * *" = 13:01:00 + random 0-3 min => first try 13:01:00 - 13:04:00 (Tibber API guide: random delay after ~13:00 publication)
				const jobPricesTomorrow = CronJob.from({
					cronTime: "0 1 13 * * *",
					onTick: async () => {
						this.pricesTomorrowCronRunning = true;
						try {
							let okPrice = false;
							let attempt = 0;
							do {
								attempt++;
								await this.delay(pricesTomorrowAttemptDelayMs(attempt));
								okPrice = await tibberAPICaller.updatePricesTomorrowAllHomes(this.homeInfoList, PriceResolution.QUARTER_HOURLY);
								this.log.debug(`Cron job PricesTomorrow - attempt ${attempt}, okPrice: ${okPrice}`);
							} while (!okPrice && attempt < 8);
						} finally {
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
				//#endregion

				//#region *** jobDailyPriceRollover - "01 0 0 * * *" = 00:00:01, every day
				const jobDailyPriceRollover = CronJob.from({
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
				//#endregion

				//#region *** jobPriceHistory - "30 5 0 * * *" = 00:05:30, every day + random delay; only if price history is configured
				if (this.config.PriceHistoryActive) {
					void tibberAPICaller.updatePriceHistoryAllHomes(this.homeInfoList);
					const jobPriceHistory = CronJob.from({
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
				//#endregion

				// finally start live data feed if configured
				//#region *** If user uses live feed - start feed connection ***
				if (this.homeInfoList.some(info => info.FeedActive)) {
					// array with configs of feeds, init with base data set
					const tibberFeedConfigs: IConfig[] = Array.from({ length: this.homeInfoList.length }, () => {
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
							// define the fields for datafeed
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
							const tibberPulse = new TibberPulse(tibberFeedConfigs[index], this, connected => this.updateFeedConnection(index, connected));
							this.feedConnections.set(index, false);
							this.tibberPulseInstances.push(tibberPulse);
							void tibberPulse.connectPulseStream();
						} catch (error) {
							this.log.warn((error as Error).message);
						}
						//}
					});
				}
				//#endregion
			}
		}

		// Tibber Data API — vehicles & chargers (independent of TibberAPIToken)
		if (this.config.TibberClientId && this.config.TibberClientSecret) {
			this.tibberDataAPI.setUserAgent(this.userAgent);
			const initialized = await this.tibberDataAPI.initialize();
			if (initialized) {
				void this.tibberDataAPI.updateVehicleData();
				const intervalMinutes = Math.max(1, this.config.TibberDataApiInterval || 5);
				//#region *** jobVehicleData — polls vehicle/charger states at user-configured interval
				const jobVehicleData = CronJob.from({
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
				//#endregion
				this.log.info(`Tibber Data API: vehicle polling started every ${intervalMinutes} minute(s)`);
			}
		}
	}

	/**
	 * Anonymous, stable installation id for the User-Agent (hash of the ioBroker system UUID).
	 * Tibber has blocked identical User-Agents with lots of traffic in the past, so every installation sends its own.
	 *
	 * @returns 16 hex characters, or undefined if the system UUID can't be read.
	 */
	private async getInstallationId(): Promise<string | undefined> {
		try {
			const uuidObj = await this.getForeignObjectAsync("system.meta.uuid");
			const uuid: unknown = uuidObj?.native?.uuid;
			return hashInstallationId(typeof uuid === "string" ? uuid : undefined);
		} catch {
			return undefined;
		}
	}

	/**
	 * Reads the installed js-controller version for the User-Agent header.
	 *
	 * @returns The js-controller version, or undefined if it can't be determined.
	 */
	private getControllerVersion(): string | undefined {
		try {
			const pkg = JSON.parse(readFileSync(join(utils.controllerDir, "package.json"), "utf8")) as { version?: unknown };
			return typeof pkg.version === "string" ? pkg.version : undefined;
		} catch {
			return undefined;
		}
	}

	/**
	 * Loops until today's prices for all homes have been successfully fetched from the Tibber server.
	 * Called during adapter startup; up to 10 attempts, waiting 4-6 minutes only before a retry.
	 * On success, also triggers an immediate current-price update.
	 *
	 * @param tibberAPICaller - TibberAPICaller instance used to fetch price data.
	 * @returns true if the prices were fetched.
	 */
	private async jobPricesTodayLOOP(tibberAPICaller: TibberAPICaller): Promise<boolean> {
		let okPrice = false;
		for (let attempt = 1; attempt <= 10; attempt++) {
			if (attempt > 1) {
				await this.delay(this.getRandomDelay(4, 6));
			}
			okPrice = await tibberAPICaller.updatePricesTodayAllHomes(this.homeInfoList, PriceResolution.QUARTER_HOURLY, true);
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

	/**
	 * Loops until tomorrow's prices for all homes have been successfully fetched from the Tibber server.
	 * Called during adapter startup. Before 13:00 Tibber has no prices for tomorrow yet, so only one
	 * attempt is made (the 13:01 job and the afternoon retry fetch them later); from 13:00 on up to 8
	 * attempts, waiting 4-6 minutes only before a retry.
	 *
	 * @param tibberAPICaller - TibberAPICaller instance used to fetch price data.
	 * @returns true if the prices were fetched.
	 */
	private async jobPricesTomorrowLOOP(tibberAPICaller: TibberAPICaller): Promise<boolean> {
		const maxAttempts = pricesTomorrowExpected() ? 8 : 1;
		let okPrice = false;
		for (let attempt = 1; attempt <= maxAttempts; attempt++) {
			if (attempt > 1) {
				await this.delay(this.getRandomDelay(4, 6));
			}
			okPrice = await tibberAPICaller.updatePricesTomorrowAllHomes(this.homeInfoList, PriceResolution.QUARTER_HOURLY, true);
			this.log.debug(`Loop job PricesTomorrow - attempt ${attempt}/${maxAttempts}, okPrice: ${okPrice}`);
			if (okPrice) {
				break;
			}
		}
		return okPrice;
	}

	/**
	 * Fetches the consumption and production statistics of the requested scope.
	 * Only one run at a time; a skipped or failed run is not recorded and therefore repeated by the next 15 minute tick.
	 *
	 * @param tibberAPICaller - TibberAPICaller instance used to fetch the data.
	 * @param scope - which statistics to fetch: all (start), short (hour/day) or long (week/month/year).
	 */
	private async runStatistics(tibberAPICaller: TibberAPICaller, scope: StatsScope): Promise<void> {
		if (this.statisticsRunning) {
			this.log.debug(`Statistics run (${scope}) skipped - previous run still active`);
			return;
		}
		this.statisticsRunning = true;
		try {
			const keys = statisticsKeys();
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
		} catch (error: unknown) {
			this.log.warn(`Statistics run (${scope}) failed: ${(error as Error).message}`);
		} finally {
			this.statisticsRunning = false;
		}
	}

	/**
	 * Re-runs the calculator and regenerates the charts, e.g. after new prices arrived.
	 *
	 * @param tibberCalculator - Calculator instance of this adapter start.
	 */
	private refreshCalculatorAndCharts(tibberCalculator: TibberCalculator): void {
		void tibberCalculator.startCalculatorTasks();
		void this.tibberCharts.generateFlexChartJSONAllHomes(this.homeInfoList);
	}

	/**
	 * Between 13:00 and 20:00 local time, if any home still lacks tomorrow's prices, schedule
	 * one follow-up poll with a random delay of 2–12 minutes (~7±5) so we avoid Tibber's busy
	 * :00/:15/:30/:45 CurrentPrice ticks (#973). Noon cron and 23:56 job stay unchanged.
	 * Uses forceUpdate=false so the existing skip-if-already-filled logic applies. A pending
	 * timer blocks further schedules until it fires or unload clears it.
	 *
	 * @param tibberAPICaller - TibberAPICaller instance used to fetch price data.
	 */
	private async maybeScheduleAfternoonPricesTomorrowRetry(tibberAPICaller: TibberAPICaller): Promise<void> {
		if (!isAfternoonPricesTomorrowRetryWindow()) {
			return;
		}
		if (this.afternoonPricesTomorrowTimer !== undefined) {
			return; // one delayed poll already pending
		}
		if (this.pricesTomorrowCronRunning) {
			return; // 13:01 cron loop is still retrying itself
		}
		if (!(await this.anyHomeNeedsPricesTomorrowFetch())) {
			return;
		}
		const delayMs = this.getRandomDelay(2, 12);
		this.log.debug(`Afternoon PricesTomorrow retry scheduled in ~${Math.round(delayMs / 60000)} min (${delayMs} ms)`);
		this.afternoonPricesTomorrowTimer = this.setTimeout(() => {
			this.afternoonPricesTomorrowTimer = undefined;
			void (async (): Promise<void> => {
				try {
					const okPrice = await tibberAPICaller.updatePricesTomorrowAllHomes(this.homeInfoList, PriceResolution.QUARTER_HOURLY);
					this.log.debug(`Afternoon PricesTomorrow retry done, okPrice: ${okPrice}`);
					if (okPrice) {
						void this.tibberCalculator.startCalculatorTasks();
						void this.tibberCharts.generateFlexChartJSONAllHomes(this.homeInfoList);
					}
				} catch (error: unknown) {
					this.log.warn(`Afternoon PricesTomorrow retry failed: ${(error as Error).message}`);
				}
			})();
		}, delayMs);
	}

	/**
	 * Checks whether any price-polling home still has empty or stale PricesTomorrow.json.
	 *
	 * @returns true when at least one home needs a tomorrow-price fetch.
	 */
	private async anyHomeNeedsPricesTomorrowFetch(): Promise<boolean> {
		const now = new Date();
		for (const home of this.homeInfoList) {
			if (!home.PriceDataPollActive) {
				continue;
			}
			try {
				const state = await this.getStateAsync(`Homes.${home.ID}.PricesTomorrow.json`);
				if (pricesTomorrowStateNeedsFetch(state?.val, now)) {
					return true;
				}
			} catch {
				return true;
			}
		}
		return false;
	}

	/**
	 * generates random delay time in milliseconds between min minutes and max minutes
	 *
	 * @param minMinutes - minimum minutes of delay as number
	 * @param maxMinutes - maximum minutes of delay as number
	 * @returns delay - milliseconds as integer
	 */
	private getRandomDelay = (minMinutes: number, maxMinutes: number): number => {
		if (minMinutes >= maxMinutes) {
			throw new Error("minMinutes should be less than maxMinutes");
		}
		const randomMinutes = Math.random() * (maxMinutes - minMinutes) + minMinutes;
		return Math.floor(randomMinutes * 60 * 1000);
	};

	/**
	 * Is called from adapter config screen
	 *
	 * @param obj - any
	 */
	private onMessage(obj: any): void {
		if (obj) {
			switch (obj.command) {
				case "HomesForConfig":
					if (obj.callback) {
						try {
							if (this.homeInfoList.length > 0) {
								this.sendTo(
									obj.from,
									obj.command,
									this.homeInfoList.map(item => ({
										label: `${item.NameInApp} (${item.ID})`,
										value: item.ID,
									})),
									obj.callback,
								);
							} else {
								this.log.warn(`No Homes available to config TibberLink`);
								this.sendTo(obj.from, obj.command, [{ label: "None available", value: "None available" }], obj.callback);
							}
						} catch {
							this.sendTo(obj.from, obj.command, [{ label: "None available", value: "None available" }], obj.callback);
						}
					}
					break;
				case "HomesForCalculator":
					if (obj.callback) {
						try {
							if (this.homeInfoList.length > 0) {
								this.sendTo(
									obj.from,
									obj.command,
									this.homeInfoList.map(item => ({
										//label: `${item.NameInApp} (${item.ID.substring(item.ID.lastIndexOf("-") + 1)})`,
										label: `${item.NameInApp} (...${item.ID.slice(-8)})`,
										value: item.ID,
									})),
									obj.callback,
								);
							} else {
								this.log.warn(`No Homes available to config TibberLink Calculator`);
								this.sendTo(obj.from, obj.command, [{ label: "None available", value: "None available" }], obj.callback);
							}
						} catch {
							this.sendTo(obj.from, obj.command, [{ label: "None available", value: "None available" }], obj.callback);
						}
					}
					break;
			}
		}
	}

	/**
	 * Combines the connection state of all live feeds into info.connection:
	 * true only if every started feed is connected, so one broken feed of several homes isn't hidden.
	 *
	 * @param index - Home index of the feed.
	 * @param connected - New connection state of this feed.
	 */
	private updateFeedConnection(index: number, connected: boolean): void {
		this.feedConnections.set(index, connected);
		const allConnected = [...this.feedConnections.values()].every(Boolean);
		void this.setState("info.connection", allConnected, true);
	}

	/**
	 * Is called when adapter shuts down - callback has to be called under any circumstances!
	 *
	 * @param callback - void
	 */
	private async onUnload(callback: () => void): Promise<void> {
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
		} catch (error) {
			this.log.warn((error as Error).message);
			callback();
		}
	}

	/**
	 * Is called if a subscribed state changes
	 *
	 * @param id - state ID
	 * @param state - ioBroker state object
	 */
	private onStateChange(id: string, state: ioBroker.State | null | undefined): void {
		try {
			if (state) {
				// The state was changed
				// this.adapter.subscribeStates(`Homes.${homeId}.Calculations.${channel}.*`);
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
										// Update .chActive based on state.val if it's a boolean (or a "true"/"false" string, e.g. written by VIS widgets)
										const activeValue = toBoolean(state.val);
										if (activeValue !== undefined) {
											this.config.CalculatorList[calcChannel].chActive = activeValue;
											this.log.debug(
												`calculator settings state in home: ${homeIDToMatch} - channel: ${calcChannel} - changed to Active: ${this.config.CalculatorList[calcChannel].chActive}`,
											);
											void this.setState(id, activeValue, true); // set acknowledge true
										} else {
											this.log.warn(`Wrong type for channel: ${calcChannel} - chActive: ${state.val}`);
										}
										break;
									}
									case "TriggerPrice":
										// Update .chTriggerPrice based on state.val if it's a number
										if (typeof state.val === "number") {
											this.config.CalculatorList[calcChannel].chTriggerPrice = state.val;
											this.log.debug(
												`calculator settings state in home: ${homeIDToMatch} - channel: ${calcChannel} - changed to TriggerPrice: ${this.config.CalculatorList[calcChannel].chTriggerPrice}`,
											);
											void this.setState(id, state.val, true);
										} else {
											this.log.warn(`Wrong type for channel: ${calcChannel} - chTriggerPrice: ${state.val}`);
										}
										break;
									case "AmountHours":
										// Update .chAmountHours based on state.val if it's a number
										if (typeof state.val === "number") {
											// TODO remove after test: this.config.CalculatorList[calcChannel].chAmountHours = state.val;
											const roundedValue = Math.round(state.val * 4) / 4;
											this.config.CalculatorList[calcChannel].chAmountHours = roundedValue * 4; // hours to quarter hour blocks
											this.log.debug(
												//`calculator settings state in home: ${homeIDToMatch} - channel: ${calcChannel} - changed to AmountHours: ${roundedValue}`,
												`calculator settings state in home: ${homeIDToMatch} - channel: ${calcChannel} - changed to AmountHours-15min-blocks: ${this.config.CalculatorList[calcChannel].chAmountHours}`,
											);
											void this.setState(id, roundedValue, true);
											// TODO remove after test: void this.setState(id, state.val, true);
										} else {
											this.log.warn(`Wrong type for channel: ${calcChannel} - chAmountHours: ${state.val}`);
										}
										break;
									case "StartTime":
										// Update .chStartTime based on state.val if it's a datetime
										if (typeof state.val === "string") {
											// Check if the string is in ISO-8601 format with a timezone offset
											// like: "2023-11-17T21:00:00.000+01:00"
											if (isIso8601WithOffset(state.val)) {
												const dateWithTimeZone = new Date(state.val);
												// floor to nearest 15-minute interval
												const roundedDate = floorToNearestMinutes(dateWithTimeZone, 15);
												this.config.CalculatorList[calcChannel].chStartTime = roundedDate;
												const formattedStart = formatIsoWithOffset(roundedDate);
												this.log.debug(
													`calculator settings state in home: ${homeIDToMatch} - channel: ${calcChannel} - changed to StartTime: ${formattedStart}`,
												);
												void this.setState(id, formattedStart, true);
											} else {
												this.log.warn(
													`Invalid ISO-8601 format or missing timezone offset for channel: ${calcChannel} - chStartTime: ${state.val}`,
												);
											}
										} else {
											this.log.warn(`Wrong type for channel: ${calcChannel} - chStartTime: ${state.val}`);
										}
										break;
									case "StopTime":
										// Update .chStopTime based on state.val if it's a datetime
										if (typeof state.val === "string") {
											// Check if the string is in ISO-8601 format with a timezone offset
											// like: "2023-11-17T21:00:00.000+01:00"
											if (isIso8601WithOffset(state.val)) {
												const dateWithTimeZone = new Date(state.val);
												// floor to nearest 15-minute interval
												// TODO remove after test: const minutes = dateWithTimeZone.getMinutes();
												const roundedDate = floorToNearestMinutes(dateWithTimeZone, 15);
												// floor to hour
												// TODO remove after test:  dateWithTimeZone.setMinutes(0, 0, 0);

												// TODO remove after test:  this.config.CalculatorList[calcChannel].chStopTime = dateWithTimeZone;
												this.config.CalculatorList[calcChannel].chStopTime = roundedDate;
												// START Warn long LTF
												// Get StartTime directly as a Date object
												const startTime = this.config.CalculatorList[calcChannel].chStartTime;
												// Check if StopTime is not the same day or the next day as StartTime
												// TODO remove after test:  if (!isSameDay(dateWithTimeZone, startTime) && !isSameDay(dateWithTimeZone, addDays(startTime, 1))) {
												if (!isSameDay(roundedDate, startTime) && !isSameDay(roundedDate, addDays(startTime, 1))) {
													this.log.warn(
														// TODO remove after test:  `StopTime for channel ${calcChannel} is not the same or next day as StartTime! StartTime: ${startTime.toISOString()}, StopTime: ${dateWithTimeZone.toISOString()}`,
														`StopTime for channel ${calcChannel} is not the same or next day as StartTime! StartTime: ${startTime.toISOString()}, StopTime: ${roundedDate.toISOString()}`,
													);
													this.log.warn(
														`Setting StopTime outside the feasible range (same or next day as StartTime) can lead to errors in calculations or unexpected behavior. Please verify your configuration.`,
													);
												}
												// STOP Warn long LTF

												const formattedStop = formatIsoWithOffset(roundedDate);
												this.log.debug(
													`calculator settings state in home: ${homeIDToMatch} - channel: ${calcChannel} - changed to StopTime: ${formattedStop}`,
												);
												void this.setState(id, formattedStop, true);
											} else {
												this.log.warn(
													`Invalid ISO-8601 format or missing timezone offset for channel: ${calcChannel} - chStopTime: ${state.val}`,
												);
											}
										} else {
											this.log.warn(`Wrong type for channel: ${calcChannel} - chStopTime: ${state.val}`);
										}
										break;
									case "RepeatDays":
										// Update .chRepeatDays based on state.val if it's a number
										if (typeof state.val === "number") {
											this.config.CalculatorList[calcChannel].chRepeatDays = state.val;
											this.log.debug(
												`calculator settings state in home: ${homeIDToMatch} - channel: ${calcChannel} - changed to RepeatDays: ${this.config.CalculatorList[calcChannel].chRepeatDays}`,
											);
											void this.setState(id, state.val, true);
										} else {
											this.log.warn(`Wrong type for channel: ${calcChannel} - chRepeatDays: ${state.val}`);
										}
										break;
									case "EfficiencyLoss":
										// Update .chEfficiencyLoss based on state.val if it's a number
										if (typeof state.val === "number") {
											this.config.CalculatorList[calcChannel].chEfficiencyLoss = state.val;
											this.log.debug(
												`calculator settings state in home: ${homeIDToMatch} - channel: ${calcChannel} - changed to EfficiencyLoss: ${this.config.CalculatorList[calcChannel].chEfficiencyLoss}`,
											);
											void this.setState(id, state.val, true);
										} else {
											this.log.warn(`Wrong type for channel: ${calcChannel} - chEfficiencyLoss: ${state.val}`);
										}
										break;
									case "Percentage":
										// Update .chPercentage based on state.val if it's a number
										if (typeof state.val === "number") {
											this.config.CalculatorList[calcChannel].chPercentage = state.val;
											this.log.debug(
												`calculator settings state in home: ${homeIDToMatch} - channel: ${calcChannel} - changed to Percentage: ${this.config.CalculatorList[calcChannel].chPercentage}`,
											);
											void this.setState(id, state.val, true);
										} else {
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
							} else {
								this.log.debug(`wrong index values in state ID or missing value for settingType`);
							}
						}
					}
				}
			} else {
				// The state was deleted
				this.log.warn(`state ${id} deleted`);
			}
		} catch (error) {
			this.log.error(`Unhandled exception processing onstateChange: ${error as Error}`);
		}
	}
}

if (require.main !== module) {
	// Export the constructor in compact mode
	module.exports = (options: Partial<utils.AdapterOptions> | undefined) => new Tibberlink(options);
} else {
	// otherwise start the instance directly
	(() => new Tibberlink())();
}
