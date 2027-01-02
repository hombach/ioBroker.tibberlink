/**
 * Missing parent objects (folder / device / channel) above the adapter's states.
 *
 * The adapter creates its states (and a few channels/folders) directly, but most grouping levels above
 * them are never created as objects, e.g. `Homes`, `Homes.<homeId>`, `Homes.<homeId>.PricesToday`,
 * `Homes.<homeId>.PricesToday.average`, `Homes.<homeId>.Owner.ContactInfo`, `LocalPulse`,
 * `LocalPulse.<n>`, `LocalPulse.<n>.PulseInfo` and nested `PulseInfo.*` levels. The ioBroker Admin
 * health check ("missingParents") reports every such missing folder, device or channel.
 *
 * The fix hooks the adapter's object creation (`setObjectNotExistsAsync`, `extendObject` and
 * `extendObjectAsync`, which all modules use) and creates the missing parents with
 * `setObjectNotExistsAsync`, so existing or user-customized objects are never overwritten. An in-memory
 * cache makes sure every parent id is checked at most once per adapter run, so state updates cause no
 * additional object DB calls. A one-time pass over the stored objects at startup repairs objects from
 * earlier adapter versions that may not be updated again soon.
 */

import { isOwnerObjectId } from "./ownerData.js";

/** Adapter members used to create missing parent objects. */
export interface ParentObjectHost {
	/** Adapter namespace, e.g. tibberlink.0. */
	namespace?: string;
	/** Adapter log. */
	log: ioBroker.Logger;
	/** Adapter configuration; Owner parents are not recreated when storing owner data is switched off. */
	config?: Partial<ioBroker.AdapterConfig>;
	/** Creates an object only if it does not exist yet. */
	setObjectNotExistsAsync?: (id: string, obj: ioBroker.SettableObject) => Promise<unknown>;
	/** Reads all objects of this adapter instance. */
	getAdapterObjectsAsync?: () => Promise<Record<string, ioBroker.AnyObject | undefined>>;
}

/** Top-level objects of the instance that are channels, not folders or devices. */
const TOP_LEVEL_CHANNELS = new Set(["info"]);
/** Top-level objects of the instance that are devices. */
const TOP_LEVEL_DEVICES = new Set(["Vehicles", "Chargers"]);
/** Grouping levels below `Homes.<homeId>.Prices*` that contain states. */
const PRICE_SUB_CHANNELS = new Set(["average", "averageRemaining", "maximum", "minimum"]);

interface HookState {
	/** Relative ids of parents that exist (already checked or created). */
	ensured: Set<string>;
	/** Parent creations currently in progress, so concurrent creations share one DB call. */
	pending: Map<string, Promise<void>>;
	/** Original (unhooked) setObjectNotExistsAsync, used to create parents without recursion. */
	setObjectNotExists?: (id: string, obj: ioBroker.SettableObject) => Promise<unknown>;
	/** The hooked functions, to detect if a caller replaced them again. */
	hooked: Map<string, unknown>;
}

// Stored on the adapter instance (global symbol), so the cache is shared even if this module is loaded twice.
const STATE_KEY = Symbol.for("iobroker.tibberlink.parentObjects");

type AnyFunction = (...args: unknown[]) => unknown;

/**
 * Get (or create) the per-adapter hook state.
 *
 * @param adapter - The adapter instance.
 * @returns The hook state of this adapter.
 */
function stateOf(adapter: object): HookState {
	const holder = adapter as unknown as Record<symbol, HookState | undefined>;
	let state = holder[STATE_KEY];
	if (!state) {
		state = { ensured: new Set(), pending: new Map(), hooked: new Map() };
		Object.defineProperty(adapter, STATE_KEY, { value: state, enumerable: false, configurable: true });
	}
	return state;
}

/**
 * Convert a relative or full object id to the relative id without the namespace.
 *
 * @param adapter - The adapter instance.
 * @param id - Relative id (e.g. Homes.abc) or full id (e.g. tibberlink.0.Homes.abc).
 * @returns The relative object id, or an empty string for the instance object itself.
 */
function toRelativeId(adapter: ParentObjectHost, id: string): string {
	const namespace = adapter.namespace || "tibberlink.0";
	if (id === namespace) {
		return "";
	}
	return id.startsWith(`${namespace}.`) ? id.slice(namespace.length + 1) : id;
}

/**
 * Object type for a missing parent object.
 *
 * @param relativeId - Relative id of the missing parent.
 * @returns device for a home or Pulse, channel for the known grouping channels, otherwise folder.
 */
export function parentObjectType(relativeId: string): "device" | "channel" | "folder" {
	const parts = relativeId.split(".");
	switch (parts[0]) {
		case "Homes":
			if (parts.length === 1) {
				return "folder";
			}
			if (parts.length === 2) {
				return "device";
			}
			if (parts.length === 3) {
				// General, Address, Owner, PricesToday, LiveMeasurement, Calculations, ...
				return "channel";
			}
			if (parts.length === 4 && parts[2] === "Owner" && parts[3] === "ContactInfo") {
				return "channel";
			}
			if (parts.length === 4 && /^Prices/.test(parts[2]) && PRICE_SUB_CHANNELS.has(parts[3])) {
				return "channel";
			}
			if (parts.length === 4 && parts[2] === "Calculations") {
				return "channel";
			}
			// e.g. price slot folders PricesToday.<n>
			return "folder";
		case "LocalPulse":
			if (parts.length === 1) {
				return "folder";
			}
			if (parts.length === 2) {
				return "device";
			}
			if (parts.length === 3) {
				// PulseInfo, BridgeInfo
				return "channel";
			}
			// nested PulseInfo.* levels
			return "folder";
		case "Vehicles":
		case "Chargers":
			return parts.length === 1 && TOP_LEVEL_DEVICES.has(parts[0]) ? "device" : "channel";
		default:
			if (parts.length === 1 && TOP_LEVEL_CHANNELS.has(parts[0])) {
				return "channel";
			}
			return "folder";
	}
}

