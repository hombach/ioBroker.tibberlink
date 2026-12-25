import assert from "node:assert";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import axios from "axios";
import { createMockAdapter } from "./testHelpers.test.ts";
import {
	decodeFlattenedData,
	normalizeWeeklyForecastMarket,
	parseWeeklyForecastPage,
	richTextToPlainText,
	TibberWeeklyForecast,
	WEEKLY_FORECAST_INTERVAL_MS,
	WEEKLY_FORECAST_TIMEOUT_MS,
	WEEKLY_FORECAST_URLS,
} from "./weeklyForecast.ts";

/**
 * Loads a saved Tibber forecast page (only the __NEXT_DATA__ script is kept).
 *
 * @param market - Market code.
 * @returns Page HTML.
 */
function fixture(market: string): string {
	return readFileSync(join(__dirname, "..", "..", "test", "fixtures", "weeklyForecast", market + ".html"), "utf8");
}

/** Block description for synthetic pages. */
interface SyntheticBlock {
	type?: string;
	contentType?: string;
	metaTitle?: string;
	title?: string;
	text?: string;
	cta?: string;
	updatedAt?: string;
}

/**
 * Builds a minimal page with the given blocks in the flattened Tibber format.
 *
 * @param blocks - Blocks of the page.
 * @returns Page HTML.
 */
function buildPage(blocks: SyntheticBlock[]): string {
	const flat: unknown[] = [null];
	const put = (value: unknown): string => {
		flat.push(value);
		return String(flat.length - 1);
	};
	const blockRefs = blocks.map(b => {
		const fields: Record<string, string> = {};
		for (const key of ["type", "metaTitle", "title", "text"] as const) {
			if (b[key] !== undefined) {
				fields[key] = put(b[key]);
			}
		}
		if (b.cta !== undefined) {
			fields.primaryCtaText = put(b.cta);
		}
		const sys: Record<string, unknown> = { publishedVersion: 3 };
		if (b.updatedAt !== undefined) {
			sys.updatedAt = put(b.updatedAt);
		}
		if (b.contentType !== undefined) {
			sys.contentType = put({ sys: put({ id: put(b.contentType) }) });
		}
		return put({ fields: put(fields), sys: put(sys) });
	});
	const presentation = put({ fields: put({ blocks: put(blockRefs) }) });
	flat[0] = { responses: put({ presentation }) };
	const next = { props: { pageProps: { data: JSON.stringify(flat) } } };
	return '<html><head><script id="__NEXT_DATA__" type="application/json">' + JSON.stringify(next) + "<\/script></head></html>";
}

