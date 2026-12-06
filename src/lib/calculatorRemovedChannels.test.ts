import assert from "node:assert";
import { createMockAdapter } from "./testHelpers.test.ts";
import { TibberCalculator } from "./tibberCalculator.ts";

const H1 = "home-1";
const H2 = "home-2";

/**
 * Adds a calculator channel with a few states to the mock object DB.
 *
 * @param objects - Mock object store.
 * @param home - Home ID.
 * @param index - Channel number.
 */
function addChannel(objects: Record<string, unknown>, home: string, index: number): void {
	objects[`Homes.${home}.Calculations.${index}`] = { type: "channel", common: {}, native: {} };
	for (const state of ["Active", "Output", "OutputJSON"]) {
		objects[`Homes.${home}.Calculations.${index}.${state}`] = { type: "state", common: {}, native: {} };
	}
}

describe("TibberCalculator – states of removed channels are deleted", () => {
	it("deletes channels beyond the end of CalculatorList and keeps the configured ones", async () => {
		const { adapter, store } = createMockAdapter({ CalculatorList: [{ chHomeID: H1 }, { chHomeID: H1 }] });
		for (const i of [0, 1, 2, 3]) {
			addChannel(store.objects, H1, i);
		}
		await new TibberCalculator(adapter).deleteRemovedChannels([H1]);

		assert.ok(store.objects[`Homes.${H1}.Calculations.0.Active`]);
		assert.ok(store.objects[`Homes.${H1}.Calculations.1.Output`]);
		assert.strictEqual(store.objects[`Homes.${H1}.Calculations.2`], undefined);
		assert.strictEqual(store.objects[`Homes.${H1}.Calculations.3.OutputJSON`], undefined);
	});

	it("deletes all channels when CalculatorList is empty", async () => {
		const { adapter, store } = createMockAdapter({ CalculatorList: [] });
		addChannel(store.objects, H1, 0);
		await new TibberCalculator(adapter).deleteRemovedChannels([H1]);
		assert.deepStrictEqual(
			Object.keys(store.objects).filter(id => id.includes("Calculations")),
			[],
		);
	});

	it("deletes a channel under its old home after it was moved to another home", async () => {
		const { adapter, store } = createMockAdapter({ CalculatorList: [{ chHomeID: H2 }] });
		addChannel(store.objects, H1, 0);
		addChannel(store.objects, H2, 0);
		await new TibberCalculator(adapter).deleteRemovedChannels([H1, H2]);
		assert.strictEqual(store.objects[`Homes.${H1}.Calculations.0.Active`], undefined);
		assert.ok(store.objects[`Homes.${H2}.Calculations.0.Active`]);
	});

	it("does not touch other states of the home", async () => {
		const { adapter, store } = createMockAdapter({ CalculatorList: [] });
		store.objects[`Homes.${H1}.PricesToday.json`] = { type: "state", common: {}, native: {} };
		await new TibberCalculator(adapter).deleteRemovedChannels([H1]);
		assert.ok(store.objects[`Homes.${H1}.PricesToday.json`]);
	});

	it("does not delete channels when CalculatorList is a non-array value", async () => {
		const { adapter, store } = createMockAdapter({ CalculatorList: { chHomeID: H1 } });
		addChannel(store.objects, H1, 0);
		const warnings: string[] = [];
		adapter.log.warn = (msg: string): void => {
			warnings.push(msg);
		};
		await new TibberCalculator(adapter).deleteRemovedChannels([H1]);
		assert.ok(store.objects[`Homes.${H1}.Calculations.0.Active`]);
		assert.ok(store.objects[`Homes.${H1}.Calculations.0`]);
		assert.strictEqual(warnings.length, 1);
		assert.match(warnings[0], /CalculatorList is not an array/);
	});
});
