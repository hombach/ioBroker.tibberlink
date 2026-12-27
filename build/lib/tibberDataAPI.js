"use strict";
var __importDefault = (this && this.__importDefault) || function (mod) {
    return (mod && mod.__esModule) ? mod : { "default": mod };
};
Object.defineProperty(exports, "__esModule", { value: true });
exports.TibberDataAPI = exports.DATA_API_SCOPES = exports.PKCE_CHALLENGE = exports.PKCE_VERIFIER = exports.ENCRYPTED_TOKEN_PREFIX = void 0;
const axios_1 = __importDefault(require("axios"));
const projectUtils_js_1 = require("./projectUtils.js");
const DATA_API_BASE = "https://data-api.tibber.com/v1";
const TOKEN_URL = "https://thewall.tibber.com/connect/token";
const REDIRECT_URI = "http://localhost/";
const REFRESH_TOKEN_STATE_ID = "info.tibberDataApiRefreshToken";
const TOKEN_EXPIRY_SAFETY_MS = 60_000;
exports.ENCRYPTED_TOKEN_PREFIX = "enc:";
exports.PKCE_VERIFIER = "9865PlBfOdFKw3itj8kQSAFA0oVs6AVX5oMo5tr7Nts11e9YUHx0_BJrTryw_D7C";
exports.PKCE_CHALLENGE = "Oey1jcnhbUa_fxI9A2NtdVrIk-QxD-9ARobHcVpOj7A";
exports.DATA_API_SCOPES = "openid offline_access data-api-homes-read data-api-vehicles-read data-api-chargers-read";
class TibberDataAPI extends projectUtils_js_1.ProjectUtils {
    tokens = null;
    userAgent = "";
    constructor(adapter) {
        super(adapter);
    }
    setUserAgent(userAgent) {
        this.userAgent = userAgent;
    }
    withUserAgent(headers) {
        return this.userAgent ? { ...headers, "User-Agent": this.userAgent } : headers;
    }
    static buildAuthUrl(clientId) {
        const params = new URLSearchParams({
            client_id: clientId,
            redirect_uri: REDIRECT_URI,
            response_type: "code",
            scope: exports.DATA_API_SCOPES,
            code_challenge: exports.PKCE_CHALLENGE,
            code_challenge_method: "S256",
            state: "iobroker",
        });
        return `https://thewall.tibber.com/connect/authorize?${params.toString()}`;
    }
    async initialize() {
        const clientId = this.adapter.config.TibberClientId;
        const clientSecret = this.adapter.config.TibberClientSecret;
        const authCode = this.adapter.config.TibberAuthCode?.trim();
        if (!clientId || !clientSecret) {
            return false;
        }
        await this.adapter.setObjectNotExistsAsync(REFRESH_TOKEN_STATE_ID, {
            type: "state",
            common: {
                name: "Tibber Data API refresh token",
                type: "string",
                role: "text",
                read: true,
                write: false,
                def: "",
            },
            native: {},
        });
        try {
            if (authCode) {
                const code = this.extractCode(authCode);
                this.tokens = await this.exchangeCode(clientId, clientSecret, code);
                await this.saveRefreshToken(this.tokens.refreshToken);
                await this.clearAuthCodeFromConfig();
                this.adapter.log.info("Tibber Data API: authorization code exchanged successfully");
            }
            else {
                const stored = await this.loadRefreshToken();
                if (!stored) {
                    this.adapter.log.warn(`[tibberDataAPI]: no auth code configured — please authorize. URL: ${TibberDataAPI.buildAuthUrl(clientId)}`);
                    return false;
                }
                this.tokens = await this.refreshTokens(clientId, clientSecret, stored);
                await this.saveRefreshToken(this.tokens.refreshToken);
                this.adapter.log.debug("[tibberDataAPI]: access token refreshed on startup");
            }
            return true;
        }
        catch (error) {
            this.adapter.log.error(`[tibberDataAPI]: initialization failed: ${TibberDataAPI.describeError(error)}`);
            if (authCode) {
                this.adapter.log.warn(`[tibberDataAPI]: the authorization code could not be exchanged — codes are single-use and expire within minutes. ` +
                    `Please re-authorize by opening this URL and pasting the FRESH code immediately: ${TibberDataAPI.buildAuthUrl(clientId)}`);
            }
            return false;
        }
    }
    static describeError(error) {
        if (axios_1.default.isAxiosError(error)) {
            const status = error.response?.status;
            const data = error.response?.data;
            const body = data === undefined || data === null ? "" : typeof data === "string" ? data : JSON.stringify(data);
            const statusPart = status !== undefined ? `HTTP ${status}` : "no response (network/timeout)";
            return body ? `${statusPart}: ${body}` : `${statusPart}: ${error.message}`;
        }
        return error instanceof Error ? error.message : String(error);
    }
    async updateVehicleData() {
        const clientId = this.adapter.config.TibberClientId;
        const clientSecret = this.adapter.config.TibberClientSecret;
        if (!this.tokens || !clientId || !clientSecret) {
            return;
        }
        try {
            const accessToken = await this.getValidAccessToken(clientId, clientSecret);
            const homes = await this.fetchHomes(accessToken);
            this.adapter.log.debug(`[tibberDataAPI]: found ${homes.length} home(s)`);
            for (const home of homes) {
                await this.processHomeDevices(accessToken, home.id);
            }
        }
        catch (error) {
            this.adapter.log.warn(`[tibberDataAPI]: vehicle update failed: ${TibberDataAPI.describeError(error)}`);
        }
    }
    extractCode(input) {
        try {
            const url = new URL(input);
            const code = url.searchParams.get("code");
            return code ?? input;
        }
        catch {
            return input;
        }
    }
    async exchangeCode(clientId, clientSecret, code) {
        const body = new URLSearchParams({
            grant_type: "authorization_code",
            code,
            redirect_uri: REDIRECT_URI,
            client_id: clientId,
            client_secret: clientSecret,
            code_verifier: exports.PKCE_VERIFIER,
        });
        const response = await axios_1.default.post(TOKEN_URL, body.toString(), {
            headers: this.withUserAgent({ "Content-Type": "application/x-www-form-urlencoded" }),
            timeout: 30_000,
        });
        return this.toTokenSet(response.data);
    }
    async refreshTokens(clientId, clientSecret, refreshToken) {
        const body = new URLSearchParams({
            grant_type: "refresh_token",
            refresh_token: refreshToken,
            client_id: clientId,
            client_secret: clientSecret,
        });
        const response = await axios_1.default.post(TOKEN_URL, body.toString(), {
            headers: this.withUserAgent({ "Content-Type": "application/x-www-form-urlencoded" }),
            timeout: 30_000,
        });
        return this.toTokenSet(response.data);
    }
    toTokenSet(data) {
        return {
            accessToken: data.access_token,
            refreshToken: data.refresh_token,
            expiresAt: Date.now() + data.expires_in * 1000,
        };
    }
    async getValidAccessToken(clientId, clientSecret) {
        if (!this.tokens) {
            throw new Error("[tibberDataAPI]: TibberDataAPI is not initialized");
        }
        if (Date.now() >= this.tokens.expiresAt - TOKEN_EXPIRY_SAFETY_MS) {
            this.tokens = await this.refreshTokens(clientId, clientSecret, this.tokens.refreshToken);
            await this.saveRefreshToken(this.tokens.refreshToken);
            this.adapter.log.debug("[tibberDataAPI]: access token refreshed proactively");
        }
        return this.tokens.accessToken;
    }
    async fetchHomes(accessToken) {
        const response = await axios_1.default.get(`${DATA_API_BASE}/homes`, {
            headers: this.withUserAgent({ Authorization: `Bearer ${accessToken}` }),
            timeout: 30_000,
        });
        const r = response.data;
        if (Array.isArray(r)) {
            return r;
        }
        const wrapped = r;
        return Array.isArray(wrapped.homes) ? wrapped.homes : [];
    }
    async fetchDevices(accessToken, homeId) {
        const response = await axios_1.default.get(`${DATA_API_BASE}/homes/${homeId}/devices`, {
            headers: this.withUserAgent({ Authorization: `Bearer ${accessToken}` }),
            timeout: 30_000,
        });
        const r = response.data;
        if (Array.isArray(r)) {
            return r;
        }
        const wrapped = r;
        return Array.isArray(wrapped.devices) ? wrapped.devices : [];
    }
    async fetchDevice(accessToken, homeId, deviceId) {
        const response = await axios_1.default.get(`${DATA_API_BASE}/homes/${homeId}/devices/${deviceId}`, {
            headers: this.withUserAgent({ Authorization: `Bearer ${accessToken}` }),
            timeout: 30_000,
        });
        return response.data;
    }
    async processHomeDevices(accessToken, homeId) {
        const devices = await this.fetchDevices(accessToken, homeId);
        this.adapter.log.debug(`[tibberDataAPI]: home ${homeId} — found ${devices.length} device(s)`);
        for (const device of devices) {
            try {
                const detail = await this.fetchDevice(accessToken, homeId, device.id);
                if ((0, projectUtils_js_1.isDebugLogEnabled)(this.adapter.log)) {
                    this.adapter.log.debug(`[tibberDataAPI]: device "${detail.info?.name ?? detail.id}" caps=${JSON.stringify(detail.capabilities ?? [])}`);
                }
                if (this.isVehicle(detail)) {
                    await this.writeVehicleStates(detail, homeId);
                }
                else if (this.isCharger(detail)) {
                    await this.writeChargerStates(detail, homeId);
                }
                else {
                    if ((0, projectUtils_js_1.isDebugLogEnabled)(this.adapter.log)) {
                        this.adapter.log.debug(`[tibberDataAPI]: device "${detail.info?.name ?? detail.id}" is neither vehicle nor charger — skipping (caps: ${(detail.capabilities ?? []).map(c => c.id).join(", ") || "none"})`);
                    }
                }
            }
            catch (error) {
                this.adapter.log.warn(`[tibberDataAPI]: failed to process device ${device.id}: ${error.message}`);
            }
        }
    }
    isVehicle(device) {
        return device.capabilities?.some(c => c.id === "range.remaining") ?? false;
    }
    isCharger(device) {
        return device.capabilities?.some(c => c.id.startsWith("charging.current.")) ?? false;
    }
    sanitizeId(id) {
        return id.replace(/[^a-zA-Z0-9_-]/g, "_");
    }
    parseVin(externalId) {
        if (!externalId) {
            return "unknown";
        }
        const colonIndex = externalId.indexOf(":");
        const raw = colonIndex >= 0 ? externalId.slice(colonIndex + 1) : externalId;
        return this.sanitizeId(raw);
    }
    async writeVehicleStates(device, homeId) {
        const vin = this.parseVin(device.externalId);
        const displayName = device.info?.name ?? vin;
        const caps = device.capabilities ?? [];
        const findCap = (id) => caps.find(c => c.id === id);
        if ((0, projectUtils_js_1.isDebugLogEnabled)(this.adapter.log)) {
            this.adapter.log.debug(`[tibberDataAPI]: writing states for vehicle "${displayName}" (VIN: ${vin}), caps: ${caps.map(c => c.id).join(", ") || "none"}`);
        }
        const basePath = `Vehicles.${vin}`;
        await this.checkAndSetDevice("Vehicles");
        await this.checkAndSetChannel(basePath, displayName);
        void this.checkAndSetValue(`${basePath}.HomeId`, homeId, "Associated home ID");
        void this.checkAndSetValue(`${basePath}.LastUpdated`, new Date().toISOString(), "Timestamp of last data update", "date");
        if (device.status?.lastSeen) {
            void this.checkAndSetValue(`${basePath}.LastSeen`, device.status.lastSeen, "Timestamp the device was last seen by Tibber", "date");
        }
        const soc = findCap("storage.stateOfCharge");
        if (soc !== undefined) {
            void this.checkAndSetValueNumber(`${basePath}.StateOfCharge`, Number(soc.value), "State of charge in %", "%", "value.battery");
        }
        const targetSoc = findCap("storage.targetStateOfCharge");
        if (targetSoc !== undefined) {
            void this.checkAndSetValueNumber(`${basePath}.TargetStateOfCharge`, Number(targetSoc.value), "Target state of charge in %", "%", "value.battery");
        }
        const range = findCap("range.remaining");
        if (range !== undefined) {
            const rangeKm = range.unit === "m" ? Number(range.value) / 1000 : Number(range.value);
            void this.checkAndSetValueNumber(`${basePath}.Range`, rangeKm, "Remaining range in km", "km", "value.distance");
        }
        const plugStatus = findCap("connector.status");
        if (plugStatus !== undefined) {
            void this.checkAndSetValue(`${basePath}.PlugStatus`, String(plugStatus.value), "Plug connection status", "info.status");
        }
        const chargingStatus = findCap("charging.status");
        if (chargingStatus !== undefined) {
            void this.checkAndSetValue(`${basePath}.ChargingStatus`, String(chargingStatus.value), "Charging status", "info.status");
        }
    }
    async writeChargerStates(device, homeId) {
        const key = this.parseDeviceKey(device.externalId, device.id);
        const displayName = device.info?.name ?? key;
        const caps = device.capabilities ?? [];
        if ((0, projectUtils_js_1.isDebugLogEnabled)(this.adapter.log)) {
            this.adapter.log.debug(`[tibberDataAPI]: writing states for charger "${displayName}" (${key}), caps: ${caps.map(c => c.id).join(", ") || "none"}`);
        }
        const basePath = `Chargers.${key}`;
        await this.checkAndSetDevice("Chargers");
        await this.checkAndSetChannel(basePath, displayName);
        void this.checkAndSetValue(`${basePath}.HomeId`, homeId, "Associated home ID");
        void this.checkAndSetValue(`${basePath}.LastUpdated`, new Date().toISOString(), "Timestamp of last data update", "date");
        if (device.status?.lastSeen) {
            void this.checkAndSetValue(`${basePath}.LastSeen`, device.status.lastSeen, "Timestamp the device was last seen by Tibber", "date");
        }
        if (device.info?.brand) {
            void this.checkAndSetValue(`${basePath}.Brand`, device.info.brand, "Charger brand");
        }
        if (device.info?.model) {
            void this.checkAndSetValue(`${basePath}.Model`, device.info.model, "Charger model");
        }
        for (const cap of caps) {
            this.writeCapabilityState(basePath, cap);
        }
    }
    writeCapabilityState(basePath, cap) {
        const stateName = `${basePath}.${this.sanitizeId(cap.id)}`;
        const description = cap.description ?? cap.id;
        const value = cap.value;
        if (typeof value === "boolean") {
            void this.checkAndSetValueBoolean(stateName, value, description);
            return;
        }
        if (typeof value === "number") {
            void this.checkAndSetValueNumber(stateName, value, description, cap.unit);
            return;
        }
        if (typeof value === "string") {
            const numeric = Number(value);
            if (value.trim() !== "" && !Number.isNaN(numeric)) {
                void this.checkAndSetValueNumber(stateName, numeric, description, cap.unit);
            }
            else {
                void this.checkAndSetValue(stateName, value, description, "info.status");
            }
            return;
        }
        if (value !== null && value !== undefined) {
            void this.checkAndSetValue(stateName, JSON.stringify(value), description, "json");
        }
    }
    parseDeviceKey(externalId, fallbackId) {
        for (const source of [externalId, fallbackId]) {
            if (!source || source.trim() === "") {
                continue;
            }
            const colonIndex = source.indexOf(":");
            const raw = colonIndex >= 0 ? source.slice(colonIndex + 1) : source;
            const key = this.sanitizeId(raw).replace(/^[_-]+|[_-]+$/g, "");
            if (key !== "") {
                return key;
            }
        }
        return "unknown";
    }
    async saveRefreshToken(token) {
        await this.adapter.setStateAsync(REFRESH_TOKEN_STATE_ID, { val: `${exports.ENCRYPTED_TOKEN_PREFIX}${this.adapter.encrypt(token)}`, ack: true });
    }
    async loadRefreshToken() {
        const state = await this.adapter.getStateAsync(REFRESH_TOKEN_STATE_ID);
        const val = state?.val;
        if (typeof val !== "string" || val.length === 0) {
            return null;
        }
        if (!val.startsWith(exports.ENCRYPTED_TOKEN_PREFIX)) {
            return val;
        }
        const decrypted = this.adapter.decrypt(val.slice(exports.ENCRYPTED_TOKEN_PREFIX.length));
        return decrypted.length > 0 ? decrypted : null;
    }
    async clearAuthCodeFromConfig() {
        try {
            const objId = `system.adapter.${this.adapter.namespace}`;
            const obj = await this.adapter.getForeignObjectAsync(objId);
            if (obj?.native) {
                obj.native.TibberAuthCode = "";
                await this.adapter.setForeignObjectAsync(objId, obj);
            }
        }
        catch (error) {
            this.adapter.log.debug(`[tibberDataAPI]: Could not clear TibberAuthCode from config: ${error.message}`);
        }
    }
}
exports.TibberDataAPI = TibberDataAPI;
//# sourceMappingURL=tibberDataAPI.js.map