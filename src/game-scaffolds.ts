/** Shared schema, executable Luau scaffolds, and a deterministic economy probe. */

export type Grant = { currency?: string; amount?: number; item?: string; quantity?: number };
export type DropEntry = { item: string; weight: number; quantity?: number };
export type DropTable = { entries: DropEntry[] };
export type Product = { id: number; grant: Grant };
export type Gamepass = { id: number; grant?: Grant };
export type GameSchema = {
  version: number; storeName: string; currencies: Record<string, number>; items: Record<string, number>;
  dropTables: Record<string, DropTable>; products: Record<string, Product>; gamepasses: Record<string, Gamepass>;
};
export type EconomyOptions = {
  days?: number; players?: number; seed?: number; startingCurrency?: Record<string, number>;
  dailySources?: Record<string, number>; dailySpending?: Record<string, number>; dropsPerPlayer?: Record<string, number>;
};

const MAX_SCHEMA_KEYS = 1000;
const MAX_SIMULATION_STEPS = 10_000_000;

function isRecord(value: unknown): value is Record<string, unknown> { return !!value && typeof value === "object" && !Array.isArray(value); }
function finite(value: unknown, name: string, minimum = 0): number {
  if (typeof value !== "number" || !Number.isFinite(value) || value < minimum) throw new Error(`${name} must be a finite number >= ${minimum}`);
  return value;
}
function integer(value: unknown, name: string, minimum = 0): number {
  const result = finite(value, name, minimum);
  if (!Number.isSafeInteger(result)) throw new Error(`${name} must be a safe integer`);
  return result;
}
function mapOfNumbers(value: unknown, name: string, known?: Set<string>): Record<string, number> {
  if (value === undefined) return {};
  if (!isRecord(value)) throw new Error(`${name} must be an object`);
  const entries = Object.entries(value);
  if (entries.length > MAX_SCHEMA_KEYS) throw new Error(`${name} has too many entries`);
  const result: Record<string, number> = {};
  for (const [key, item] of entries) {
    if (known && !known.has(key)) throw new Error(`${name}.${key} is not in the schema`);
    result[key] = integer(item, `${name}.${key}`);
  }
  return result;
}
function parseGrant(value: unknown, name: string, currencies: Set<string>, items: Set<string>): Grant {
  if (!isRecord(value)) throw new Error(`${name} must be an object`);
  const keys = new Set(Object.keys(value));
  if ([...keys].some(key => !["currency", "amount", "item", "quantity"].includes(key))) throw new Error(`${name} has unknown grant fields`);
  const result: Grant = {};
  if (value.currency !== undefined) {
    if (typeof value.currency !== "string" || !currencies.has(value.currency)) throw new Error(`${name}.currency is not in currencies`);
    result.currency = value.currency; result.amount = integer(value.amount, `${name}.amount`, 1);
  }
  if (value.item !== undefined) {
    if (typeof value.item !== "string" || !items.has(value.item)) throw new Error(`${name}.item is not in items`);
    result.item = value.item; result.quantity = integer(value.quantity ?? 1, `${name}.quantity`, 1);
  }
  if (!result.currency && !result.item) throw new Error(`${name} must grant currency or item`);
  return result;
}

