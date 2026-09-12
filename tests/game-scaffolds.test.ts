import { describe, expect, it } from "vitest";
import { generateDataStoreModule, generateMonetizationScaffold, parseGameSchema, simulateEconomy } from "../src/game-scaffolds.js";

async function runLuau(source: string): Promise<any> {
  // Use the vendored runtime used by the browser integration tests, not regexes.
  const { LuauState } = await import("../viewer/vendor/luau-web/src/index.js?runtime=asyncify");
  const state = await LuauState.createAsync();
  const materialize = (value: any): any => {
    if (!value || typeof value !== "object") return value;
    if (typeof value.keys === "function" && typeof value.get === "function") return Object.fromEntries(value.keys().map((key: any) => [key, materialize(value.get(key))]));
    if (Array.isArray(value)) return value.map(materialize);
    return value;
  };
    const chunk = await state.loadstring(source, "generated-scaffold", true);
    if (typeof chunk !== "function") throw new Error(String(chunk));
    const loaded = await chunk();
    if (!loaded[0]) throw new Error(String(loaded[1]));
    const result = materialize(loaded[0]);
  state.destroy();
  return result;
}

const datastoreMock = `
local entries = {}
__fail = 0
local function clone(value)
  if type(value) ~= "table" then return value end
  local out = {}; for key, item in pairs(value) do out[key] = clone(item) end; return out
end
local store = {}
function store:UpdateAsync(key, transform)
  if __fail > 0 then __fail -= 1; error("mock datastore failure") end
  local next = transform(clone(entries[key]))
  if next == nil then return nil end
  entries[key] = clone(next)
  return clone(next)
end
function store:Get(key) return entries[key] end
function store:Seed(key, value) entries[key] = value end
local dss = {}
function dss:GetDataStore() return store end
local players = {}
function players:GetPlayerByUserId(id) return { UserId = id } end
local game = { JobId = "server-a", PlaceId = 999 }
function game:GetService(name)
  if name == "DataStoreService" then return dss end
  if name == "Players" then return players end
  if name == "HttpService" then return { GenerateGUID = function() return "studio-session" end } end
  error("unknown service " .. name)
end
task = { wait = function() end, spawn = function(fn) fn() end }
`;

const schema = {
  version: 2,
  storeName: "PlayerData_v2",
  currencies: { coins: 0 },
  items: { potion: 0, gem: 0 },
  dropTables: { loot: { entries: [{ item: "potion", weight: 3 }, { item: "gem", weight: 1 }] } },
  products: { coins: { id: 123, grant: { currency: "coins", amount: 10 } } },
  gamepasses: { vip: { id: 456, grant: { item: "gem", quantity: 1 } } },
};

