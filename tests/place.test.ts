import { readFileSync } from "node:fs";
import { describe, expect, it, vi } from "vitest";

type Registration = {
  inputSchema?: { safeParse(value: unknown): { success: boolean; data?: unknown; error?: unknown } };
};

// Import the production registration so these tests exercise the actual rbx_place schema.
// The MCP server is the only module boundary mocked; the handler is not called because that
// would require a live Studio plugin and would mutate a real place.
const { registrations } = vi.hoisted(() => ({
  registrations: new Map<string, Registration>(),
}));

vi.mock("@modelcontextprotocol/sdk/server/mcp.js", () => ({
  McpServer: class {
    registerTool(name: string, config: Registration) {
      registrations.set(name, config);
    }
  },
}));

await import("../src/index.js");

const placeRegistration = registrations.get("rbx_place");
if (!placeRegistration?.inputSchema) throw new Error("rbx_place was not registered with an input schema");
const placeSchema = placeRegistration.inputSchema;

const handlersSource = readFileSync(new URL("../plugin/src/100-handlers.luau", import.meta.url), "utf8");
const placementStart = handlersSource.indexOf("local function p4Next(state)");
const placementEnd = handlersSource.indexOf("function handlers.place");
if (placementStart < 0 || placementEnd <= placementStart) throw new Error("placement implementation block was not found");
const placementSource = handlersSource.slice(placementStart, placementEnd);

function validLine(overrides: Record<string, unknown> = {}) {
  return {
    prefab: "Lamp",
    line: { from: [0, 0, 0], to: [10, 0, 0], spacing: 5 },
    ...overrides,
  };
}

describe("rbx_place production schema", () => {
  it("accepts palette discovery and one valid request for every placement verb", () => {
    expect(placeSchema.safeParse({ mode: "palette" }).success).toBe(true);
    expect(placeSchema.safeParse({ prefab: "Lamp", at: [1, 2, 3] }).success).toBe(true);
    expect(placeSchema.safeParse(validLine()).success).toBe(true);
    expect(placeSchema.safeParse({ prefab: "Lamp", grid: { origin: [0, 0, 0], rows: 2, cols: 3, spacingX: 4, spacingZ: 4 } }).success).toBe(true);
    expect(placeSchema.safeParse({ prefab: "Lamp", ring: { center: [0, 0, 0], radius: 8, count: 6 } }).success).toBe(true);
    expect(placeSchema.safeParse({ prefab: "Lamp", scatter: { region: { center: [0, 0, 0], radius: 10 }, count: 6 }, seed: 7 }).success).toBe(true);
  });

  it("requires exactly one placement verb and a prefab", () => {
    expect(placeSchema.safeParse({}).success).toBe(false);
    expect(placeSchema.safeParse({ at: [0, 0, 0] }).success).toBe(false);
    expect(placeSchema.safeParse({ prefab: "Lamp", at: [0, 0, 0], ring: { center: [0, 0, 0], radius: 2, count: 2 } }).success).toBe(false);
    expect(placeSchema.safeParse({ prefab: "Lamp", line: { from: [0, 0, 0], to: [1, 0, 0] } }).success).toBe(false);
  });

  it("rejects conflicting line sizing and invalid count/cap inputs", () => {
    expect(placeSchema.safeParse({ prefab: "Lamp", line: { from: [0, 0, 0], to: [10, 0, 0], spacing: 2, count: 3 } }).success).toBe(false);
    expect(placeSchema.safeParse({ prefab: "Lamp", line: { from: [0, 0, 0], to: [10, 0, 0], spacing: 0 } }).success).toBe(false);
    expect(placeSchema.safeParse({ prefab: "Lamp", ring: { center: [0, 0, 0], radius: 2, count: 0 } }).success).toBe(false);
    expect(placeSchema.safeParse({ prefab: "Lamp", scatter: { region: { center: [0, 0, 0], radius: 2 }, count: 501 }, seed: 1 }).success).toBe(false);
    expect(placeSchema.safeParse({ prefab: "Lamp", grid: { origin: [0, 0, 0], rows: 20, cols: 26, spacingX: 1, spacingZ: 1 } }).success).toBe(false);
  });

  it("derives line/grid spacing with abut and rejects conflicting manual spacing", () => {
    expect(placeSchema.safeParse({ prefab: "Sidewalk", line: { from: [0, 0, 0], to: [20, 0, 0] }, abut: true }).success).toBe(true);
    expect(placeSchema.safeParse({ prefab: "Sidewalk", grid: { origin: [0, 0, 0], rows: 2, cols: 3 }, abut: true }).success).toBe(true);
    expect(placeSchema.safeParse({ prefab: "Sidewalk", line: { from: [0, 0, 0], to: [20, 0, 0], spacing: 4 }, abut: true }).success).toBe(false);
    expect(placeSchema.safeParse({ prefab: "Sidewalk", grid: { origin: [0, 0, 0], rows: 2, cols: 3, spacingX: 4 }, abut: true }).success).toBe(false);
    expect(placeSchema.safeParse({ prefab: "Sidewalk", line: { from: [0, 0, 0], to: [20, 0, 0], via: [10, 0, 4] }, abut: true }).success).toBe(false);
  });

  it("requires a seed for scatter and jitter, and rejects negative jitter", () => {
    expect(placeSchema.safeParse({ prefab: "Lamp", scatter: { region: { min: [0, 0, 0], max: [10, 0, 10] }, count: 4 } }).success).toBe(false);
    expect(placeSchema.safeParse({ ...validLine(), jitter: 0.5 }).success).toBe(false);
    expect(placeSchema.safeParse({ ...validLine(), jitter: [-1, 0, 0], seed: 2 }).success).toBe(false);
    expect(placeSchema.safeParse({ ...validLine(), jitter: [0, 0.5, 1], seed: 2 }).success).toBe(true);
  });

  it("does not mix palette discovery with placement fields", () => {
    expect(placeSchema.safeParse({ mode: "palette", prefab: "Lamp" }).success).toBe(false);
    expect(placeSchema.safeParse({ mode: "palette", seed: 1 }).success).toBe(false);
    expect(placeSchema.safeParse({ mode: "palette", at: [0, 0, 0] }).success).toBe(false);
  });
});