describe("weeklyForecast – parseWeeklyForecastPage (live fixtures)", () => {
	it("extracts title, summary, full text and updatedAt from the German page", () => {
		const f = parseWeeklyForecastPage(fixture("de"));
		assert.ok(f);
		assert.strictEqual(f.title, "Prognose für Kalenderwoche 52");
		assert.match(f.summary, /^Die Strompreise sinken voraussichtlich deutlich\./);
		assert.match(f.summary, /HINWEIS: Wir machen Winterpause\./);
		assert.match(f.text, /^Preisentwicklung in Deutschland\n\nPreisprognose: /);
		assert.match(f.text, /\nGründe:\nWind zieht an: /);
		assert.match(f.text, /\nFazit: /);
		assert.strictEqual(f.updatedAt, "2026-12-22T16:49:38.379Z");
		for (const marketing of [
			"Sorgen wegen hoher Winterpreise",
			"Stromangebot",
			"Stromnachfrage",
			"Simple Fix",
			"Die aktuellen Strompreise",
		]) {
			assert.ok(!f.text.includes(marketing) && !f.summary.includes(marketing), "marketing excluded: " + marketing);
		}
		assert.doesNotMatch(f.text + f.summary + f.title, /<[^>]+>|&[a-z]+;/);
	});

	it("extracts the Dutch page including the tip of the week, without the app promo", () => {
		const f = parseWeeklyForecastPage(fixture("nl"));
		assert.ok(f);
		assert.strictEqual(f.title, "Prognose voor 21 dec t/m 27 dec");
		assert.match(f.summary, /^Op basis van verschillende bronnen/);
		assert.match(f.text, /^Nederland\n\n/);
		assert.match(f.text, /- Weekgemiddelde: €0,128\/kWh/);
		assert.match(f.text, /Tip van de week/);
		assert.ok(!f.text.includes("Blijf op de hoogte"), "app promo excluded");
		assert.ok(!f.text.includes("Download onze app"), "app promo excluded");
		assert.strictEqual(f.updatedAt, "2026-12-21T14:43:12.469Z");
	});

	it("extracts the Norwegian and Swedish pages with their regional sections", () => {
		const no = parseWeeklyForecastPage(fixture("no"));
		assert.ok(no);
		assert.strictEqual(no.title, "Ukentlig sammendrag uke 51");
		assert.match(no.text, /Region sør \(NO1, 2, 5\)/);
		assert.match(no.text, /Region nord \(NO3, 4\)/);
		assert.ok(!no.text.includes("Norgespris"), "Norgespris marketing excluded");

		const se = parseWeeklyForecastPage(fixture("se"));
		assert.ok(se);
		assert.strictEqual(se.title, "Elprisprognos 21 - 27 december");
		assert.match(se.text, /Norra Sverige \(SE1, SE2\)/);
		assert.match(se.text, /Södra Sverige \(SE3, SE4\)/);
		assert.ok(!se.text.includes("vinterns elpriser"), "winter marketing excluded");
	});
});

