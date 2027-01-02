"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.parentObjectType = parentObjectType;
exports.ensureParentsOf = ensureParentsOf;
exports.installParentObjectHooks = installParentObjectHooks;
exports.repairMissingParentObjects = repairMissingParentObjects;
const ownerData_js_1 = require("./ownerData.js");
const TOP_LEVEL_CHANNELS = new Set(["info"]);
const TOP_LEVEL_DEVICES = new Set(["Vehicles", "Chargers"]);
const PRICE_SUB_CHANNELS = new Set(["average", "averageRemaining", "maximum", "minimum"]);
const STATE_KEY = Symbol.for("iobroker.tibberlink.parentObjects");
function stateOf(adapter) {
    const holder = adapter;
    let state = holder[STATE_KEY];
    if (!state) {
        state = { ensured: new Set(), pending: new Map(), hooked: new Map() };
        Object.defineProperty(adapter, STATE_KEY, { value: state, enumerable: false, configurable: true });
    }
    return state;
}
function toRelativeId(adapter, id) {
    const namespace = adapter.namespace || "tibberlink.0";
    if (id === namespace) {
        return "";
    }
    return id.startsWith(`${namespace}.`) ? id.slice(namespace.length + 1) : id;
}
function parentObjectType(relativeId) {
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
            return "folder";
        case "LocalPulse":
            if (parts.length === 1) {
                return "folder";
            }
            if (parts.length === 2) {
                return "device";
            }
            if (parts.length === 3) {
                return "channel";
            }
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
async function ensureParent(adapter, relativeId) {
    if (adapter.config?.StoreOwnerData === false && (0, ownerData_js_1.isOwnerObjectId)(adapter.namespace, relativeId)) {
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
    const task = (async () => {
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
    }
    catch (error) {
        adapter.log.warn(`Could not create missing parent object ${relativeId}: ${error instanceof Error ? error.message : String(error)}`);
    }
    finally {
        state.pending.delete(relativeId);
    }
}
async function ensureParentsOf(adapter, id) {
    if (!id || typeof id !== "string") {
        return;
    }
    const parts = toRelativeId(adapter, id).split(".");
    for (let depth = 1; depth < parts.length; depth++) {
        await ensureParent(adapter, parts.slice(0, depth).join("."));
    }
}
function installParentObjectHooks(adapter) {
    if (typeof adapter.setObjectNotExistsAsync !== "function") {
        return;
    }
    const state = stateOf(adapter);
    const target = adapter;
    for (const name of ["setObjectNotExistsAsync", "extendObjectAsync", "extendObject"]) {
        const current = target[name];
        if (typeof current !== "function" || current === state.hooked.get(name)) {
            continue;
        }
        const original = current.bind(adapter);
        if (name === "setObjectNotExistsAsync") {
            state.setObjectNotExists = original;
        }
        const wrapped = (id, obj, options, callback) => {
            if (typeof options === "function") {
                callback = options;
                options = undefined;
            }
            const promise = Promise.resolve(original(id, obj, options)).then(async (result) => {
                await ensureParentsOf(adapter, id);
                return result;
            });
            if (typeof callback === "function") {
                const cb = callback;
                promise.then(result => cb(null, result), (error) => cb(error));
            }
            return promise;
        };
        target[name] = wrapped;
        state.hooked.set(name, wrapped);
    }
}
async function repairMissingParentObjects(adapter) {
    if (typeof adapter.getAdapterObjectsAsync !== "function" || typeof adapter.setObjectNotExistsAsync !== "function") {
        return 0;
    }
    installParentObjectHooks(adapter);
    let objects;
    try {
        objects = await adapter.getAdapterObjectsAsync();
    }
    catch (error) {
        adapter.log.warn(`Could not read adapter objects to repair missing parent objects: ${error instanceof Error ? error.message : String(error)}`);
        return 0;
    }
    const state = stateOf(adapter);
    const existing = new Set(Object.keys(objects ?? {})
        .filter(id => objects[id])
        .map(id => toRelativeId(adapter, id)));
    for (const id of existing) {
        state.ensured.add(id);
    }
    const missing = new Set();
    for (const id of existing) {
        const parts = id.split(".");
        for (let depth = 1; depth < parts.length; depth++) {
            const parent = parts.slice(0, depth).join(".");
            if (!existing.has(parent)) {
                missing.add(parent);
            }
        }
    }
    for (const parent of [...missing].sort((a, b) => a.split(".").length - b.split(".").length || a.localeCompare(b))) {
        await ensureParent(adapter, parent);
    }
    if (missing.size > 0) {
        adapter.log.debug(`Created ${missing.size} missing parent object(s) above existing adapter objects`);
    }
    return missing.size;
}
//# sourceMappingURL=parentObjects.js.map