import type * as utils from "@iobroker/adapter-core";
import axios, { type AxiosRequestConfig, type AxiosResponse } from "axios";
import { formatTimeWithMs, formatUptimeDuration } from "./dateUtils.js";
import { isDebugLogEnabled, ProjectUtils } from "./projectUtils.js";
import { LOCAL_PULSE_INSTANT_STATES, LOCAL_PULSE_POWER_STATES, StaleValueReset, staleTimeoutForPollInterval } from "./staleValueReset.js";

/** Bridge FW ≥1794 renamed local JSON endpoints; keep legacy paths as fallback (#947). */
export type BridgeEndpointMode = "new" | "legacy";
export type BridgeEndpointKind = "data" | "metrics";

/** Timeout for HTTP requests to the local Tibber Bridge (axios default would be "no timeout"). */
export const BRIDGE_REQUEST_TIMEOUT_MS = 10_000;

/** How often Bridge status and node list are read (they change rarely). */
export const BRIDGE_STATUS_INTERVAL_MS = 300_000;

/** Subset of the Bridge `/status.json` answer that is used. */
export interface BridgeStatus {
	/** Time since the last Bridge restart in ms. */
	up_time?: number;
	/** Firmware versions of the Wi-Fi (esp) and radio (efr) part. */
	firmware?: { esp?: string; efr?: string };
	/** Wi-Fi connection of the Bridge, rssi in dBm. */
	wifi_status?: { rssi?: number; connected?: boolean };
	/** MQTT connection of the Bridge to the Tibber cloud. */
	mqtt_status?: { connected?: boolean };
	/** A firmware update is running. */
	ota_update_running?: boolean;
}

/** Subset of one entry of the Bridge `/nodes.json` answer that is used. */
export interface BridgeNode {
	/** Node ID of the Pulse on the Bridge. */
	node_id?: number;
	/** The Bridge currently receives data from this Pulse. */
	available?: boolean;
	/** The Pulse is paired with the Bridge. */
	paired?: boolean;
}

/** Result of {@link findConfiguredNode}. */
export interface NodeCheckResult {
	/** The configured node exists on the Bridge. */
	found: boolean;
	/** The configured node is currently reachable by the Bridge (false if not found). */
	available: boolean;
	/** All node IDs known by the Bridge, sorted. */
	knownNodeIds: number[];
}

/**
 * Looks up the configured Pulse node ID in the Bridge node list (`/nodes.json`).
 *
 * @param nodes - Parsed `/nodes.json` answer.
 * @param nodeId - Node ID from the instance settings.
 * @returns Whether the node exists, whether it is reachable, and all known node IDs.
 */
export function findConfiguredNode(nodes: unknown, nodeId: number): NodeCheckResult {
	const list = Array.isArray(nodes) ? (nodes as BridgeNode[]) : [];
	const knownNodeIds = list
		.map(node => node?.node_id)
		.filter((id): id is number => typeof id === "number")
		.sort((a, b) => a - b);
	const node = list.find(n => n?.node_id === Number(nodeId));
	return { found: node !== undefined, available: node?.available === true, knownNodeIds };
}

/**
 * Builds the Bridge HTTP path for local Pulse data/metrics.
 *
 * @param kind - data = raw meter telegram, metrics = node/hub status JSON
 * @param mode - new FW uses /node_*.json; legacy uses /*.json
 * @param nodeId - Pulse node id on the bridge
 */
export function bridgeEndpointPath(kind: BridgeEndpointKind, mode: BridgeEndpointMode, nodeId: number): string {
	if (kind === "data") {
		return mode === "new" ? `/node_data.json?node_id=${nodeId}` : `/data.json?node_id=${nodeId}`;
	}
	return mode === "new" ? `/node_metrics.json?node_id=${nodeId}` : `/metrics.json?node_id=${nodeId}`;
}

/**
 * Selects PulseInfo state ids that the Bridge no longer updates. A state whose last-update timestamp
 * (`ts`) is older than `maxAgeMs` is considered abandoned — e.g. an orphan left behind when a firmware
 * update restructured the metrics JSON (`node_status`/`hub_attachments` → `node`/`ir`/`hub`, #947).
 * States without a usable `ts` are always kept (never delete on missing data).
 *
 * @param states - Map of state id → state (or null/undefined), as returned by getStates.
 * @param now - Current epoch time in ms.
 * @param maxAgeMs - Maximum age (ms) before a state counts as stale.
 * @returns The ids to delete.
 */
export function selectStalePulseInfoIds(states: Record<string, { ts?: number } | null | undefined>, now: number, maxAgeMs: number): string[] {
	const stale: string[] = [];
	for (const [id, state] of Object.entries(states)) {
		const ts = state?.ts;
		if (typeof ts === "number" && ts > 0 && now - ts > maxAgeMs) {
			stale.push(id);
		}
	}
	return stale;
}

/**
 * Determines which folder/channel/device ids have no remaining state below them, so empty containers
 * left behind after stale states were removed can be pruned too. Returned deepest-first so a parent
 * that only held (now-removed) empty children is pruned as well.
 *
 * @param remainingStateIds - Ids of all states that still exist after stale ones were deleted.
 * @param folderIds - Ids of folder/channel/device objects to check.
 * @returns The empty container ids, ordered deepest-first.
 */
export function selectEmptyFolderIds(remainingStateIds: string[], folderIds: string[]): string[] {
	const empty = folderIds.filter(folder => !remainingStateIds.some(id => id.startsWith(`${folder}.`)));
	return empty.sort((a, b) => b.split(".").length - a.split(".").length);
}

/**
 * Official ioBroker roles for local Pulse OBIS measurements (#984).
 * Keys must match the `name` field of `obisCodesWithNames`.
 */
