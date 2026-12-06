"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.TibberCalculator = void 0;
exports.checkQuarterMatch = checkQuarterMatch;
exports.convertValue = convertValue;
exports.parsePriceArray = parsePriceArray;
const date_fns_1 = require("date-fns");
const projectUtils_js_1 = require("./projectUtils.js");
class TibberCalculator extends projectUtils_js_1.ProjectUtils {
    numBestCost;
    numBestSingleHours;
    numBestHoursBlock;
    numBestCostLTF;
    numBestSingleHoursLTF;
    numBestHoursBlockLTF;
    numSmartBatteryBuffer;
    numBestPercentage;
    numBestPercentageLTF;
    numSmartBatteryBufferLTF;
    constructor(adapter) {
        super(adapter);
        this.numBestCost = 0;
        this.numBestSingleHours = 0;
        this.numBestHoursBlock = 0;
        this.numBestCostLTF = 0;
        this.numBestSingleHoursLTF = 0;
        this.numBestHoursBlockLTF = 0;
        this.numSmartBatteryBuffer = 0;
        this.numBestPercentage = 0;
        this.numBestPercentageLTF = 0;
        this.numSmartBatteryBufferLTF = 0;
    }
    initStats() {
        this.numBestCost = 0;
        this.numBestSingleHours = 0;
        this.numBestHoursBlock = 0;
        this.numBestCostLTF = 0;
        this.numBestSingleHoursLTF = 0;
        this.numBestHoursBlockLTF = 0;
        this.numSmartBatteryBuffer = 0;
        this.numBestPercentage = 0;
        this.numBestPercentageLTF = 0;
        this.numSmartBatteryBufferLTF = 0;
    }
    increaseStatsValueByOne(type) {
        switch (type) {
            case projectUtils_js_1.enCalcType.BestCost:
                this.numBestCost++;
                break;
            case projectUtils_js_1.enCalcType.BestSingleHours:
                this.numBestSingleHours++;
                break;
            case projectUtils_js_1.enCalcType.BestHoursBlock:
                this.numBestHoursBlock++;
                break;
            case projectUtils_js_1.enCalcType.BestCostLTF:
                this.numBestCostLTF++;
                break;
            case projectUtils_js_1.enCalcType.BestSingleHoursLTF:
                this.numBestSingleHoursLTF++;
                break;
            case projectUtils_js_1.enCalcType.BestHoursBlockLTF:
                this.numBestHoursBlockLTF++;
                break;
            case projectUtils_js_1.enCalcType.SmartBatteryBuffer:
                this.numSmartBatteryBuffer++;
                break;
            case projectUtils_js_1.enCalcType.BestPercentage:
                this.numBestPercentage++;
                break;
            case projectUtils_js_1.enCalcType.BestPercentageLTF:
                this.numBestPercentageLTF++;
                break;
            case projectUtils_js_1.enCalcType.SmartBatteryBufferLTF:
                this.numSmartBatteryBufferLTF++;
        }
    }
    async setupCalculatorStates(homeId, channel) {
        try {
            const channelConfig = this.adapter.config.CalculatorList[channel];
            if (channelConfig.chName === undefined) {
                channelConfig.chName = `Channel Name`;
            }
            const typeDesc = (0, projectUtils_js_1.getCalcTypeDescription)(channelConfig.chType);
            await this.adapter.setObjectNotExistsAsync(`Homes.${homeId}.Calculations.${channel}`, {
                type: "channel",
                common: {
                    name: channelConfig.chName,
                    desc: `type: ${typeDesc}`,
                },
                native: {},
            });
            if (channelConfig.chActive === undefined) {
                channelConfig.chActive = false;
            }
            await this.checkAndSetValueBoolean(`Homes.${homeId}.Calculations.${channel}.Active`, channelConfig.chActive, `Whether the calculation channel is active`, `switch.enable`, true, true);
            const rawActive = await this.getStateValue(`Homes.${homeId}.Calculations.${channel}.Active`);
            const valueActive = (0, projectUtils_js_1.toBoolean)(rawActive);
            if (valueActive !== undefined) {
                if (typeof rawActive !== "boolean") {
                    await this.adapter.setState(`Homes.${homeId}.Calculations.${channel}.Active`, valueActive, true);
                }
                channelConfig.chActive = valueActive;
                this.adapter.log.debug(`[tibberCalculator]: setup settings state in home: ${homeId} - channel: ${channel}-${channelConfig.chName} - set to Active: ${channelConfig.chActive}`);
            }
            else {
                this.adapter.log.debug(`[tibberCalculator]: wrong type for chActive: ${rawActive}`);
            }
            switch (channelConfig.chType) {
                case projectUtils_js_1.enCalcType.BestCost:
                    await this.deleteLTFInputs(homeId, channel);
                    await this.adapter.delObjectAsync(`Homes.${homeId}.Calculations.${channel}.AmountHours`);
                    await this.adapter.delObjectAsync(`Homes.${homeId}.Calculations.${channel}.EfficiencyLoss`);
                    await this.adapter.delObjectAsync(`Homes.${homeId}.Calculations.${channel}.AverageTotalCost`);
                    await this.deleteBlockOutputs(homeId, channel);
                    await this.adapter.delObjectAsync(`Homes.${homeId}.Calculations.${channel}.Percentage`);
                    await this.setup_chTriggerPrice(homeId, channel);
                    await this.adapter.delObjectAsync(`Homes.${homeId}.Calculations.${channel}.Output2`);
                    await this.adapter.delObjectAsync(`Homes.${homeId}.Calculations.${channel}.OutputJSON2`);
                    await this.setup_chOutput(homeId, channel);
                    await this.setup_chOutputJSON(homeId, channel);
                    break;
                case projectUtils_js_1.enCalcType.BestSingleHours:
                    await this.deleteLTFInputs(homeId, channel);
                    await this.adapter.delObjectAsync(`Homes.${homeId}.Calculations.${channel}.TriggerPrice`);
                    await this.adapter.delObjectAsync(`Homes.${homeId}.Calculations.${channel}.EfficiencyLoss`);
                    await this.adapter.delObjectAsync(`Homes.${homeId}.Calculations.${channel}.AverageTotalCost`);
                    await this.deleteBlockOutputs(homeId, channel);
                    await this.adapter.delObjectAsync(`Homes.${homeId}.Calculations.${channel}.Percentage`);
                    await this.setup_chAmountHours(homeId, channel);
                    await this.adapter.delObjectAsync(`Homes.${homeId}.Calculations.${channel}.Output2`);
                    await this.adapter.delObjectAsync(`Homes.${homeId}.Calculations.${channel}.OutputJSON2`);
                    await this.setup_chOutput(homeId, channel);
                    await this.setup_chOutputJSON(homeId, channel);
                    break;
                case projectUtils_js_1.enCalcType.BestHoursBlock:
                    await this.deleteLTFInputs(homeId, channel);
                    await this.adapter.delObjectAsync(`Homes.${homeId}.Calculations.${channel}.TriggerPrice`);
                    await this.adapter.delObjectAsync(`Homes.${homeId}.Calculations.${channel}.EfficiencyLoss`);
                    await this.adapter.delObjectAsync(`Homes.${homeId}.Calculations.${channel}.Percentage`);
                    await this.setup_chAmountHours(homeId, channel);
                    await this.setup_chAverageTotalCost(homeId, channel);
                    await this.setup_chBlockStartFullHour(homeId, channel);
                    await this.setup_chBlockEndFullHour(homeId, channel);
                    await this.setup_chBlockStart(homeId, channel);
                    await this.setup_chBlockEnd(homeId, channel);
                    await this.adapter.delObjectAsync(`Homes.${homeId}.Calculations.${channel}.Output2`);
                    await this.adapter.delObjectAsync(`Homes.${homeId}.Calculations.${channel}.OutputJSON2`);
                    await this.setup_chOutput(homeId, channel);
                    await this.setup_chOutputJSON(homeId, channel);
                    break;
                case projectUtils_js_1.enCalcType.BestCostLTF:
                    await this.adapter.delObjectAsync(`Homes.${homeId}.Calculations.${channel}.AmountHours`);
                    await this.adapter.delObjectAsync(`Homes.${homeId}.Calculations.${channel}.EfficiencyLoss`);
                    await this.adapter.delObjectAsync(`Homes.${homeId}.Calculations.${channel}.AverageTotalCost`);
                    await this.deleteBlockOutputs(homeId, channel);
                    await this.adapter.delObjectAsync(`Homes.${homeId}.Calculations.${channel}.Percentage`);
                    await this.setupLTFInputs(homeId, channel);
                    await this.setup_chTriggerPrice(homeId, channel);
                    await this.adapter.delObjectAsync(`Homes.${homeId}.Calculations.${channel}.Output2`);
                    await this.adapter.delObjectAsync(`Homes.${homeId}.Calculations.${channel}.OutputJSON2`);
                    await this.setup_chOutput(homeId, channel);
                    await this.setup_chOutputJSON(homeId, channel);
                    break;
                case projectUtils_js_1.enCalcType.BestSingleHoursLTF:
                    await this.adapter.delObjectAsync(`Homes.${homeId}.Calculations.${channel}.TriggerPrice`);
                    await this.adapter.delObjectAsync(`Homes.${homeId}.Calculations.${channel}.EfficiencyLoss`);
                    await this.adapter.delObjectAsync(`Homes.${homeId}.Calculations.${channel}.AverageTotalCost`);
                    await this.deleteBlockOutputs(homeId, channel);
                    await this.adapter.delObjectAsync(`Homes.${homeId}.Calculations.${channel}.Percentage`);
                    await this.setupLTFInputs(homeId, channel);
                    await this.setup_chAmountHours(homeId, channel);
                    await this.adapter.delObjectAsync(`Homes.${homeId}.Calculations.${channel}.Output2`);
                    await this.adapter.delObjectAsync(`Homes.${homeId}.Calculations.${channel}.OutputJSON2`);
                    await this.setup_chOutput(homeId, channel);
                    await this.setup_chOutputJSON(homeId, channel);
                    break;
                case projectUtils_js_1.enCalcType.BestHoursBlockLTF:
                    await this.adapter.delObjectAsync(`Homes.${homeId}.Calculations.${channel}.TriggerPrice`);
                    await this.adapter.delObjectAsync(`Homes.${homeId}.Calculations.${channel}.EfficiencyLoss`);
                    await this.adapter.delObjectAsync(`Homes.${homeId}.Calculations.${channel}.Percentage`);
                    await this.setupLTFInputs(homeId, channel);
                    await this.setup_chAmountHours(homeId, channel);
                    await this.setup_chAverageTotalCost(homeId, channel);
                    await this.setup_chBlockStartFullHour(homeId, channel);
                    await this.setup_chBlockEndFullHour(homeId, channel);
                    await this.setup_chBlockStart(homeId, channel);
                    await this.setup_chBlockEnd(homeId, channel);
                    await this.adapter.delObjectAsync(`Homes.${homeId}.Calculations.${channel}.Output2`);
                    await this.adapter.delObjectAsync(`Homes.${homeId}.Calculations.${channel}.OutputJSON2`);
                    await this.setup_chOutput(homeId, channel);
                    await this.setup_chOutputJSON(homeId, channel);
                    break;
                case projectUtils_js_1.enCalcType.SmartBatteryBuffer:
                    await this.deleteLTFInputs(homeId, channel);
                    await this.adapter.delObjectAsync(`Homes.${homeId}.Calculations.${channel}.TriggerPrice`);
                    await this.adapter.delObjectAsync(`Homes.${homeId}.Calculations.${channel}.AverageTotalCost`);
                    await this.deleteBlockOutputs(homeId, channel);
                    await this.adapter.delObjectAsync(`Homes.${homeId}.Calculations.${channel}.Percentage`);
                    await this.setup_chAmountHours(homeId, channel);
                    await this.setup_chEfficiencyLoss(homeId, channel);
                    await this.setup_chOutput(homeId, channel);
                    await this.setup_chOutput2(homeId, channel);
                    await this.setup_chOutputJSON(homeId, channel);
                    await this.setup_chOutputJSON2(homeId, channel);
                    break;
                case projectUtils_js_1.enCalcType.BestPercentage:
                    await this.deleteLTFInputs(homeId, channel);
                    await this.adapter.delObjectAsync(`Homes.${homeId}.Calculations.${channel}.AmountHours`);
                    await this.adapter.delObjectAsync(`Homes.${homeId}.Calculations.${channel}.TriggerPrice`);
                    await this.adapter.delObjectAsync(`Homes.${homeId}.Calculations.${channel}.EfficiencyLoss`);
                    await this.adapter.delObjectAsync(`Homes.${homeId}.Calculations.${channel}.AverageTotalCost`);
                    await this.deleteBlockOutputs(homeId, channel);
                    await this.setup_chPercentage(homeId, channel);
                    await this.adapter.delObjectAsync(`Homes.${homeId}.Calculations.${channel}.Output2`);
                    await this.adapter.delObjectAsync(`Homes.${homeId}.Calculations.${channel}.OutputJSON2`);
                    await this.setup_chOutput(homeId, channel);
                    await this.setup_chOutputJSON(homeId, channel);
                    break;
                case projectUtils_js_1.enCalcType.BestPercentageLTF:
                    await this.adapter.delObjectAsync(`Homes.${homeId}.Calculations.${channel}.AmountHours`);
                    await this.adapter.delObjectAsync(`Homes.${homeId}.Calculations.${channel}.TriggerPrice`);
                    await this.adapter.delObjectAsync(`Homes.${homeId}.Calculations.${channel}.EfficiencyLoss`);
                    await this.adapter.delObjectAsync(`Homes.${homeId}.Calculations.${channel}.AverageTotalCost`);
                    await this.deleteBlockOutputs(homeId, channel);
                    await this.setupLTFInputs(homeId, channel);
                    await this.setup_chPercentage(homeId, channel);
                    await this.adapter.delObjectAsync(`Homes.${homeId}.Calculations.${channel}.Output2`);
                    await this.adapter.delObjectAsync(`Homes.${homeId}.Calculations.${channel}.OutputJSON2`);
                    await this.setup_chOutput(homeId, channel);
                    await this.setup_chOutputJSON(homeId, channel);
                    break;
                case projectUtils_js_1.enCalcType.SmartBatteryBufferLTF:
                    await this.adapter.delObjectAsync(`Homes.${homeId}.Calculations.${channel}.TriggerPrice`);
                    await this.adapter.delObjectAsync(`Homes.${homeId}.Calculations.${channel}.AverageTotalCost`);
                    await this.deleteBlockOutputs(homeId, channel);
                    await this.adapter.delObjectAsync(`Homes.${homeId}.Calculations.${channel}.Percentage`);
                    await this.setupLTFInputs(homeId, channel);
                    await this.setup_chAmountHours(homeId, channel);
                    await this.setup_chEfficiencyLoss(homeId, channel);
                    await this.setup_chOutput(homeId, channel);
                    await this.setup_chOutput2(homeId, channel);
                    await this.setup_chOutputJSON(homeId, channel);
                    await this.setup_chOutputJSON2(homeId, channel);
                    break;
                default:
                    this.adapter.log.error(`Calculator Type for channel ${channel} not set, please do!`);
            }
            this.adapter.subscribeStates(`Homes.${homeId}.Calculations.${channel}.Active`);
            this.adapter.subscribeStates(`Homes.${homeId}.Calculations.${channel}.TriggerPrice`);
            this.adapter.subscribeStates(`Homes.${homeId}.Calculations.${channel}.AmountHours`);
            this.adapter.subscribeStates(`Homes.${homeId}.Calculations.${channel}.StartTime`);
            this.adapter.subscribeStates(`Homes.${homeId}.Calculations.${channel}.StopTime`);
            this.adapter.subscribeStates(`Homes.${homeId}.Calculations.${channel}.RepeatDays`);
            this.adapter.subscribeStates(`Homes.${homeId}.Calculations.${channel}.EfficiencyLoss`);
            this.adapter.subscribeStates(`Homes.${homeId}.Calculations.${channel}.Percentage`);
        }
        catch (error) {
            this.adapter.log.warn(this.generateErrorMessage(error, `setup of states for calculator`));
        }
    }
    async setupLTFInputs(homeId, channel) {
        const channelConfig = this.adapter.config.CalculatorList[channel];
        try {
            if (channelConfig.chStartTime === undefined) {
                const today = new Date();
                today.setHours(0, 0, 0, 0);
                channelConfig.chStartTime = today;
            }
            await this.checkAndSetValue(`Homes.${homeId}.Calculations.${channel}.StartTime`, channelConfig.chStartTime.toISOString(), `Start time for this channel`, `date`, true, true);
            const valueStartTime = await this.getStateValue(`Homes.${homeId}.Calculations.${channel}.StartTime`);
            if (typeof valueStartTime === "string") {
                channelConfig.chStartTime.setTime(Date.parse(valueStartTime));
                this.adapter.log.debug(`[tibberCalculator]: setup settings state in home: ${homeId} - channel: ${channel}-${channelConfig.chName} - set to StartTime: ${channelConfig.chStartTime.toISOString()}`);
            }
            else {
                this.adapter.log.debug(`[tibberCalculator]: wrong type for chStartTime: ${valueStartTime}`);
            }
        }
        catch (error) {
            this.adapter.log.warn(this.generateErrorMessage(error, `setup of state StartTime for calculator`));
        }
        try {
            if (channelConfig.chStopTime === undefined) {
                const today = new Date();
                today.setHours(23, 59, 0, 0);
                channelConfig.chStopTime = today;
            }
            await this.checkAndSetValue(`Homes.${homeId}.Calculations.${channel}.StopTime`, channelConfig.chStopTime.toISOString(), `Stop time for this channel`, `date`, true, true);
            const valueStopTime = await this.getStateValue(`Homes.${homeId}.Calculations.${channel}.StopTime`);
            if (typeof valueStopTime === "string") {
                channelConfig.chStopTime.setTime(Date.parse(valueStopTime));
                this.adapter.log.debug(`[tibberCalculator]: setup settings state in home: ${homeId} - channel: ${channel}-${channelConfig.chName} - set to StopTime: ${channelConfig.chStopTime.toISOString()}`);
            }
            else {
                this.adapter.log.debug(`[tibberCalculator]: wrong type for chStopTime: ${valueStopTime}`);
            }
        }
        catch (error) {
            this.adapter.log.warn(this.generateErrorMessage(error, `setup of state StopTime for calculator`));
        }
        try {
            if (channelConfig.chRepeatDays === undefined) {
                channelConfig.chRepeatDays = 0;
            }
            await this.checkAndSetValueNumber(`Homes.${homeId}.Calculations.${channel}.RepeatDays`, channelConfig.chRepeatDays, `number of days to shift this LTF channel for repetition`, undefined, `level`, true, true);
            const valueRepeatDays = await this.getStateValue(`Homes.${homeId}.Calculations.${channel}.RepeatDays`);
            if (typeof valueRepeatDays === "number") {
                channelConfig.chRepeatDays = valueRepeatDays;
                this.adapter.log.debug(`[tibberCalculator]: setup settings state in home: ${homeId} - channel: ${channel}-${channelConfig.chName} - set to RepeatDays: ${channelConfig.chRepeatDays}`);
            }
            else {
                this.adapter.log.debug(`[tibberCalculator]: wrong type for chTriggerPrice: ${valueRepeatDays}`);
            }
        }
        catch (error) {
            this.adapter.log.warn(this.generateErrorMessage(error, `setup of state RepeatDays for calculator`));
        }
    }
    async deleteLTFInputs(homeId, channel) {
        await this.adapter.delObjectAsync(`Homes.${homeId}.Calculations.${channel}.StartTime`);
        await this.adapter.delObjectAsync(`Homes.${homeId}.Calculations.${channel}.StopTime`);
        await this.adapter.delObjectAsync(`Homes.${homeId}.Calculations.${channel}.RepeatDays`);
    }
    async deleteBlockOutputs(homeId, channel) {
        for (const state of ["BlockStartFullHour", "BlockEndFullHour", "BlockStart", "BlockEnd", "BlockStartTime", "BlockStopTime", "BlockStop"]) {
            await this.adapter.delObjectAsync(`Homes.${homeId}.Calculations.${channel}.${state}`);
        }
    }
    async setup_chOutput(homeId, channel) {
        const channelConfig = this.adapter.config.CalculatorList[channel];
        if (channelConfig?.chTargetState?.length > 10 && !channelConfig.chTargetState.startsWith("choose your state to drive")) {
            await this.adapter.delObjectAsync(`Homes.${homeId}.Calculations.${channel}.Output`);
        }
        else {
            try {
                await this.checkAndSetValueBoolean(`Homes.${homeId}.Calculations.${channel}.Output`, false, `standard output if no special one selected in config`, `switch.enable`, false, true);
            }
            catch (error) {
                this.adapter.log.warn(this.generateErrorMessage(error, `setup of state Output for calculator for Home ${homeId}, Channel ${channel}`));
            }
        }
    }
    async setup_chOutput2(homeId, channel) {
        const channelConfig = this.adapter.config.CalculatorList[channel];
        if (channelConfig?.chTargetState2?.length > 10 && !channelConfig.chTargetState2.startsWith("choose your state to drive")) {
            await this.adapter.delObjectAsync(`Homes.${homeId}.Calculations.${channel}.Output2`);
        }
        else {
            try {
                await this.checkAndSetValueBoolean(`Homes.${homeId}.Calculations.${channel}.Output2`, false, `standard output2 if no special one selected in config`, `switch.enable`, false, true);
            }
            catch (error) {
                this.adapter.log.warn(this.generateErrorMessage(error, `setup of state Output2 for calculator for Home ${homeId}, Channel ${channel}`));
            }
        }
    }
    async setup_chOutputJSON(homeId, channel, delMode = false) {
        try {
            const channelConfig = this.adapter.config.CalculatorList[channel];
            await this.checkAndSetValue(`Homes.${homeId}.Calculations.${channel}.OutputJSON`, `[]`, `JSON output to see the schedule the channel will follow`, `json`, false, true);
            if (!delMode) {
                this.adapter.log.debug(`[tibberCalculator]: setup output state OutputJSON in home: ${homeId} - channel: ${channel}-${channelConfig.chName}`);
            }
        }
        catch (error) {
            this.adapter.log.warn(this.generateErrorMessage(error, `[tibberCalculator]: write  state OutputJSON for calculator in Home ${homeId}, Channel ${channel}`));
        }
    }
    async setup_chOutputJSON2(homeId, channel, delMode = false) {
        try {
            const channelConfig = this.adapter.config.CalculatorList[channel];
            await this.checkAndSetValue(`Homes.${homeId}.Calculations.${channel}.OutputJSON2`, `[]`, `JSON output 2 to see the schedule the channel will follow`, `json`, false, true);
            if (!delMode) {
                this.adapter.log.debug(`[tibberCalculator]: setup output state OutputJSON2 in home: ${homeId} - channel: ${channel}-${channelConfig.chName}`);
            }
        }
        catch (error) {
            this.adapter.log.warn(this.generateErrorMessage(error, `[tibberCalculator]: write state OutputJSON2 for calculator in Home ${homeId}, Channel ${channel}`));
        }
    }
    async setup_chTriggerPrice(homeId, channel) {
        try {
            const channelConfig = this.adapter.config.CalculatorList[channel];
            if (channelConfig.chTriggerPrice === undefined) {
                channelConfig.chTriggerPrice = 0;
            }
            await this.checkAndSetValueNumber(`Homes.${homeId}.Calculations.${channel}.TriggerPrice`, channelConfig.chTriggerPrice, `pricelevel to trigger this channel at`, undefined, `level.max`, true, true);
            const valueTriggerPrice = await this.getStateValue(`Homes.${homeId}.Calculations.${channel}.TriggerPrice`);
            if (typeof valueTriggerPrice === "number") {
                channelConfig.chTriggerPrice = valueTriggerPrice;
                this.adapter.log.debug(`[tibberCalculator]: setup settings state in home: ${homeId} - channel: ${channel}-${channelConfig.chName} - set to TriggerPrice: ${channelConfig.chTriggerPrice}`);
            }
            else {
                this.adapter.log.debug(`[tibberCalculator]: wrong type for chTriggerPrice: ${valueTriggerPrice}`);
            }
        }
        catch (error) {
            this.adapter.log.warn(this.generateErrorMessage(error, `[tibberCalculator]: setup of state TriggerPrice for calculator`));
        }
    }
    async setup_chAmountHours(homeId, channel) {
        try {
            const channelConfig = this.adapter.config.CalculatorList[channel];
            if (channelConfig.chAmountHours === undefined) {
                channelConfig.chAmountHours = 0;
            }
            await this.checkAndSetValueNumber(`Homes.${homeId}.Calculations.${channel}.AmountHours`, channelConfig.chAmountHours, `value of hours to trigger this channel, resolution 0.25 hours = 15 minutes`, undefined, `level`, true, true);
            const valueAmountHours = await this.getStateValue(`Homes.${homeId}.Calculations.${channel}.AmountHours`);
            if (typeof valueAmountHours === "number") {
                channelConfig.chAmountHours = valueAmountHours * 4;
                this.adapter.log.debug(`[tibberCalculator]: setup settings state in home: ${homeId} - channel: ${channel}-${channelConfig.chName} - set to AmountHours: ${channelConfig.chAmountHours}`);
            }
            else {
                this.adapter.log.debug(`[tibberCalculator]: wrong type for chAmountHours: ${valueAmountHours}`);
            }
        }
        catch (error) {
            this.adapter.log.warn(this.generateErrorMessage(error, `[tibberCalculator]: setup of state AmountHours for calculator`));
        }
    }
    async setup_chPercentage(homeId, channel) {
        try {
            const channelConfig = this.adapter.config.CalculatorList[channel];
            if (channelConfig.chPercentage === undefined) {
                channelConfig.chPercentage = 0;
            }
            await this.checkAndSetValueNumber(`Homes.${homeId}.Calculations.${channel}.Percentage`, channelConfig.chPercentage, `amount of percentage to trigger this channel`, undefined, `level.max`, true, true);
            const valuePercentage = await this.getStateValue(`Homes.${homeId}.Calculations.${channel}.Percentage`);
            if (typeof valuePercentage === "number") {
                channelConfig.chPercentage = valuePercentage;
                this.adapter.log.debug(`[tibberCalculator]: setup settings state in home: ${homeId} - channel: ${channel}-${channelConfig.chName} - set to percentage: ${channelConfig.chPercentage}`);
            }
            else {
                this.adapter.log.debug(`[tibberCalculator]: wrong type for chPercentage: ${valuePercentage}`);
            }
        }
        catch (error) {
            this.adapter.log.warn(this.generateErrorMessage(error, `[tibberCalculator]: setup of state Percentage for calculator`));
        }
    }
    async setup_chEfficiencyLoss(homeId, channel) {
        try {
            const channelConfig = this.adapter.config.CalculatorList[channel];
            if (channelConfig.chEfficiencyLoss === undefined) {
                channelConfig.chEfficiencyLoss = 0;
            }
            await this.checkAndSetValueNumber(`Homes.${homeId}.Calculations.${channel}.EfficiencyLoss`, channelConfig.chEfficiencyLoss, `efficiency loss between charge and discharge of battery system (range 0…1, e.g. 0.25 = 25% loss)`, undefined, `level.max`, true, true, true, 0, 1, 0.05);
            const valueEfficiencyLoss = await this.getStateValue(`Homes.${homeId}.Calculations.${channel}.EfficiencyLoss`);
            if (typeof valueEfficiencyLoss === "number") {
                channelConfig.chEfficiencyLoss = valueEfficiencyLoss;
                this.adapter.log.debug(`[tibberCalculator]: setup settings state in home: ${homeId} - channel: ${channel}-${channelConfig.chName} - set to EfficiencyLoss: ${channelConfig.chEfficiencyLoss}`);
            }
            else {
                this.adapter.log.debug(`[tibberCalculator]: wrong type for chEfficiencyLoss: ${valueEfficiencyLoss}`);
            }
        }
        catch (error) {
            this.adapter.log.warn(this.generateErrorMessage(error, `[tibberCalculator]: setup of state EfficiencyLoss for calculator`));
        }
    }
    async getValidatedEfficiencyLoss(homeId, channel) {
        const raw = await this.getStateValue(`Homes.${homeId}.Calculations.${channel}.EfficiencyLoss`);
        if (typeof raw !== "number" || Number.isNaN(raw)) {
            this.adapter.log.warn(`[tibberCalculator]: EfficiencyLoss for home ${homeId} channel ${channel} is not a valid number (${raw}); using 0`);
            return 0;
        }
        if (raw < 0 || raw > 1) {
            const clamped = Math.min(1, Math.max(0, raw));
            this.adapter.log.warn(`[tibberCalculator]: EfficiencyLoss for home ${homeId} channel ${channel} is ${raw}, which is outside the valid range 0…1 (0.25 = 25% loss). Using ${clamped} instead — please correct the value; it must NOT be entered as a percentage.`);
            return clamped;
        }
        return raw;
    }
    async setup_chAverageTotalCost(homeId, channel) {
        try {
            const channelConfig = this.adapter.config.CalculatorList[channel];
            await this.checkAndSetValueNumber(`Homes.${homeId}.Calculations.${channel}.AverageTotalCost`, 0, `average total cost in determined block`, undefined, `value`, false, false);
            this.adapter.log.debug(`[tibberCalculator]: setup output state AverageTotalCost in home: ${homeId} - channel: ${channel}-${channelConfig.chName}`);
        }
        catch (error) {
            this.adapter.log.warn(this.generateErrorMessage(error, `[tibberCalculator]: setup of state AverageTotalCost for calculator`));
        }
    }
    async setup_chBlockStartFullHour(homeId, channel, delMode = false) {
        try {
            const channelConfig = this.adapter.config.CalculatorList[channel];
            await this.checkAndSetValue(`Homes.${homeId}.Calculations.${channel}.BlockStartFullHour`, `-`, `first quarter hour of determined block`, `text`, false, false);
            if (!delMode) {
                this.adapter.log.debug(`[tibberCalculator]: setup output state BlockStartFullHour in home: ${homeId} - channel: ${channel}-${channelConfig.chName}`);
            }
        }
        catch (error) {
            this.adapter.log.warn(this.generateErrorMessage(error, `[tibberCalculator]: write state BlockStartFullHour for calculator in Home ${homeId}, Channel ${channel}`));
        }
    }
    async setup_chBlockEndFullHour(homeId, channel, delMode = false) {
        try {
            const channelConfig = this.adapter.config.CalculatorList[channel];
            await this.checkAndSetValue(`Homes.${homeId}.Calculations.${channel}.BlockEndFullHour`, `-`, `end full hour of determined block`, `text`, false, false);
            if (!delMode) {
                this.adapter.log.debug(`[tibberCalculator]: setup output state BlockEndFullHour in home: ${homeId} - channel: ${channel}-${channelConfig.chName}`);
            }
        }
        catch (error) {
            this.adapter.log.warn(this.generateErrorMessage(error, `[tibberCalculator]: write state BlockEndFullHour for calculator`));
        }
    }
    async setup_chBlockStart(homeId, channel, delMode = false) {
        try {
            const channelConfig = this.adapter.config.CalculatorList[channel];
            await this.checkAndSetValue(`Homes.${homeId}.Calculations.${channel}.BlockStart`, `-`, `start date string of determined block`, `date`, false, false);
            if (!delMode) {
                this.adapter.log.debug(`[tibberCalculator]: setup output state BlockStart in home: ${homeId} - channel: ${channel}-${channelConfig.chName}`);
            }
        }
        catch (error) {
            this.adapter.log.warn(this.generateErrorMessage(error, `[tibberCalculator]: write state BlockStart for calculator`));
        }
    }
    async setup_chBlockEnd(homeId, channel, delMode = false) {
        try {
            const channelConfig = this.adapter.config.CalculatorList[channel];
            await this.checkAndSetValue(`Homes.${homeId}.Calculations.${channel}.BlockEnd`, `-`, `stop date string of determined block`, `date`, false, false);
            if (!delMode) {
                this.adapter.log.debug(`[tibberCalculator]: setup output state BlockEnd in home: ${homeId} - channel: ${channel}-${channelConfig.chName}`);
            }
        }
        catch (error) {
            this.adapter.log.warn(this.generateErrorMessage(error, `[tibberCalculator]: write state BlockEnd for calculator`));
        }
    }
    async startCalculatorTasks(onStateChange = false, firstRun = false) {
        if (!this.adapter.config.UseCalculator) {
            return;
        }
        const badComponents = ["tibberlink", "Homes", "Calculations"];
        for (const channel in this.adapter.config.CalculatorList) {
            if (firstRun) {
                this.adapter.config.CalculatorList[channel].chChannelID = channel;
                if (!this.adapter.config.CalculatorList[channel] ||
                    !this.adapter.config.CalculatorList[channel].chTargetState ||
                    !this.adapter.config.CalculatorList[channel].chTargetState.trim()) {
                    this.adapter.log.warn(`Empty destination state in calculator channel ${channel} defined - provide correct external state - channel will use internal state OUTPUT`);
                }
                if (this.adapter.config.CalculatorList[channel].chTargetState != null &&
                    typeof this.adapter.config.CalculatorList[channel].chTargetState === "string" &&
                    this.adapter.config.CalculatorList[channel].chTargetState !== "") {
                    const chTargetStateComponents = this.adapter.config.CalculatorList[channel].chTargetState.split(".");
                    let foundAllBadComponents = true;
                    badComponents.forEach(badComponent => {
                        if (!chTargetStateComponents.includes(badComponent)) {
                            foundAllBadComponents = false;
                        }
                    });
                    if (foundAllBadComponents) {
                        this.adapter.log.error(`[tibberCalculator]: Invalid destination state defined in calculator channel ${channel}. Please avoid specifying the activation state of this channel as the destination. Skipping channel execution.`);
                        continue;
                    }
                }
                else {
                    this.adapter.log.debug(`[tibberCalculator]: chTargetState is null or undefined in channel ${channel}. Skipping channel output verification.`);
                }
                if (this.adapter.config.CalculatorList[channel].chType === projectUtils_js_1.enCalcType.SmartBatteryBuffer ||
                    this.adapter.config.CalculatorList[channel].chType === projectUtils_js_1.enCalcType.SmartBatteryBufferLTF) {
                    if (!this.adapter.config.CalculatorList[channel] ||
                        !this.adapter.config.CalculatorList[channel].chTargetState2 ||
                        !this.adapter.config.CalculatorList[channel].chTargetState2.trim()) {
                        this.adapter.log.warn(`[tibberCalculator]: Empty second destination state in calculator channel ${channel} defined - provide correct external state 2 - upon this, channel will use internal state OUTPUT2`);
                    }
                    if (this.adapter.config.CalculatorList[channel].chTargetState2 != null &&
                        typeof this.adapter.config.CalculatorList[channel].chTargetState2 === "string" &&
                        this.adapter.config.CalculatorList[channel].chTargetState2 !== "") {
                        const chTargetState2Components = this.adapter.config.CalculatorList[channel].chTargetState2.split(".");
                        let foundAllBadComponents = true;
                        badComponents.forEach(badComponent => {
                            if (!chTargetState2Components.includes(badComponent)) {
                                foundAllBadComponents = false;
                            }
                        });
                        if (foundAllBadComponents) {
                            this.adapter.log.error(`[tibberCalculator]: Invalid second destination state defined in calculator channel ${channel}. Please avoid specifying the activation state of this channel as the destination. Skipping channel execution.`);
                            continue;
                        }
                    }
                    else {
                        this.adapter.log.debug(`[tibberCalculator]: chTargetState2 is null or undefined in channel ${channel}. Skipping channel output verification.`);
                    }
                    if (this.adapter.config.CalculatorList[channel].chValueOn2 == null ||
                        this.adapter.config.CalculatorList[channel].chValueOn2 === "" ||
                        this.adapter.config.CalculatorList[channel].chValueOff2 == null ||
                        this.adapter.config.CalculatorList[channel].chValueOff2 === "") {
                        this.adapter.log.error(`[tibberCalculator]: "Value YES 2" or "Value NO 2" is null or undefined in calculator channel ${channel}. Please provide usable values in config.`);
                        continue;
                    }
                }
            }
            try {
                if (this.adapter.config.CalculatorList[channel].chActive || onStateChange) {
                    switch (this.adapter.config.CalculatorList[channel].chType) {
                        case projectUtils_js_1.enCalcType.BestCost:
                            await this.executeCalculatorBestCost(parseInt(channel));
                            break;
                        case projectUtils_js_1.enCalcType.BestSingleHours:
                            await this.executeCalculatorBestSingleHours(parseInt(channel));
                            break;
                        case projectUtils_js_1.enCalcType.BestHoursBlock:
                            await this.executeCalculatorBestHoursBlock(parseInt(channel));
                            break;
                        case projectUtils_js_1.enCalcType.BestCostLTF:
                            await this.executeCalculatorBestCost(parseInt(channel), true);
                            break;
                        case projectUtils_js_1.enCalcType.BestSingleHoursLTF:
                            await this.executeCalculatorBestSingleHours(parseInt(channel), true);
                            break;
                        case projectUtils_js_1.enCalcType.BestHoursBlockLTF:
                            await this.executeCalculatorBestHoursBlock(parseInt(channel), true);
                            break;
                        case projectUtils_js_1.enCalcType.SmartBatteryBuffer:
                            await this.executeCalculatorSmartBatteryBuffer(parseInt(channel));
                            break;
                        case projectUtils_js_1.enCalcType.BestPercentage:
                            await this.executeCalculatorBestPercentage(parseInt(channel));
                            break;
                        case projectUtils_js_1.enCalcType.BestPercentageLTF:
                            await this.executeCalculatorBestPercentage(parseInt(channel), true);
                            break;
                        case projectUtils_js_1.enCalcType.SmartBatteryBufferLTF:
                            await this.executeCalculatorSmartBatteryBuffer(parseInt(channel), true);
                            break;
                        default:
                            this.adapter.log.debug(`[tibberCalculator]: unknown value for type: ${this.adapter.config.CalculatorList[channel].chType}`);
                    }
                }
                else {
                    this.adapter.log.debug(`[tibberCalculator]: channel ${channel} - ${(0, projectUtils_js_1.getCalcTypeDescription)(this.adapter.config.CalculatorList[channel].chType)}; execution skipped because channel not set to active in channel states`);
                }
            }
            catch (error) {
                this.adapter.log.warn(`[tibberCalculator]: unhandled error ${error} while executing calculator channel ${channel}`);
            }
        }
    }
    updateCalculatorUsageStats() {
        if (!this.adapter.config.UseCalculator) {
            return;
        }
        this.initStats();
        this.adapter.config.CalculatorList.forEach(channel => {
            try {
                this.increaseStatsValueByOne(channel.chType);
            }
            catch (error) {
                this.adapter.log.debug(`[tibberCalculator]: unhandled error ${error} in calculator usage scan`);
            }
        });
    }
    async executeCalculatorBestCost(channel, modeLTF = false) {
        const now = new Date();
        const channelConfig = this.adapter.config.CalculatorList[channel];
        let valueToSet = channelConfig.chValueOff;
        try {
            if (!channelConfig.chActive) {
                void this.adapter.setState(`Homes.${channelConfig.chHomeID}.Calculations.${channel}.OutputJSON`, `[]`, true);
            }
            else if (modeLTF && now < channelConfig.chStartTime) {
                const filteredPrices = await this.getPricesLTF(channel, modeLTF, true);
                const jsonOutput = filteredPrices
                    .map((entry) => ({
                    hour: entry.startsAt ? new Date(entry.startsAt).getHours() : null,
                    startsAt: entry.startsAt,
                    total: entry.total,
                    output: channelConfig.chTriggerPrice > (entry.total ?? 0) ? true : false,
                }))
                    .sort((a, b) => new Date(a.startsAt ?? 0).getTime() - new Date(b.startsAt ?? 0).getTime());
                void this.adapter.setState(`Homes.${channelConfig.chHomeID}.Calculations.${channel}.OutputJSON`, JSON.stringify(jsonOutput, null, 2), true);
            }
            else if (modeLTF && now > channelConfig.chStopTime) {
                void this.adapter.setState(`Homes.${channelConfig.chHomeID}.Calculations.${channel}.OutputJSON`, `[]`, true);
                this.shiftLTF(channel);
            }
            else {
                if (modeLTF && now > (0, date_fns_1.addDays)(channelConfig.chStartTime, channelConfig.chRepeatDays)) {
                    this.shiftLTF(channel);
                }
                const filteredPrices = await this.getPricesLTF(channel, modeLTF, true);
                const currentPrice = await this.getStateValue(`Homes.${channelConfig.chHomeID}.CurrentPrice.total`);
                if (typeof currentPrice !== "number" || !Number.isFinite(currentPrice)) {
                    this.adapter.log.debug(`[tibberCalculator]: channel ${channel} - no valid current price available, output stays off`);
                }
                else if (channelConfig.chTriggerPrice > currentPrice) {
                    valueToSet = channelConfig.chValueOn;
                }
                const jsonOutput = filteredPrices
                    .map((entry) => ({
                    hour: entry.startsAt ? new Date(entry.startsAt).getHours() : null,
                    startsAt: entry.startsAt,
                    total: entry.total,
                    output: channelConfig.chTriggerPrice > (entry.total ?? 0) ? true : false,
                }))
                    .sort((a, b) => new Date(a.startsAt ?? 0).getTime() - new Date(b.startsAt ?? 0).getTime());
                void this.adapter.setState(`Homes.${channelConfig.chHomeID}.Calculations.${channel}.OutputJSON`, JSON.stringify(jsonOutput, null, 2), true);
            }
            await this.setChannelOutStates(channel, valueToSet);
        }
        catch (error) {
            this.adapter.log.warn(this.generateErrorMessage(error, `execute calculator for ${(0, projectUtils_js_1.getCalcTypeDescription)(channelConfig.chType)} in channel ${channel}`));
        }
    }
    static selectBestSingleCount(sortedPrices, amountHours, extendPlateau) {
        let count = Math.min(amountHours, sortedPrices.length);
        if (extendPlateau && count > 0) {
            const boundary = sortedPrices[count - 1].total ?? 0;
            while (count < sortedPrices.length && Math.abs((sortedPrices[count].total ?? 0) - boundary) < 1e-9) {
                count++;
            }
        }
        return count;
    }
    async executeCalculatorBestSingleHours(channel, modeLTF = false) {
        const now = new Date();
        const channelConfig = this.adapter.config.CalculatorList[channel];
        let valueToSet = channelConfig.chValueOff;
        try {
            if (!channelConfig.chActive) {
                void this.adapter.setState(`Homes.${channelConfig.chHomeID}.Calculations.${channel}.OutputJSON`, `[]`, true);
            }
            else if (modeLTF && now < channelConfig.chStartTime) {
                const filteredPrices = await this.getPricesLTF(channel, modeLTF);
                filteredPrices.sort((a, b) => (a.total ?? 0) - (b.total ?? 0));
                const count = TibberCalculator.selectBestSingleCount(filteredPrices, channelConfig.chAmountHours, channelConfig.chExtendPlateau);
                const channelResult = filteredPrices.slice(0, count).map((entry) => checkQuarterMatch(entry));
                const jsonOutput = filteredPrices
                    .map((entry, index) => ({
                    hour: entry.startsAt ? new Date(entry.startsAt).getHours() : null,
                    startsAt: entry.startsAt,
                    total: entry.total,
                    output: channelResult[index] !== undefined ? true : false,
                }))
                    .sort((a, b) => new Date(a.startsAt ?? 0).getTime() - new Date(b.startsAt ?? 0).getTime());
                void this.adapter.setState(`Homes.${channelConfig.chHomeID}.Calculations.${channel}.OutputJSON`, JSON.stringify(jsonOutput, null, 2), true);
            }
            else if (modeLTF && now > channelConfig.chStopTime) {
                void this.adapter.setState(`Homes.${channelConfig.chHomeID}.Calculations.${channel}.OutputJSON`, `[]`, true);
                this.shiftLTF(channel);
            }
            else {
                if (modeLTF && now > (0, date_fns_1.addDays)(channelConfig.chStartTime, channelConfig.chRepeatDays)) {
                    this.shiftLTF(channel);
                }
                const filteredPrices = await this.getPricesLTF(channel, modeLTF);
                filteredPrices.sort((a, b) => (a.total ?? 0) - (b.total ?? 0));
                const count = TibberCalculator.selectBestSingleCount(filteredPrices, channelConfig.chAmountHours, channelConfig.chExtendPlateau);
                const channelResult = filteredPrices.slice(0, count).map((entry) => checkQuarterMatch(entry));
                if (channelResult.some(value => value)) {
                    valueToSet = channelConfig.chValueOn;
                }
                const jsonOutput = filteredPrices
                    .map((entry, index) => ({
                    hour: entry.startsAt ? new Date(entry.startsAt).getHours() : null,
                    startsAt: entry.startsAt,
                    total: entry.total ?? 0,
                    output: channelResult[index] !== undefined ? true : false,
                }))
                    .sort((a, b) => new Date(a.startsAt ?? 0).getTime() - new Date(b.startsAt ?? 0).getTime());
                void this.adapter.setState(`Homes.${channelConfig.chHomeID}.Calculations.${channel}.OutputJSON`, JSON.stringify(jsonOutput, null, 2), true);
            }
            await this.setChannelOutStates(channel, valueToSet);
        }
        catch (error) {
            this.adapter.log.warn(this.generateErrorMessage(error, `execute calculator for ${(0, projectUtils_js_1.getCalcTypeDescription)(channelConfig.chType)} in channel ${channel}`));
        }
    }
    async executeCalculatorBestHoursBlock(channel, modeLTF = false) {
        const now = new Date();
        const channelConfig = this.adapter.config.CalculatorList[channel];
        let valueToSet = channelConfig.chValueOff;
        try {
            if (!channelConfig.chActive) {
                void this.adapter.setState(`Homes.${channelConfig.chHomeID}.Calculations.${channel}.OutputJSON`, `[]`, true);
                await this.setup_chBlockStartFullHour(channelConfig.chHomeID, channel, true);
                await this.setup_chBlockEndFullHour(channelConfig.chHomeID, channel, true);
                await this.setup_chBlockStart(channelConfig.chHomeID, channel, true);
                await this.setup_chBlockEnd(channelConfig.chHomeID, channel, true);
            }
            else if (modeLTF && now < channelConfig.chStartTime) {
                await this.setup_chBlockStartFullHour(channelConfig.chHomeID, channel, true);
                await this.setup_chBlockEndFullHour(channelConfig.chHomeID, channel, true);
                await this.setup_chBlockStart(channelConfig.chHomeID, channel, true);
                await this.setup_chBlockEnd(channelConfig.chHomeID, channel, true);
                const filteredPrices = await this.getPricesLTF(channel, modeLTF);
                let minSum = Number.MAX_VALUE;
                let startIndex = 0;
                const n = Math.min(channelConfig.chAmountHours, filteredPrices.length);
                for (let i = 0; i < filteredPrices.length - n + 1; i++) {
                    let sum = 0;
                    for (let j = i; j < i + n; j++) {
                        sum += filteredPrices[j].total ?? 0;
                    }
                    if (sum < minSum) {
                        minSum = sum;
                        startIndex = i;
                    }
                }
                const channelResult = filteredPrices.slice(startIndex, startIndex + n).map((entry) => checkQuarterMatch(entry));
                const jsonOutput = filteredPrices
                    .map((entry, index) => ({
                    hour: entry.startsAt ? new Date(entry.startsAt).getHours() : null,
                    startsAt: entry.startsAt,
                    total: entry.total,
                    output: channelResult[index - startIndex] !== undefined ? true : false,
                }))
                    .sort((a, b) => new Date(a.startsAt ?? 0).getTime() - new Date(b.startsAt ?? 0).getTime());
                void this.adapter.setState(`Homes.${channelConfig.chHomeID}.Calculations.${channel}.OutputJSON`, JSON.stringify(jsonOutput, null, 2), true);
            }
            else if (modeLTF && now > channelConfig.chStopTime) {
                void this.adapter.setState(`Homes.${channelConfig.chHomeID}.Calculations.${channel}.OutputJSON`, `[]`, true);
                await this.setup_chBlockStartFullHour(channelConfig.chHomeID, channel, true);
                await this.setup_chBlockEndFullHour(channelConfig.chHomeID, channel, true);
                await this.setup_chBlockStart(channelConfig.chHomeID, channel, true);
                await this.setup_chBlockEnd(channelConfig.chHomeID, channel, true);
                this.shiftLTF(channel);
            }
            else {
                if (modeLTF && now > (0, date_fns_1.addDays)(channelConfig.chStartTime, channelConfig.chRepeatDays)) {
                    this.shiftLTF(channel);
                }
                const filteredPrices = await this.getPricesLTF(channel, modeLTF);
                let minSum = Number.MAX_VALUE;
                let startIndex = 0;
                const n = Math.min(channelConfig.chAmountHours, filteredPrices.length);
                for (let i = 0; i < filteredPrices.length - n + 1; i++) {
                    let sum = 0;
                    for (let j = i; j < i + n; j++) {
                        sum += filteredPrices[j].total ?? 0;
                    }
                    if (sum < minSum) {
                        minSum = sum;
                        startIndex = i;
                    }
                }
                const channelResult = filteredPrices.slice(startIndex, startIndex + n).map((entry) => checkQuarterMatch(entry));
                if (channelResult.some(value => value)) {
                    valueToSet = channelConfig.chValueOn;
                }
                const jsonOutput = filteredPrices
                    .map((entry, index) => ({
                    hour: entry.startsAt ? new Date(entry.startsAt).getHours() : null,
                    startsAt: entry.startsAt,
                    total: entry.total,
                    output: channelResult[index - startIndex] !== undefined ? true : false,
                }))
                    .sort((a, b) => new Date(a.startsAt ?? 0).getTime() - new Date(b.startsAt ?? 0).getTime());
                void this.adapter.setState(`Homes.${channelConfig.chHomeID}.Calculations.${channel}.OutputJSON`, JSON.stringify(jsonOutput, null, 2), true);
                void this.adapter.setState(`Homes.${channelConfig.chHomeID}.Calculations.${channel}.AverageTotalCost`, Math.round(1000 * (minSum / n)) / 1000, true);
                const beginDate = new Date(filteredPrices[startIndex]?.startsAt ?? Date.now());
                void this.adapter.setState(`Homes.${channelConfig.chHomeID}.Calculations.${channel}.BlockStartFullHour`, (0, date_fns_1.format)(beginDate, "H"), true);
                void this.adapter.setState(`Homes.${channelConfig.chHomeID}.Calculations.${channel}.BlockStart`, filteredPrices[startIndex]?.startsAt ?? Date.now(), true);
                const endDate = new Date(filteredPrices[startIndex + n - 1]?.startsAt ?? Date.now());
                void this.adapter.setState(`Homes.${channelConfig.chHomeID}.Calculations.${channel}.BlockEndFullHour`, (0, date_fns_1.format)((0, date_fns_1.addMinutes)(endDate, 15), "H"), true);
                void this.adapter.setState(`Homes.${channelConfig.chHomeID}.Calculations.${channel}.BlockEnd`, (0, date_fns_1.format)((0, date_fns_1.addMinutes)(endDate, 15), "yyyy-MM-dd'T'HH:mm:ss.SSSXXX"), true);
            }
            await this.setChannelOutStates(channel, valueToSet);
        }
        catch (error) {
            this.adapter.log.warn(this.generateErrorMessage(error, `execute calculator for ${(0, projectUtils_js_1.getCalcTypeDescription)(channelConfig.chType)} in channel ${channel}`));
        }
    }
    async executeCalculatorSmartBatteryBuffer(channel, modeLTF = false) {
        const now = new Date();
        const channelConfig = this.adapter.config.CalculatorList[channel];
        let valueToSet = channelConfig.chValueOff;
        let valueToSet2 = channelConfig.chValueOff2;
        try {
            if (!channelConfig.chActive) {
                void this.adapter.setState(`Homes.${channelConfig.chHomeID}.Calculations.${channel}.OutputJSON`, `[]`, true);
                void this.adapter.setState(`Homes.${channelConfig.chHomeID}.Calculations.${channel}.OutputJSON2`, `[]`, true);
            }
            else if (modeLTF && now < channelConfig.chStartTime) {
                const filteredPrices = await this.getPricesLTF(channel, modeLTF);
                const maxCheapCount = (await this.getStateValue(`Homes.${channelConfig.chHomeID}.Calculations.${channel}.AmountHours`)) * 4;
                const efficiencyLoss = await this.getValidatedEfficiencyLoss(channelConfig.chHomeID, channel);
                const cheapTimeSlots = [];
                const normalTimeSlots = [];
                const expensiveTimeSlots = [];
                let cheapIndex = 0;
                let minDelta = 0;
                filteredPrices.sort((a, b) => (a.total ?? 0) - (b.total ?? 0));
                while (cheapIndex < filteredPrices.length && cheapTimeSlots.length < maxCheapCount) {
                    const currentTimeSlot = filteredPrices[cheapIndex];
                    if ((currentTimeSlot.total ?? 0) < (filteredPrices[filteredPrices.length - 1].total ?? 0) - minDelta) {
                        cheapTimeSlots.push(currentTimeSlot);
                        minDelta = calculateMinDelta(cheapTimeSlots, efficiencyLoss);
                    }
                    else {
                        break;
                    }
                    cheapIndex++;
                }
                const maxCheapTotal = Math.max(...cheapTimeSlots.map(timeSlot => timeSlot.total ?? 0));
                for (const timeSlot of filteredPrices) {
                    if (!cheapTimeSlots.includes(timeSlot)) {
                        if ((timeSlot.total ?? 0) > minDelta + maxCheapTotal) {
                            expensiveTimeSlots.push(timeSlot);
                        }
                        else {
                            normalTimeSlots.push(timeSlot);
                        }
                    }
                }
                this.adapter.log.debug(`[tibberCalculator]: channel ${channel} SBB-type result - cheap: ${cheapTimeSlots.map(timeSlot => timeSlot.total).join(", ")}`);
                this.adapter.log.debug(`[tibberCalculator]: channel ${channel} SBB-type result - normal: ${normalTimeSlots.map(timeSlot => timeSlot.total).join(", ")}`);
                this.adapter.log.debug(`[tibberCalculator]: channel ${channel} SBB-type result - expensive: ${expensiveTimeSlots.map(timeSlot => timeSlot.total).join(", ")}`);
                const resultCheap = cheapTimeSlots.map((entry) => checkQuarterMatch(entry));
                const jsonOutput = filteredPrices
                    .map((entry, index) => ({
                    hour: entry.startsAt ? new Date(entry.startsAt).getHours() : null,
                    startsAt: entry.startsAt,
                    total: entry.total,
                    output: resultCheap[index] !== undefined ? true : false,
                }))
                    .sort((a, b) => new Date(a.startsAt ?? 0).getTime() - new Date(b.startsAt ?? 0).getTime());
                void this.adapter.setState(`Homes.${channelConfig.chHomeID}.Calculations.${channel}.OutputJSON`, JSON.stringify(jsonOutput, null, 2), true);
                const jsonOutput2 = filteredPrices
                    .map((entry) => ({
                    hour: entry.startsAt ? new Date(entry.startsAt).getHours() : null,
                    startsAt: entry.startsAt,
                    total: entry.total,
                    output: expensiveTimeSlots.some((expensive) => expensive.startsAt === entry.startsAt),
                }))
                    .sort((a, b) => new Date(a.startsAt ?? 0).getTime() - new Date(b.startsAt ?? 0).getTime());
                void this.adapter.setState(`Homes.${channelConfig.chHomeID}.Calculations.${channel}.OutputJSON2`, JSON.stringify(jsonOutput2, null, 2), true);
            }
            else if (modeLTF && now > channelConfig.chStopTime) {
                void this.adapter.setState(`Homes.${channelConfig.chHomeID}.Calculations.${channel}.OutputJSON`, `[]`, true);
                void this.adapter.setState(`Homes.${channelConfig.chHomeID}.Calculations.${channel}.OutputJSON2`, `[]`, true);
                this.shiftLTF(channel);
            }
            else {
                if (modeLTF && now > (0, date_fns_1.addDays)(channelConfig.chStartTime, channelConfig.chRepeatDays)) {
                    this.shiftLTF(channel);
                }
                const filteredPrices = await this.getPricesLTF(channel, modeLTF);
                const maxCheapCount = (await this.getStateValue(`Homes.${channelConfig.chHomeID}.Calculations.${channel}.AmountHours`)) * 4;
                const efficiencyLoss = await this.getValidatedEfficiencyLoss(channelConfig.chHomeID, channel);
                const cheapTimeSlots = [];
                const normalTimeSlots = [];
                const expensiveTimeSlots = [];
                let cheapIndex = 0;
                let minDelta = 0;
                filteredPrices.sort((a, b) => (a.total ?? 0) - (b.total ?? 0));
                while (cheapIndex < filteredPrices.length && cheapTimeSlots.length < maxCheapCount) {
                    const currentTimeSlot = filteredPrices[cheapIndex];
                    if ((currentTimeSlot.total ?? 0) < (filteredPrices[filteredPrices.length - 1].total ?? 0) - minDelta) {
                        cheapTimeSlots.push(currentTimeSlot);
                        minDelta = calculateMinDelta(cheapTimeSlots, efficiencyLoss);
                    }
                    else {
                        break;
                    }
                    cheapIndex++;
                }
                const maxCheapTotal = Math.max(...cheapTimeSlots.map(slot => slot.total ?? 0));
                for (const timeSlot of filteredPrices) {
                    if (!cheapTimeSlots.includes(timeSlot)) {
                        if ((timeSlot.total ?? 0) > minDelta + maxCheapTotal) {
                            expensiveTimeSlots.push(timeSlot);
                        }
                        else {
                            normalTimeSlots.push(timeSlot);
                        }
                    }
                }
                this.adapter.log.debug(`[tibberCalculator]: channel ${channel} SBB-type result - cheap prices: ${cheapTimeSlots.map(slot => slot.total).join(", ")}`);
                this.adapter.log.debug(`[tibberCalculator]: channel ${channel} SBB-type result - normal prices: ${normalTimeSlots.map(slot => slot.total).join(", ")}`);
                this.adapter.log.debug(`[tibberCalculator]: channel ${channel} SBB-type result - expensive prices: ${expensiveTimeSlots.map(slot => slot.total).join(", ")}`);
                const resultCheap = cheapTimeSlots.map((entry) => checkQuarterMatch(entry));
                const resultNormal = normalTimeSlots.map((entry) => checkQuarterMatch(entry));
                const resultExpensive = expensiveTimeSlots.map((entry) => checkQuarterMatch(entry));
                if (resultCheap.some(value => value)) {
                    valueToSet = channelConfig.chValueOn;
                    valueToSet2 = channelConfig.chValueOff2;
                }
                else if (resultNormal.some(value => value)) {
                    valueToSet = channelConfig.chValueOff;
                    valueToSet2 = channelConfig.chValueOff2;
                }
                else if (resultExpensive.some(value => value)) {
                    valueToSet = channelConfig.chValueOff;
                    valueToSet2 = channelConfig.chValueOn2;
                }
                else {
                    this.adapter.log.debug(`[tibberCalculator]: channel ${channel} SBB - no slot matches current quarter, skipping output`);
                }
                const jsonOutput = filteredPrices
                    .map((entry, index) => ({
                    hour: entry.startsAt ? new Date(entry.startsAt).getHours() : null,
                    startsAt: entry.startsAt,
                    total: entry.total,
                    output: resultCheap[index] !== undefined ? true : false,
                }))
                    .sort((a, b) => new Date(a.startsAt ?? 0).getTime() - new Date(b.startsAt ?? 0).getTime());
                void this.adapter.setState(`Homes.${channelConfig.chHomeID}.Calculations.${channel}.OutputJSON`, JSON.stringify(jsonOutput, null, 2), true);
                const jsonOutput2 = filteredPrices
                    .map((entry) => ({
                    hour: entry.startsAt ? new Date(entry.startsAt).getHours() : null,
                    startsAt: entry.startsAt,
                    total: entry.total,
                    output: expensiveTimeSlots.some((expensive) => expensive.startsAt === entry.startsAt),
                }))
                    .sort((a, b) => new Date(a.startsAt ?? 0).getTime() - new Date(b.startsAt ?? 0).getTime());
                void this.adapter.setState(`Homes.${channelConfig.chHomeID}.Calculations.${channel}.OutputJSON2`, JSON.stringify(jsonOutput2, null, 2), true);
            }
            function calculateMinDelta(cheapTimeSlots, efficiencyLoss) {
                const cheapTotalSum = cheapTimeSlots.reduce((sum, slot) => sum + (slot.total ?? 0), 0);
                const cheapAverage = cheapTotalSum / cheapTimeSlots.length;
                return cheapAverage * efficiencyLoss;
            }
            await this.setChannelOutStates(channel, valueToSet, valueToSet2);
        }
        catch (error) {
            this.adapter.log.warn(this.generateErrorMessage(error, `execute calculator for ${(0, projectUtils_js_1.getCalcTypeDescription)(channelConfig.chType)} in channel ${channel}`));
        }
    }
    async executeCalculatorBestPercentage(channel, modeLTF = false) {
        const now = new Date();
        const channelConfig = this.adapter.config.CalculatorList[channel];
        let valueToSet = channelConfig.chValueOff;
        const percentage = channelConfig.chPercentage;
        try {
            if (!channelConfig.chActive) {
                void this.adapter.setState(`Homes.${channelConfig.chHomeID}.Calculations.${channel}.OutputJSON`, `[]`, true);
            }
            else if (modeLTF && now < channelConfig.chStartTime) {
                const filteredPrices = await this.getPricesLTF(channel, modeLTF);
                filteredPrices.sort((a, b) => (a.total ?? 0) - (b.total ?? 0));
                const cheapestPrice = filteredPrices[0]?.total ?? 0;
                const allowedPrices = filteredPrices.filter(entry => (entry.total ?? 0) <= cheapestPrice * (1 + percentage / 100));
                const channelResult = allowedPrices.map((entry) => checkQuarterMatch(entry));
                const jsonOutput = filteredPrices
                    .map((entry, index) => ({
                    hour: entry.startsAt ? new Date(entry.startsAt).getHours() : null,
                    startsAt: entry.startsAt,
                    total: entry.total,
                    output: channelResult[index] !== undefined ? true : false,
                }))
                    .sort((a, b) => new Date(a.startsAt ?? 0).getTime() - new Date(b.startsAt ?? 0).getTime());
                void this.adapter.setState(`Homes.${channelConfig.chHomeID}.Calculations.${channel}.OutputJSON`, JSON.stringify(jsonOutput, null, 2), true);
            }
            else if (modeLTF && now > channelConfig.chStopTime) {
                void this.adapter.setState(`Homes.${channelConfig.chHomeID}.Calculations.${channel}.OutputJSON`, `[]`, true);
                this.shiftLTF(channel);
            }
            else {
                if (modeLTF && now > (0, date_fns_1.addDays)(channelConfig.chStartTime, channelConfig.chRepeatDays)) {
                    this.shiftLTF(channel);
                }
                const filteredPrices = await this.getPricesLTF(channel, modeLTF);
                filteredPrices.sort((a, b) => (a.total ?? 0) - (b.total ?? 0));
                const cheapestPrice = filteredPrices[0]?.total ?? 0;
                const allowedPrices = filteredPrices.filter(entry => (entry.total ?? 0) <= cheapestPrice * (1 + percentage / 100));
                const channelResult = allowedPrices.map((entry) => checkQuarterMatch(entry));
                if (channelResult.some(value => value)) {
                    valueToSet = channelConfig.chValueOn;
                }
                const jsonOutput = filteredPrices
                    .map((entry, index) => ({
                    hour: entry.startsAt ? new Date(entry.startsAt).getHours() : null,
                    startsAt: entry.startsAt,
                    total: entry.total,
                    output: channelResult[index] !== undefined ? true : false,
                }))
                    .sort((a, b) => new Date(a.startsAt ?? 0).getTime() - new Date(b.startsAt ?? 0).getTime());
                void this.adapter.setState(`Homes.${channelConfig.chHomeID}.Calculations.${channel}.OutputJSON`, JSON.stringify(jsonOutput, null, 2), true);
            }
            await this.setChannelOutStates(channel, valueToSet);
        }
        catch (error) {
            this.adapter.log.warn(this.generateErrorMessage(error, `execute calculator for ${(0, projectUtils_js_1.getCalcTypeDescription)(channelConfig.chType)} in channel ${channel}`));
        }
    }
    async deleteRemovedChannels(homeIds) {
        const rawList = this.adapter.config.CalculatorList;
        if (rawList != null && !Array.isArray(rawList)) {
            this.adapter.log.warn(`[tibberCalculator]: CalculatorList is not an array (${typeof rawList}); skipping removal of deleted calculator channels to avoid deleting existing states`);
            return;
        }
        const list = rawList ?? [];
        for (const homeId of homeIds) {
            const prefix = `${this.adapter.namespace}.Homes.${homeId}.Calculations.`;
            const channels = new Set();
            try {
                for (const type of ["channel", "state"]) {
                    const view = await this.adapter.getObjectViewAsync("system", type, { startkey: prefix, endkey: `${prefix}\u9999` });
                    for (const row of view?.rows ?? []) {
                        const index = Number(row.id.slice(prefix.length).split(".")[0]);
                        if (Number.isInteger(index) && index >= 0) {
                            channels.add(index);
                        }
                    }
                }
                for (const index of channels) {
                    if (index < list.length && list[index]?.chHomeID === homeId) {
                        continue;
                    }
                    await this.adapter.delObjectAsync(`Homes.${homeId}.Calculations.${index}`, { recursive: true });
                    this.adapter.log.info(`[tibberCalculator]: removed states of calculator channel ${index} (no longer configured for this home)`);
                }
            }
            catch (error) {
                this.adapter.log.warn(this.generateErrorMessage(error, `removal of deleted calculator channels`));
            }
        }
    }
    async setChannelOutStates(channel, valueToSet, valueToSet2 = `EMPTY`) {
        const channelConfig = this.adapter.config.CalculatorList[channel];
        const isCustom = (target) => (target?.length ?? 0) > 10 && !target.startsWith("choose your state to drive");
        const foreign = isCustom(channelConfig?.chTargetState);
        const sOutState = foreign ? channelConfig.chTargetState : `Homes.${channelConfig.chHomeID}.Calculations.${channel}.Output`;
        await this.writeIfChanged(channel, sOutState, convertValue(valueToSet), foreign);
        if (valueToSet2 != `EMPTY`) {
            const foreign2 = isCustom(channelConfig?.chTargetState2);
            const sOutState2 = foreign2 ? channelConfig.chTargetState2 : `Homes.${channelConfig.chHomeID}.Calculations.${channel}.Output2`;
            await this.writeIfChanged(channel, sOutState2, convertValue(valueToSet2), foreign2);
        }
    }
    async writeIfChanged(channel, id, value, foreign) {
        try {
            const resend = this.adapter.config.CalculatorResendOutputs === true;
            const current = resend ? null : foreign ? await this.adapter.getForeignStateAsync(id) : await this.adapter.getStateAsync(id);
            if (current && current.ack && current.val === value) {
                this.adapter.log.debug(`[tibberCalculator]: channel ${channel} - state ${id} already ${String(value)}, not written again`);
                return;
            }
        }
        catch {
        }
        if (foreign) {
            await this.adapter.setForeignStateAsync(id, value);
        }
        else {
            await this.adapter.setState(id, value, true);
        }
        this.adapter.log.debug(`[tibberCalculator]: channel ${channel} - setting state: ${id} to ${String(value)}`);
    }
    logInvalidPriceJson(stateName) {
        return (reason) => this.adapter.log.debug(`[tibberCalculator]: ${stateName}.json ignored - ${reason}`);
    }
    async getPricesLTF(channel, modeLTF, modeTwoDays = false) {
        const { chHomeID, chStartTime, chStopTime } = this.adapter.config.CalculatorList[channel];
        const pricesToday = parsePriceArray(await this.getStateValue(`Homes.${chHomeID}.PricesToday.json`), this.logInvalidPriceJson(`PricesToday`));
        const pricesTomorrow = parsePriceArray(await this.getStateValue(`Homes.${chHomeID}.PricesTomorrow.json`), this.logInvalidPriceJson(`PricesTomorrow`));
        let mergedPrices = pricesToday;
        if (pricesTomorrow.length !== 0) {
            mergedPrices = [...pricesToday, ...pricesTomorrow];
        }
        if (!modeLTF) {
            if (!modeTwoDays) {
                return pricesToday;
            }
            return mergedPrices;
        }
        const pricesYesterday = parsePriceArray(await this.getStateValue(`Homes.${chHomeID}.PricesYesterday.json`), this.logInvalidPriceJson(`PricesYesterday`));
        const startTime = chStartTime;
        const stopTime = chStopTime;
        if (pricesYesterday.length !== 0) {
            mergedPrices = [...pricesYesterday, ...mergedPrices];
        }
        const filteredPrices = mergedPrices.filter(price => {
            const priceDate = new Date(price.startsAt ?? 0);
            return priceDate >= startTime && priceDate < stopTime;
        });
        return filteredPrices;
    }
    shiftLTF(channel) {
        const { chHomeID, chRepeatDays, chStartTime, chStopTime } = this.adapter.config.CalculatorList[channel];
        if (chRepeatDays == 0) {
            void this.adapter.setState(`Homes.${chHomeID}.Calculations.${channel}.Active`, false, true);
            return;
        }
        const newStartTime = (0, date_fns_1.addDays)(chStartTime, chRepeatDays);
        const newStopTime = (0, date_fns_1.addDays)(chStopTime, chRepeatDays);
        void this.adapter.setState(`Homes.${chHomeID}.Calculations.${channel}.StartTime`, (0, date_fns_1.format)(newStartTime, "yyyy-MM-dd'T'HH:mm:ss.SSSXXX"), true);
        void this.adapter.setState(`Homes.${chHomeID}.Calculations.${channel}.StopTime`, (0, date_fns_1.format)(newStopTime, "yyyy-MM-dd'T'HH:mm:ss.SSSXXX"), true);
        this.adapter.config.CalculatorList[channel].chStartTime = (0, date_fns_1.addDays)(chStartTime, chRepeatDays);
        this.adapter.config.CalculatorList[channel].chStopTime = (0, date_fns_1.addDays)(chStopTime, chRepeatDays);
    }
}
exports.TibberCalculator = TibberCalculator;
function checkQuarterMatch(entry) {
    const now = new Date();
    const start = (0, date_fns_1.parseISO)(entry.startsAt ?? "");
    const end = (0, date_fns_1.addMinutes)(start, 15);
    return now >= start && now < end;
}
function convertValue(Value) {
    if (Value.toLowerCase() === "true") {
        return true;
    }
    else if (Value.toLowerCase() === "false") {
        return false;
    }
    const numericValue = Value.trim() === "" ? NaN : Number(Value);
    return Number.isFinite(numericValue) ? numericValue : Value;
}
function parsePriceArray(value, onInvalid) {
    if (typeof value !== "string" || value.trim() === "") {
        return [];
    }
    try {
        const parsed = JSON.parse(value);
        if (Array.isArray(parsed)) {
            return parsed;
        }
        onInvalid?.("JSON is not an array");
        return [];
    }
    catch (error) {
        onInvalid?.(`invalid JSON: ${error.message}`);
        return [];
    }
}
//# sourceMappingURL=tibberCalculator.js.map