// This file extends the AdapterConfig type from "@types/iobroker"
import { enCalcType } from "./lib/projectUtils";

// Augment the globally declared type ioBroker.AdapterConfig
declare global {
	namespace ioBroker {
		interface AdapterConfig {
			TibberAPIToken: string;
			HomesList: [
				{
					feedActive: boolean;
					priceDataPollActive: boolean;
					homeID: string;
					statsActive: boolean;
					numberConsHourly: number;
					numberConsDaily: number;
					numberConsWeekly: number;
					numberConsMonthly: number;
					numberConsAnnual: number;
				},
			];
			ProductionDataActive: boolean;
			/**
			 * Store the account owner's personal data (name, e-mail, phone, address) as Homes.<homeId>.Owner.* states (#1020).
			 * Missing = off. Not listed in the io-package.json native defaults on purpose, so a missing key can be told
			 * apart from an explicit false by the one-time startup check (see src/lib/ownerData.ts).
			 */
			StoreOwnerData?: boolean;
			PriceHistoryActive: boolean;
			PriceHistoryDays: number;
			FeedConfigLastMeterConsumption: boolean;
			FeedConfigAccumulatedConsumption: boolean;
			FeedConfigAccumulatedProduction: boolean;
			FeedConfigAccumulatedConsumptionLastHour: boolean;
			FeedConfigAccumulatedProductionLastHour: boolean;
			FeedConfigAccumulatedCost: boolean;
			FeedConfigAccumulatedReward: boolean;
			FeedConfigCurrency: boolean;
			FeedConfigMinPower: boolean;
			FeedConfigAveragePower: boolean;
			FeedConfigMaxPower: boolean;
			FeedConfigMinPowerProduction: boolean;
			FeedConfigMaxPowerProduction: boolean;
			FeedConfigLastMeterProduction: boolean;
			FeedConfigPowerFactor: boolean;
			FeedConfigPowerReactive: boolean;
			FeedConfigPowerProductionReactive: boolean;
			FeedConfigVoltagePhase1: boolean;
			FeedConfigVoltagePhase2: boolean;
			FeedConfigVoltagePhase3: boolean;
			FeedConfigCurrentL1: boolean;
			FeedConfigCurrentL2: boolean;
			FeedConfigCurrentL3: boolean;
			FeedConfigSignalStrength: boolean;
			UseCalculator: boolean;
			/** Resend calculator outputs on every run, even if the confirmed value did not change (keep-alive). */
			CalculatorResendOutputs: boolean;
			UseLocalPulseData: boolean;
			CalculatorList: [
				{
					chHomeID: string;
					chChannelID: string;
					chType: enCalcType;
					chName: string;
					chActive: boolean;
					chTargetState: string;
					chValueOn: string;
					chValueOff: string;
					chTargetState2: string;
					chValueOn2: string;
					chValueOff2: string;
					chTriggerPrice: number;
					chAmountHours: number;
					chExtendPlateau: boolean;
					chStartTime: Date;
					chStopTime: Date;
					chRepeatDays: number;
					chEfficiencyLoss: number;
					chPercentage: number;
					chGraphEnabled: boolean;
					chGraphColor: string;
					chGraphName2: string;
					chGraphColor2: string;
				},
			];
			PulseList: [
				{
					puName: string;
					tibberBridgeUrl: string;
					tibberBridgePassword: string;
					tibberPulseLocalNodeId: number;
					tibberBridgeRawDataInterval: number;
				},
			];
			FlexGraphJSON: string;
			FlexGraphPastCutOff: number;
			FlexGraphFutureCutOff: number;
			TibberClientId: string;
			TibberClientSecret: string;
			TibberAuthCode: string;
			TibberDataApiInterval: number;
		}
	}
}

// this is required so the above AdapterConfig is found by TypeScript / type checking
export {};