export const OBIS_STATE_ROLES: Readonly<Record<string, string>> = {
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

/**
 * Returns the official ioBroker role for a known OBIS measurement name, or undefined if the name is unknown.
 *
 * @param name - The short OBIS state name, e.g. `Power` or `Import_total`.
 */
export function getObisStateRole(name: string): string | undefined {
	return OBIS_STATE_ROLES[name];
}

/**
 * Returns the official ioBroker role for a PulseInfo leaf key, or undefined if the current role should be kept.
 *
 * Durations in milliseconds use `value.interval` (the official unit list includes `ms`).
 * `timestamp` stays unchanged: its value is a German locale string, not a millisecond number (`value.time`).
 * The formatted `node_uptime` string stays `text`. Generic PulseInfo numbers use `value`.
 *
 * @param key - The last path segment of the PulseInfo state id.
 * @param commonType - Optional `common.type` of the existing object (used during migration).
 */
export function getPulseInfoStateRole(key: string, commonType?: string): string | undefined {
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

/**
 * Strips a possible adapter namespace so role mapping can use relative ids.
 *
 * @param stateId - Absolute (`tibberlink.0.…`) or relative state id.
 * @param namespace - Optional adapter namespace to strip.
 */
export function toRelativeStateId(stateId: string, namespace?: string): string {
	if (namespace && (stateId === namespace || stateId.startsWith(`${namespace}.`))) {
		return stateId.slice(namespace.length).replace(/^\./, "");
	}
	const match = stateId.match(/(?:^|\.)(LocalPulse\.\d+\..+|Homes\..+|(?:Vehicles|Chargers)\..+)$/);
	return match ? match[1] : stateId;
}

/**
 * Official ioBroker roles for the live feed states Homes.<homeId>.LiveMeasurement.*.
 * Fields without an entry (currency, accumulatedCost, accumulatedReward, powerFactor, reactive power,
 * signalStrength) keep their generic role: they are a currency code, amounts of money, a dimensionless
 * factor, reactive power in kvar or a signal strength whose unit depends on the device (dB / percent).
 */
export const LIVE_MEASUREMENT_STATE_ROLES: Readonly<Record<string, string>> = {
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

/**
 * Returns the official ioBroker role that this adapter should use for a state, or undefined
 * if the state's role is outside this change (e.g. Latitude/Longitude stay `text`).
 *
 * @param stateId - Absolute or relative object id.
 * @param commonType - Optional `common.type` of the object (needed for generic PulseInfo numbers).
 * @param namespace - Optional adapter namespace used to strip a prefix from `stateId`.
 */
export function getOfficialStateRole(stateId: string, commonType?: string, namespace?: string): string | undefined {
	const id = toRelativeStateId(stateId, namespace);
	if (/^Homes\.[^.]+\.Prices(Today|Tomorrow|History)\.lastUpdate$/.test(id)) {
		return "date";
	}
	if (/^Homes\.[^.]+\.Calculations\.\d+\.Block(Start|End)FullHour$/.test(id)) {
		return "text";
	}
	// Read-only calculator outputs (write: false) are indicators, not switches.
	if (/^Homes\.[^.]+\.Calculations\.\d+\.Output2?$/.test(id)) {
		return "indicator";
	}
	// Price lists are stored as JSON strings.
	if (/^Homes\.[^.]+\.Prices(Yesterday|Today|Tomorrow)\.(json|jsonBYpriceASC)$/.test(id)) {
		return "json";
	}
	// startsAt holds the ISO-8601 start time of a price (placeholders "---" / "Not known now" when unknown).
	if (/^Homes\.[^.]+\.(Prices(Yesterday|Today|Tomorrow|History)(\.(\d+|average|maximum|minimum))?|CurrentPrice)\.startsAt$/.test(id)) {
		return "date";
	}
	// LastUpdated of Data API vehicles / chargers is written with toISOString().
	if (/^(Vehicles|Chargers)\.[^.]+\.LastUpdated$/.test(id)) {
		return "date";
	}
	const live = id.match(/^Homes\.[^.]+\.LiveMeasurement\.([^.]+)$/);
	if (live) {
		return LIVE_MEASUREMENT_STATE_ROLES[live[1]];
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

/**
 * Updates `common.role` of existing objects once on adapter start when it differs from the official role.
 * Idempotent: objects that already have the target role (or no mapping) are left untouched.
 * Uses `extendObject` so history/custom settings are preserved. No version flag, and not `forceMode` on writes.
 *
 * @param adapter - The running adapter instance.
 * @returns The number of objects whose role was updated.
 */
export async function migrateOfficialStateRoles(adapter: utils.AdapterInstance): Promise<number> {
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
	} else {
		adapter.log.debug(`[tibberLocal]: official state roles migration: no objects needed an update`);
	}
	return updated;
}

/**
 * TibberLocal
 */
export class TibberLocal extends ProjectUtils {
	intervalList: ioBroker.Interval[];
	/** Per Pulse index: which Bridge JSON endpoint set works (FW-dependent). */
	private readonly bridgeEndpointMode = new Map<number, BridgeEndpointMode>();
	/** Per Pulse index: guards the one-shot stale-PulseInfo cleanup so it runs only once per session. */
	private readonly stalePulseInfoChecked = new Set<number>();
	TestData = "";
	// example HEX strings  -  meter mode 3 e.g. for "ISKRA ISK00 7034" meters
	// TestData: string = `1b1b1b1b01010101760512923b426200620072630101760101050630be6c0b090149534b0004316b61010163a9b600760512923b43620062007263070177010b090149534b0004316b61070100620affff726201650b7415f27a77078181c78203ff010101010449534b0177070100000009ff010101010b090149534b0004316b610177070100010800ff65000101a001621e52ff59000000000ee32fcb0177070100010801ff0101621e52ff59000000000ee32fcb0177070100010802ff0101621e52ff5900000000000000000177070100020800ff0101621e52ff590000000007318ead0177070100020801ff0101621e52ff590000000007318ead0177070100020802ff0101621e52ff5900000000000000000177070100100700ff0101621b520055fffffff10177078181c78205ff010101018302268dd6b5bfb5760a1b2c763b034bd3af9863ea9000593a8da767ec1ba01e9b6e8d52fa200e7ec7517fc100295699650b01010163d03800760512923b4462006200726302017101630a84001b1b1b1b1a00a9f2`;

	// example HEX strings  -  meter mode 3 e.g. for "EasyMeter Q3AA2064" meters
	// TestData: string = `1b1b1b1b01010101760b455359416ebd0ac96831620062007263010176010445535908455359781168310b09014553591103bf6ebd0101638b0d00760b455359416ebd0ac96832620062007263070177010b09014553591103bf6ebd080100620affff0072620165039878117677078181c78203ff01010101044553590177070100000009ff010101010b09014553591103bf6ebd0177070100010800ff6400008001621e52fc5900000007fdd4f5c60177070100020800ff6400008001621e52fc5900000000002009db0177070100100700ff0101621b52fe5900000000000028d60177078181c7f006ff010101010401003e0101016305d800760b455359416ebd0ac968336200620072630201710163c13b000000001b1b1b1b1a032b3e`;

	// example HEX strings  - #704 - special to check signing error in total export 208
	// TestData: string = `1b1b1b1b010101017605032ec3db6200620072630101760107ffffffffffff05010f969f0b0a014546522102cf806f72620165055c5cfb016334b6007605032ec3dc62006200726307017707ffffffffffff0b0a014546522102cf806f070100620affff72620165055c5cfbf106770701006032010101010101044546520177070100600100ff010101010b0a014546522102cf806f0177070100010800ff641c780472620165055c5cfb621e52ff650425f6160177070100020800ff0172620165055c5cfb621e52ff649174630177070100100700ff0101621b520053f9eb0177070100200700ff0101622352ff6308ca0177070100340700ff0101622352ff6308fc0177070100480700ff0101622352ff6308fb01770701001f0700ff0101622152fe62db0177070100330700ff0101622152fe62c30177070100470700ff0101622152fe6301570177070100510701ff01016208520052770177070100510702ff0101620852005300ee0177070100510704ff0101620852005300d6017707010051070fff0101620852005300c0017707010051071aff0101620852005300bc01770701000e0700ff0101622c52ff6301f3017707010000020000010101010630332e30300177070100605a0201010101010342bd01770701006161000001010101030000017707010060320104010101010850312e322e3132017707010060320404010101010304220101016350e5007605032ec3dd620062007263020171016378f9001b1b1b1b1a00b129`;

	// example HEX strings  -  for "EMH eHZB-W24E8-0LHP0-D6-A5Q2" meters
	// TestData: string = `1b1b1b1b0101010176050001b85c6200620072630101760107ffffffffffff05000092ca0b0a01454d480000a9476d726201650000a401620163f6170076050001b85d62006200726307017707ffffffffffff0b0a01454d480000a9476d070100620affff726201650000a4017477070100603201010101010104454d480177070100600100ff010101010b0a01454d480000a9476d0177070100010800ff641c6d04726201650000a401621e52036900000000000000020177070100020800ff01726201650000a401621e520369000000000000002e01010163ddea0076050001b85e62006200726302017101636f720000001b1b1b1b1a020b62`;

	// TestMode = true;
	TestMode = false;
	/** Poll interval for the Bridge metrics (PulseInfo). */
	// the Pulse sends new metrics only every 5 min (node parameter `metric_report_period_ms` = 300000),
	// a shorter interval only re-reads and re-writes the same values (#992)
	MetricsDataInterval = 300_000;
	/** Per Pulse index: meter mode reported by the Bridge metrics (each Pulse can use a different mode). */
	private readonly meterModes = new Map<number, number>();
	/** Running poll jobs ("<pulse>.data" / "<pulse>.metrics") - a new poll is skipped while the previous one is still running. */
	private readonly pollsInFlight = new Set<string>();
	/** Pulse indexes for which the "node ID not found" warning was already logged (logged once until found again). */
	private readonly missingNodeWarned = new Set<number>();
	/** Bridge paths that answered 404 (older firmware) - not requested again. */
	private readonly unsupportedBridgePaths = new Set<string>();
	/** Per Pulse index: resets stale instantaneous measurement states when no local data arrives any more. */
	private readonly staleValueResets = new Map<number, StaleValueReset>();
	//negSignPattern: string = "77070100010800ff6301a";

	/**
	 *
	 * @param adapter - ioBroker adapter instance
	 */
	constructor(adapter: utils.AdapterInstance) {
		super(adapter);
		this.intervalList = [];
	}

	/**
	 * setupOnePulseLocal
	 *
	 * @param pulse - ID of the Tibber Pulse
	 */
	setupOnePulseLocal(pulse: number): void {
		try {
			this.adapter.config.PulseList[pulse].puName ??= `Pulse Local`;

			const interval = this.adapter.config.PulseList[pulse].tibberBridgeRawDataInterval;
			if (interval === undefined || interval === null || isNaN(interval) || interval < 1000) {
				this.adapter.config.PulseList[pulse].tibberBridgeRawDataInterval = 2000;
			}

			// Reset instantaneous values to null when no local data arrives for the timeout (e.g. power outage)
			if (!this.staleValueResets.has(pulse)) {
				const staleReset = new StaleValueReset(
					this.adapter,
					LOCAL_PULSE_INSTANT_STATES.map(name => `LocalPulse.${pulse}.${name}`),
					staleTimeoutForPollInterval(this.adapter.config.PulseList[pulse].tibberBridgeRawDataInterval),
					`local Pulse ${pulse}`,
					LOCAL_PULSE_POWER_STATES.map(name => `LocalPulse.${pulse}.${name}`),
				);
				staleReset.start();
				this.staleValueResets.set(pulse, staleReset);
			}

			if (!this.TestMode) {
				let firstMetricsRun = true;
				let firstDataRun = true;
				//#region *** get Tibber Bridge metrics first time
				this.getPulseData(pulse)
					.then(response => {
						if (isDebugLogEnabled(this.adapter.log)) {
							this.adapter.log.debug(
								`[tibberLocal]: Polled local Tibber Bridge metrics${firstMetricsRun ? " for the first time" : ""}: ${JSON.stringify(response)}`,
							);
						}
						this.fetchPulseInfo(pulse, response, "", firstMetricsRun);
						firstMetricsRun = false;
						this.scheduleStalePulseInfoCleanup(pulse);
					})
					.catch(e => {
						this.adapter.log.error(`[tibberLocal]: Error while polling and parsing Tibber Bridge metrics: ${e}`);
					});
				//#endregion

				//#region *** setup Tibber Bridge metrics job
				const jobBridgeMetrics = this.adapter.setInterval(() => {
					const jobKey = `${pulse}.metrics`;
					if (!this.tryStartPoll(jobKey)) {
						return;
					}
					this.getPulseData(pulse)
						.then(response => {
							if (isDebugLogEnabled(this.adapter.log)) {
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
				//#endregion
				//#region *** setup Tibber Bridge status job (node check + Bridge info, rarely changes)
				void this.updateBridgeInfo(pulse);
				const jobBridgeStatus = this.adapter.setInterval(() => {
					const jobKey = `${pulse}.bridge`;
					if (!this.tryStartPoll(jobKey)) {
						return;
					}
					void this.updateBridgeInfo(pulse).finally(() => this.pollsInFlight.delete(jobKey));
				}, BRIDGE_STATUS_INTERVAL_MS);
				if (jobBridgeStatus) {
					this.intervalList.push(jobBridgeStatus);
				}
				//#endregion
				//#region *** setup Tibber Pulse data job
				const jobPulseLocal = this.adapter.setInterval(() => {
					const jobKey = `${pulse}.data`;
					if (!this.tryStartPoll(jobKey)) {
						return;
					}
					// poll data and log as HEX string
					this.getDataAsHexString(pulse)
						.then(hexString => {
							// a successful poll with data means the local connection works
							if (typeof hexString === "string" && hexString.trim().length > 0) {
								this.staleValueResets.get(pulse)?.noteDataReceived();
							}
							this.adapter.log.debug(`[tibberLocal]: got HEX data from local pulse: ${hexString}`); // log data as HEX string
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
									} else {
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
				//#endregion
			} else {
				// test mode
				this.adapter.log.error(`tibberLocal RUNNING IN TEST MODE`);
				const parsedMessages = void this.extractAndParseSMLMessages(0, this.TestData);
				this.adapter.log.warn(`Parsed messages from test data ${parsedMessages}`);
			}
		} catch (error) {
			this.adapter.log.warn(this.generateErrorMessage(error, `setup of Bridge / Pulse local poll`));
		}
	}

	/**
	 * Clears all active intervals.
	 *
	 * This method iterates over all interval jobs stored in `this.intervalList` and clears each one.
	 * If an error occurs during this process, it logs a warning message.
	 */
	clearIntervals(): void {
		try {
			// Here we must clear all intervals that may still be active
			for (const intervalJob of this.intervalList) {
				this.adapter.clearInterval(intervalJob);
			}
			for (const staleReset of this.staleValueResets.values()) {
				staleReset.stop();
			}
		} catch (e) {
			this.adapter.log.warn((e as Error).message);
		}
	}

	/**
	 * Marks a poll job as running. Returns false (and logs at debug level) if the previous run of the
	 * same job has not finished yet, e.g. because the Bridge answers slowly. This prevents requests
	 * from piling up when the poll interval is shorter than the Bridge response time.
	 *
	 * @param jobKey - Unique key of the poll job, e.g. "0.data".
	 * @returns true if the poll may start.
	 */
	private tryStartPoll(jobKey: string): boolean {
		if (this.pollsInFlight.has(jobKey)) {
			this.adapter.log.debug(`[tibberLocal]: previous poll ${jobKey} still running - skipping this interval`);
			return false;
		}
		this.pollsInFlight.add(jobKey);
		return true;
	}

	/**
	 * Reads `/status.json` and `/nodes.json` from the Bridge and writes `LocalPulse.<n>.BridgeInfo.*`.
	 * Logs a clear warning once if the configured node ID is not paired with the Bridge.
	 * Errors are only logged at debug level - this information is optional, the data and metrics
	 * polls report connection problems themselves.
	 *
	 * @param pulse - Index of the Pulse entry in `PulseList` config.
	 * @returns Resolves when both answers have been processed.
	 */
	async updateBridgeInfo(pulse: number): Promise<void> {
		const prefix = `LocalPulse.${pulse}.BridgeInfo`;
		const status = await this.getBridgeJson<BridgeStatus>(pulse, "/status.json");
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
				await this.checkAndSetValueBoolean(
					`${prefix}.cloud_connected`,
					status.mqtt_status.connected,
					"Bridge is connected to the Tibber cloud (needed for the live feed and the Tibber app)",
					"indicator.reachable",
				);
			}
			if (typeof status.up_time === "number") {
				await this.checkAndSetValueNumber(`${prefix}.uptime_ms`, status.up_time, "Time since the last Bridge restart", "ms", "value.interval");
			}
			if (typeof status.ota_update_running === "boolean") {
				await this.checkAndSetValueBoolean(
					`${prefix}.ota_update_running`,
					status.ota_update_running,
					"Bridge firmware update is running",
					"indicator.working",
				);
			}
		}

		const nodes = await this.getBridgeJson<unknown>(pulse, "/nodes.json");
		if (Array.isArray(nodes)) {
			const nodeId = this.adapter.config.PulseList[pulse].tibberPulseLocalNodeId;
			const result = findConfiguredNode(nodes, nodeId);
			if (!result.found) {
				if (!this.missingNodeWarned.has(pulse)) {
					this.missingNodeWarned.add(pulse);
					const known = result.knownNodeIds.length ? result.knownNodeIds.join(", ") : "none";
					this.adapter.log.warn(
						`[tibberLocal]: Pulse ${pulse}: node ID ${nodeId} is not paired with the Bridge - paired node IDs: ${known}. Please check the node ID in the instance settings.`,
					);
				}
			} else if (this.missingNodeWarned.delete(pulse)) {
				this.adapter.log.info(`[tibberLocal]: Pulse ${pulse}: node ID ${nodeId} found on the Bridge again`);
			}
			await this.checkAndSetChannel(prefix, "Bridge info");
			await this.checkAndSetValueBoolean(
				`${prefix}.node_available`,
				result.available,
				"Pulse is paired with the Bridge and currently reachable",
				"indicator.reachable",
			);
		}
	}

	/**
	 * GET of a Bridge JSON path that is not node specific (no endpoint fallback needed).
	 * A 404 (older firmware without this path) is remembered and the path is not requested again.
	 *
	 * @param pulse - Index of the Pulse entry in `PulseList` config.
	 * @param path - Bridge path, e.g. `/status.json`.
	 * @returns The parsed answer, or undefined on any error.
	 */
	private async getBridgeJson<T>(pulse: number, path: string): Promise<T | undefined> {
		const bridgeUrl = this.adapter.config.PulseList[pulse].tibberBridgeUrl;
		const pathKey = `${bridgeUrl}${path}`;
		if (this.unsupportedBridgePaths.has(pathKey)) {
			return undefined;
		}
		try {
			const response = await axios.request<T>({
				method: "GET",
				baseURL: `http://${bridgeUrl}`,
				url: path,
				timeout: BRIDGE_REQUEST_TIMEOUT_MS,
				headers: {
					Authorization: `Basic ${Buffer.from(`admin:${this.adapter.config.PulseList[pulse].tibberBridgePassword}`).toString("base64")}`,
				},
			});
			return response.data;
		} catch (error) {
			const status = (error as { response?: { status?: number } })?.response?.status;
			if (status === 404) {
				this.unsupportedBridgePaths.add(pathKey);
				this.adapter.log.debug(`[tibberLocal]: Bridge has no ${path} (older firmware) - not requested again`);
			} else {
				this.adapter.log.debug(`[tibberLocal]: reading ${path} from the Bridge failed: ${(error as Error).message}`);
			}
			return undefined;
		}
	}

	/**
	 * Fetches the raw metrics JSON from the local Tibber Bridge for the given Pulse device.
	 * Authenticates with HTTP Basic auth using the configured bridge password.
	 * Tries `/node_metrics.json` first (Bridge FW ≥1794), falls back to `/metrics.json` (#947).
	 *
	 * @param pulse - Index of the Pulse entry in `PulseList` config.
	 * @returns Resolves with the parsed metrics object from the bridge.
	 */
	private async getPulseData(pulse: number): Promise<any> {
		const auth = `Basic ${Buffer.from(`admin:${this.adapter.config.PulseList[pulse].tibberBridgePassword}`).toString("base64")}`;
		try {
			const response = await this.axiosWithBridgeFallback<any>(pulse, "metrics", {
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
		} catch (error) {
			this.adapter.log.error(`Error while polling metrics (getPulseData). ${error as Error}`);
			throw error;
		}
	}

	/**
	 * Schedules the one-shot stale-PulseInfo cleanup for a Pulse, guarded so it runs only once per
	 * session and only after metrics have been polled at least once (so the currently valid states have
	 * a fresh timestamp and are never mistaken for stale). The short delay lets the just-issued state
	 * writes settle before we read timestamps back.
	 *
	 * @param pulse - Index of the Pulse entry in PulseList config.
	 */
	private scheduleStalePulseInfoCleanup(pulse: number): void {
		if (this.stalePulseInfoChecked.has(pulse)) {
			return;
		}
		this.stalePulseInfoChecked.add(pulse);
		this.adapter.setTimeout(() => void this.cleanupStalePulseInfo(pulse), 15000);
	}

	/**
	 * Removes states below `LocalPulse.<pulse>.PulseInfo` that the Bridge no longer updates and then
	 * prunes any container that became empty. This clears orphans left behind when a Bridge firmware
	 * update restructured the metrics JSON (`node_status`/`hub_attachments` → `node`/`ir`/`hub`, #947):
	 * with metrics polled at least once every 5 minutes, anything untouched for more than 14 days is stale.
	 *
	 * @param pulse - Index of the Pulse entry in PulseList config.
	 */
	private async cleanupStalePulseInfo(pulse: number): Promise<void> {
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
			this.adapter.log.info(
				`[tibberLocal]: removed ${staleIds.length} stale PulseInfo state(s) not updated for >14 days for Pulse ${pulse} (e.g. firmware-renamed orphans)`,
			);
			// Prune any folder/channel/device object that has no state left below it.
			const remainingIds = Object.keys(states).filter(id => !staleIds.includes(id));
			const objects = await this.adapter.getForeignObjectsAsync(`${this.adapter.namespace}.LocalPulse.${pulse}.PulseInfo.*`);
			const folderIds = Object.values(objects)
				.filter((o): o is ioBroker.Object => !!o && (o.type === "folder" || o.type === "channel" || o.type === "device"))
				.map(o => o._id);
			for (const id of selectEmptyFolderIds(remainingIds, folderIds)) {
				await this.adapter.delForeignObjectAsync(id);
			}
		} catch (error) {
			this.adapter.log.warn(this.generateErrorMessage(error, `[tibberLocal]: cleanup of stale PulseInfo states`));
		}
	}

	/**
	 * Fetches and processes information from a given Tibber Bridge object.
	 *
	 * This method recursively iterates through the provided `obj`, processes specific keys, and updates the corresponding states.
	 * It handles different data types and formats them appropriately before updating the states.
	 *
	 * @param pulse - A number representing the pulse to fetch information for.
	 * @param obj - An object containing the pulse information to process.
	 * @param prefix - An optional string prefix to prepend to state keys (default is an empty string).
	 * @param firstTime - A boolean indicating if this is the first time fetching the information (default is false).
	 */
	private fetchPulseInfo(pulse: number, obj: any, prefix = "", firstTime = false): void {
		if (!obj || typeof obj !== "object") {
			this.adapter.log.warn(`Got bad Pulse info data to fetch!: ${obj}`); //
		}
		for (const key in obj) {
			if (typeof obj[key] === "object") {
				this.fetchPulseInfo(pulse, obj[key], `${prefix}${key}.`, firstTime);
			} else {
				switch (key) {
					case "timestamp":
						// eslint-disable-next-line no-case-declarations
						const TimeValue = this.isValidUnixTimestampAndConvert(obj[key]);
						if (TimeValue) {
							obj[key] = TimeValue;
							void this.checkAndSetValue(
								`LocalPulse.${pulse}.PulseInfo.${prefix}${key}`,
								obj[key],
								this.adapter.config.PulseList[pulse].puName,
								`state`,
								false,
								false,
								firstTime,
							);
						}
						break;
					case "temperature":
					case "node_temperature":
						if (typeof obj[key] === "number") {
							void this.checkAndSetValueNumber(
								`LocalPulse.${pulse}.PulseInfo.${prefix}node_temperature`,
								Math.round(obj[key] * 10) / 10,
								`Temperature of this Tibber Pulse unit`,
								"°C",
								`value.temperature`,
								false,
								false,
								firstTime,
							);
						}
						break;
					case "meter_mode":
						if (typeof obj[key] === "number") {
							void this.checkAndSetValueNumber(
								`LocalPulse.${pulse}.PulseInfo.${prefix}${key}`,
								Math.round(obj[key] * 10) / 10,
								`Mode of your Pulse to grid-meter communication`,
								``,
								`value`,
								false,
								false,
								firstTime,
							);
							this.meterModes.set(pulse, obj[key]);
							if (![1, 3, 4, 5].includes(obj[key])) {
								this.adapter.log.warn(`Potential problems with Pulse meter mode ${obj[key]}`);
							}
						}
						break;
					case "battery_voltage":
					case "node_battery_voltage":
						if (typeof obj[key] === "number") {
							void this.checkAndSetValueNumber(
								`LocalPulse.${pulse}.PulseInfo.${prefix}node_battery_voltage`,
								Math.round(obj[key] * 100) / 100,
								`Battery voltage of this Tibber Pulse unit`,
								"V",
								`value.voltage`,
								false,
								false,
								firstTime,
							);
						}
						break;
					// Bridge FW <1794 sends "node_uptime_ms"; FW ≥1794 renamed it to "node_uptime" (still in ms, #947).
					// Both are normalized to the same two states so the human-readable uptime keeps working.
					case "node_uptime_ms":
					case "node_uptime":
						if (typeof obj[key] === "number") {
							void this.checkAndSetValueNumber(
								`LocalPulse.${pulse}.PulseInfo.${prefix}node_uptime_ms`,
								obj[key],
								`Uptime of your Tibber Pulse in ms`,
								"ms",
								`value.interval`,
								false,
								false,
								firstTime,
							);
							void this.checkAndSetValue(
								`LocalPulse.${pulse}.PulseInfo.${prefix}node_uptime`,
								formatUptimeDuration(obj[key]),
								`Uptime of your Tibber Pulse`,
								`text`,
								false,
								false,
								firstTime,
							);
						}
						break;
					case "time_in_em0_ms":
						if (typeof obj[key] === "number") {
							void this.checkAndSetValueNumber(
								`LocalPulse.${pulse}.PulseInfo.${prefix}${key}`,
								obj[key],
								this.adapter.config.PulseList[pulse].puName,
								"ms",
								`value.interval`,
								false,
								false,
								firstTime,
							);
						}
						break;
					case "time_in_em1_ms":
						if (typeof obj[key] === "number") {
							void this.checkAndSetValueNumber(
								`LocalPulse.${pulse}.PulseInfo.${prefix}${key}`,
								obj[key],
								this.adapter.config.PulseList[pulse].puName,
								"ms",
								`value.interval`,
								false,
								false,
								firstTime,
							);
						}
						break;
					case "time_in_em2_ms":
						if (typeof obj[key] === "number") {
							void this.checkAndSetValueNumber(
								`LocalPulse.${pulse}.PulseInfo.${prefix}${key}`,
								obj[key],
								this.adapter.config.PulseList[pulse].puName,
								"ms",
								`value.interval`,
								false,
								false,
								firstTime,
							);
						}
						break;
					default:
						if (typeof obj[key] === "string") {
							void this.checkAndSetValue(
								`LocalPulse.${pulse}.PulseInfo.${prefix}${key}`,
								obj[key],
								this.adapter.config.PulseList[pulse].puName,
								`info.name`,
								false,
								false,
								firstTime,
							);
						} else if (typeof obj[key] === "boolean") {
							void this.checkAndSetValueBoolean(
								`LocalPulse.${pulse}.PulseInfo.${prefix}${key}`,
								obj[key],
								this.adapter.config.PulseList[pulse].puName,
								`indicator`,
								false,
								false,
								firstTime,
							);
						} else {
							void this.checkAndSetValueNumber(
								`LocalPulse.${pulse}.PulseInfo.${prefix}${key}`,
								obj[key],
								this.adapter.config.PulseList[pulse].puName,
								"",
								`value`,
								false,
								false,
								firstTime,
							);
						}
				}
			}
		}
	}

	/**
	 * Retrieves data as a hex string from a specified pulse device.
	 * Tries `/node_data.json` first (Bridge FW ≥1794), falls back to `/data.json` (#947).
	 *
	 * @param pulse - A number representing the index of the Pulse device in the PulseList configuration.
	 * @returns A Promise that resolves with the data as a hex string if successful.
	 * @throws {Error} Will throw an error if the HTTP request fails.
	 */
	private async getDataAsHexString(pulse: number): Promise<string> {
		const auth = `Basic ${Buffer.from(`admin:${this.adapter.config.PulseList[pulse].tibberBridgePassword}`).toString("base64")}`;
		try {
			const response = await this.axiosWithBridgeFallback<ArrayBuffer>(pulse, "data", {
				method: "GET",
				headers: {
					Authorization: auth,
				},
				responseType: "arraybuffer", // important for handling binary data
			});
			const buffer = Buffer.from(response.data);
			return buffer.toString("hex");
		} catch (error) {
			this.adapter.log.error(`An error occured during local poll of Pulse data (getDataAsHexString)`);
			throw error;
		}
	}

	/**
	 * GET against the local Bridge with endpoint fallback for FW renaming (#947).
	 * Remembers the working mode per Pulse so later polls skip the failing path.
	 *
	 * The order is derived once from the remembered mode into a local array, so concurrent polls each
	 * fall back along the path they actually tried instead of racing on the shared preference (cf.
	 * tomquist/AstraMeter#686). A 404 always means "this path doesn't exist on this firmware" → try the
	 * alternate. While no working mode is established yet (first probe or right after an OTA reset the
	 * mode), we also try the alternate on any other error, because we cannot yet trust which firmware
	 * generation answers; once a mode is established, a non-404 error is treated as a real fault
	 * (auth/network) and is not masked by switching endpoints.
	 *
	 * @param pulse - PulseList index
	 * @param kind - data or metrics
	 * @param config - axios config without url/baseURL
	 */
	private async axiosWithBridgeFallback<T>(
		pulse: number,
		kind: BridgeEndpointKind,
		config: Omit<AxiosRequestConfig, "url" | "baseURL">,
	): Promise<AxiosResponse<T>> {
		const remembered = this.bridgeEndpointMode.get(pulse);
		const modeEstablished = remembered !== undefined;
		const order: BridgeEndpointMode[] = (remembered ?? "new") === "new" ? ["new", "legacy"] : ["legacy", "new"];
		const nodeId = this.adapter.config.PulseList[pulse].tibberPulseLocalNodeId;
		const baseURL = `http://${this.adapter.config.PulseList[pulse].tibberBridgeUrl}`;
		let lastError: unknown;

		for (let i = 0; i < order.length; i++) {
			const mode = order[i];
			const isLastAttempt = i === order.length - 1;
			const endpointPath = bridgeEndpointPath(kind, mode, nodeId);
			try {
				const response = await axios.request<T>({
					timeout: BRIDGE_REQUEST_TIMEOUT_MS,
					...config,
					baseURL,
					url: endpointPath,
				});
				if (this.bridgeEndpointMode.get(pulse) !== mode) {
					this.bridgeEndpointMode.set(pulse, mode);
					this.adapter.log.info(`[tibberLocal]: Pulse ${pulse} Bridge ${kind} endpoint: ${mode} (${endpointPath})`);
				}
				return response;
			} catch (error) {
				lastError = error;
				if (isLastAttempt) {
					break;
				}
				const status = (error as { response?: { status?: number } })?.response?.status;
				if (status === 404 || !modeEstablished) {
					this.adapter.log.debug(`[tibberLocal]: ${endpointPath} failed (${status ?? "no response"}), trying alternate endpoint`);
					continue;
				}
				// Established, working endpoint returned a non-404 error → real fault, don't switch paths.
				throw error;
			}
		}
		throw lastError;
	}

	/**
	 * Extracts and parses Mode 3 energy meter messages from a hexadecimal string.
	 *
	 * @param pulse - An identifier for the pulse.
	 * @param transfer - A string representing the hexadecimal mode 3 message to be parsed.
	 * @param forceMode - An optional boolean indicating whether to force the mode (default is false).
	 */
	private extractAndParseSMLMessages(pulse: number, transfer: string, forceMode = false): void {
		/**
		 * Represents the result of parsing a pulse signal.
		 */
		interface PulseParseResult {
			/**
			 * The name or identifier of the pulse signal.
			 */
			name: string;

			/**
			 * The numeric value of the pulse.
			 */
			value: number;

			/**
			 * The unit of measurement for the pulse value (optional).
			 */
			unit?: string;
		}
		const messages = transfer.matchAll(
			/7707(0100[0-9a-fA-F].{5}?ff).{4,28}62([0-9a-fA-F]{2})52([0-9a-fA-F]{2})([0-9a-fA-F]{2})((?:[0-9a-fA-F]{2}|[0-9a-fA-F]{4}|[0-9a-fA-F]{6}|[0-9a-fA-F]{8}|[0-9a-fA-F]{10}|[0-9a-fA-F]{8}|[0-9a-fA-F]{16}))01(?=(77)|(0101)|(\n))/g,
		);
		const output: string[] = [];
		for (const match of messages) {
			const result: PulseParseResult = { name: "", value: 0 };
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
			//result.value = parseSignedHex(match[5]); // #704
			result.value = match[1] === "0100020800ff" ? parseInt(match[5], 16) : parseSignedHex(match[5]); // code 208 always unsigned !! #704
			const decimalCode = parseInt(match[2], 16);
			result.unit = findDlmsUnitByCode(decimalCode);

			const scalingFactors = { ff: 10, fe: 100, fd: 1000, fc: 10000 } as const;
			const key = match[3].toLowerCase() as keyof typeof scalingFactors;
			if (key in scalingFactors) {
				const scaleFactor = scalingFactors[key];
				result.value /= scaleFactor;
			}

			//#region *** negSignPattern
			/*
            if ("negSignPattern" in TibberConfig && this.negSignPattern.length > 2) {
				const obisCodeOb = this.obisCodesWithNames.find((item) => item.code === match[1]);
				if (obisCodeOb) {
					if (obisCodeOb.checkSign) {
						if (transfer.includes(this.negSignPattern)) {
							//this.adapter.log.debug(`negative!!!!`)
							result.value = result.value * -1;
						}
					}
				}
			}
			*/
			//#endregion

			if (result.value < -1000000000) {
				if (isDebugLogEnabled(this.adapter.log)) {
					this.adapter.log.debug(`[tibberLocal]: Result.value < -1.000.000.000 skiped!`);
					this.adapter.log.debug(JSON.stringify(result));
					this.adapter.log.debug(`[tibberLocal]: overall compliance: ${match[0]}`);
					this.adapter.log.debug(`[tibberLocal]: RAW: ${transfer}`);
				}
				continue;
			}
			if (result.value > 1000000000) {
				if (isDebugLogEnabled(this.adapter.log)) {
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
			void this.checkAndSetValueNumber(
				`LocalPulse.${pulse}.${result.name}`,
				result.value,
				this.adapter.config.PulseList[pulse].puName,
				result.unit,
				getObisStateRole(result.name) ?? `value`,
				false,
				false,
				forceMode,
			);
			if (isDebugLogEnabled(this.adapter.log)) {
				this.adapter.log.debug(`[tibberLocal]: Pulse mode 3 parse result: ${JSON.stringify(result)}`);
				const formattedMatch = match[0].replace(/(..)/g, "$1 ").trim();
				output.push(`${formatTimeWithMs(new Date())}: ${formattedMatch}\n`);
			}
		}
		if (isDebugLogEnabled(this.adapter.log) && output.length > 0) {
			this.adapter.log.debug(`[tibberLocal]: Format for https://tasmota-sml-parser.dicp.net :\n ${output.join("")}`);
		}
	}

	/**
	 * Extracts and parses plain-text (ASCII) OBIS energy meter messages from a hexadecimal string.
	 *
	 * Used for all meters that transmit their telegram as plain IEC 62056-21 / OBIS text rather than
	 * binary SML — this covers meter modes 1, 4 and 5. The hexadecimal string is converted to an ASCII
	 * string and parsed line by line to extract the name, value and unit of each measurement, which are
	 * then processed and logged.
	 *
	 * @param pulse - An identifier for the pulse.
	 * @param transfer - A string representing the hexadecimal ASCII/OBIS messages to be parsed.
	 * @param forceMode - An optional boolean indicating whether to force the mode (default is false).
	 */
	private extractAndParseAsciiMessages(pulse: number, transfer: string, forceMode = false): void {
		/**
		 * Represents the result of parsing a pulse signal.
		 */
		interface PulseParseResult {
			/**
			 * The name or identifier of the pulse signal.
			 */
			name: string;

			/**
			 * The numeric value of the pulse.
			 */
			value: number;

			/**
			 * The unit of measurement for the pulse value (optional).
			 */
			unit?: string;
		}

		const PulseParseResults: PulseParseResult[] = [];
		// example HEX strings  -  meter mode 1 e.g. for "ZPA GH305" meters
		// transfer = `2f5a50413547483330352e76322d32302e30302d470d0a0d0a02312d303a432e312e302a32353528315a504130303235313337353738290d0a312d303a312e382e302a323535283031383131362e333030322a6b5768290d0a312d303a312e382e312a323535283030303030302e303030302a6b5768290d0a312d303a312e382e322a323535283031383131362e333030322a6b5768290d0a312d303a322e382e302a323535283031393330362e303938392a6b5768290d0a312d303a31362e372e302a323535282d3030333039342a57290d0a312d303a33322e372e302a323535283233332e352a56290d0a312d303a35322e372e302a323535283233332e332a56290d0a312d303a37322e372e302a323535283233332e392a56290d0a312d303a33312e372e302a323535283030322e39382a41290d0a312d303a35312e372e302a323535283030352e33302a41290d0a312d303a37312e372e302a323535283030352e33302a41290d0a312d303a38312e372e312a323535283132302a646567290d0a312d303a38312e372e322a323535283234302a646567290d0a312d303a38312e372e342a323535283139342a646567290d0a312d303a38312e372e31352a323535283138362a646567290d0a312d303a38312e372e32362a323535283139342a646567290d0a312d303a31342e372e302a3235352835302e302a487a290d0a312d303a302e322e302a323535287665722e32302c44363841393343372c3230323030343039290d0a312d303a432e39302e322a323535284436384139334337290d0a312d303a462e462a32353528303030303030290d0a312d303a432e352e302a323535283030314337393034290d0a312d303a33362e372e302a323535282d3030303637332a57290d0a312d303a35362e372e302a323535282d3030313232322a57290d0a312d303a37362e372e302a323535282d3030313139312a57290d0a312d303a312e382e302a39362830303030392e382a6b5768290d0a312d303a312e382e302a39372830303037362e302a6b5768290d0a312d303a312e382e302a39382830303334372e342a6b5768290d0a312d303a312e382e302a39392830383136392e312a6b5768290d0a312d303a312e382e302a3130302831383131362e332a6b5768290d0a210d0a033c`;
		// transfer = `2f5a50413547483330352e76322d32302e30302d470d0a0d0a02312d303a432e312e302a32353528315a504130303235313337353738290d0a312d303a312e382e302a323535283031383138332e363136372a6b5768290d0a312d303a312e382e312a323535283030303030302e303030302a6b5768290d0a312d303a312e382e322a323535283031383138332e363136372a6b5768290d0a312d303a322e382e302a323535283031393336372e343232382a6b5768290d0a312d303a31362e372e302a323535282d3030303032362a57290d0a312d303a33322e372e302a323535283233302e312a56290d0a312d303a35322e372e302a323535283232392e302a56290d0a312d303a37322e372e302a323535283232392e382a56290d0a312d303a33312e372e302a323535283030322e30382a41290d0a312d303a35312e372e302a323535283030312e31322a41290d0a312d303a37312e372e302a323535283030322e30302a41290d0a312d303a38312e372e312a323535283132302a646567290d0a312d303a38312e372e322a323535283234302a646567290d0a312d303a38312e372e342a323535283139382a646567290d0a312d303a38312e372e31352a323535283332312a646567290d0a312d303a38312e372e32362a323535283330302a646567290d0a312d303a31342e372e302a3235352835302e302a487a290d0a312d303a302e322e302a323535287665722e32302c44363841393343372c3230323030343039290d0a312d303a432e39302e322a323535284436384139334337290d0a312d303a462e462a32353528303030303030290d0a312d303a432e352e302a323535283030314331393034290d0a312d303a33362e372e302a323535282d3030303432332a57290d0a312d303a35362e372e302a323535283030303138372a57290d0a312d303a37362e372e302a323535283030303232312a57290d0a312d303a312e382e302a39362830303030342e302a6b5768290d0a312d303a312e382e302a39372830303037392e342a6b5768290d0a312d303a312e382e302a39382830303339392e362a6b5768290d0a312d303a312e382e302a39392830383138312e352a6b5768290d0a312d303a312e382e302a3130302831383138332e362a6b5768290d0a210d0a0334`;

		// example HEX string  -  meter mode 4 e.g. for "eBZ DD3" meters
		// transfer = `2f45425a35444433325230364454415f3130370d0a312d303a302e302e302a323535283145425a30313031303033313331290d0a312d303a39362e312e302a323535283145425a30313031303033313331290d0a312d303a312e382e302a323535283030373435392e37383437313635322a6b5768290d0a312d303a312e382e312a323535283030303030312e3030332a6b5768290d0a312d303a312e382e322a323535283030373435382e3738312a6b5768290d0a312d303a322e382e302a323535283032373532312e33393931323739342a6b5768290d0a312d303a31362e372e302a323535283030303030322e36392a57290d0a312d303a33362e372e302a323535283030303133352e39352a57290d0a312d303a35362e372e302a323535283030303233392e39312a57290d0a312d303a37362e372e302a323535282d3030303337332e31372a57290d0a312d303a33322e372e302a323535283233362e312a56290d0a312d303a35322e372e302a323535283233352e372a56290d0a312d303a37322e372e302a323535283233392e312a56290d0a312d303a39362e352e302a323535283030314334313034290d0a302d303a39362e382e302a323535283036344641453235290d0a210d0a`;

		const asciTransfer = hexToAscii(transfer);
		const lines = asciTransfer.split("\r\n");
		for (const line of lines) {
			// Check if the line is not empty
			if (line.trim() !== "") {
				// Parse the line to extract name, value, and unit
				const match = line.match(/1-0:([0-9.]+)\*255\(([^*]+)\*([^*]+)\)/);
				//	1-0:1.8.2*255(007458.781*kWh)\r\n
				//	1-0:2.8.0*255(027521.39912794*kWh)\r\n

				if (match) {
					const name: string = findObisCodeName(match[1]);
					if (name.startsWith(`Found invalid OBIS-Code:`)) {
						this.adapter.log.debug(name);
						continue;
					}
					if (name.startsWith(`Found unknown OBIS-Code:`)) {
						this.adapter.log.info(name);
						continue;
					}
					const value: number = Math.round(Number(match[2]) * 10) / 10;
					const unit: string = match[3];

					// Push the parsed measurement into the measurements array
					PulseParseResults.push({ name, value, unit });
					void this.checkAndSetValueNumber(
						`LocalPulse.${pulse}.${name}`,
						value,
						this.adapter.config.PulseList[pulse].puName,
						unit,
						getObisStateRole(name) ?? `value`,
						false,
						false,
						forceMode,
					);
				}
			}
		}
		if (isDebugLogEnabled(this.adapter.log)) {
			this.adapter.log.debug(`[tibberLocal]: Pulse ASCII/OBIS (mode 1/4/5) parse result: ${JSON.stringify(PulseParseResults)}`);
		}
	}

	/**
	 * Validates a Unix timestamp and converts it to a German date-time string.
	 *
	 * @param n - A number representing the Unix timestamp to validate and convert.
	 * @returns A string representing the date-time in German format if the timestamp is valid, otherwise returns false.
	 */
	private isValidUnixTimestampAndConvert(n: number): false | string {
		// Typüberprüfung und Bereichsüberprüfung (optional)
		const currentTime = Math.floor(Date.now() / 1000);
		if (typeof n !== "number" || n < 0 || n > currentTime || !Number.isInteger(n)) {
			return false;
		}
		// convert to German format
		const date = new Date(n * 1000);
		return date.toLocaleString("de-DE"); // WiP: use system string instead of always German; use date-fns
	}
}

/**
 * Converts a hexadecimal string to its ASCII representation.
 * This method takes a hexadecimal string as input and converts each pair of hexadecimal digits to their corresponding ASCII character, constructing the resulting ASCII string.
 *
 * @param hex - A string representing the hexadecimal values to be converted.
 * @returns A string containing the ASCII representation of the hexadecimal input.
 */
function hexToAscii(hex: string): string {
	let str = "";
	for (let i = 0; i < hex.length; i += 2) {
		str += String.fromCharCode(parseInt(hex.substring(i, i + 2), 16));
	}
	return str;
}

/**
 * Parses a signed hexadecimal string and returns the corresponding number.
 *
 * @param hexStr - A string representing the hexadecimal value to parse.
 * @returns A number representing the signed integer value of the hexadecimal input.
 */
function parseSignedHex(hexStr: string): number {
	let num = BigInt(`0x${hexStr}`);
	const bitLength = hexStr.length * 4;
	if (bitLength <= 4) {
		// Behandlung als 4-Bit-Zahl
		if (num > 0x7) {
			num = num - 0x1n;
		}
	} else if (bitLength <= 8) {
		// Behandlung als 8-Bit-Zahl
		if (num > 0x7f) {
			num = num - 0x100n;
		}
	} else if (bitLength <= 16) {
		// Behandlung als 16-Bit-Zahl
		if (num > 0x7fff) {
			num = num - 0x10000n;
		}
	} else if (bitLength <= 24) {
		// Behandlung als 16-Bit-Zahl
		if (num > 0x7fffff) {
			num = num - 0x1000000n;
		}
	} else if (bitLength <= 32) {
		// Behandlung als 32-Bit-Zahl
		if (num > 0x7fffffff) {
			num = num - 0x100000000n;
		}
	} else {
		// Behandlung als 64-Bit-Zahl
		if (num > 0x7fffffffffffffffn) {
			num = num - 0x10000000000000000n;
		}
	}
	return Number(num.toString());
}

/**
 * Finds the DLMS unit corresponding to a given decimal code.
 *
 * @param decimalCode - A number representing the DLMS code to look up.
 * @returns A string representing the unit associated with the DLMS code, or an empty string if the code is not found.
 */
function findDlmsUnitByCode(decimalCode: number): string {
	/* Static lookup table */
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

/**
 * Known Pulse OBIS codes and their ioBroker state names.
 * https://github.com/Apollon77/smartmeter-obis/blob/master/lib/ObisNames.js
 */
const obisCodesWithNames: { code: string; name: string; checkSign?: boolean }[] = [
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

/**
 * Returns the unique OBIS state names known to the local Pulse parser.
 */
export function listObisCodeNames(): string[] {
	return [...new Set(obisCodesWithNames.map(item => item.name))];
}

/**
 * Finds the name corresponding to a given OBIS code.
 *
 * @param code - A string representing the OBIS code to look up.
 * @returns A string representing the name associated with the OBIS code, or "Unknown" if the code is not found.
 */
function findObisCodeName(code: string): string {
	// Check if the provided OBIS code is valid
	if (!isValidObisCode(code)) {
		return `Found invalid OBIS-Code: ${code}`;
	}
	const found = obisCodesWithNames.find(item => item.code === code);
	return found ? found.name : `Found unknown OBIS-Code: ${code}`;
}

/**
 * Checks if the provided OBIS code is valid.
 *
 * This function verifies whether a given OBIS code conforms to one of two possible formats:
 * - Hexadecimal format: exactly 12 hexadecimal characters.
 * - Decimal format: three groups of digits separated by dots.
 *
 * @param code - The OBIS code to be validated.
 * @returns Returns true if the code matches either the hexadecimal or decimal format, false otherwise.
 */
function isValidObisCode(code: string): boolean {
	// Regex for hexadecimal format: exactly 12 hexadecimal characters
	const hexRegex = /^[0-9a-f]{12}$/;
	// Regex for decimal format: three groups of digits separated by dots
	const decRegex = /^\d{1,2}\.\d\.\d{1,2}$/;
	// Check if the code matches either of the two formats
	return hexRegex.test(code) || decRegex.test(code);
}
