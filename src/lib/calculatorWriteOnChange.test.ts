import assert from "node:assert";
import { createMockAdapter } from "./testHelpers.test.ts";
import { TibberCalculator } from "./tibberCalculator.ts";

type Writer = { writeIfChanged(channel: number, id: string, value: boolean | number | string, foreign: boolean): Promise<void> };

/**
 * Calculator with a foreign target state that already holds `val`/`ack`, counting the foreign writes.
 *
 * @param val - Current value of the foreign state (undefined = state does not exist).
 * @param ack - Current ack flag of the foreign state.
 * @param resend - Value of the option CalculatorResendOutputs.
 * @returns The calculator (as writer) and the list of foreign writes.
 */
function setup(val?: unknown, ack = true, resend = false): { calc: Writer; writes: unknown[] } {
	const { adapter } = createMockAdapter({ CalculatorResendOutputs: resend });
	const writes: unknown[] = [];
	const a = adapter as unknown as {
		getForeignStateAsync: (id: string) => Promise<unknown>;
		setForeignStateAsync: (id: string, v: unknown) => Promise<void>;
	};
	a.getForeignStateAsync = () => Promise.resolve(val === undefined ? null : { val, ack });
	a.setForeignStateAsync = (_id, v) => {
		writes.push(v);
		return Promise.resolve();
	};
	return { calc: new TibberCalculator(adapter) as unknown as Writer, writes };
}

describe("TibberCalculator – output only written on change (#1008)", () => {
	it("does not write a confirmed, unchanged target state again", async () => {
		const { calc, writes } = setup(true, true);
		await calc.writeIfChanged(0, "shelly.0.relay.Switch", true, true);
		assert.deepStrictEqual(writes, []);
	});

	it("writes when the value differs (e.g. switched by hand)", async () => {
		const { calc, writes } = setup(false, true);
		await calc.writeIfChanged(0, "shelly.0.relay.Switch", true, true);
		assert.deepStrictEqual(writes, [true]);
	});

	it("writes a confirmed, unchanged value again when CalculatorResendOutputs is on", async () => {
		const { calc, writes } = setup(true, true, true);
		await calc.writeIfChanged(0, "shelly.0.relay.Switch", true, true);
		assert.deepStrictEqual(writes, [true]);
	});

	it("writes again if the last command was not confirmed (ack false)", async () => {
		const { calc, writes } = setup(true, false);
		await calc.writeIfChanged(0, "shelly.0.relay.Switch", true, true);
		assert.deepStrictEqual(writes, [true]);
	});

	it("writes if the target state has no value yet", async () => {
		const { calc, writes } = setup(undefined);
		await calc.writeIfChanged(0, "shelly.0.relay.Switch", 42, true);
		assert.deepStrictEqual(writes, [42]);
	});

	it("skips the own Output state the same way", async () => {
		const { adapter, store } = createMockAdapter();
		const id = "Homes.h1.Calculations.0.Output";
		store.states[id] = true;
		let written = 0;
		const a = adapter as unknown as { setState: (id: string, v: unknown, ack: boolean) => Promise<void> };
		a.setState = () => {
			written++;
			return Promise.resolve();
		};
		const calc = new TibberCalculator(adapter) as unknown as Writer;
		await calc.writeIfChanged(0, id, true, false);
		assert.strictEqual(written, 0);
		await calc.writeIfChanged(0, id, false, false);
		assert.strictEqual(written, 1);
	});
});
