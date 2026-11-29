import assert from "node:assert";
import { enCalcType } from "./projectUtils.ts";
import { createMockAdapter } from "./testHelpers.test.ts";
import { TibberCalculator } from "./tibberCalculator.ts";

const HOME = "test-home-1";

describe("TibberCalculator – setupCalculatorStates is complete when it resolves", () => {
	it("creates the channel states before the promise resolves", async () => {
		const { adapter, store } = createMockAdapter({
			UseCalculator: true,
			CalculatorList: [
				{
					chType: enCalcType.BestCost,
					chActive: false,
					chHomeID: HOME,
					chName: "Test",
					chValueOn: "true",
					chValueOff: "false",
					chTargetState: "",
					chTriggerPrice: 0.2,
				},
			],
		});
		// simulate a real object DB: object creation takes a moment
		const a = adapter as unknown as { setObjectNotExistsAsync: (id: string, obj: object) => Promise<void> };
		const original = a.setObjectNotExistsAsync.bind(adapter);
		a.setObjectNotExistsAsync = (id, obj) => new Promise(resolve => setTimeout(() => void original(id, obj).then(resolve), 5));
		const calc = new TibberCalculator(adapter);

		await calc.setupCalculatorStates(HOME, 0);

		// no drainMicrotasks() on purpose: everything the first calculator run needs must exist now
		for (const state of ["Active", "Output", "TriggerPrice"]) {
			assert.ok(store.objects[`Homes.${HOME}.Calculations.0.${state}`], `${state} object missing after setup`);
		}
	});

	it("creates the block and JSON output states before the promise resolves (best hours block)", async () => {
		const { adapter, store } = createMockAdapter({
			UseCalculator: true,
			CalculatorList: [
				{
					chType: enCalcType.BestHoursBlock,
					chActive: false,
					chHomeID: HOME,
					chName: "Test",
					chValueOn: "true",
					chValueOff: "false",
					chTargetState: "",
					chAmountHours: 4,
				},
			],
		});
		const a = adapter as unknown as { setObjectNotExistsAsync: (id: string, obj: object) => Promise<void> };
		const original = a.setObjectNotExistsAsync.bind(adapter);
		a.setObjectNotExistsAsync = (id, obj) => new Promise(resolve => setTimeout(() => void original(id, obj).then(resolve), 5));
		const calc = new TibberCalculator(adapter);

		await calc.setupCalculatorStates(HOME, 0);

		for (const state of ["OutputJSON", "AverageTotalCost", "BlockStartFullHour", "BlockEndFullHour", "BlockStart", "BlockEnd"]) {
			assert.ok(store.objects[`Homes.${HOME}.Calculations.0.${state}`], `${state} object missing after setup`);
		}
	});
});

describe("TibberCalculator – channel type change removes the block states", () => {
	it("deletes current and former block state names when the type has no block result", async () => {
		const { adapter, store } = createMockAdapter({
			UseCalculator: true,
			CalculatorList: [
				{
					chType: enCalcType.BestCostLTF,
					chActive: false,
					chHomeID: HOME,
					chName: "Test",
					chValueOn: "true",
					chValueOff: "false",
					chTargetState: "",
					chTriggerPrice: 0.2,
				},
			],
		});
		// leftovers of a former "best hours block" channel (seen like this on a real installation)
		const leftovers = ["BlockStartFullHour", "BlockEndFullHour", "BlockStart", "BlockEnd", "BlockStartTime", "BlockStopTime", "BlockStop", "AverageTotalCost"];
		for (const state of leftovers) {
			store.objects[`Homes.${HOME}.Calculations.0.${state}`] = { type: "state", common: {}, native: {} };
		}
		const calc = new TibberCalculator(adapter);

		await calc.setupCalculatorStates(HOME, 0);

		for (const state of leftovers) {
			assert.strictEqual(store.objects[`Homes.${HOME}.Calculations.0.${state}`], undefined, `${state} should have been removed`);
		}
		assert.ok(store.objects[`Homes.${HOME}.Calculations.0.TriggerPrice`], "TriggerPrice must still be created");
	});
});
