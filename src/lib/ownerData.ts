/**
 * Optional storage of the account owner's personal data (#1020, option b).
 *
 * `updateHomesFromAPI()` used to store the Tibber account owner's personal data (name, e-mail, phone,
 * address) as `Homes.<homeId>.Owner.*` states. The adapter itself does not use these values, so they are
 * now only stored when the option "Store account owner data" (`StoreOwnerData`) is enabled.
 *
 * The option is off by default. Existing installations that already have `Homes.<homeId>.Owner.*` objects
 * are switched on once at startup, so nothing changes for them.
 *
 * One-time detection: `StoreOwnerData` is deliberately NOT listed in the `native` defaults of
 * io-package.json. On every adapter upload (install/upgrade) js-controller copies missing `native`
 * defaults from io-package.json into the stored instance configuration (`extendNative`), so a default
 * there would turn "not decided yet" into `false` before the adapter starts. Without that default, the
 * stored instance configuration tells the cases apart:
 * - key missing (`undefined`): not decided yet -> one-time check,
 * - `true` / `false`: decided by the migration or saved by the user -> never changed again.
 * The key is only written when the check finds existing `Owner.*` objects (sets `true`); otherwise it
 * stays missing, which means "off", and the (cheap) check simply runs again on the next start. Once the
 * user saves the settings in Admin, the checkbox value (`true` or `false`) is stored and respected.
 * If the stored value is explicitly `false`, existing `Homes.<homeId>.Owner` subtrees are deleted on start.
 */

/** Name of the configuration key (and of the Admin checkbox). */
export const STORE_OWNER_DATA_CONFIG_KEY = "StoreOwnerData";

/** Adapter members used by the one-time check. */
export interface StoreOwnerDataHost {
	/** Adapter namespace, e.g. tibberlink.0. */
	namespace: string;
	/** Adapter configuration (native part of the instance object). */
	config: ioBroker.AdapterConfig;
	/** Adapter log. */
	log: ioBroker.Logger;
	/** Reads a foreign object, here the instance configuration object. */
	getForeignObjectAsync: (id: string) => Promise<ioBroker.Object | null | undefined>;
	/** Reads all objects of this adapter instance. */
	getAdapterObjectsAsync: () => Promise<Record<string, ioBroker.AnyObject | undefined>>;
	/** Deletes an object (and, with recursive, all objects and states below it). */
	delObjectAsync: (id: string, options?: ioBroker.DelObjectOptions) => Promise<unknown>;
	/** Saves a subset of the configuration; js-controller merges it and restarts the adapter. */
	updateConfig?: (newConfig: Partial<ioBroker.AdapterConfig>) => Promise<unknown>;
}

/** Result of the one-time check, mainly for logging and tests. */
export type StoreOwnerDataMigrationResult =
	/** The option is already stored (true or false); nothing was changed. */
	| "already-decided"
	/** Not stored yet, existing Owner.* objects found: option switched on and saved (adapter restarts). */
	| "enabled-for-existing-owner-states"
	/** Not stored yet and no Owner.* objects: option stays off (missing key = off). */
	| "kept-off"
	/** The stored configuration or the objects could not be read; nothing was changed. */
	| "skipped";

/**
 * Whether the account owner data shall be stored. A missing option means off.
 *
 * @param config - Adapter configuration.
 * @returns true only if the option is explicitly enabled.
 */
export function isStoreOwnerDataEnabled(config: Partial<ioBroker.AdapterConfig> | undefined): boolean {
	return config?.StoreOwnerData === true;
}

/**
 * Whether a relative object id belongs to the account owner data of a home (`Homes.<homeId>.Owner[.]`).
 *
 * @param namespace - Adapter namespace, e.g. tibberlink.0.
 * @param id - Relative id (Homes.abc.Owner.Name) or full id (tibberlink.0.Homes.abc.Owner.Name).
 * @returns true for the Owner channel and everything below it.
 */
export function isOwnerObjectId(namespace: string | undefined, id: string): boolean {
	const ns = namespace || "tibberlink.0";
	const relativeId = id.startsWith(`${ns}.`) ? id.slice(ns.length + 1) : id;
	const parts = relativeId.split(".");
	return parts.length >= 3 && parts[0] === "Homes" && parts[1] !== "" && parts[2] === "Owner";
}

