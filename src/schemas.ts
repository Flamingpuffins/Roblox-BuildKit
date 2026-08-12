// Pure schema + validation code extracted from the tool registrations, so it can be
// unit-tested without importing the MCP server (which creates a Bridge at load).
// Source of truth shared by rbx_build / rbx_batch and pinned by tests.
import { z } from "zod";

// RGB [r,g,b] as 0-255 bytes — the format the plugin's Color3.fromRGB expects and the
// manifest documents. Enforced here so a caller can't silently drift past the documented
// range (the plugin clamps, but the contract should match the docs).
export const rgb255 = z.tuple([
  z.number().int().min(0).max(255),
  z.number().int().min(0).max(255),
  z.number().int().min(0).max(255),
]);
// Documented result caps (mirror of the plugin's clamps) so the manifest and the wire
// contract agree.
export const cap = (max: number) => z.number().int().min(1).max(max);

const FINITE = z.number().finite();
const POSITIVE = FINITE.positive();
const NONNEGATIVE = FINITE.nonnegative();
const POSITIVE_INT = z.number().int().positive();
const NONNEGATIVE_INT = z.number().int().nonnegative();
const VEC3 = z.tuple([FINITE, FINITE, FINITE]);
const POSITIVE_VEC3 = z.tuple([POSITIVE, POSITIVE, POSITIVE]);

// Construction roles are intentionally generic.  In particular, glazing is a
// material/assembly role rather than a retail-only name so the same defaults can
// be used by homes, offices, stations, and generated props.
export const CONSTRUCTION_ROLE = z.enum([
  "site", "foundation", "floor", "wall", "partition", "roof", "opening",
  "glazing", "door", "window", "circulation", "room", "fixture", "detail", "prop", "generic",
]);
export const STYLE_PROFILE_SCHEMA_VERSION = 2 as const;
export const BUILDING_SHEET_SCHEMA_VERSION = 2 as const;