describe("rbx_place Luau source contracts", () => {
  it("keeps seeded placement deterministic and threads one PRNG state through sampling, jitter, and random yaw", () => {
    expect(placementSource).toContain("local function p4Next(state)");
    expect(placementSource).toContain("state = (state * 1103515245 + 12345) % 2147483648");
    expect(placementSource).toContain("local seed = p4Seed(args.seed");
    expect(placementSource).toContain("local state = seed");
    expect(placementSource).toContain("pos, state = p4Sample(region, state)");
    expect(placementSource).toContain("state, jx = p4Next(state); state, jy = p4Next(state); state, jz = p4Next(state)");
    expect(placementSource).toContain("state, yaw = p4Next(state)");
    expect(placementSource.indexOf("local state = seed")).toBeLessThan(placementSource.indexOf("pos, state = p4Sample(region, state)"));
    expect(placementSource.indexOf("pos, state = p4Sample(region, state)")).toBeLessThan(placementSource.indexOf("state, jx = p4Next(state)"));
  });

  it("guards every generated count and preserves the documented count formulas", () => {
    expect(placementSource).toContain("local PLACEMENT_CAP = 500");
    expect(placementSource).toContain('if value > PLACEMENT_CAP then');
    expect(placementSource).toContain("count = math.ceil(distance / spacing) + 1");
    expect(placementSource).toContain('p4Cap(count, "place line")');
    expect(placementSource).toContain('p4Cap(rows * cols, "place grid")');
    expect(placementSource).toContain('p4Cap(count, "place ring")');
    expect(placementSource).toContain('p4Cap(count, "place scatter")');
    expect(placementSource).toContain('p4Cap(#plans, "place")');
  });

  it("snaps before placement and grounds from the placed clone's measured bbox", () => {
    const snap = placementSource.indexOf("pos = p4Snap(pos, snap)");
    const place = placementSource.indexOf("p4Place(clone, CFrame.new(pos) * orientation)");
    const ground = placementSource.indexOf("if doGround then");
    const raycast = placementSource.indexOf("workspace:Raycast(center + Vector3.new(0, size.Y / 2 + 0.05, 0)");
    expect(snap).toBeGreaterThan(-1);
    expect(place).toBeGreaterThan(snap);
    expect(ground).toBeGreaterThan(place);
    expect(raycast).toBeGreaterThan(ground);
    expect(placementSource).toContain("local center, size = bboxOf(clone)");
    expect(placementSource).toContain("local delta = hit.Position.Y + offset - (center.Y - size.Y / 2)");
    expect(placementSource).toContain("pivotWorld(clone, CFrame.new(0, delta, 0))");
  });

  it("excludes the clone/group from its ground ray and deletes/report skipped no-hit placements", () => {
    expect(placementSource).toContain("params.FilterType = Enum.RaycastFilterType.Exclude");
    expect(placementSource).toContain("params.FilterDescendantsInstances = { legacy and clone or group }");
    expect(placementSource).toContain("skipped += 1");
    expect(placementSource).toContain("clone:Destroy()");
    expect(placementSource).toContain('if skipped > 0 then result.reason = "no ground hit" end');
  });

  it("derives abut spacing from prefab bounds and reports only adjacent row gaps", () => {
    expect(placementSource).toContain("math.abs(axis.X) * prefabSize.X");
    expect(placementSource).toContain('error("place line abut cannot include spacing or count")');
    expect(placementSource).toContain('error("place grid abut cannot include spacingX or spacingZ")');
    expect(placementSource).toContain("if gap > 0.1 and #gaps < 25");
    expect(placementSource).toContain("result.gaps = gaps");
  });
});

describe("rbx_qa scoped contract", () => {
  it("passes an optional region through to the plugin before the cap scan", () => {
    expect(handlersSource).toContain('p4Region(args.region, "qa region")');
    expect(handlersSource).toContain("if p4InRegion(part, region) then parts[#parts + 1] = part");
    expect(handlersSource).toContain("return qaScan(inst, args)");
  });

  it("checks local fit gaps even when assemblies connect elsewhere", () => {
    expect(handlersSource).not.toContain("connectedAssemblies");
    expect(handlersSource).toContain("qaFaceGap(a, b, 0.03, 0.6, 0.5)");
  });
});