describe("weeklyForecast – resilient parsing", () => {
	it("returns undefined without __NEXT_DATA__", () => {
		assert.strictEqual(parseWeeklyForecastPage("<html><body>Prognose</body></html>"), undefined);
		assert.strictEqual(parseWeeklyForecastPage(""), undefined);
	});

	it("returns undefined for invalid JSON or unexpected structures", () => {
		assert.strictEqual(parseWeeklyForecastPage('<script id="__NEXT_DATA__">{broken<\/script>'), undefined);
		assert.strictEqual(parseWeeklyForecastPage('<script id="__NEXT_DATA__">{"props":{}}<\/script>'), undefined);
		assert.strictEqual(
			parseWeeklyForecastPage('<script id="__NEXT_DATA__">{"props":{"pageProps":{"data":"not json"}}}<\/script>'),
			undefined,
		);
		assert.strictEqual(
			parseWeeklyForecastPage('<script id="__NEXT_DATA__">{"props":{"pageProps":{"data":"[{\\"a\\":\\"99\\"}]"}}}<\/script>'),
			undefined,
		);
		assert.strictEqual(parseWeeklyForecastPage(buildPage([{ type: "Default", contentType: "hero", title: "Hero" }])), undefined);
	});

	it("parses a plain (non-flattened) page data object as well", () => {
		const page = {
			props: {
				pageProps: {
					data: {
						responses: {
							presentation: {
								fields: {
									blocks: [
										{ sys: { contentType: { sys: { id: "hero" } } }, fields: { type: "Default", title: "Hero" } },
										{
											sys: { updatedAt: "2026-01-05T10:00:00.000Z" },
											fields: { type: "Core/CenteredText+Media", title: "Prognose für Kalenderwoche 2", text: "Kurz." },
										},
									],
								},
							},
						},
					},
				},
			},
		};
		const f = parseWeeklyForecastPage('<script id="__NEXT_DATA__">' + JSON.stringify(page) + "<\/script>");
		assert.deepStrictEqual(f, {
			title: "Prognose für Kalenderwoche 2",
			summary: "Kurz.",
			text: "Kurz.",
			updatedAt: "2026-01-05T10:00:00.000Z",
		});
	});

	it("stops at the first marketing block", () => {
		const html = buildPage([
			{ type: "Default", contentType: "hero", title: "Hero" },
			{},
			{
				type: "Core/CenteredText+Media",
				title: "Prognose für Kalenderwoche 3",
				text: "Summary",
				updatedAt: "2026-01-12T08:00:00.000Z",
			},
			{ type: "Core/Media+Text", title: "Details", text: "Preisprognose: ...", updatedAt: "2026-01-12T09:00:00.000Z" },
			{ type: "Core/Text+Media", metaTitle: "DE Prices - Forecast- text block 3 app", title: "App", text: "Download" },
			{ type: "Core/Text+Media", title: "Later", text: "Should not appear" },
		]);
		const f = parseWeeklyForecastPage(html);
		assert.ok(f);
		assert.strictEqual(f.title, "Prognose für Kalenderwoche 3");
		assert.strictEqual(f.summary, "Summary");
		assert.strictEqual(f.text, "Details\n\nPreisprognose: ...");
		assert.strictEqual(f.updatedAt, "2026-01-12T09:00:00.000Z");
	});

	it("decodes flattened data with shared references, literal numbers and cycles", () => {
		const flat = [{ a: "1", b: "2", n: 7, t: "3" }, ["4", "4"], { self: "2" }, "text", "x"];
		const decoded = decodeFlattenedData(flat) as { a: unknown[]; b: { self: unknown }; n: number; t: string };
		assert.deepStrictEqual(decoded.a, ["x", "x"]);
		assert.strictEqual(decoded.b.self, decoded.b);
		assert.strictEqual(decoded.n, 7);
		assert.strictEqual(decoded.t, "text");
		assert.strictEqual(decodeFlattenedData([]), undefined);
	});

	it("converts rich text with paragraphs, line breaks and lists to plain text", () => {
		const doc = {
			nodeType: "document",
			content: [
				{ nodeType: "paragraph", content: [{ nodeType: "text", value: "A & B\nnext" }] },
				{
					nodeType: "unordered-list",
					content: [
						{ nodeType: "list-item", content: [{ nodeType: "paragraph", content: [{ nodeType: "text", value: "item" }] }] },
					],
				},
			],
		};
		const text = richTextToPlainText(doc)
			.replace(/\n{3,}/g, "\n\n")
			.trim();
		assert.strictEqual(text, "A & B\nnext\n\n- item");
		const html = buildPage([
			{ type: "Core/CenteredText+Media", title: "Prognose &amp; mehr", text: "Kurz &lt;b&gt;fett&lt;/b&gt; &#x27;x&#x27;" },
		]);
		const f = parseWeeklyForecastPage(html);
		assert.ok(f);
		assert.strictEqual(f.title, "Prognose & mehr");
		assert.strictEqual(f.summary, "Kurz <b>fett</b> 'x'");
		assert.strictEqual(richTextToPlainText(undefined), "");
	});

	it("normalizes the configured market", () => {
		assert.strictEqual(normalizeWeeklyForecastMarket("NL"), "nl");
		assert.strictEqual(normalizeWeeklyForecastMarket(" se "), "se");
		assert.strictEqual(normalizeWeeklyForecastMarket("fr"), "de");
		assert.strictEqual(normalizeWeeklyForecastMarket(undefined), "de");
	});
});

type GetStub = (url: string, config: Record<string, unknown>) => Promise<unknown>;

/**
 * Runs fn with axios.get replaced by stub.
 *
 * @param stub - Replacement for axios.get.
 * @param fn - Test body.
 */
async function withGet(stub: GetStub, fn: () => Promise<void>): Promise<void> {
	const original = axios.get;
	(axios as unknown as { get: GetStub }).get = stub;
	try {
		await fn();
	} finally {
		(axios as unknown as { get: typeof original }).get = original;
	}
}

/**
 * Creates a forecast instance with captured warnings and recorded intervals.
 *
 * @param config - Adapter config overrides.
 */
