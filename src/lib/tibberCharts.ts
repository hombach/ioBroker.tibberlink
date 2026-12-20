import type * as utils from "@iobroker/adapter-core";
import { addHours, addMinutes, differenceInMinutes, isAfter, isBefore, parseIsoDate, subHours } from "./dateUtils.js";
import type { IPrice } from "tibber-api";
import { enCalcType, ProjectUtils, type IHomeInfo } from "./projectUtils.js";

// https://echarts.apache.org/examples/en/index.html
// https://github.com/MyHomeMyData/ioBroker.flexcharts

//WiP
/**
 * One slot of a calculator channel's OutputJSON schedule.
 */
export interface ICalculationOutput {
	/** Hour index of the slot. */
	hour: number;
	/** ISO start time of the slot. */
	startsAt: string;
	/** Total price of the slot. */
	total: number;
	/** Whether the channel output is active in this slot. */
	output: boolean;
}
//WiP

/**
 * TibberCalculator
 */
export class TibberCharts extends ProjectUtils {
	/**
	 * constructor
	 *
	 * @param adapter - ioBroker adapter instance
	 */
	constructor(adapter: utils.AdapterInstance) {
		super(adapter);
	}

	/**
	 * updates FlexChart JSONs of all homes
	 *
	 * @param homeInfoList - homeInfo list object
	 * @returns Promise<void> - Resolves when the price data is successfully fetched and updated.
	 */
	async generateFlexChartJSONAllHomes(homeInfoList: IHomeInfo[]): Promise<void> {
		for (const curHomeInfo of homeInfoList) {
			if (!curHomeInfo.PriceDataPollActive) {
				continue;
			}
			await this.generateFlexChartJSON(curHomeInfo.ID);
		}
	}

