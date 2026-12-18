/**
 * Reset of stale instantaneous power values after a connection loss (e.g. power or internet outage).
 *
 * When the local Pulse poll or the Tibber live feed stops delivering data, the last received values
 * would otherwise stay in the states forever. A {@link StaleValueReset} watches one data source and,
 * once no new data has arrived for the timeout, sets the instantaneous measurement states to `null`
 * exactly once. The next received data makes them current again.
 */

import type * as utils from "@iobroker/adapter-core";

/** Time without new data after which instantaneous values are considered stale (Christian: "about one minute"). */
export const STALE_VALUES_TIMEOUT_MS = 60_000;

/**
 * Margin added to the local poll interval: Bridge request timeout (10 s) plus 5 s.
 * With the default 2 s poll interval the timeout stays at {@link STALE_VALUES_TIMEOUT_MS}.
 */
export const LOCAL_POLL_STALE_MARGIN_MS = 15_000;

/** How often the stale check runs. */
export const STALE_VALUES_CHECK_INTERVAL_MS = 5_000;

/**
 * Instantaneous measurement states of a local Pulse (`LocalPulse.<n>.<name>`).
 * Cumulative energy counters (Import_total*, Export_total*) and the raw `SMLDataHEX` are not listed.
 */
export const LOCAL_PULSE_INSTANT_STATES: readonly string[] = [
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

/**
 * Instantaneous measurement states of the Tibber live feed (`Homes.<homeId>.LiveMeasurement.<name>`).
 * Meter readings (lastMeter*), accumulated values, cost/reward, min/average/max since midnight,
 * timestamp, currency and signalStrength are not listed.
 */
export const LIVE_FEED_INSTANT_STATES: readonly string[] = [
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

/**
 * Timeout for a local Pulse poll: at least {@link STALE_VALUES_TIMEOUT_MS}, and longer than the
 * configured poll interval so a slow poll interval (admin allows up to 100 s) never causes a reset
 * during normal operation.
 *
 * @param pollIntervalMs - Configured local poll interval in ms.
 * @returns Timeout in ms.
 */
export function staleTimeoutForPollInterval(pollIntervalMs: number): number {
	const interval = Number.isFinite(pollIntervalMs) && pollIntervalMs > 0 ? pollIntervalMs : 0;
	// one poll interval plus the Bridge request timeout (10 s) and some margin
	return Math.max(STALE_VALUES_TIMEOUT_MS, interval + LOCAL_POLL_STALE_MARGIN_MS);
}

/**
 * Watches one data source (one local Pulse or one live feed) and resets its instantaneous states
 * to `null` once when no new data arrived for the timeout.
 */
export class StaleValueReset {
	private readonly adapter: utils.AdapterInstance;
	private readonly stateIds: string[];
	private readonly timeoutMs: number;
	private readonly label: string;
	/** Time of the last received data, or of the start of the watch if nothing was received yet. */
	private lastDataAt: number;
	/** true after the reset was done for the current gap - prevents writing null again every check. */
	private resetDone = false;
	private timer: ioBroker.Interval | undefined;
	private stopped = false;

	/**
	 * @param adapter - ioBroker adapter instance
	 * @param stateIds - Relative ids of the instantaneous states of this source
	 * @param timeoutMs - Time without new data after which the states are reset
	 * @param label - Name of the source for log messages
	 */
	constructor(adapter: utils.AdapterInstance, stateIds: string[], timeoutMs: number, label: string) {
		this.adapter = adapter;
		this.stateIds = stateIds;
		this.timeoutMs = timeoutMs;
		this.label = label;
		this.lastDataAt = Date.now();
	}

	/**
	 * Starts the periodic stale check. Must be called when the data source is set up, so that values
	 * left over from a previous adapter run are reset as well if no data arrives after the start.
	 */
	start(): void {
		if (this.timer !== undefined || this.stopped) {
			return;
		}
		this.lastDataAt = Date.now();
		this.timer = this.adapter.setInterval(() => {
			void this.check();
		}, STALE_VALUES_CHECK_INTERVAL_MS);
		// do not keep the process alive just for this check (relevant for tests)
		(this.timer as unknown as { unref?: () => void } | undefined)?.unref?.();
	}

	/** Stops the periodic stale check (adapter unload). */
	stop(): void {
		this.stopped = true;
		if (this.timer !== undefined) {
			this.adapter.clearInterval(this.timer);
			this.timer = undefined;
		}
	}

	/** Call whenever new data from this source was received successfully. */
	noteDataReceived(): void {
		this.lastDataAt = Date.now();
		this.resetDone = false;
	}

	/**
	 * Resets the instantaneous states to `null` if no data arrived for the timeout and the reset was
	 * not done yet for this gap. Only existing states whose value is not already `null` are written.
	 *
	 * @param now - Current time in ms (injectable for tests).
	 * @returns The ids of the states that were reset.
	 */
	async check(now: number = Date.now()): Promise<string[]> {
		if (this.stopped || this.resetDone || now - this.lastDataAt < this.timeoutMs) {
			return [];
		}
		this.resetDone = true;
		const checkedAt = this.lastDataAt;
		const reset: string[] = [];
		for (const id of this.stateIds) {
			try {
				const state = await this.adapter.getStateAsync(id);
				if (!state || state.val === null || state.val === undefined) {
					continue;
				}
				// new data arrived while we were reading - do not overwrite fresh values
				if (this.lastDataAt !== checkedAt) {
					return reset;
				}
				await this.adapter.setStateAsync(id, { val: null, ack: true });
				reset.push(id);
			} catch (error) {
				this.adapter.log.debug(`[staleValues]: could not reset ${id}: ${(error as Error).message}`);
			}
		}
		if (reset.length > 0) {
			this.adapter.log.info(
				`[staleValues]: no new data from ${this.label} for ${Math.round((now - checkedAt) / 1000)} s - reset ${reset.length} instantaneous value(s) to null`,
			);
		}
		return reset;
	}
}