export function parseGameSchema(input: unknown): GameSchema {
  if (!isRecord(input)) throw new Error("game schema must be an object");
  const version = integer(input.version ?? 1, "version", 1);
  if (version > 100) throw new Error("version must be <= 100");
  const storeName = input.storeName ?? "PlayerData";
  if (typeof storeName !== "string" || !/^[A-Za-z0-9_:-]{1,50}$/.test(storeName)) throw new Error("storeName must be 1-50 safe characters");
  const currencies = mapOfNumbers(input.currencies, "currencies");
  const items = mapOfNumbers(input.items, "items");
  const currencyNames = new Set(Object.keys(currencies));
  const itemNames = new Set(Object.keys(items));
  const dropTables: Record<string, DropTable> = {};
  if (input.dropTables !== undefined && !isRecord(input.dropTables)) throw new Error("dropTables must be an object");
  for (const [name, raw] of Object.entries(input.dropTables ?? {})) {
    if (!isRecord(raw) || !Array.isArray(raw.entries) || raw.entries.length === 0 || raw.entries.length > MAX_SCHEMA_KEYS) throw new Error(`dropTables.${name}.entries must be non-empty and bounded`);
    const entries = raw.entries.map((entry, index) => {
      if (!isRecord(entry) || typeof entry.item !== "string" || !itemNames.has(entry.item)) throw new Error(`dropTables.${name}.entries[${index}].item is not in items`);
      return { item: entry.item, weight: finite(entry.weight, `dropTables.${name}.entries[${index}].weight`, Number.MIN_VALUE), quantity: integer(entry.quantity ?? 1, `dropTables.${name}.entries[${index}].quantity`, 1) };
    });
    dropTables[name] = { entries };
  }
  const products: Record<string, Product> = {};
  if (input.products !== undefined && !isRecord(input.products)) throw new Error("products must be an object");
  for (const [name, raw] of Object.entries(input.products ?? {})) {
    if (!isRecord(raw)) throw new Error(`products.${name} must be an object`);
    products[name] = { id: integer(raw.id, `products.${name}.id`, 1), grant: parseGrant(raw.grant, `products.${name}.grant`, currencyNames, itemNames) };
  }
  const gamepasses: Record<string, Gamepass> = {};
  if (input.gamepasses !== undefined && !isRecord(input.gamepasses)) throw new Error("gamepasses must be an object");
  for (const [name, raw] of Object.entries(input.gamepasses ?? {})) {
    if (!isRecord(raw)) throw new Error(`gamepasses.${name} must be an object`);
    gamepasses[name] = { id: integer(raw.id, `gamepasses.${name}.id`, 1), ...(raw.grant === undefined ? {} : { grant: parseGrant(raw.grant, `gamepasses.${name}.grant`, currencyNames, itemNames) }) };
  }
  return { version, storeName, currencies, items, dropTables, products, gamepasses };
}

function luaString(value: string): string { return `"${value.replace(/\\/g, "\\\\").replace(/"/g, "\\\"").replace(/\r/g, "\\r").replace(/\n/g, "\\n").replace(/\t/g, "\\t").replace(/[\x00-\x1f]/g, char => `\\${char.charCodeAt(0)}`)}"`; }
function lua(value: unknown): string {
  if (value === null) return "nil";
  if (typeof value === "number" || typeof value === "boolean") return String(value);
  if (typeof value === "string") return luaString(value);
  if (Array.isArray(value)) return `{ ${value.map(lua).join(", ")} }`;
  if (isRecord(value)) return `{ ${Object.entries(value).map(([key, item]) => `[${luaString(key)}] = ${lua(item)}`).join(", ")} }`;
  throw new Error("unsupported Luau value");
}
function defaults(schema: GameSchema): Record<string, unknown> { return { _version: schema.version, currencies: schema.currencies, items: schema.items, _purchases: {}, _gamepasses: {} }; }