function makeForecast(config: Record<string, unknown>): {
	forecast: TibberWeeklyForecast;
	store: ReturnType<typeof createMockAdapter>["store"];
	warnings: string[];
	intervals: { ms: number; cleared: boolean }[];
} {
	const { adapter, store } = createMockAdapter(config);
	const warnings: string[] = [];
	(adapter.log as { warn: (msg: string) => void }).warn = msg => warnings.push(msg);
	const intervals: { ms: number; cleared: boolean }[] = [];
	const a = adapter as unknown as {
		setInterval: (fn: () => void, ms: number) => unknown;
		clearInterval: (t: unknown) => void;
	};
	a.setInterval = (_fn, ms) => {
		const entry = { ms, cleared: false };
		intervals.push(entry);
		return entry;
	};
	a.clearInterval = t => {
		(t as { cleared: boolean }).cleared = true;
	};
	return { forecast: new TibberWeeklyForecast(adapter), store, warnings, intervals };
}

describe("TibberWeeklyForecast – states, timer and errors", () => {
	it("does not fetch and does not schedule a timer when disabled", async () => {
		for (const config of [{}, { UseWeeklyForecast: false }]) {
			const { forecast, store, intervals } = makeForecast(config);
			let calls = 0;
			await withGet(
				() => {
					calls++;
					return Promise.resolve({ data: fixture("de"), status: 200 });
				},
				() => forecast.start(),
			);
			assert.strictEqual(calls, 0);
			assert.strictEqual(intervals.length, 0);
			assert.deepStrictEqual(Object.keys(store.objects), []);
		}
	});

	it("creates the channel and read-only states and writes the German forecast", async () => {
		const { forecast, store, intervals } = makeForecast({ UseWeeklyForecast: true, WeeklyForecastMarket: "de" });
		const urls: string[] = [];
		let timeout: unknown;
		await withGet(
			(url, cfg) => {
				urls.push(url);
				timeout = cfg.timeout;
				return Promise.resolve({ data: fixture("de"), status: 200 });
			},
			() => forecast.start(),
		);
		assert.deepStrictEqual(urls, [WEEKLY_FORECAST_URLS.de]);
		assert.strictEqual(timeout, WEEKLY_FORECAST_TIMEOUT_MS);
		assert.deepStrictEqual(
			intervals.map(i => i.ms),
			[WEEKLY_FORECAST_INTERVAL_MS],
		);
		assert.strictEqual((store.objects["WeeklyForecast"] as { type?: string }).type, "channel");
		assert.strictEqual(store.states["WeeklyForecast.Title"], "Prognose für Kalenderwoche 52");
		assert.match(String(store.states["WeeklyForecast.Summary"]), /^Die Strompreise sinken/);
		assert.match(String(store.states["WeeklyForecast.Text"]), /Preisprognose:/);
		assert.strictEqual(store.states["WeeklyForecast.UpdatedAt"], "2026-12-22T16:49:38.379Z");
		assert.strictEqual(store.states["WeeklyForecast.SourceUrl"], "https://tibber.com/de/strompreisentwicklung");
		const common = (id: string): { role?: string; read?: boolean; write?: boolean; type?: string } =>
			(store.objects[id] as { common: { role?: string; read?: boolean; write?: boolean; type?: string } }).common;
		assert.strictEqual(common("WeeklyForecast.Title").role, "text");
		assert.strictEqual(common("WeeklyForecast.UpdatedAt").role, "date");
		assert.strictEqual(common("WeeklyForecast.SourceUrl").role, "url");
		for (const id of ["Title", "Summary", "Text", "UpdatedAt", "SourceUrl"]) {
			assert.strictEqual(common("WeeklyForecast." + id).read, true, id);
			assert.strictEqual(common("WeeklyForecast." + id).write, false, id);
			assert.strictEqual(common("WeeklyForecast." + id).type, "string", id);
		}
		forecast.stop();
	});

	it("uses the configured market URL", async () => {
		const { forecast, store } = makeForecast({ UseWeeklyForecast: true, WeeklyForecastMarket: "nl" });
		const urls: string[] = [];
		await withGet(
			url => {
				urls.push(url);
				return Promise.resolve({ data: fixture("nl"), status: 200 });
			},
			() => forecast.start(),
		);
		assert.deepStrictEqual(urls, ["https://tibber.com/nl/stroomprijsprognose"]);
		assert.strictEqual(store.states["WeeklyForecast.Title"], "Prognose voor 21 dec t/m 27 dec");
		forecast.stop();
	});

	it("clears the refresh timer on stop (unload) and does not schedule it twice", async () => {
		const { forecast, intervals } = makeForecast({ UseWeeklyForecast: true });
		await withGet(
			() => Promise.resolve({ data: fixture("de"), status: 200 }),
			async () => {
				await forecast.start();
				await forecast.start();
			},
		);
		assert.strictEqual(intervals.length, 1);
		forecast.stop();
		assert.strictEqual(intervals[0].cleared, true);
		forecast.stop(); // idempotent
	});

	it("keeps previous states and warns on HTTP errors, network errors and timeouts", async () => {
		const { forecast, store, warnings } = makeForecast({ UseWeeklyForecast: true });
		await withGet(
			() => Promise.resolve({ data: fixture("de"), status: 200 }),
			() => forecast.start(),
		);
		const before = { ...store.states };
		const errors: unknown[] = [
			Object.assign(new Error("Request failed with status code 503"), { isAxiosError: true, response: { status: 503 } }),
			Object.assign(new Error("getaddrinfo ENOTFOUND tibber.com"), { isAxiosError: true }),
			Object.assign(new Error("timeout of 15000ms exceeded"), { isAxiosError: true, code: "ECONNABORTED" }),
		];
		for (const err of errors) {
			await withGet(
				() => Promise.reject(err),
				async () => {
					assert.strictEqual(await forecast.update(), false);
				},
			);
		}
		assert.deepStrictEqual(store.states, before);
		assert.strictEqual(warnings.length, 3, warnings.join(" | "));
		assert.match(warnings[0], /HTTP 503/);
		assert.match(warnings[1], /ENOTFOUND/);
		assert.match(warnings[2], /timeout of 15000ms exceeded/);

		// same error again: no repeated warning
		await withGet(
			() => Promise.reject(errors[2]),
			async () => {
				await forecast.update();
			},
		);
		assert.strictEqual(warnings.length, 3);
		forecast.stop();
	});

	it("warns and keeps states if the page structure is not recognized", async () => {
		const { forecast, store, warnings } = makeForecast({ UseWeeklyForecast: true });
		await withGet(
			() => Promise.resolve({ data: fixture("de"), status: 200 }),
			() => forecast.start(),
		);
		const before = { ...store.states };
		await withGet(
			() => Promise.resolve({ data: "<html>redesigned</html>", status: 200 }),
			async () => {
				assert.strictEqual(await forecast.update(), false);
			},
		);
		assert.deepStrictEqual(store.states, before);
		assert.strictEqual(warnings.length, 1);
		assert.match(warnings[0], /no forecast text found/);
		forecast.stop();
	});

	it("does not write states if stopped while a download is running", async () => {
		const { forecast, store } = makeForecast({ UseWeeklyForecast: true });
		await withGet(
			() => {
				forecast.stop();
				return Promise.resolve({ data: fixture("de"), status: 200 });
			},
			async () => {
				assert.strictEqual(await forecast.update(), false);
			},
		);
		assert.strictEqual(store.states["WeeklyForecast.Title"], undefined);
	});

	it("skips overlapping updates", async () => {
		const { forecast } = makeForecast({ UseWeeklyForecast: true });
		let calls = 0;
		let release: () => void = () => {};
		await withGet(
			() => {
				calls++;
				return new Promise(resolve => {
					release = (): void => resolve({ data: fixture("de"), status: 200 });
				});
			},
			async () => {
				const first = forecast.update();
				assert.strictEqual(await forecast.update(), false);
				release();
				assert.strictEqual(await first, true);
			},
		);
		assert.strictEqual(calls, 1);
		forecast.stop();
	});
});