// --- build: parametric primitives --------------------------------------------
// The build spec schema, shared by rbx_build (wrapped under `spec`) and rbx_batch
// (build op args are the spec fields DIRECTLY). One source of truth so the batch
// path can't drift from the single-build path. Exported for the test suite.
export const BUILD_SPEC = z
  .object({
    kind: z.enum([
      "slab", "room", "stairs", "cabinet", "table", "shelf", "bed",
      "chair", "sofa", "armchair", "desk", "nightstand", "dresser", "wardrobe",
      "fridge", "stove", "toilet", "bathtub", "glazing", "arcade", "prop",
    ]),
    parts: z
      .array(
        z
          .object({
            shape: z.enum(["box", "cylinder", "ball", "wedge"]).optional().describe("Default box. Cylinder length is along its LOCAL X — use rot to orient."),
            pos: VEC3.optional().describe("[x,y,z] offset from center. Default [0,0,0]."),
            size: POSITIVE_VEC3,
            rot: VEC3.optional().describe("[rx,ry,rz] degrees."),
            color: rgb255.optional(),
            material: z.string().optional(),
            transparency: FINITE.min(0).max(1).optional().describe("Omit for declared glazing to use the canonical 0.35 default; explicit values win."),
            neon: z.boolean().optional().describe("Material=Neon (glows)."),
            canCollide: z.boolean().optional().describe("Omit for declared glazing to use false; explicit values win."),
            canQuery: z.boolean().optional().describe("Omit for declared glazing to use false so visibility rays pass through; explicit values win."),
            canTouch: z.boolean().optional().describe("Omit for declared glazing to use false; explicit values win."),
            role: z.string().min(1).optional().describe("Generic construction role (for example glazing, wall, or detail)."),
            semanticRole: z.string().min(1).optional(),
            constructionRole: z.string().min(1).optional(),
            semanticId: z.string().min(1).optional(),
            capacity: NONNEGATIVE.optional(),
            support: z.union([z.boolean(), z.string()]).optional(),
            supportSurface: z.boolean().optional(),
            supports: z.union([z.boolean(), z.string()]).optional(),
            relation: z.string().min(1).optional(),
            joint: z.string().min(1).optional(),
            jointWith: z.string().min(1).optional(),
            trimJoint: z.union([z.boolean(), z.string()]).optional(),
            fixture: z.boolean().optional(),
            glazing: z.boolean().optional(),
            circulation: z.boolean().optional(),
            protectedCirculation: z.boolean().optional(),
            circulationRoute: z.string().min(1).optional(),
            negate: z.boolean().optional().describe("with spec.csg: SUBTRACT this part from the union (hollow out mugs/cups/bowls)."),
            name: z.string().optional(),
            light: z
              .object({
                color: rgb255.optional(),
                brightness: NONNEGATIVE.optional(),
                range: POSITIVE.optional(),
              })
              .passthrough()
              .optional()
              .describe("Attach a PointLight to this part."),
            fx: z
              .union([
                z.enum(["fire", "smoke", "magic", "energy", "sparkle"]),
                z
                  .object({
                    preset: z.enum(["fire", "smoke", "magic", "energy", "sparkle"]).optional(),
                    color: rgb255.optional().describe("[r,g,b] flat tint override."),
                    rate: NONNEGATIVE.optional(),
                    speed: NONNEGATIVE.optional(),
                    size: POSITIVE.optional().describe("multiplier on particle size."),
                    texture: z.string().optional(),
                  })
                  .passthrough(),
              ])
              .optional()
              .describe("Attach a tuned ParticleEmitter (+glow): 'fire'/'smoke'/'magic'/'energy'/'sparkle', or an object with overrides. Use for torches, magic orbs, energy cores, braziers."),
          })
          .passthrough()
      )
      .optional()
      .describe("prop: primitive parts composed into one model (each pos is relative to center). Build any small prop without a dedicated kind."),
    prop: z
      .enum([
        "mug", "bottle", "glass", "ashtray", "tablelamp", "floorlamp", "book",
        "bookstack", "plate", "candle", "pictureframe", "clock", "telephone", "radio",
        "smartphone", "laptop", "tv", "desklamp", "trashcan", "knifeblock", "vase", "teapot",
        "desktop", "alarmclock", "retropc", "digitalclock", "gamingpc", "drone", "crate", "chest",
        "sword", "shield", "torch", "coinstack", "holoorb", "lootbox", "barrel", "potion",
        "toaster", "bowl", "candlestick", "transistor", "crttv", "speaker", "axe", "microwave",
        "wineglass", "kettle", "pottedplant", "lantern", "ereader", "travelmug",
        "futurecup", "winebottle", "holotv", "candelabra", "tankard", "mace",
      ])
      .optional()
      .describe("prop preset: a ready-made multi-part prop (noir set-dressing). With this you can omit `parts`. `color` overrides the hero colour; `scale` resizes."),
    scale: POSITIVE.optional().describe("prop: uniform scale multiplier (default 1). Editable later via the Scale attribute (rebuilds in place)."),
    seats: POSITIVE_INT.optional().describe("sofa: number of seat cushions (default 3)."),
    drawers: POSITIVE_INT.optional().describe("nightstand: drawer count (default 2)."),
    columns: POSITIVE_INT.optional().describe("dresser: drawer columns (default 2)."),
    rows: POSITIVE_INT.optional().describe("dresser: drawer rows per column (default 3)."),
    cushionColor: rgb255.optional().describe("sofa/armchair: [r,g,b] cushion color."),
    cooktopColor: rgb255.optional().describe("stove: [r,g,b] cooktop color."),
    style: z.string().optional().describe("cabinet: 'shaker' for frame+panel doors (else flat)."),
    shelves: NONNEGATIVE_INT.optional().describe("shelf: number of shelf boards; also fridge interior shelf count (default 3). Cabinet door sections use per-section `shelves`."),
    panelColor: rgb255.optional().describe("cabinet shaker: [r,g,b] door panel color."),
    mattressColor: rgb255.optional().describe("bed: [r,g,b] mattress color."),
    name: z.string().optional(),
    semanticId: z.string().min(1).optional(),
    role: z.string().min(1).optional(),
    semanticRole: z.string().min(1).optional(),
    constructionRole: z.string().min(1).optional(),
    capacity: NONNEGATIVE.optional(),
    support: z.union([z.boolean(), z.string()]).optional(),
    supportSurface: z.boolean().optional(),
    supports: z.union([z.boolean(), z.string()]).optional(),
    relation: z.string().min(1).optional(),
    joint: z.string().min(1).optional(),
    jointWith: z.string().min(1).optional(),
    trimJoint: z.union([z.boolean(), z.string()]).optional(),
    fixture: z.boolean().optional(),
    glazing: z.boolean().optional(),
    circulation: z.boolean().optional(),
    protectedCirculation: z.boolean().optional(),
    circulationRoute: z.string().min(1).optional(),
    buildingSheet: z.string().min(1).optional(),
    buildingSheetName: z.string().min(1).optional(),
    center: VEC3.describe("[x,y,z] center of the volume (prop: the origin parts offset from)."),
    size: POSITIVE_VEC3.optional().describe("[width,height,depth]. Required for kinds without a default size; furniture auto-sizes when omitted."),
    thickness: POSITIVE.optional().describe("Room/stair construction thickness; explicit values win, otherwise a building sheet may supply a high-confidence value. Slabs require size only."),
    material: z.string().optional().describe("Roblox Material enum name, e.g. Brick, Concrete, WoodPlanks."),
    color: rgb255.optional().describe("[r,g,b] 0-255."),
    parent: z.string().optional().describe("Name of an existing model to parent into; else a new model in workspace."),
    front: z
      .array(
        z.object({
          type: z.enum(["drawers", "doors"]),
          count: POSITIVE_INT,
          shelves: NONNEGATIVE_INT.optional().describe("doors section: N interior shelves behind the doors (omit for empty, e.g. under a sink)."),
        })
      )
      .optional()
      .describe("cabinet: front layout, left→right sections. e.g. [{type:'drawers',count:3},{type:'doors',count:2,shelves:2}]."),
    toeKick: z.boolean().optional().describe("cabinet: recessed base plinth."),
    preset: z
      .enum(["victorian", "midcentury", "rustic", "modern", "artdeco"])
      .optional()
      .describe("era/style preset — bundles color/material/style/hardware (your explicit fields still win)."),
    accent: z.boolean().optional().describe("style packs: use the reference's accent palette entry instead of its dominant one for color."),
    weather: z.boolean().optional().describe("subtle per-part color variation so surfaces aren't dead-flat uniform."),
    csg: z.boolean().optional().describe("union the static carcass into one smooth shell via CSG (drawers/doors/sink stay separate; guarded — falls back to parts on any failure)."),
    plinth: z.boolean().optional().describe("dresser/case goods: add a 2-tier plinth base."),
    bevel: z.boolean().optional().describe("table: chamfer the top edges (WedgePart, no CSG)."),
    bullnose: z.boolean().optional().describe("cabinet+countertop: rounded front edge (cylinder nose) — KitchenUnit-style smooth counter."),
    countertop: z.boolean().optional().describe("cabinet: add a slab countertop on top."),
    backsplash: z.boolean().optional().describe("cabinet: add a backsplash (needs countertop)."),
    sink: z
      .object({
        width: POSITIVE.optional(),
        depth: POSITIVE.optional(),
        offset: FINITE.optional().describe("x offset of the basin from cabinet center."),
        basinDepth: POSITIVE.optional(),
        basinColor: rgb255.optional(),
        faucet: z.boolean().optional().describe("default true."),
        apron: z.boolean().optional().describe("farmhouse apron sink: a big exposed white basin front flush at the cabinet face (hero element)."),
      })
      .optional()
      .describe(
        "cabinet+countertop: cut a basin hole THROUGH the counter + carcass top and drop in a sink (basin walls/bottom + gooseneck faucet) so it isn't capped by counter blocks. width/depth in studs (default ~55% inner width × D-1.2). Put doors (or nothing), not drawers, in the section under the sink."
      ),
    hardwareColor: rgb255.optional().describe("cabinet: [r,g,b] for pulls/knobs (default aged brass)."),
    interiorColor: rgb255.optional().describe("cabinet: [r,g,b] for drawer trays/interior."),
    door: z
      .object({ wall: z.enum(["front", "back", "left", "right"]), width: POSITIVE, height: POSITIVE })
      .optional(),
    windows: z
      .array(
        z.object({
          wall: z.enum(["front", "back", "left", "right"]),
          width: POSITIVE,
          height: POSITIVE,
          sill: NONNEGATIVE,
          offset: FINITE.optional().describe("Lateral offset from wall center."),
        })
      )
      .optional(),
    floor: z.boolean().optional(),
    ceiling: z.boolean().optional(),
    steps: POSITIVE_INT.optional().describe("stairs: number of steps."),
  })
  .passthrough();

export function validateBatchOps(
  ops: { action: "build" | "edit"; args: Record<string, unknown> }[]
): { action: "build" | "edit"; args: unknown }[] {
  return ops.map((op, i) => {
    if (op.action === "build") {
      const spec = BUILD_SPEC.safeParse(op.args ?? {});
      if (!spec.success) {
        const first = spec.error.issues[0];
        throw new Error(
          `rbx_batch op ${i + 1} (build): ${first?.path?.join(".") || "spec"} — ${first?.message ?? "invalid"}. ` +
            `Each build op is {action:'build',args:{kind:'chair',center:[x,y,z],size:[w,h,d]}}.`
        );
      }
      return { action: "build" as const, args: spec.data };
    }
    return op;
  });
}