function generateDataStoreModuleRaw(input: unknown): string {
  const schema = parseGameSchema(input);
  const migrations = Array.from({ length: Math.max(0, schema.version - 1) }, (_, index) => `\t[${index + 2}] = function(data)\n\t\t-- TODO: migrate v${index + 1} -> v${index + 2}; return nil to fail closed.\n\t\treturn nil\n\tend`).join(",\n");
  const currencyKeys = Object.keys(schema.currencies).map(luaString).join(", ");
  const itemKeys = Object.keys(schema.items).map(luaString).join(", ");
  return `-- Generated by BuildKit. Use API methods; Store is the Roblox DataStore instance.\nlocal DataStoreService = game:GetService("DataStoreService")\nlocal HttpService = game:GetService("HttpService")\nlocal Players = game:GetService("Players")\nlocal Store = DataStoreService:GetDataStore(${JSON.stringify(schema.storeName)})\nlocal API = {}\nlocal CURRENT_VERSION = ${schema.version}\nlocal SESSION_TTL = 300\nlocal MAX_RETRIES = 5\nlocal BACKOFF = 0.5\nlocal DEFAULT = ${lua(defaults(schema))}\nlocal CURRENCY_KEYS = { ${currencyKeys} }\nlocal ITEM_KEYS = { ${itemKeys} }\nlocal MIGRATIONS = {\n${migrations}\n}\nlocal SESSION_ID = game.JobId ~= "" and game.JobId or HttpService:GenerateGUID(false)\nlocal active, snapshots, busy = {}, {}, {}\n\nlocal function copy(value)\n\tif type(value) ~= "table" then return value end\n\tlocal result = {}\n\tfor key, item in pairs(value) do result[key] = copy(item) end\n\treturn result\nend\nlocal function key(userId) return "player_" .. tostring(userId) end\nlocal function migrate(data)\n\tdata = data or copy(DEFAULT)\n\tif type(data) ~= "table" then return nil end\n\tlocal version = tonumber(data._version) or 1\n\tif version > CURRENT_VERSION then return nil end\n\twhile version < CURRENT_VERSION do\n\t\tlocal step = MIGRATIONS[version + 1]\n\t\tif not step then return nil end\n\t\tlocal ok, nextData = pcall(step, data)\n\t\tif not ok or type(nextData) ~= "table" then return nil end\n\t\tdata, version = nextData, version + 1\n\t\tdata._version = version\n\tend\n\treturn data\nend\nlocal function update(storeKey, transform)\n\tfor attempt = 1, MAX_RETRIES do\n\t\tlocal ok, result = pcall(function() return Store:UpdateAsync(storeKey, transform) end)\n\t\tif ok then return true, result end\n\t\tif attempt < MAX_RETRIES then task.wait(BACKOFF * 2 ^ (attempt - 1)) end\n\tend\n\treturn false, nil\nend\nlocal function locked(data) return data and data._session and data._session.Id == SESSION_ID end\nlocal function acquire(userId)\n\twhile busy[userId] do task.wait() end\n\tbusy[userId] = true\nend\nlocal function release(userId) busy[userId] = nil end\nlocal function applyDelta(current, old, nextData)\n\tfor _, name in ipairs(CURRENCY_KEYS) do current.currencies[name] = (current.currencies[name] or 0) + ((nextData.currencies[name] or 0) - (old.currencies[name] or 0)) end\n\tfor _, name in ipairs(ITEM_KEYS) do current.items[name] = (current.items[name] or 0) + ((nextData.items[name] or 0) - (old.items[name] or 0)) end\n\treturn current\nend\nfunction API.Load(userId)\n\tacquire(userId)\n\tlocal ok, result = update(key(userId), function(current)\n\t\tlocal data = migrate(current)\n\t\tif not data then return nil end\n\t\tif data._session and data._session.Id ~= SESSION_ID and os.time() - (data._session.LockedAt or 0) < SESSION_TTL then return nil end\n\t\tdata._session = { Id = SESSION_ID, LockedAt = os.time() }\n\t\treturn data\n\tend)\n\trelease(userId)\n\tif not ok or not result then return nil, "load failed or profile is locked" end\n\tactive[userId], snapshots[userId] = result, copy(result)\n\treturn result\nend\nfunction API.Update(userId, mutate)\n\tacquire(userId)\n\tlocal ok, result = update(key(userId), function(current)\n\t\tif not locked(current) then return nil end\n\t\tlocal okMutate, nextData = pcall(mutate, current)\n\t\tif not okMutate or type(nextData) ~= "table" then return nil end\n\t\treturn nextData\n\tend)\n\trelease(userId)\n\tif not ok or not result then return nil, "profile update failed or session lost" end\n\tactive[userId] = result\n\treturn result\nend\nfunction API.Save(userId, data)\n\tif not data then return false end\n\t-- Copy submitted values before waiting so the caller cannot mutate them while this save is queued.\n\tlocal submitted = copy(data)\n\tacquire(userId)\n\tlocal old = snapshots[userId]\n\tif not old then release(userId); return false end\n\tlocal ok, result = update(key(userId), function(current)\n\t\tif not locked(current) then return nil end\n\t\treturn applyDelta(current, old, submitted)\n\tend)\n\trelease(userId)\n\tif not ok or not result then return false end\n\tactive[userId] = result\n\t-- Keep the new immutable baseline for the next serialized save.\n\tsnapshots[userId] = submitted\n\treturn true\nend\nfunction API.Renew(userId)\n\treturn API.Update(userId, function(current) current._session.LockedAt = os.time(); return current end) ~= nil\nend\nfunction API.Release(userId)\n\tlocal result = API.Update(userId, function(current) current._session = nil; return current end)\n\tif result then active[userId], snapshots[userId] = nil, nil end\n\treturn result ~= nil\nend\nfunction API.StartAutosave(userId, getData, interval)\n\ttask.spawn(function() while Players:GetPlayerByUserId(userId) do task.wait(interval or 60); local data = getData(); if data then API.Save(userId, data); API.Renew(userId) end end end)\nend\nreturn API\n`;
}

