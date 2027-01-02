"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.STORE_OWNER_DATA_CONFIG_KEY = void 0;
exports.isStoreOwnerDataEnabled = isStoreOwnerDataEnabled;
exports.isOwnerObjectId = isOwnerObjectId;
exports.migrateStoreOwnerDataOption = migrateStoreOwnerDataOption;
exports.STORE_OWNER_DATA_CONFIG_KEY = "StoreOwnerData";
function isStoreOwnerDataEnabled(config) {
    return config?.StoreOwnerData === true;
}
function isOwnerObjectId(namespace, id) {
    const ns = namespace || "tibberlink.0";
    const relativeId = id.startsWith(`${ns}.`) ? id.slice(ns.length + 1) : id;
    const parts = relativeId.split(".");
    return parts.length >= 3 && parts[0] === "Homes" && parts[1] !== "" && parts[2] === "Owner";
}
async function migrateStoreOwnerDataOption(adapter) {
    const configId = `system.adapter.${adapter.namespace}`;
    let storedNative;
    try {
        const instanceObject = (await adapter.getForeignObjectAsync(configId));
        if (!instanceObject) {
            adapter.log.debug(`Could not read ${configId} to check the option "Store account owner data"`);
            return "skipped";
        }
        storedNative = instanceObject.native ?? {};
    }
    catch (error) {
        adapter.log.debug(`Could not read ${configId} to check the option "Store account owner data": ${error instanceof Error ? error.message : String(error)}`);
        return "skipped";
    }
    const stored = storedNative[exports.STORE_OWNER_DATA_CONFIG_KEY];
    if (stored !== undefined) {
        adapter.config.StoreOwnerData = stored === true;
        if (stored === false) {
            await deleteOwnerData(adapter);
        }
        return "already-decided";
    }
    let objects;
    try {
        objects = (await adapter.getAdapterObjectsAsync()) ?? {};
    }
    catch (error) {
        adapter.log.warn(`Could not read adapter objects to check for existing Owner states: ${error instanceof Error ? error.message : String(error)}`);
        return "skipped";
    }
    const hasOwnerObjects = Object.keys(objects).some(id => objects[id] && isOwnerObjectId(adapter.namespace, id));
    if (!hasOwnerObjects) {
        adapter.config.StoreOwnerData = false;
        return "kept-off";
    }
    adapter.config.StoreOwnerData = true;
    if (typeof adapter.updateConfig !== "function") {
        adapter.log.warn(`Existing Homes.*.Owner.* states found, but the option "Store account owner data" cannot be saved; it is used for this run only`);
        return "enabled-for-existing-owner-states";
    }
    try {
        await adapter.updateConfig({ StoreOwnerData: true });
        adapter.log.info(`Existing Homes.*.Owner.* states found: option "Store account owner data" switched on to keep the previous behavior (adapter restarts)`);
    }
    catch (error) {
        adapter.log.warn(`Could not save the option "Store account owner data": ${error instanceof Error ? error.message : String(error)}`);
    }
    return "enabled-for-existing-owner-states";
}
async function deleteOwnerData(adapter) {
    let objects;
    try {
        objects = (await adapter.getAdapterObjectsAsync()) ?? {};
    }
    catch (error) {
        adapter.log.warn(`Could not read adapter objects to delete existing Owner states: ${error instanceof Error ? error.message : String(error)}`);
        return;
    }
    const roots = new Set();
    const prefix = `${adapter.namespace}.`;
    for (const id of Object.keys(objects)) {
        if (objects[id] && isOwnerObjectId(adapter.namespace, id)) {
            const relativeId = id.startsWith(prefix) ? id.slice(prefix.length) : id;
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
        }
        catch (error) {
            adapter.log.warn(`Could not delete ${ownerRoot}: ${error instanceof Error ? error.message : String(error)}`);
        }
    }
    if (deleted > 0) {
        adapter.log.info(`Option "Store account owner data" is off: deleted the account owner data of ${deleted} home(s) (Homes.<homeId>.Owner and all objects and states below it)`);
    }
}
//# sourceMappingURL=ownerData.js.map