describe("game scaffolds", () => {
  it("normalizes shared schema and rejects unsafe store names", () => {
    expect(parseGameSchema(schema).storeName).toBe("PlayerData_v2");
    expect(() => parseGameSchema({ ...schema, storeName: "bad/name" })).toThrow("storeName");
    expect(parseGameSchema({ ...schema, version: 2, storeName: undefined }).storeName).toBe("PlayerData");
    expect(() => parseGameSchema({ ...schema, version: 101 })).toThrow("version");
    expect(() => parseGameSchema({ ...schema, products: { bad: { id: 1, grant: { currency: "missing", amount: 1 } } } })).toThrow("not in currencies");
  });

  it("emits fail-closed, retrying datastore Luau", () => {
    const code = generateDataStoreModule(schema);
    expect(code).toContain("UpdateAsync");
    expect(code).toContain("task.wait(BACKOFF");
    expect(code).toContain("return nil\n");
    expect(code).toContain("local API = {}");
    expect(code).toContain("function API.Renew");
    expect(code).toContain("function API.Release");
    expect(code).toContain("SESSION_ID = game.JobId ~= \"\"");
  });

  it("executes datastore lock, retry, renew, release, and failed-save paths in Luau", async () => {
    const generated = generateDataStoreModule({ ...schema, version: 1 });
    const source = datastoreMock + generated.replace(/\nreturn API\s*$/, "\n__Store = API\n") + `
local first = __Store.Load(42)
store:Seed("player_99", { _version = 1, currencies = { coins = 0 }, items = { potion = 0, gem = 0 }, _session = { Id = "other-server", LockedAt = os.time() } })
local contended = __Store.Load(99)
__fail = 5
local failedRenew = __Store.Renew(42)
__fail = 0
game.JobId = "server-a"
local saved = __Store.Save(42, first)
local saveA = __Store.Save(42, { _version = 1, currencies = { coins = 1 }, items = { potion = 0, gem = 0 } })
local saveB = __Store.Save(42, { _version = 1, currencies = { coins = 1 }, items = { potion = 0, gem = 0 } })
local released = __Store.Release(42)
return { loaded = first ~= nil, contended = contended == nil, failedRenew = failedRenew == false, saved = saved, serialA = saveA, serialB = saveB, released = released, coins = store:Get("player_42").currencies.coins }
`;
    await expect(runLuau(source)).resolves.toEqual({ loaded: true, contended: true, failedRenew: true, saved: true, serialA: true, serialB: true, released: true, coins: 1 });
  });

  it("keeps receipt idempotency in the same profile transform and separates client prompting", () => {
    const output = generateMonetizationScaffold(schema);
    expect(output.server).toContain("receiptInfo.PurchaseId");
    expect(output.server).toContain("[123] =");
    expect(output.server).toContain("ProfileStore.Update");
    expect(output.server).toContain("current._purchases");
    expect(output.server).toContain("return current -- no yield in UpdateAsync transform");
    expect(output.client).toContain("PromptGamePassPurchase");
    expect(output.client).toContain("userId == player.UserId");
    expect(output.client).toContain("connection:Disconnect()");
    expect(output.server).toContain("UserOwnsGamePassAsync");
  });

  it("executes repeated receipts atomically against one profile", async () => {
    const output = generateMonetizationScaffold(schema);
    const profile = generateDataStoreModule({ ...schema, version: 1 }).replace(/\nreturn API\s*$/, "\n__ProfileStore = API\n");
    const source = `${datastoreMock}
local function signal() return { Connect = function(self, fn) self.fn = fn end } end
local MarketplaceService = { PromptGamePassPurchaseFinished = signal() }
function MarketplaceService:UserOwnsGamePassAsync() return true end
local Enum = { ProductPurchaseDecision = { PurchaseGranted = "granted", NotProcessedYet = "retry" } }
players.PlayerRemoving = signal()
function game:GetService(name)
  if name == "DataStoreService" then return dss end
  if name == "Players" then return players end
  if name == "MarketplaceService" then return MarketplaceService end
  if name == "HttpService" then return { GenerateGUID = function() return "studio-session" end } end
  if name == "ServerScriptService" then return { FindFirstChild = function() return nil end } end
  error("unknown service " .. name)
end
${profile}
local loaded = __ProfileStore.Load(42)
${output.server.replace("local ProfileStore = require(script.Parent:WaitForChild(\"ProfileStore\"))", "local ProfileStore = __ProfileStore").replace("return { ownsPass = ownsPass, grants = GAMEPASS_GRANTS }\n", "__Handlers = { ownsPass = ownsPass, grants = GAMEPASS_GRANTS }\n")}
local receipt = { PlayerId = 42, ProductId = 123, PurchaseId = "purchase-1" }
local first = MarketplaceService.ProcessReceipt(receipt)
local second = MarketplaceService.ProcessReceipt(receipt)
loaded.currencies.coins = 1
local saved = __ProfileStore.Save(42, loaded)
return { loaded = loaded ~= nil, first = first, second = second, saved = saved, coins = __ProfileStore.Load(42).currencies.coins }
`;
    await expect(runLuau(source)).resolves.toEqual({ loaded: true, first: "granted", second: "granted", saved: true, coins: 11 });
  });

  it("is deterministic and reports actual economy totals and flags", () => {
    const options = { days: 3, players: 2, seed: 7, startingCurrency: { coins: 5 }, dailySources: { coins: 10 }, dailySpending: { coins: 2 }, dropsPerPlayer: { loot: 1 } };
    const a = simulateEconomy(schema, options);
    expect(simulateEconomy(schema, options)).toEqual(a);
    expect(a.final.currency.coins).toBe(58);
    expect(a.final.items.potion + a.final.items.gem).toBe(6);
    expect(a.daily).toHaveLength(3);
    expect(a.inflation.coins).toBe(8);
  });
});