export function generateDataStoreModule(input: unknown): string { return generateDataStoreModuleRaw(input); }

export type MonetizationScaffold = { server: string; client: string };
function generateMonetizationScaffoldRaw(input: unknown): MonetizationScaffold {
  const schema = parseGameSchema(input);
  const products = Object.entries(schema.products).map(([name, product]) => `[${product.id}] = ${lua(product.grant)}, -- ${name.replace(/[^A-Za-z0-9_.-]/g, "_").slice(0, 80)}`).join("\n\t");
  const passes = Object.entries(schema.gamepasses).map(([name, pass]) => `[${pass.id}] = ${lua(pass.grant ?? {})}, -- ${name.replace(/[^A-Za-z0-9_.-]/g, "_").slice(0, 80)}`).join("\n\t");
  return {
    server: `-- ServerScriptService only. Require the generated DataStore module as ProfileStore.\nlocal MarketplaceService = game:GetService("MarketplaceService")\nlocal Players = game:GetService("Players")\nlocal ProfileStore = require(script.Parent:WaitForChild("ProfileStore"))\nlocal AnalyticsEvent = game:GetService("ServerScriptService"):FindFirstChild("BuildKitAnalytics")\nlocal PRODUCT_GRANTS = {\n\t${products}\n}\nlocal GAMEPASS_GRANTS = {\n\t${passes}\n}\nlocal passCache = {}\nlocal function emit(kind, payload)\n\tif AnalyticsEvent and AnalyticsEvent:IsA("BindableEvent") then AnalyticsEvent:Fire(kind, payload) end\nend\nlocal function processReceipt(receiptInfo)\n\tlocal player = Players:GetPlayerByUserId(receiptInfo.PlayerId)\n\tlocal grant = PRODUCT_GRANTS[receiptInfo.ProductId]\n\tif not player or not grant or not receiptInfo.PurchaseId then return Enum.ProductPurchaseDecision.NotProcessedYet end\n\tlocal profile = ProfileStore.Update(receiptInfo.PlayerId, function(current)\n\t\tcurrent._purchases = current._purchases or {}\n\t\tif current._purchases[receiptInfo.PurchaseId] then return current end\n\t\tcurrent.currencies = current.currencies or {}; current.items = current.items or {}\n\t\tif grant.currency then current.currencies[grant.currency] = (current.currencies[grant.currency] or 0) + grant.amount end\n\t\tif grant.item then current.items[grant.item] = (current.items[grant.item] or 0) + grant.quantity end\n\t\tcurrent._purchases[receiptInfo.PurchaseId] = os.time()\n\t\treturn current -- no yield in UpdateAsync transform\n\tend)\n\tif not profile then return Enum.ProductPurchaseDecision.NotProcessedYet end\n\temit("developer_product_granted", { ProductId = receiptInfo.ProductId, PurchaseId = receiptInfo.PurchaseId, PlayerId = receiptInfo.PlayerId })\n\treturn Enum.ProductPurchaseDecision.PurchaseGranted\nend\nMarketplaceService.ProcessReceipt = processReceipt\nlocal function ownsPass(player, passId)\n\tlocal cache = passCache[player.UserId] or {}; passCache[player.UserId] = cache\n\tif cache[passId] ~= nil then return cache[passId] end\n\tlocal ok, owns = pcall(function() return MarketplaceService:UserOwnsGamePassAsync(player.UserId, passId) end)\n\tif not ok then return false end\n\tcache[passId] = owns; return owns\nend\nMarketplaceService.PromptGamePassPurchaseFinished:Connect(function(player, passId, purchased)\n\tpassCache[player.UserId] = passCache[player.UserId] or {}; passCache[player.UserId][passId] = nil\n\tif purchased and GAMEPASS_GRANTS[passId] and ownsPass(player, passId) then emit("gamepass_confirmed", { PlayerId = player.UserId, PassId = passId }) end\nend)\nPlayers.PlayerRemoving:Connect(function(player) passCache[player.UserId] = nil end)\nreturn { ownsPass = ownsPass, grants = GAMEPASS_GRANTS }\n`,
    client: `-- LocalScript. PromptProductPurchaseFinished is UI confirmation only; ProcessReceipt grants.\nlocal MarketplaceService = game:GetService("MarketplaceService")\nlocal function promptProduct(player, productId, onFinished)\n\tif typeof(productId) ~= "number" or productId <= 0 then return false end\n\tMarketplaceService:PromptProductPurchase(player, productId)\n\tif onFinished then MarketplaceService.PromptProductPurchaseFinished:Connect(function(donePlayer, doneProductId, purchased) if donePlayer == player and doneProductId == productId then onFinished(purchased) end end) end\n\treturn true\nend\nlocal function promptGamepass(player, passId)\n\tif typeof(passId) ~= "number" or passId <= 0 then return false end\n\tMarketplaceService:PromptGamePassPurchase(player, passId); return true\nend\nreturn { promptProduct = promptProduct, promptGamepass = promptGamepass }\n`,
  };
}