/**
 * Create one missing parent object unless it was already checked.
 *
 * @param adapter - The adapter instance.
 * @param relativeId - Relative id of the parent object.
 */
async function ensureParent(adapter: ParentObjectHost, relativeId: string): Promise<void> {
	if (adapter.config?.StoreOwnerData === false && isOwnerObjectId(adapter.namespace, relativeId)) {
		return;
	}
	const state = stateOf(adapter);
	if (state.ensured.has(relativeId)) {
		return;
	}
	const running = state.pending.get(relativeId);
	if (running) {
		await running;
		return;
	}
	const create = state.setObjectNotExists;
	if (!create) {
		return;
	}
	const task = (async (): Promise<void> => {
		await create(relativeId, {
			type: parentObjectType(relativeId),
			common: { name: relativeId.split(".").pop() || relativeId },
			native: {},
		});
		state.ensured.add(relativeId);
	})();
	state.pending.set(relativeId, task);
	try {
		await task;
	} catch (error) {
		adapter.log.warn(`Could not create missing parent object ${relativeId}: ${error instanceof Error ? error.message : String(error)}`);
	} finally {
		state.pending.delete(relativeId);
	}
}

/**
 * Create all missing parent objects above an object id (not the object itself).
 *
 * @param adapter - The adapter instance.
 * @param id - Relative or full id of the object whose parents are ensured.
 */
export async function ensureParentsOf(adapter: ParentObjectHost, id: string): Promise<void> {
	if (!id || typeof id !== "string") {
		return;
	}
	const parts = toRelativeId(adapter, id).split(".");
	// From the top level down to the direct parent, so parents exist before their children.
	for (let depth = 1; depth < parts.length; depth++) {
		await ensureParent(adapter, parts.slice(0, depth).join("."));
	}
}

/**
 * Hook the object creation functions so every created or merged object gets its parent objects.
 * Safe to call repeatedly; re-hooks if the functions were replaced in between.
 *
 * @param adapter - The adapter instance.
 */
export function installParentObjectHooks(adapter: ParentObjectHost): void {
	if (typeof adapter.setObjectNotExistsAsync !== "function") {
		return;
	}
	const state = stateOf(adapter);
	const target = adapter as unknown as Record<string, unknown>;

	for (const name of ["setObjectNotExistsAsync", "extendObjectAsync", "extendObject"]) {
		const current = target[name];
		if (typeof current !== "function" || current === state.hooked.get(name)) {
			continue;
		}
		const original = (current as AnyFunction).bind(adapter);
		if (name === "setObjectNotExistsAsync") {
			state.setObjectNotExists = original as (id: string, obj: ioBroker.SettableObject) => Promise<unknown>;
		}
		const wrapped = (id: string, obj: unknown, options?: unknown, callback?: (err?: unknown, result?: unknown) => void): Promise<unknown> => {
			if (typeof options === "function") {
				callback = options as (err?: unknown, result?: unknown) => void;
				options = undefined;
			}
			const promise = Promise.resolve(original(id, obj, options)).then(async result => {
				await ensureParentsOf(adapter, id);
				return result;
			});
			if (typeof callback === "function") {
				const cb = callback;
				promise.then(
					result => cb(null, result),
					(error: unknown) => cb(error),
				);
			}
			return promise;
		};
		target[name] = wrapped;
		state.hooked.set(name, wrapped);
	}
}

/**
 * One-time startup repair: create every missing parent object above the objects already stored for
 * this instance, so objects from earlier adapter versions are fixed even if they are not updated soon.
 *
 * @param adapter - The adapter instance.
 * @returns The number of parent objects that were missing.
 */
export async function repairMissingParentObjects(adapter: ParentObjectHost): Promise<number> {
	if (typeof adapter.getAdapterObjectsAsync !== "function" || typeof adapter.setObjectNotExistsAsync !== "function") {
		return 0;
	}
	installParentObjectHooks(adapter);
	let objects: Record<string, ioBroker.AnyObject | undefined>;
	try {
		objects = await adapter.getAdapterObjectsAsync();
	} catch (error) {
		adapter.log.warn(`Could not read adapter objects to repair missing parent objects: ${error instanceof Error ? error.message : String(error)}`);
		return 0;
	}
	const state = stateOf(adapter);
	const existing = new Set(
		Object.keys(objects ?? {})
			.filter(id => objects[id])
			.map(id => toRelativeId(adapter, id)),
	);
	// Existing objects never need to be created as parents.
	for (const id of existing) {
		state.ensured.add(id);
	}

	const missing = new Set<string>();
	for (const id of existing) {
		const parts = id.split(".");
		for (let depth = 1; depth < parts.length; depth++) {
			const parent = parts.slice(0, depth).join(".");
			if (!existing.has(parent)) {
				missing.add(parent);
			}
		}
	}
	// Top level first, so parents exist before their children.
	for (const parent of [...missing].sort((a, b) => a.split(".").length - b.split(".").length || a.localeCompare(b))) {
		await ensureParent(adapter, parent);
	}
	if (missing.size > 0) {
		adapter.log.debug(`Created ${missing.size} missing parent object(s) above existing adapter objects`);
	}
	return missing.size;
}