/**
 * One-time startup check: switch "Store account owner data" on for installations that already have
 * `Homes.<homeId>.Owner.*` objects and have not stored the option yet. Must run before the homes are
 * read from the API. Saving the option restarts the adapter; the restarted run sees the stored `true`.
 *
 * @param adapter - The adapter instance.
 * @returns What the check did.
 */
export async function migrateStoreOwnerDataOption(adapter: StoreOwnerDataHost): Promise<StoreOwnerDataMigrationResult> {
	const configId = `system.adapter.${adapter.namespace}`;
	let storedNative: Record<string, unknown>;
	try {
		const instanceObject = (await adapter.getForeignObjectAsync(configId)) as { native?: Record<string, unknown> } | null | undefined;
		if (!instanceObject) {
			adapter.log.debug(`Could not read ${configId} to check the option "Store account owner data"`);
			return "skipped";
		}
		storedNative = instanceObject.native ?? {};
	} catch (error) {
		adapter.log.debug(
			`Could not read ${configId} to check the option "Store account owner data": ${error instanceof Error ? error.message : String(error)}`,
		);
		return "skipped";
	}

	const stored = storedNative[STORE_OWNER_DATA_CONFIG_KEY];
	if (stored !== undefined) {
		// Already decided by an earlier check or saved by the user: never override it.
		adapter.config.StoreOwnerData = stored === true;
		if (stored === false) {
			await deleteOwnerData(adapter);
		}
		return "already-decided";
	}

	let objects: Record<string, ioBroker.AnyObject | undefined>;
	try {
		objects = (await adapter.getAdapterObjectsAsync()) ?? {};
	} catch (error) {
		adapter.log.warn(`Could not read adapter objects to check for existing Owner states: ${error instanceof Error ? error.message : String(error)}`);
		return "skipped";
	}
	const hasOwnerObjects = Object.keys(objects).some(id => objects[id] && isOwnerObjectId(adapter.namespace, id));
	if (!hasOwnerObjects) {
		// Missing option = off. Nothing is saved, so no restart is triggered.
		adapter.config.StoreOwnerData = false;
		return "kept-off";
	}

	// Use the new value in this run as well, in case the restart is delayed.
	adapter.config.StoreOwnerData = true;
	if (typeof adapter.updateConfig !== "function") {
		adapter.log.warn(`Existing Homes.*.Owner.* states found, but the option "Store account owner data" cannot be saved; it is used for this run only`);
		return "enabled-for-existing-owner-states";
	}
	try {
		await adapter.updateConfig({ StoreOwnerData: true });
		adapter.log.info(
			`Existing Homes.*.Owner.* states found: option "Store account owner data" switched on to keep the previous behavior (adapter restarts)`,
		);
	} catch (error) {
		adapter.log.warn(`Could not save the option "Store account owner data": ${error instanceof Error ? error.message : String(error)}`);
	}
	return "enabled-for-existing-owner-states";
}

/**
 * Delete every existing `Homes.<homeId>.Owner` subtree of this adapter instance, regardless of which homes
 * are configured. Only called when the stored option is explicitly `false`.
 *
 * @param adapter - The adapter instance.
 */
async function deleteOwnerData(adapter: StoreOwnerDataHost): Promise<void> {
	let objects: Record<string, ioBroker.AnyObject | undefined>;
	try {
		objects = (await adapter.getAdapterObjectsAsync()) ?? {};
	} catch (error) {
		adapter.log.warn(`Could not read adapter objects to delete existing Owner states: ${error instanceof Error ? error.message : String(error)}`);
		return;
	}
	const roots = new Set<string>();
	const prefix = `${adapter.namespace}.`;
	for (const id of Object.keys(objects)) {
		if (objects[id] && isOwnerObjectId(adapter.namespace, id)) {
			const relativeId = id.startsWith(prefix) ? id.slice(prefix.length) : id;
			// The recursive delete also removes children if the Owner channel itself is missing.
			roots.add(relativeId.split(".").slice(0, 3).join("."));
		}
	}
	if (roots.size === 0) {
		return;
	}
	let deleted = 0;
	for (const ownerRoot of roots) {
		try {
			await adapter.delObjectAsync(ownerRoot, { recursive: true });
			deleted++;
		} catch (error) {
			adapter.log.warn(`Could not delete ${ownerRoot}: ${error instanceof Error ? error.message : String(error)}`);
		}
	}
	if (deleted > 0) {
		adapter.log.info(
			`Option "Store account owner data" is off: deleted the account owner data of ${deleted} home(s) (Homes.<homeId>.Owner and all objects and states below it)`,
		);
	}
}