function repairMonetizationScaffold(output: MonetizationScaffold): MonetizationScaffold {
  const client = output.client.replace(/local function promptProduct\(player, productId, onFinished\)[\s\S]*?\nend\nlocal function promptGamepass/, `local function promptProduct(player, productId, onFinished)\n\tif typeof(productId) ~= "number" or productId <= 0 then return false end\n\tlocal connection\n\tif onFinished then\n\t\tconnection = MarketplaceService.PromptProductPurchaseFinished:Connect(function(userId, doneProductId, purchased)\n\t\t\tif userId == player.UserId and doneProductId == productId then connection:Disconnect(); onFinished(purchased) end\n\t\tend)\n\tend\n\tMarketplaceService:PromptProductPurchase(player, productId)\n\treturn true\nend\nlocal function promptGamepass`);
  return { ...output, client };
}
export function generateMonetizationScaffold(input: unknown): MonetizationScaffold { return repairMonetizationScaffold(generateMonetizationScaffoldRaw(input)); }

export type EconomyReport = { seed: number; days: number; players: number; daily: Array<{ day: number; currency: Record<string, number>; items: Record<string, number> }>; final: { currency: Record<string, number>; items: Record<string, number> }; inflation: Record<string, number>; scarcity: Record<string, number>; flags: string[] };
export function simulateEconomy(schemaInput: unknown, options: EconomyOptions = {}): EconomyReport {
  const schema = parseGameSchema(schemaInput);
  const days = integer(options.days ?? 30, "days", 1); const players = integer(options.players ?? 100, "players", 1); const seed = integer(options.seed ?? 1, "seed") >>> 0;
  if (days > 3650 || players > 100_000) throw new Error("economy bounds exceeded");
  const currencies = new Set(Object.keys(schema.currencies));
  const sources = mapOfNumbers(options.dailySources, "dailySources", currencies); const spending = mapOfNumbers(options.dailySpending, "dailySpending", currencies); const starting = mapOfNumbers(options.startingCurrency, "startingCurrency", currencies);
  const drops = mapOfNumbers(options.dropsPerPlayer, "dropsPerPlayer"); let totalSteps = 0;
  for (const [name, count] of Object.entries(drops)) { if (!schema.dropTables[name]) throw new Error(`unknown drop table ${name}`); totalSteps += count * players * days; }
  if (totalSteps > MAX_SIMULATION_STEPS) throw new Error("economy simulation bounds exceeded");
  const currency = Object.fromEntries(Object.keys(schema.currencies).map(key => [key, (starting[key] ?? 0) * players])); const items = Object.fromEntries(Object.keys(schema.items).map(key => [key, 0])); let state = seed || 1;
  const random = () => { state = (Math.imul(1664525, state) + 1013904223) >>> 0; return state / 0x100000000; };
  const choose = (table: DropTable) => { const total = table.entries.reduce((sum, entry) => sum + entry.weight, 0); let roll = random() * total; return table.entries.find(entry => (roll -= entry.weight) <= 0) ?? table.entries.at(-1)!; };
  const daily: EconomyReport["daily"] = [];
  for (let day = 1; day <= days; day++) {
    for (const [name, amount] of Object.entries(sources)) currency[name] = (currency[name] ?? 0) + amount * players;
    for (const [name, amount] of Object.entries(spending)) currency[name] = Math.max(0, (currency[name] ?? 0) - amount * players);
    for (const [tableName, count] of Object.entries(drops)) for (let i = 0; i < count * players; i++) { const drop = choose(schema.dropTables[tableName]); items[drop.item] = (items[drop.item] ?? 0) + (drop.quantity ?? 1); }
    daily.push({ day, currency: { ...currency }, items: { ...items } });
  }
  const inflation = Object.fromEntries(Object.entries(currency).map(([name, total]) => [name, (total - (starting[name] ?? 0) * players) / players / days])); const expected = Object.values(drops).reduce((sum, count) => sum + count * players * days, 0);
  const scarcity = Object.fromEntries(Object.keys(schema.items).map(item => [item, expected ? Math.max(0, 1 - (items[item] ?? 0) / expected) : 0])); const flags = Object.entries(inflation).filter(([, rate]) => rate > 100).map(([name, rate]) => `${name}: runaway inflation (${rate.toFixed(2)} per player-day)`);
  for (const [name, value] of Object.entries(scarcity)) if (value >= 0.9) flags.push(`${name}: scarce (${(value * 100).toFixed(1)}% unmet drop share)`);
  return { seed, days, players, daily, final: { currency: { ...currency }, items: { ...items } }, inflation, scarcity, flags };
}

export const gameScaffoldHandlers = {
  generateDataStore: (args: unknown) => ({ luau: generateDataStoreModule(args) }),
  generateMonetization: (args: unknown) => generateMonetizationScaffold(args),
  simulateEconomy: (args: unknown) => { if (!isRecord(args)) throw new Error("economy input must be an object with schema and options"); return simulateEconomy(args.schema, isRecord(args.options) ? args.options as EconomyOptions : {}); },
};
export function handleGenerateDataStore(args: unknown): { luau: string } { return gameScaffoldHandlers.generateDataStore(args); }
export function handleGenerateMonetization(args: unknown): MonetizationScaffold { return gameScaffoldHandlers.generateMonetization(args); }
export function handleSimulateEconomy(args: unknown): EconomyReport { return gameScaffoldHandlers.simulateEconomy(args); }