	/**
	 * Generates and writes the FlexCharts JSON string for a single home.
	 * Merges today's and tomorrow's prices, applies the configured past/future cut-off window,
	 * injects the time-series data into the chart template, and optionally overlays active
	 * calculator channel mark-areas. Writes the result to `Homes.<homeID>.PricesTotal.jsonFlexCharts`.
	 *
	 * @param homeID - ID of the home whose chart JSON should be generated.
	 * @returns Resolves when the chart state has been updated.
	 */
	private async generateFlexChartJSON(homeID: string): Promise<void> {
		try {
			const exPricesToday: IPrice[] = parseJsonArray<IPrice>(await this.getStateValue(`Homes.${homeID}.PricesToday.json`));
			const exPricesTomorrow: IPrice[] = parseJsonArray<IPrice>(await this.getStateValue(`Homes.${homeID}.PricesTomorrow.json`));
			let mergedPrices: IPrice[] = exPricesToday;
			if (exPricesTomorrow.length !== 0) {
				mergedPrices = [...exPricesToday, ...exPricesTomorrow];
			}

			if (typeof this.adapter.config.FlexGraphPastCutOff === "number" && typeof this.adapter.config.FlexGraphFutureCutOff === "number") {
				const now = new Date();
				const pastCutoff = subHours(now, this.adapter.config.FlexGraphPastCutOff + 1);
				const futureCutoff = addHours(now, this.adapter.config.FlexGraphFutureCutOff - 1);

				mergedPrices = mergedPrices.filter(price => {
					// WiPconst priceTime = parseIsoDate(price.startsAt)
					const priceTime = parseIsoDate(price.startsAt ?? "");
					return isAfter(priceTime, pastCutoff) && isBefore(priceTime, futureCutoff);
				});
			}

			if (mergedPrices.length === 0) {
				this.adapter.log.debug(`[tibberCharts]: no price data yet for home ${homeID}, skip FlexChart generation`);
				return;
			}

			// double last item and raise time by one 15 minute block
			const lastItem = mergedPrices[mergedPrices.length - 1];
			//WiP const lastStartsAt = new Date(lastItem.startsAt);
			const lastStartsAt = new Date(lastItem.startsAt ?? "");
			const newStartsAt = addMinutes(lastStartsAt, 15);
			const duplicatedItem = {
				...lastItem,
				startsAt: newStartsAt.toISOString(),
			};
			mergedPrices.push(duplicatedItem);

			// build data-series
			// WiP const timeSeriesData = mergedPrices.map(item => [new Date(item.startsAt).getTime(), item.total]);
			const timeSeriesData = mergedPrices.map(item => [new Date(item.startsAt ?? "").getTime(), item.total]);

			let jsonFlexCharts = this.adapter.config.FlexGraphJSON || "";
			if (jsonFlexCharts) {
				jsonFlexCharts = jsonFlexCharts.replace("%%seriesData%%", JSON.stringify(timeSeriesData));
				if (this.adapter.config.UseCalculator && jsonFlexCharts.includes("%%CalcChannelsData%%")) {
					const allowedTypes = [
						enCalcType.BestCost,
						enCalcType.BestCostLTF,
						enCalcType.BestSingleHours,
						enCalcType.BestSingleHoursLTF,
						enCalcType.BestHoursBlock,
						enCalcType.BestHoursBlockLTF,
						enCalcType.BestPercentage,
						enCalcType.BestPercentageLTF,
						enCalcType.SmartBatteryBuffer,
						enCalcType.SmartBatteryBufferLTF,
					]; // list of supported channel types
					// The channel number is taken from the position in CalculatorList here: chChannelID is only set by the
					// first calculator run, which runs in parallel on adapter start - without it the chart read
					// "Calculations.undefined.OutputJSON" and failed with "Cannot read properties of null".
					const calculatorList = Array.isArray(this.adapter.config.CalculatorList) ? this.adapter.config.CalculatorList : [];
					const filteredCalcChannels = calculatorList
						.map((entry, index) => ({
							...entry, // all existing fields
							chChannelID: String(index),
							markAreaY1: 0.15, // new field for output 1
							markAreaY2: 0.16, // new field for output 2
						}))
						.filter(entry => entry.chActive && entry.chHomeID === homeID && allowedTypes.includes(entry.chType));

					let calcChannelsData = "";
					// WiP const maxVisibleY = Math.max(...mergedPrices.map(item => item.total)); // highest price in chart
					const maxVisibleY = Math.max(...mergedPrices.map(item => item.total ?? 0)); // highest price in chart
					const maxMarkAreaY = maxVisibleY * 0.95;

					if (filteredCalcChannels.length > 0) {
						this.adapter.log.debug(`[tibberCharts]: found ${filteredCalcChannels.length} channels to potentialy draw FlexCharts`);

						let entryCount = 0;
						for (const entry of filteredCalcChannels) {
							if (!entry.chGraphEnabled) {
								continue;
							}
							entryCount++;
							// WiP
							entry.markAreaY1 = (maxMarkAreaY / filteredCalcChannels.length) * (filteredCalcChannels.length + 1 - entryCount);
							entry.markAreaY2 = (maxMarkAreaY / filteredCalcChannels.length) * (filteredCalcChannels.length + 1.35 - entryCount);
							// WiP
							this.adapter.log.debug(`[tibberCharts]: found channel ${entry.chName} to draw FlexCharts`);
							// WiP const jsonOutput = JSON.parse(await this.getStateValue(`Homes.${homeID}.Calculations.${entry.chChannelID}.OutputJSON`));
							const jsonOutput = parseCalculationOutput(await this.getStateValue(`Homes.${homeID}.Calculations.${entry.chChannelID}.OutputJSON`));
							// WiP const filteredData = jsonOutput.filter(entry => entry.output); // only output = true
							const filteredData = jsonOutput.filter(entry => entry.output); // only output = true
							const markAreaItemStylePart = entry.chGraphColor ? `, itemStyle: { color: "${entry.chGraphColor}" }` : "";

							let startIndex = 0;
							for (let i = 1; i <= filteredData.length; i++) {
								// test for connected time blocks?
								const current = filteredData[i - 1];
								const next = filteredData[i];
								const isContinuous = next && differenceInMinutes(parseIsoDate(next.startsAt), parseIsoDate(current.startsAt)) === 15;
								if (!isContinuous || i === filteredData.length) {
									// end of block or last iteration
									const startTime = parseIsoDate(filteredData[startIndex].startsAt);
									const endTime = addMinutes(parseIsoDate(current.startsAt), 15);
									switch (entry.chType) {
										case enCalcType.BestCost:
										case enCalcType.BestCostLTF:
											calcChannelsData += `[{name: "${entry.chName}", xAxis: ${startTime.getTime()}${markAreaItemStylePart}}, {xAxis: ${endTime.getTime()}, yAxis: ${entry.chTriggerPrice}}],\n`;
											break;
										case enCalcType.SmartBatteryBuffer:
										case enCalcType.SmartBatteryBufferLTF:
											calcChannelsData += `[{name: "${entry.chName}", xAxis: ${startTime.getTime()}${markAreaItemStylePart}}, {xAxis: ${endTime.getTime()}, yAxis: ${entry.markAreaY1}}],\n`;
											break;
										default:
											calcChannelsData += `[{name: "${entry.chName}", xAxis: ${startTime.getTime()}${markAreaItemStylePart}}, {xAxis: ${endTime.getTime()}, yAxis: ${entry.markAreaY1}}],\n`;
									}
									startIndex = i; // start next group
								}
							}
							if (entry.chType === enCalcType.SmartBatteryBuffer || entry.chType === enCalcType.SmartBatteryBufferLTF) {
								this.adapter.log.debug(
									`[tibberCharts]: channel ${entry.chName} is of type SmartBatteryBuffer, additional handling may be required`,
								);
								const jsonOutput2 = parseCalculationOutput(
									await this.getStateValue(`Homes.${homeID}.Calculations.${entry.chChannelID}.OutputJSON2`),
								);
								const filteredData2 = jsonOutput2.filter((entry: { output: boolean }) => entry.output);
								const markAreaItemStylePart2 = entry.chGraphColor2 ? `, itemStyle: { color: "${entry.chGraphColor2}" }` : "";

								let startIndex2 = 0;
								for (let j = 1; j <= filteredData2.length; j++) {
									// test for connected time blocks?
									const current = filteredData2[j - 1];
									const next = filteredData2[j];
									const isContinuous = next && differenceInMinutes(parseIsoDate(next.startsAt), parseIsoDate(current.startsAt)) === 15;
									if (!isContinuous || j === filteredData2.length) {
										// end of block or last iteration
										const startTime = parseIsoDate(filteredData2[startIndex2].startsAt);
										const endTime = addMinutes(parseIsoDate(current.startsAt), 15);
										calcChannelsData += `[{name: "${entry.chGraphName2}", xAxis: ${startTime.getTime()}${markAreaItemStylePart2}}, {xAxis: ${endTime.getTime()}, yAxis: ${entry.markAreaY2}}],\n`;
										startIndex2 = j;
									}
								}
							}
						}
					}
					if (calcChannelsData == "") {
						calcChannelsData = `[{xAxis: ""}, {xAxis: ""}]`;
					}
					jsonFlexCharts = jsonFlexCharts.replace("%%CalcChannelsData%%", calcChannelsData);
				} else if (jsonFlexCharts.includes("%%CalcChannelsData%%")) {
					jsonFlexCharts = jsonFlexCharts.replace("%%CalcChannelsData%%", `[{xAxis: ""}, {xAxis: ""}]`);
				}
			}

			void this.checkAndSetValue(
				`Homes.${homeID}.PricesTotal.jsonFlexCharts`,
				jsonFlexCharts,
				"JSON string to be used for FlexCharts adapter for Apache ECharts",
				"json",
			);
		} catch (error: unknown) {
			this.adapter.log.error(this.generateErrorMessage(error, `generate FlexChart JSON `));
		}
	}
}

/**
 * Parses a calculator OutputJSON state value. A missing (null), empty or invalid value results in an empty
 * list, e.g. before the first calculator run of a new channel.
 *
 * @param value - Raw state value (JSON string or null).
 * @returns The calculation output entries, or an empty array.
 */
export function parseCalculationOutput(value: unknown): ICalculationOutput[] {
	return parseJsonArray<ICalculationOutput>(value);
}

/**
 * Parses a JSON array state value. A missing (null), empty or invalid value results in an empty list.
 *
 * @param value - Raw state value (JSON string or null).
 * @returns The parsed array, or an empty array.
 */
function parseJsonArray<T>(value: unknown): T[] {
	if (typeof value !== "string" || value.trim() === "") {
		return [];
	}
	try {
		const parsed: unknown = JSON.parse(value);
		return Array.isArray(parsed) ? (parsed as T[]) : [];
	} catch {
		return [];
	}
}
