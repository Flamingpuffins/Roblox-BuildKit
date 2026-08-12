// roblox-buildkit MCP server.
// Pairs with BuildKitPlugin (Luau) running in Studio: this process queues
// commands the plugin executes in the Edit datamodel, and screenshots the
// Studio window for captures the plugin has framed.
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { z } from "zod";
import { fileURLToPath } from "node:url";
import path from "node:path";
import { randomUUID } from "node:crypto";
import { spawn } from "node:child_process";
import { readFile, readdir, stat } from "node:fs/promises";
import { existsSync } from "node:fs";
import { Bridge } from "./bridge.js";
import { captureWindow } from "./capture.js";
import { GUI_THEME_SCHEMA, guiNode, normalizeGuiSpec, THEME_NAMES } from "./gui.js";
import { mapFile, classOf } from "./sync.js";
import {
  buildProfile,
  blendProfiles,
  checkProfile,
  combineStyleScans,
  fillSpecFromProfile,
  type Profile,
  type ScanResult,
} from "./style.js";
import {
  addShots,
  imageMime,
  listPacks,
  loadPack,
  packDir,
  recordShot,
  saveBrief,
  savePack,
  shotPath,
  slugify,
  type Pack,
} from "./styles.js";
import {
  buildBuildingSheet,
  checkBuildingSheet,
  checkBuildingSheetBudgets,
  compileBuildingTemplate,
  extractSemanticManifest,
  fillSpecFromBuildingSheet,
  parseSemanticManifest,
  type BuildingScanResult,
  type BuildingSheet,
  type BuildingConstructionDefaults,
} from "./building.js";
import {
  listBuildingSheets,
  loadBuildingSheet,
  saveBuildingBrief,
  saveBuildingSheet,
} from "./buildings.js";
import {
  mapPlanDigest,
  normalizeMapPlan,
  plannedStructureAabb,
  createEvidenceRecord,
  type VerificationEvidence,
  type EvidenceMetrics,
  validateMapPlan,
  type MapPlan,
  type SheetReference,
} from "./map-plan.js";
import {
  listMapPlans,
  loadMapPlan,
  saveMapPlan,
  saveMapState,
  verifyMapStage,
} from "./maps.js";
import { rgb255, cap } from "./schemas.js";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const CAPTURE_PS1 = path.resolve(__dirname, "..", "scripts", "capture.ps1");
const PORT = Number(process.env.BUILDKIT_PORT || 44760);

// Single source of truth for the version: package.json. Read at startup so a version
// bump is one edit instead of two (previously hardcoded here AND in package.json).
const SERVER_VERSION = (await readFile(path.resolve(__dirname, "..", "package.json"), "utf8"))
  .match(/"version":\s*"([^"]+)"/)?.[1] ?? "0.0.0";

const bridge = new Bridge();

function imageResult(base64: string, note?: string) {
  const content: any[] = [{ type: "image" as const, data: base64, mimeType: "image/png" }];
  if (note) content.push({ type: "text" as const, text: note });
  return { content };
}
function textResult(obj: unknown) {
  const text = typeof obj === "string" ? obj : JSON.stringify(obj, null, 2);
  return { content: [{ type: "text" as const, text }] };
}
function errResult(e: unknown) {
  const text = "ERROR: " + (e instanceof Error ? e.message : String(e));
  return { content: [{ type: "text" as const, text }], isError: true };
}

// Short timeout for scene-teardown calls. The plugin was already proven alive at
// save_camera, so on the failure path (plugin died mid-capture) a full 30s wait per
// restore would turn one failed capture into a multi-minute hang. Run them in parallel
// with a short deadline: an already-failed call gets faster, not slower.
const TEARDOWN_MS = 5_000;
async function teardown(ops: ({ action: string; args?: any } | null)[]) {
  await Promise.allSettled(
    ops.filter((x): x is { action: string; args?: any } => !!x).map((op) => bridge.sendCommand(op.action, op.args, TEARDOWN_MS).catch(() => {}))
  );
}
// Frame calls inside a per-shot loop (orbit/watch): the plugin is proven alive at setup,
// so a frame that stalls is a dead plugin — fail each shot fast instead of eating the
// default 30s for every one of up to 24 shots.
const FRAME_MS = 12_000;
// Screenshot with the active place filter threaded through, so capture.ps1 picks the
// right Studio window when several are open (matches the bridge's command routing).
async function shot(viewport?: any, keepAt?: string) {
  const { base64 } = await captureWindow(
    CAPTURE_PS1,
    viewport,
    bridge.getActivePlace() ?? undefined,
    keepAt
  );
  return base64;
}

// The ~30 plain dispatch tools all share the same shape: send a command, return its
// result as text, or wrap the error. This helper collapses that boilerplate — a tool
// handler becomes `async (a) => run("action", a, 60_000)`.
async function run(action: string, args: unknown, timeoutMs = 30_000) {
  try {
    return textResult(await bridge.sendCommand(action, args, timeoutMs));
  } catch (e) {
    return errResult(e);
  }
}

const server = new McpServer({ name: "roblox-buildkit", version: SERVER_VERSION });

const VIEWS = ["front", "back", "left", "right", "iso", "top"] as const;

// --- capture: frame a target and screenshot the Studio window ----------------
server.registerTool(
  "rbx_capture",
  {
    title: "Capture with scene setup (atomic)",
    description:
      "One shot with scene setup APPLIED AND UNDONE around it, whatever happens — cutaway above a Y plane (cutawayY) or the model top (cutaway='roof'), isolate, annotate, contrast. " +
      "That teardown is the reason to use this: doing it by hand is rbx_isolate(on) -> rbx_frame -> screen_capture -> rbx_isolate(off), and anything that interrupts you between the last two leaves the scene hidden or recolored. " +
      "For a PLAIN screenshot with no setup, prefer rbx_frame + the official mcp__Roblox_Studio__screen_capture: cleaner (no Studio chrome) and works when Studio is backgrounded. " +
      "This grabs the OS window, so Studio must be the visible foreground window, and it pops Studio to the front.",
    inputSchema: {
      target: z.string().optional().describe("Instance name to frame (searched recursively). Omit = whole workspace."),
      view: z.enum(VIEWS).optional().describe("Camera angle. Default 'iso'."),
      zoom: z.number().optional().describe("Fit multiplier; >1 zooms out. Default 1.1."),
      cutaway: z.enum(["none", "roof"]).optional().describe("'roof' hides the top slice of the target."),
      cutawayY: z.number().optional().describe("Hide every part whose center Y is above this world height (overrides cutaway)."),
      isolate: z.boolean().optional().describe("Hide everything except the target for this one shot (needs target)."),
      annotate: z.boolean().optional().describe("Overlay a bbox outline + W×H×D dimension label on the target (needs target)."),
      contrast: z.boolean().optional().describe("Recolor the target high-contrast so seams/gaps pop (gap-inspection; pair with isolate)."),
      planDigest: z.string().min(1).optional().describe("Optional V2 plan digest; with stageId emits typed visibility/capture evidence."),
      stageId: z.string().min(1).optional().describe("Optional V2 stage identity for typed evidence."),
      evidenceTarget: z.string().min(1).optional().describe("Stable target id for typed evidence (defaults to target)."),
      captureRef: z.string().min(1).optional().describe("Capture reference recorded in typed evidence metrics."),
    },
  },
  async (a) => {
    // All scene mutations (cutaway/isolate/annotate/contrast/save_camera) live in the SAME try
    // whose finally tears them down — so a throw partway through setup can't leave the editor
    // cut-away/isolated/recolored with no restore. Teardown is guarded by each token/flag.
    let token: string | null = null;
    let isoToken: string | null = null;
    let saved: any = null;
    try {
      if (a.cutawayY !== undefined || a.cutaway === "roof") {
        // Explicit mode so the plugin knows what "roof" means instead of guessing from a
        // missing `y`: mode="y" hides above a world height, mode="roof" hides the model's
        // top slice. (Previously only `y` was sent, so 'roof' silently fell back to the
        // plugin's generic default.)
        const cutArgs = a.cutaway === "roof" ? { target: a.target, mode: "roof" } : { target: a.target, mode: "y", y: a.cutawayY };
        const cut = await bridge.sendCommand("cutaway", cutArgs);
        token = cut?.token ?? null;
      }
      if (a.isolate && a.target) {
        const iso = await bridge.sendCommand("isolate", { target: a.target, mode: "on" }, 60_000);
        isoToken = iso?.token ?? null;
      }
      if (a.annotate && a.target) {
        await bridge.sendCommand("annotate", { target: a.target, mode: "on" });
      }
      if (a.contrast && a.target) {
        await bridge.sendCommand("contrast", { target: a.target, mode: "on" }, 60_000);
      }
      saved = await bridge.sendCommand("save_camera");
      const framed = await bridge.sendCommand("frame", { target: a.target, view: a.view ?? "iso", zoom: a.zoom ?? 1.1 });
      const b64 = await shot(saved?.viewport);
      const tags = `${a.isolate ? " [isolated]" : ""}${a.annotate ? " [annotated]" : ""}${a.contrast ? " [contrast]" : ""}`;
      const identity = evidenceIdentity({ ...a, target: a.evidenceTarget ?? a.target ?? "workspace" });
      const captureRef = a.captureRef ?? a.evidenceTarget ?? a.target;
      // A frame is capture evidence only.  It does not perform a raycast and
      // therefore must never claim destination visibility; captureRefs keep it
      // useful for explicit capture requirements.
      const evidence = identity ? makeEvidence(identity, "visibility", true, { captured: true, captureOnly: true, captureRefs: captureRef ? [captureRef] : [] }) : undefined;
      return imageResult(b64, JSON.stringify({ framed: a.target ?? "workspace", view: a.view ?? "iso", size: framed?.size, tags, evidence }));
    } catch (e) {
      return errResult(e);
    } finally {
      await teardown([
        saved ? { action: "restore_camera", args: saved } : null,
        token ? { action: "restore", args: { token } } : null,
        isoToken ? { action: "restore", args: { token: isoToken } } : null,
        a.annotate && a.target ? { action: "annotate", args: { mode: "off" } } : null,
        a.contrast && a.target ? { action: "contrast", args: { mode: "off" } } : null,
      ]);
    }
  }
);

// --- floor plan: top-down with everything above the ceiling hidden -----------
server.registerTool(
  "rbx_floor_plan",
  {
    title: "Floor plan (top-down)",
    description: "Top-down capture of a target with everything above ceilingY hidden, so the interior layout is readable.",
    inputSchema: {
      target: z.string().describe("Instance name to frame."),
      ceilingY: z.number().describe("World Y height above which parts are hidden (the floor's ceiling level)."),
      zoom: z.number().optional(),
    },
  },
  async (a) => {
    // Same single-try/finally discipline as rbx_capture: the cutaway is a scene MUTATION
    // (parts get Transparency=1), so it must be applied inside the try whose finally undoes
    // it. It used to sit outside, with save_camera between it and the try — a save_camera
    // rejection (bridge timeout / plugin not polling) then skipped the finally entirely and
    // left the scene cut away with the restore token stranded in this dead call.
    let cut: any = null;
    let saved: any = null;
    try {
      cut = await bridge.sendCommand("cutaway", { target: a.target, mode: "y", y: a.ceilingY });
      saved = await bridge.sendCommand("save_camera").catch(() => null);
      // Only frame (which forces CameraType=Scriptable) if save_camera succeeded — else the
      // finally's `if (saved) restore_camera` is skipped and the user's Edit camera stays
      // frozen. Matches the gate in rbx_orbit / rbx_watch.
      if (!saved) {
        return textResult(
          "rbx_floor_plan: save_camera failed — skipping the shot to avoid locking the Edit camera. " +
            "Bring Studio to the foreground and retry."
        );
      }
      await bridge.sendCommand("frame", { target: a.target, view: "top", zoom: a.zoom ?? 1.05 });
      const b64 = await shot(saved?.viewport);
      return imageResult(b64, `floor plan of ${a.target} (hid ${cut?.hiddenCount} parts above y=${a.ceilingY})`);
    } catch (e) {
      return errResult(e);
    } finally {
      await teardown([
        saved ? { action: "restore_camera", args: saved } : null,
        cut?.token ? { action: "restore", args: { token: cut.token } } : null,
      ]);
    }
  }
);

// rbx_montage (fixed six-view contact sheet) was removed — subsumed by rbx_orbit, which
// does the same job with arbitrary angles while labelling each frame.

// --- orbit: turntable contact sheet (pseudo-3D) ------------------------------
server.registerTool(
  "rbx_orbit",
  {
    title: "Orbit turntable (N angles, one call)",
    description:
      "N evenly-spaced views orbiting a target at a fixed elevation (+ optional top/bottom), each frame LABELED with its azimuth/elevation, as ONE contact sheet — even spacing plus labels let the views fuse into a single volume. " +
      "Use it to batch angles: n=12 here is one call instead of 24 (rbx_frame -> screen_capture per angle). Pair with rbx_describe. Restores the camera after. " +
      "Trade-off: this grabs the OS window (Studio must be the visible foreground window) so frames include Studio chrome. For a FEW high-quality angles, loop rbx_frame(azimuth,elevation) -> the official screen_capture instead.",
    inputSchema: {
      target: z.string().optional().describe("Instance to orbit (recursive). Omit = whole workspace."),
      n: z.number().optional().describe("Evenly-spaced orbit angles. Default 8 (try 12 for detail; capped 24)."),
      elevation: z.number().optional().describe("Camera elevation in degrees above horizon. Default 20."),
      zoom: z.number().optional().describe("Fit multiplier; >1 zooms out. Default 1.15."),
      top: z.boolean().optional().describe("Add a straight top-down frame. Default true."),
      bottom: z.boolean().optional().describe("Add a straight bottom-up frame. Default false."),
      isolate: z.boolean().optional().describe("Hide everything except target for the orbit (needs target) — floats it on the sky."),
      contrast: z.boolean().optional().describe("Recolor the target's parts high-contrast so seams/gaps pop — gap-inspection mode (pair with isolate)."),
    },
  },
  async (a) => {
    const n = Math.max(2, Math.min(24, Math.floor(a.n ?? 8)));
    const elev = a.elevation ?? 20;
    const zoom = a.zoom ?? 1.15;
    // Single try/finally: isolate/contrast/save_camera setup and teardown share one scope, so a
    // throw during setup can't leak an isolated/recolored scene (was a nested-try leak before).
    let isoToken: string | null = null;
    let saved: any = null;
    try {
      if (a.isolate && a.target) {
        const iso = await bridge.sendCommand("isolate", { target: a.target, mode: "on" }, 60_000);
        isoToken = iso?.token ?? null;
      }
      if (a.contrast && a.target) {
        await bridge.sendCommand("contrast", { target: a.target, mode: "on" }, 60_000);
      }
      saved = await bridge.sendCommand("save_camera").catch(() => null);
      const shots: { az: number; el: number; label: string }[] = [];
      for (let i = 0; i < n; i++) {
        const az = Math.round((360 / n) * i);
        shots.push({ az, el: elev, label: `az ${az}° el ${elev}°` });
      }
      if (a.top !== false) shots.push({ az: 0, el: 89, label: "top (el 89°)" });
      if (a.bottom) shots.push({ az: 0, el: -89, label: "bottom (el -89°)" });
      const content: any[] = [
        { type: "text" as const, text: `orbit of ${a.target ?? "workspace"}: ${n} angles @ elev ${elev}° — fuse the labeled frames into one volume; pair with rbx_describe.` },
      ];
      // Only frame_dir (which forces CameraType=Scriptable) if save_camera succeeded — else the
      // finally's `if (saved) restore_camera` is skipped and the user's Edit camera stays frozen.
      // Skip the shot loop (finally still runs to undo isolate/contrast).
      if (!saved) {
        content.push({ type: "text" as const, text: "save_camera failed — skipping orbit frames to avoid locking the Edit camera. Bring Studio to the foreground and retry." });
        return { content };
      }
      for (const s of shots) {
        try {
          await bridge.sendCommand("frame_dir", { target: a.target, azimuth: s.az, elevation: s.el, zoom }, FRAME_MS);
          const b64 = await shot(saved?.viewport);
          content.push({ type: "text" as const, text: `--- ${s.label} ---` });
          content.push({ type: "image" as const, data: b64, mimeType: "image/png" });
        } catch (e) {
          content.push({ type: "text" as const, text: `${s.label}: ERROR ${e instanceof Error ? e.message : String(e)}` });
        }
      }
      return { content };
    } catch (e) {
      return errResult(e);
    } finally {
      await teardown([
        saved ? { action: "restore_camera", args: saved } : null,
        isoToken ? { action: "restore", args: { token: isoToken } } : null,
        a.contrast && a.target ? { action: "contrast", args: { mode: "off" } } : null,
      ]);
    }
  }
);

// --- inspect: bounding box + counts ------------------------------------------
server.registerTool(
  "rbx_inspect",
  {
    title: "Inspect instance",
    description: "Return bounding-box center/size, part count, and immediate children of a target (or whole workspace).",
    inputSchema: { target: z.string().optional() },
  },
  async (a) => run("inspect", { target: a.target })
);

// --- build: parametric primitives --------------------------------------------
// The build spec schema, shared by rbx_build (wrapped under `spec`) and rbx_batch
// (build op args are the spec fields DIRECTLY). One source of truth so the batch
// path can't drift from the single-build path. Exported for the test suite.
const FINITE = z.number().finite();
const POSITIVE = FINITE.positive();
const NONNEGATIVE = FINITE.nonnegative();
const POSITIVE_INT = z.number().int().positive();
const NONNEGATIVE_INT = z.number().int().nonnegative();
const RGB = z.tuple([
  z.number().int().min(0).max(255),
  z.number().int().min(0).max(255),
  z.number().int().min(0).max(255),
]);
const VEC3 = z.tuple([FINITE, FINITE, FINITE]);
const POSITIVE_VEC3 = z.tuple([POSITIVE, POSITIVE, POSITIVE]);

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
            color: RGB.optional(),
            material: z.string().optional(),
            transparency: FINITE.min(0).max(1).optional(),
            neon: z.boolean().optional().describe("Material=Neon (glows)."),
            canCollide: z.boolean().optional(),
            canQuery: z.boolean().optional(),
            canTouch: z.boolean().optional(),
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
                color: RGB.optional(),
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
                    color: RGB.optional().describe("[r,g,b] flat tint override."),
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
    cushionColor: RGB.optional().describe("sofa/armchair: [r,g,b] cushion color."),
    cooktopColor: RGB.optional().describe("stove: [r,g,b] cooktop color."),
    style: z.string().optional().describe("cabinet: 'shaker' for frame+panel doors (else flat)."),
    shelves: NONNEGATIVE_INT.optional().describe("shelf: number of shelf boards; also fridge interior shelf count (default 3). Cabinet door sections use per-section `shelves`."),
    panelColor: RGB.optional().describe("cabinet shaker: [r,g,b] door panel color."),
    mattressColor: RGB.optional().describe("bed: [r,g,b] mattress color."),
    name: z.string().optional(),
    semanticId: z.string().min(1).optional(),
    role: z.string().min(1).optional().describe("Generic semantic/construction role for the built model."),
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
    buildingSheet: z.string().min(1).optional().describe("Construction authority for omitted required dimensions."),
    buildingSheetName: z.string().min(1).optional().describe("Alias for buildingSheet."),
    center: VEC3.describe("[x,y,z] center of the volume (prop: the origin parts offset from)."),
    size: z
      .tuple([POSITIVE, POSITIVE, POSITIVE])
      .optional()
      .describe("[width,height,depth]. Required for kinds without a default size (room/slab/stairs); furniture auto-sizes to real proportions when omitted. Construction dimensions come only from explicit values or a selected building sheet."),
    thickness: POSITIVE.optional().describe("Construction thickness. Explicit values win; otherwise a selected building sheet may supply a high-confidence default."),
    material: z.string().optional().describe("Roblox Material enum name, e.g. Brick, Concrete, WoodPlanks."),
    color: RGB.optional().describe("[r,g,b] 0-255."),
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
    accent: z.boolean().optional().describe("style packs: use the reference's ACCENT palette entry instead of its dominant one for `color`."),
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
        basinColor: RGB.optional(),
        faucet: z.boolean().optional().describe("default true."),
        apron: z.boolean().optional().describe("farmhouse apron sink: a big exposed white basin front flush at the cabinet face (hero element)."),
      })
      .optional()
      .describe(
        "cabinet+countertop: cut a basin hole THROUGH the counter + carcass top and drop in a sink (basin walls/bottom + gooseneck faucet) so it isn't capped by counter blocks. width/depth in studs (default ~55% inner width × D-1.2). Put doors (or nothing), not drawers, in the section under the sink."
      ),
    hardwareColor: RGB.optional().describe("cabinet: [r,g,b] for pulls/knobs (default aged brass)."),
    interiorColor: RGB.optional().describe("cabinet: [r,g,b] for drawer trays/interior."),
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

// --- style packs -----------------------------------------------------------
// C.2 — server-side build defaults. The active profile is held here (set by
// rbx_style mode:'use'/'apply'); rbx_build/rbx_batch fill ONLY omitted fields from
// it before the spec goes over the bridge. Explicit user values always win.
let activeStyle: { name: string; profile: Profile } | null = null;

// Kinds with no default size in the plugin (prepSpec DEFAULT_SIZE) — a size-less
// spec of these kinds is a hard error unless the style filled one.
const REQUIRES_SIZE = new Set(["room", "slab", "stairs"]);
const CONSTRUCTION_KINDS = new Set(["room", "slab", "stairs"]);

function selectedBuildingSheet(spec: Record<string, unknown>, fallback?: string): string | undefined {
  const value = spec.buildingSheet ?? spec.buildingSheetName ?? fallback;
  return typeof value === "string" && value.trim() ? value.trim() : undefined;
}

type EvidenceKind = Exclude<VerificationEvidence["kind"], "legacy">;
export type EvidenceIdentity = { planDigest: string; stageId: string; target: string };

export function evidenceIdentity(args: { planDigest?: string; stageId?: string; evidenceTarget?: string; target?: string }): EvidenceIdentity | null {
  if (!args.planDigest && !args.stageId) return null;
  if (!args.planDigest || !args.stageId) throw new Error("structured evidence requires both planDigest and stageId");
  const target = args.evidenceTarget ?? args.target;
  if (!target?.trim()) throw new Error("structured evidence requires a non-empty target/evidenceTarget");
  return { planDigest: args.planDigest, stageId: args.stageId, target };
}

export function makeEvidence(identity: EvidenceIdentity, kind: EvidenceKind, passed: boolean, metrics: EvidenceMetrics): VerificationEvidence {
  return createEvidenceRecord({
    kind,
    planDigest: identity.planDigest,
    stageId: identity.stageId,
    target: identity.target,
    timestamp: new Date().toISOString(),
    passed,
    metrics,
  }) as VerificationEvidence;
}

function resultRecord(value: unknown): Record<string, any> {
  return value && typeof value === "object" && !Array.isArray(value) ? value as Record<string, any> : { value };
}

function performanceEvidence(result: Record<string, any>): { passed: boolean; metrics: EvidenceMetrics } {
  const amount = [result.parts, result.partCount, result.totalParts, result.durationMs, result.memoryMb]
    .find((value) => typeof value === "number" && Number.isFinite(value)) as number | undefined;
  const budget = [result.budget, result.maxParts, result.budgetParts, result.budgetMs, result.maxDurationMs, result.maxMemoryMb]
    .find((value) => typeof value === "number" && Number.isFinite(value)) as number | undefined;
  const explicitWithinBudget = typeof result.withinBudget === "boolean" ? result.withinBudget : undefined;
  const hasBlockingBudget = explicitWithinBudget !== undefined || (amount !== undefined && budget !== undefined);
  const withinBudget = explicitWithinBudget ?? (hasBlockingBudget && amount !== undefined && budget !== undefined ? amount <= budget : undefined);
  const passed = hasBlockingBudget && withinBudget === true;
  return {
    passed,
    metrics: {
      parts: result.totalParts ?? result.parts ?? null,
      partCount: result.totalParts ?? result.partCount ?? null,
      meshParts: result.meshParts ?? null,
      unanchored: result.unanchored ?? null,
      preciseMeshes: result.preciseMeshes ?? null,
      streamingEnabled: result.streamingEnabled ?? null,
      budget: budget ?? null,
      withinBudget,
      warnings: result.warnings ?? [],
      advisory: !hasBlockingBudget,
      nonBlocking: !hasBlockingBudget,
    },
  };
}

function missingExplicitConstructionDimensions(spec: Record<string, unknown>): string[] {
  const kind = String(spec.kind ?? "").toLowerCase();
  if (!CONSTRUCTION_KINDS.has(kind)) return [];
  const missing: string[] = [];
  if (spec.size === undefined) missing.push("size");
  // Rooms need wall thickness; slabs are fully described by their explicit
  // size and never require a separate thickness authority.
  if (kind === "room" && spec.thickness === undefined) missing.push("thickness");
  return missing;
}

export interface PreparedBuildSpec {
  spec: Record<string, unknown>;
  fills: string[];
  buildingSheet?: string;
}

function finishBuildSpecFromSheet(
  styled: Record<string, unknown>,
  fills: string[],
  ctx: string,
  sheet: BuildingSheet,
  sheetName: string,
): PreparedBuildSpec {
  const resolved = fillSpecFromBuildingSheet(styled, sheet);
  if (!resolved.complete) {
    throw new Error(`${ctx}: building sheet "${sheetName}" could not supply required construction dimensions: ${resolved.missing.join(", ")}; provide explicit values or extract higher-confidence sheet defaults`);
  }
  const out = { ...resolved.spec };
  delete out.buildingSheet;
  delete out.buildingSheetName;
  return { spec: out, fills: [...fills, ...resolved.fills], buildingSheet: sheetName };
}

/**
 * Apply a selected construction sheet after the visual style pass.  This pure
 * boundary is shared by the async persisted-sheet path and lets contract tests
 * prove that explicit geometry wins over authored defaults.
 */
export function prepareBuildSpecFromSheet(
  raw: Record<string, unknown>,
  style: { name: string; profile: Profile } | null,
  ctx: string,
  sheet: BuildingSheet,
  sheetName = "selected",
): PreparedBuildSpec {
  const seeded = selectedBuildingSheet(raw) ? raw : { ...raw, buildingSheet: sheetName };
  const { spec: styled, fills } = buildSpecWithStyle(seeded, style, ctx);
  return finishBuildSpecFromSheet(styled, fills, ctx, sheet, sheetName);
}

/** Resolve visual style first, then construction authority. Styles never fill
 * required geometry; only an explicitly selected BuildingSheet may do so. */
async function prepareBuildSpec(
  raw: Record<string, unknown>,
  style: { name: string; profile: Profile } | null,
  ctx: string,
  buildingSheetFallback?: string,
): Promise<PreparedBuildSpec> {
  const seeded = buildingSheetFallback && !selectedBuildingSheet(raw) ? { ...raw, buildingSheet: buildingSheetFallback } : raw;
  const { spec: styled, fills } = buildSpecWithStyle(seeded, style, ctx);
  const sheetName = selectedBuildingSheet(styled, buildingSheetFallback);
  if (!sheetName) {
    const missing = missingExplicitConstructionDimensions(styled);
    if (missing.length) throw new Error(`${ctx}: missing construction dimensions: ${missing.join(", ")}; provide explicit values or select a high-confidence building sheet`);
    return { spec: styled, fills };
  }
  const stored = await loadBuildingSheet(sheetName);
  return finishBuildSpecFromSheet(styled, fills, ctx, stored.sheet, stored.name);
}

// Resolve the style for a build: explicit `style` arg (pack name) wins over the
// session default. Returns null when no usable profile.
async function styleForBuild(style?: string): Promise<{ name: string; profile: Profile } | null> {
  if (style && style !== "active") {
    const pack = await loadPack(style);
    if (!pack.profile) {
      throw new Error(`pack "${style}" has no profile (shots-only) — cannot fill build defaults`);
    }
    return { name: pack.name, profile: pack.profile };
  }
  return activeStyle;
}

// Apply the style fill + the size-requirement check shared by rbx_build and rbx_batch.
function buildSpecWithStyle(
  spec: Record<string, unknown>,
  style: { name: string; profile: Profile } | null,
  ctx: string
): { spec: Record<string, unknown>; fills: string[] } {
  const { spec: filled, fills } = style ? fillSpecFromProfile(spec, style.profile) : { spec, fills: [] };
  const kind = String(spec.kind ?? "");
  if (REQUIRES_SIZE.has(kind) && !filled.size && !selectedBuildingSheet(filled)) {
    const why = style ? `(the style "${style.name}" couldn't fill it — no high-confidence floor-to-floor)` : "(no active style)";
    throw new Error(`${ctx}: kind "${kind}" needs size: [w,h,d] ${why}`);
  }
  return { spec: filled, fills };
}

server.registerTool(
  "rbx_build",
  {
    title: "Build primitive",
    description:
      "Create a parametric build — prefer this over hand-writing geometry: every piece is z-fight- and gap-free by construction, with textured-material defaults. " +
      "Structure: 'slab' (one box), 'room' (walls+floor+ceiling, with door/window openings), 'stairs'. " +
      "Furniture: 'cabinet', 'table', 'shelf', 'bed', 'chair', 'sofa'/'armchair', 'desk', 'nightstand', 'dresser', 'wardrobe', 'fridge', 'stove', 'toilet', 'bathtub'. Construction/semantic helpers: 'glazing', 'arcade'. " +
      "Props: kind='prop' with either a `prop` preset or a custom `parts` list. " +
      "\n\nConventions that apply throughout: everything faces +Z. Furniture auto-sizes to real proportions when `size` is omitted, and is PARAMETRIC — each piece carries " +
      "Width/Height/Depth/Color attributes, and editing those in the Properties panel regenerates it in place. Storage pieces (cabinet/desk/nightstand/dresser/wardrobe/fridge/stove) " +
      "get real pull-out drawers and swing-out doors driven by a ProximityPrompt controller Script; chair/sofa/armchair get a sit-on Seat. " +
      "`csg:true` unions the static shell into one smooth solid (moving parts stay separate), and inside a prop any part marked `negate:true` is SUBTRACTED first — that's how you get " +
      "genuinely hollow mugs/bowls. CSG output is a final bake, no longer parametric. " +
      "With an active style pack (`rbx_style use <name>`), OMITTED visual fields are filled from the pack's palette/materials — explicit values always win, and construction dimensions are never taken from style geometry. Select `spec.buildingSheet` to fill only omitted high-confidence construction dimensions. " +
      "\n\nReturns the model name and part count. Verify with rbx_qa, then capture (rbx_frame + the official screen_capture). Per-kind options are documented on the fields below.",
    inputSchema: {
      spec: BUILD_SPEC,
      style: z.string().optional().describe("Pack name to fill defaults from for THIS build only ('active' = the session default). Explicit spec fields always win."),
    },
  },
  async (a) => {
    try {
      // a.spec is validated against BUILD_SPEC by the MCP SDK before we get here, so
      // kind is guaranteed present — no need for the old kindless-spec check.
      const style = await styleForBuild(a.style);
      const prepared = await prepareBuildSpec(a.spec as unknown as Record<string, unknown>, style, "rbx_build");
      const res = await bridge.sendCommand("build", prepared.spec, 60_000);
      return textResult({ ...res, styleFills: prepared.fills.length ? prepared.fills : undefined, buildingSheet: prepared.buildingSheet });
    } catch (e) {
      return errResult(e);
    }
  }
);

// --- Insert a marketplace/toolbox asset by id (no official insert_model needed) ---
server.registerTool(
  "rbx_insert",
  {
    title: "Insert asset by id",
    description:
      "Insert a Roblox marketplace/toolbox asset by numeric id via InsertService:LoadAsset, then anchor + (optionally) parent/position/rename it. " +
      "The asset must be FREE or owned by you. Use when a store/toolbox asset fits better than building it — the buildkit alternative to the official insert_model. " +
      "(generate_mesh and play-mode start/stop are privileged Roblox APIs a third-party plugin can't replicate — keep using the official MCP for those.)",
    inputSchema: {
      assetId: z.number().describe("Numeric asset/model id to load."),
      name: z.string().optional().describe("Rename the inserted top-level instance."),
      parent: z.string().optional().describe("Name of an existing workspace model to parent into (else workspace)."),
      position: z.array(z.number()).length(3).optional().describe("[x,y,z] to move the inserted model to."),
      anchored: z.boolean().optional().describe("Anchor all inserted parts. Default true."),
    },
  },
  async (a) => run("insert", a, 60_000)

);

// --- GUI: build a styled ScreenGui + render an edit-time preview --------------
server.registerTool(
  "rbx_gui",
  {
    title: "Build styled UI",
    description:
      "Build a styled ScreenGui from a component tree and screenshot it. The real ScreenGui goes into StarterGui (shows at gameplay); " +
      "an edit-time preview is rendered into CoreGui so you can SEE it while editing without entering play mode. " +
      "Re-running with the same name replaces both. Call rbx_gui_preview(name,'off') when done so the UI only shows during gameplay.\n" +
      "Components (node.type): panel, label, button, bar, list, grid, icon, input, divider, spacer. " +
      "Styling (corner/stroke/gradient/padding/font/color) is applied automatically from the theme — override any prop per node. " +
      `Theme presets: ${THEME_NAMES.join(", ")} (or pass a partial token object).`,
    inputSchema: {
      name: z.string().describe("ScreenGui name (unique; same name replaces the previous build)."),
      theme: z
        .union([z.enum(THEME_NAMES as [string, ...string[]]), GUI_THEME_SCHEMA])
        .optional()
        .describe("Preset name or a partial {palette,font,shape,effects} token object. Default 'noir'."),
      enabled: z.boolean().optional().describe("StarterGui ScreenGui.Enabled (shown at runtime). Default true."),
      root: guiNode.describe("Root component node (usually a 'panel'). Children nest via node.children."),
    },
  },
  async (a) => {
    try {
      const spec = normalizeGuiSpec(a as any);
      const res = await bridge.sendCommand("build_gui", spec, 60_000);
      const b64 = await shot(res?.viewport);
      return imageResult(
        b64,
        `built GUI "${res?.name}" theme=${spec.themeName} enabled=${res?.enabled} (real in StarterGui, edit-preview in CoreGui). ` +
          `rbx_gui_preview(name,'off') to hide for gameplay-only.`
      );
    } catch (e) {
      return errResult(e);
    }
  }
);

// --- GUI: toggle/clear the CoreGui edit preview ------------------------------
server.registerTool(
  "rbx_gui_preview",
  {
    title: "Toggle UI edit preview",
    description:
      "Show ('on') or clear ('off') the CoreGui edit-time preview of a previously built ScreenGui. " +
      "'off' leaves the real ScreenGui in StarterGui untouched, so the UI only appears during gameplay. " +
      "'on' re-renders the preview from the StarterGui copy and returns a fresh screenshot.",
    inputSchema: {
      name: z.string().describe("ScreenGui name used in rbx_gui."),
      mode: z.enum(["on", "off"]).describe("'on' show edit preview (+screenshot), 'off' clear it."),
    },
  },
  async (a) => {
    try {
      const res = await bridge.sendCommand("gui_preview", { name: a.name, mode: a.mode });
      if (a.mode === "on") {
        const b64 = await shot(res?.viewport);
        return imageResult(b64, `preview ON for "${a.name}"`);
      }
      return textResult({ name: a.name, preview: "off", cleared: res?.cleared ?? 0 });
    } catch (e) {
      return errResult(e);
    }
  }
);

// --- lighting toggle for clear captures --------------------------------------
server.registerTool(
  "rbx_set_lighting",
  {
    title: "Set lighting",
    description: "Toggle scene lighting: 'day' for bright neutral capture, 'noir' to restore a dark moody look.",
    inputSchema: { mode: z.enum(["day", "noir"]) },
  },
  async (a) => run("set_lighting", { mode: a.mode })

);

// --- frame: compute camera coords WITHOUT moving the camera ------------------
server.registerTool(
  "rbx_frame",
  {
    title: "Frame coords (PRIMARY capture path)",
    description:
      "THE primary capture path. Compute camera_position + look_at_position framing a target's bbox, WITHOUT moving the camera, then feed them to the " +
      "official mcp__Roblox_Studio__screen_capture — a clean chrome-free shot that works even when Studio is BACKGROUNDED or MINIMIZED. " +
      "Use a named `view`, OR `azimuth`/`elevation` (degrees) for any angle — loop azimuths for a turntable, calling screen_capture each. " +
      "Prefer this for a plain screenshot; reach for rbx_capture/rbx_orbit only for what they add (guaranteed cleanup, batched angles).",
    inputSchema: {
      target: z.string().optional().describe("Instance name to frame (recursive). Omit = whole workspace."),
      view: z.enum(VIEWS).optional().describe("Named camera angle. Default 'iso'. (Ignored if azimuth/elevation given.)"),
      azimuth: z.number().optional().describe("Arbitrary angle: degrees around the target (0=front/+Z, 90=right/+X). Use for turntables."),
      elevation: z.number().optional().describe("Arbitrary angle: degrees above the horizon. Default 20 (with azimuth)."),
      zoom: z.number().optional().describe("Fit multiplier; >1 zooms out. Default 1.1."),
    },
  },
  async (a) => {
    try {
      const useDir = a.azimuth !== undefined || a.elevation !== undefined;
      const r = useDir
        ? await bridge.sendCommand("frame_dir_coords", { target: a.target, azimuth: a.azimuth ?? 0, elevation: a.elevation ?? 20, zoom: a.zoom ?? 1.1 })
        : await bridge.sendCommand("frame_coords", { target: a.target, view: a.view ?? "iso", zoom: a.zoom ?? 1.1 });
      return textResult({
        ...r,
        hint: "pass camera_position + look_at_position to mcp__Roblox_Studio__screen_capture (works even if Studio is backgrounded)",
      });
    } catch (e) {
      return errResult(e);
    }
  }
);

// --- edit: transform/recolor/delete/clone an existing target -----------------
server.registerTool(
  "rbx_edit",
  {
    title: "Edit existing instance",
    description:
      "Modify an existing target in place (build -> see -> fix without raw Luau). Each edit is one undo step (rbx_undo / Ctrl+Z). " +
      "ops: move (delta or to), rotate (degrees about bbox center), scale (model: number factor; part: number or [x,y,z]), " +
      "recolor (color), material (name), anchor (anchored bool, default true — fixes qa unanchored), rename (name), delete, clone (offset + optional name). " +
      "Transforms apply to a Model as a whole; recolor/material apply to every BasePart under the target.",
    inputSchema: {
      target: z.string().describe("Instance name to edit (searched recursively)."),
      op: z.enum(["move", "rotate", "scale", "recolor", "material", "anchor", "rename", "delete", "clone"]),
      delta: z.array(z.number()).length(3).optional().describe("move: [dx,dy,dz] world translation."),
      to: z.array(z.number()).length(3).optional().describe("move: absolute [x,y,z] target for the bbox center."),
      degrees: z.array(z.number()).length(3).optional().describe("rotate: [x,y,z] degrees about bbox center."),
      scale: z.union([z.number(), z.array(z.number()).length(3)]).optional().describe("scale: factor (model) or factor/[x,y,z] (part)."),
      color: rgb255.optional().describe("recolor: [r,g,b] 0-255."),
      material: z.string().optional().describe("material: Roblox Material enum name."),
      name: z.string().optional().describe("rename: new name; clone: name for the copy."),
      offset: z.array(z.number()).length(3).optional().describe("clone: [dx,dy,dz] world offset for the copy."),
      anchored: z.boolean().optional().describe("anchor: true to anchor every part (default), false to unanchor. Fixes rbx_qa unanchored warnings."),
    },
  },
  async (a) => run("edit", a, 60_000)

);

// --- qa: geometric lint ------------------------------------------------------
server.registerTool(
  "rbx_qa",
  {
    title: "QA lint a build",
    description:
      "Geometric lint you can't eyeball: unanchored parts, duplicate-placed parts (same pos+size), deep interpenetrations, " +
      "Z-FIGHTS (coplanar/overlapping surfaces fighting over depth → the flicker), UNJOINED ASSEMBLY PIECES (a drawer front split from its tray, " +
      "a handle off its panel → 'X splits into N groups'), and part-budget warnings, plus the overall bounding box. " +
      "Pair with rbx_orbit / rbx_floor_plan (or rbx_frame + screen_capture) for the visual side of QA. " +
      "fix=true auto-nudges each z-fighting part 0.06 off the shared plane (one undo step) — re-run to confirm. " +
      "fit=true adds the CROSS-ASSEMBLY fit check (see the field). It's opt-in and rotation-approximate, so VERIFY each hit against a capture.",
    inputSchema: {
      target: z.string().describe("Instance name to lint (searched recursively)."),
      fix: z.boolean().optional().describe("Auto-resolve z-fights by nudging coplanar parts 0.06 apart (one undo step)."),
      fit: z.boolean().optional().describe("Also report cross-assembly fit-gaps: different sub-models whose faces nearly meet but don't touch (a piece that should sit snug but leaves a slot). Opt-in; verify vs a capture."),
      planDigest: z.string().min(1).optional().describe("Optional V2 plan digest; with stageId emits typed QA/fit evidence."),
      stageId: z.string().min(1).optional().describe("Optional V2 stage identity for typed evidence."),
      evidenceTarget: z.string().min(1).optional().describe("Stable target id for typed evidence (defaults to target)."),
    },
  },
  async (a) => {
    try {
      const result = resultRecord(await bridge.sendCommand("qa", { target: a.target, fix: a.fix ?? false, fit: a.fit ?? false }, 60_000));
      const identity = evidenceIdentity(a);
      if (identity) {
        const totals = result.totals ?? {};
        const complete = result.completeness ?? result.coverage?.complete ?? false;
        const qaPassed = result.clean === true && complete === true && result.verificationBlocked !== true;
        const evidence = [makeEvidence(identity, "qa", qaPassed, {
          clean: result.clean === true, completeness: complete, totals, warnings: result.warnings ?? [],
        })];
        if (a.fit) {
          const fitTotal = Number(totals.fitGaps ?? result.fitGaps?.length ?? 0);
          evidence.push(makeEvidence(identity, "fit", fitTotal === 0, {
            fit: fitTotal === 0, fitGaps: fitTotal, completeness: result.coverage?.categories?.fitGaps?.complete ?? complete,
          }));
        }
        result.evidence = evidence;
      }
      return textResult(result);
    } catch (e) {
      return errResult(e);
    }
  }

);

// --- undo/redo Studio waypoints ----------------------------------------------
server.registerTool(
  "rbx_undo",
  {
    title: "Undo / redo",
    description: "Undo (or redo) the last BuildKit mutation(s). Each rbx_build / rbx_edit / rbx_gui is one recorded waypoint.",
    inputSchema: {
      steps: z.number().optional().describe("How many waypoints to undo/redo. Default 1."),
      redo: z.boolean().optional().describe("Redo instead of undo. Default false."),
    },
  },
  async (a) => run("undo", { steps: a.steps ?? 1, redo: a.redo ?? false })

);

// --- batch: many build/edit ops as one undo step + one round trip -----------
// Batch op args are passthrough (each op is {action, args}) — validate build ops against
// the SAME spec schema rbx_build uses, so a malformed op (bad size, unknown kind) is
// rejected here with an actionable message + op index instead of reaching the plugin and
// throwing a cryptic error (or worse, silently building wrong geometry through the
// plugin's clamped-size fallback). Exported for the test suite.
export function validateBatchOps(
  ops: { action: "build" | "edit"; args: Record<string, unknown> }[],
  style?: { name: string; profile: Profile } | null,
  buildingSheet?: string,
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
      // Style fill happens HERE (not in the handler) so a batch gets the same
      // defaults as a single build — otherwise batch output drifts from rbx_build.
      const raw = spec.data as unknown as Record<string, unknown>;
      const seeded = buildingSheet && !selectedBuildingSheet(raw) ? { ...raw, buildingSheet } : raw;
      const { spec: filled } = buildSpecWithStyle(seeded, style ?? null, `rbx_batch op ${i + 1} (build)`);
      return { action: "build" as const, args: filled };
    }
    return op;
  });
}

server.registerTool(
  "rbx_batch",
  {
    title: "Batch build/edit (one undo)",
    description:
      "Run several build/edit ops in ONE call = one undo step + one round trip (place N props, multi-edit a model). " +
      "ops: [{action:'build'|'edit', args:{...}}] where for a build op args is the spec FIELDS DIRECTLY (e.g. {kind:'slab',center:[x,y,z],size:[w,h,d]}) — NOT wrapped in {spec:...} like rbx_build; for an edit op args is exactly what rbx_edit takes. " +
      "Atomic: if any op errors the whole batch reverts. Returns each op's result in order.",
    inputSchema: {
      ops: z
        .array(
          z.object({
            action: z.enum(["build", "edit"]),
            args: z.object({}).passthrough().describe("build: the spec fields directly (kind, center, size, ...) — NOT {spec:...}. edit: the rbx_edit args (target, op, ...)."),
          })
        )
        .describe("Ordered ops, run in one ChangeHistory recording."),
      style: z.string().optional().describe("Pack name to fill omitted build fields from ('active' = the session default). Explicit fields always win."),
      buildingSheet: z.string().min(1).optional().describe("Default construction sheet for build ops that do not specify one."),
    },
  },
  async (a) => {
    try {
      const style = await styleForBuild(a.style);
      const validated = validateBatchOps(a.ops, style, a.buildingSheet);
      const prepared = [];
      const constructionSheets: string[] = [];
      for (let index = 0; index < validated.length; index++) {
        const op = validated[index];
        if (op.action !== "build") {
          prepared.push(op);
          continue;
        }
        const built = await prepareBuildSpec(op.args as Record<string, unknown>, style, `rbx_batch op ${index + 1} (build)`, a.buildingSheet);
        if (built.buildingSheet) constructionSheets.push(built.buildingSheet);
        prepared.push({ action: "build" as const, args: built.spec });
      }
      const result = await bridge.sendCommand("batch", { ops: prepared }, 120_000);
      return textResult({ ...result, buildingSheets: [...new Set(constructionSheets)] });
    } catch (e) {
      return errResult(e);
    }
  }
);

// --- describe: compact text scene readback (cheap "eyes") --------------------
server.registerTool(
  "rbx_describe",
  {
    title: "Describe (text scene readback)",
    description:
      "Compact JSON readback of a target: name/class/bbox per node, plus BasePart props (anchored/material/color) and children to `depth`. " +
      "VERIFY a build/edit in text without spending a screenshot — only capture when geometry is genuinely ambiguous.",
    inputSchema: {
      target: z.string().optional().describe("Instance name (recursive). Omit = whole workspace."),
      depth: z.number().int().min(0).max(4).optional().describe("Child recursion depth 0-4. Default 1."),
    },
  },
  async (a) => run("describe", { target: a.target, depth: a.depth ?? 1 })

);

// --- selection bridge: read what the user clicked / show what you mean -------
server.registerTool(
  "rbx_selection",
  {
    title: "Get/set Studio selection",
    description:
      "mode='get' returns the instances the user has selected in Studio (name/class/path/bbox) — operate on 'this'. " +
      "mode='set' selects <target> so the user SEES what you're referring to (the blue selection box).",
    inputSchema: {
      mode: z.enum(["get", "set"]).describe("'get' read selection, 'set' select target."),
      target: z.string().optional().describe("set: instance name to select (recursive)."),
    },
  },
  async (a) => run("selection", { mode: a.mode, target: a.target })

);

// --- measure: distance/delta between two points ------------------------------
server.registerTool(
  "rbx_measure",
  {
    title: "Measure distance",
    description:
      "Distance + axis delta between two points. Each of a,b is an instance NAME (uses its bbox center) or explicit [x,y,z]. " +
      "Kills coordinate guessing when aligning or spacing objects.",
    inputSchema: {
      a: z.union([z.string(), z.array(z.number()).length(3)]).describe("Instance name or [x,y,z]."),
      b: z.union([z.string(), z.array(z.number()).length(3)]).describe("Instance name or [x,y,z]."),
    },
  },
  async (a) => run("measure", { a: a.a, b: a.b })

);

// --- find: query the scene instead of guessing exact names -------------------
server.registerTool(
  "rbx_find",
  {
    title: "Find instances",
    description:
      "Query the scene for instances instead of needing the exact name. Filter by any combination of: name substring (or exact:true), className (matched with :IsA — 'BasePart'/'Model'/'Script'/…), CollectionService tag, attribute (key + optional value), and proximity (near a [x,y,z] point OR another instance, within radius). Returns up to `limit` {path,class,pos,size}. This is the cheap-perception way to LOCATE things before edit/inspect/describe — the internal findInst is name-only + first-match; this is the real search. Prefer it over blind execute_luau scans.",
    inputSchema: {
      name: z.string().optional().describe("Name substring (case-insensitive), or exact match with exact:true."),
      exact: z.boolean().optional(),
      class: z.string().optional().describe("ClassName matched with :IsA (e.g. 'BasePart','Model','ProximityPrompt')."),
      tag: z.string().optional().describe("CollectionService tag."),
      attr: z
        .object({ key: z.string(), value: z.union([z.string(), z.number(), z.boolean()]).optional() })
        .optional()
        .describe("Attribute filter: key present, or key==value."),
      near: z
        .object({
          point: z.array(z.number()).length(3).optional(),
          target: z.string().optional(),
          radius: z.number().optional(),
        })
        .optional()
        .describe("Proximity: within radius of a [x,y,z] point or another instance's bbox center."),
      root: z.string().optional().describe("Limit search under this instance (default whole workspace)."),
      limit: cap(500).optional().describe("Max results (default 50, cap 500)."),
    },
  },
  async (a) => run("find", a, 15_000)

);

// --- cast: raycast / volume overlap query ------------------------------------
server.registerTool(
  "rbx_cast",
  {
    title: "Raycast / volume query",
    description:
      "Spatial perception without writing Luau. mode='ray' casts origin→dir (optional length) and returns the first hit {part,position,normal,distance,material} — use for line-of-sight, ground height, wall/window checks (exactly the kind of query gameplay code does by hand). mode='box'/'sphere' returns every part overlapping a region (center+size, or center+radius) — use for placement clearance, containment ('is this spot free'), 'what's here'. `ignore` = instance names to exclude from the query (e.g. the character or the thing you're placing). Returns instance paths.",
    inputSchema: {
      mode: z.enum(["ray", "box", "sphere"]),
      origin: z.array(z.number()).length(3).optional().describe("ray: start point."),
      dir: z.array(z.number()).length(3).optional().describe("ray: direction (scaled by `length` if given, else used as-is)."),
      length: z.number().optional().describe("ray: distance along dir.Unit."),
      center: z.array(z.number()).length(3).optional().describe("box/sphere: center."),
      size: z.array(z.number()).length(3).optional().describe("box: full size."),
      radius: z.number().optional().describe("sphere: radius."),
      ignore: z.array(z.string()).optional().describe("Instance names to exclude from the cast/overlap."),
      limit: cap(500).optional().describe("box/sphere: max parts (default 50, cap 500)."),
      planDigest: z.string().min(1).optional().describe("Optional V2 plan digest; with stageId emits typed visibility/clearance evidence."),
      stageId: z.string().min(1).optional().describe("Optional V2 stage identity for typed evidence."),
      evidenceTarget: z.string().min(1).optional().describe("Stable target id for typed evidence (defaults to cast mode)."),
    },
  },
  async (a) => {
    try {
      const result = resultRecord(await bridge.sendCommand("cast", a, 15_000));
      if (a.planDigest || a.stageId) {
        const identity = evidenceIdentity({ ...a, target: a.evidenceTarget ?? `cast:${a.mode}` });
        if (a.mode === "ray") {
          const hit = result.hit === true;
          result.evidence = [makeEvidence(identity!, "visibility", hit, {
            visible: hit, raycastHit: hit, part: result.part ?? null, raycastDistance: result.distance ?? null,
          })];
        } else {
          const count = Number(result.count ?? result.parts?.length ?? 0);
          result.evidence = [makeEvidence(identity!, "clearance", count === 0, {
            clear: count === 0, intersects: count > 0, intersections: count, parts: result.parts ?? [],
          })];
        }
      }
      return textResult(result);
    } catch (e) {
      return errResult(e);
    }
  }

);

// --- script: READ Luau source (the read side sync never had) -----------------
server.registerTool(
  "rbx_script",
  {
    title: "Read script source",
    description:
      "READ game code — sync only WRITES it, this reads it back so the agent can understand existing logic without round-tripping through disk or execute_luau. mode='read' returns a Script/LocalScript/ModuleScript's Source (pass from/to to page; sources >1500 lines require a range). mode='list' lists every script under `target` (default whole game) with path+class+line count. mode='find' greps all scripts under `target` for a literal `query` string, returning {path,line,text}. Pair with rbx_sync to then write changes back.",
    inputSchema: {
      mode: z.enum(["read", "list", "find"]),
      target: z.string().optional().describe("read: the script; list/find: root to search under (default whole game)."),
      query: z.string().optional().describe("find: literal substring to search for."),
      from: z.number().optional().describe("read: first line (1-based)."),
      to: z.number().optional().describe("read: last line."),
      limit: cap(500).optional().describe("find: max matches (default 100, cap 500)."),
    },
  },
  async (a) => run("script", a, 15_000)

);

// --- prop: get/set/list ANY property (rbx_attr is Attributes only) ------------
server.registerTool(
  "rbx_prop",
  {
    title: "Get/set instance property",
    description:
      "Read or write ANY property on an instance — not just Attributes (that's rbx_attr). mode='get' returns one property {value,type}; mode='set' writes it (one undo step); mode='list' dumps a set of common part properties (or your own `names` list). Values: [x,y,z] becomes a Vector3, or a Color3 if the property name contains 'color'; Enum properties (Material, etc.) take a plain string like 'SmoothPlastic'; scalars/bools pass through. Removes a whole class of execute_luau for tweaking Transparency/Anchored/Material/CanCollide/custom props.",
    inputSchema: {
      mode: z.enum(["get", "set", "list"]),
      target: z.string().describe("Instance name (searched recursively)."),
      name: z.string().optional().describe("get/set: property name (e.g. 'Transparency','Material','Anchored')."),
      value: z.any().optional().describe("set: the value ([x,y,z] → Vector3/Color3; 'SmoothPlastic' → Enum; scalar/bool as-is)."),
      names: z.array(z.string()).optional().describe("list: which properties to read (default: common BasePart props)."),
    },
  },
  async (a) => run("prop", a, 15_000)

);

// --- group: wrap parts into a Model / ungroup / weld -------------------------
server.registerTool(
  "rbx_group",
  {
    title: "Group / ungroup / weld parts",
    description:
      "mode='group' wraps parts into a single Model with a PrimaryPart, so a logical unit (e.g. the upper-right drawer) becomes ONE grouped object with all its parts underneath it — pass `parts` (instance names) or use the current Studio selection; `name` names the model, `primary` picks the PrimaryPart, `kind` tags it (e.g. 'drawer'/'door', which the qa fit check reads). mode='ungroup' dissolves a Model back to its parent. mode='weld' WeldConstraints every BasePart under a target to a single anchored root so the assembly moves as one rigid body. Note: the parametric builders (rbx_build cabinet/desk/etc.) ALREADY group each sub-unit into its own Kind-tagged Model — use this for hand-built or ungrouped geometry, or to regroup after edits. One undo step each.",
    inputSchema: {
      mode: z.enum(["group", "ungroup", "weld"]),
      target: z.string().optional().describe("ungroup/weld: the Model (or root) to act on."),
      parts: z.array(z.string()).optional().describe("group: instance names to pull under the new Model (default = current Studio selection)."),
      name: z.string().optional().describe("group: name for the new Model (default 'Group')."),
      primary: z.string().optional().describe("group: name of the part to set as PrimaryPart (default: first BasePart)."),
      kind: z.string().optional().describe("group: tag the Model's Kind attribute (e.g. 'drawer')."),
      anchored: z.boolean().optional().describe("weld: anchor the root part (default true)."),
    },
  },
  async (a) => run("group", a, 30_000)

);

// --- console: read Studio LogService output ----------------------------------
server.registerTool(
  "rbx_console",
  {
    title: "Read Studio console",
    description:
      "Read the Studio output log (LogService) in-channel — prints, warnings, errors — without leaving BuildKit. `errorsOnly` keeps just warnings+errors; `filter` keeps lines containing a substring; `limit` caps the tail (default 50). For PLAY-mode logs the official get_console_output is better; this is the edit-time channel (e.g. see a build script's warnings right after rbx_run/execute_luau).",
    inputSchema: {
      limit: cap(300).optional().describe("Max lines from the tail (default 50, cap 300)."),
      errorsOnly: z.boolean().optional().describe("Only warnings + errors."),
      filter: z.string().optional().describe("Only lines containing this substring."),
    },
  },
  async (a) => run("console", a, 15_000)

);

// --- checkpoint: hard savepoint clone in ServerStorage -----------------------
server.registerTool(
  "rbx_checkpoint",
  {
    title: "Checkpoint / restore",
    description:
      "Hard savepoint: mode='save' clones <target> into ServerStorage under <name>; mode='restore' swaps the live target back to that clone (one undo step). " +
      "Safer than the undo stack for risky multi-step generation — save before, restore if it goes wrong. (Cleared on Studio restart.)",
    inputSchema: {
      mode: z.enum(["save", "restore"]),
      name: z.string().optional().describe("Checkpoint name. Default 'checkpoint'."),
      target: z.string().optional().describe("save: instance name to snapshot."),
    },
  },
  async (a) => run("checkpoint", { mode: a.mode, name: a.name, target: a.target }, 60_000)

);

// --- isolate: hide everything except the target (bracket a clean capture) ----
server.registerTool(
  "rbx_isolate",
  {
    title: "Isolate target (hide the rest)",
    description:
      "mode='on' hides every part NOT under <target> so a capture shows only the object being built; mode='off' restores everything. " +
      "Bracket the official screen_capture between on/off, or just pass isolate=true to rbx_capture for a one-call shot.",
    inputSchema: {
      mode: z.enum(["on", "off"]),
      target: z.string().optional().describe("on: instance to keep visible (recursive)."),
    },
  },
  async (a) => run("isolate", { mode: a.mode, target: a.target }, 60_000)

);

// --- restore: sweep-undo every outstanding hide/recolor ----------------------
server.registerTool(
  "rbx_restore",
  {
    title: "Restore all hidden / recolored parts",
    description:
      "Escape hatch: un-hide and un-recolor EVERY part still affected by a cutaway, isolate, or contrast — no token needed. " +
      "Use when parts have gone invisible or oddly colored and you don't know which call left them that way (a capture that errored " +
      "partway, or a previous Studio session). The plugin also runs this automatically on load, so a restart clears any stragglers.",
    inputSchema: {},
  },
  async () => {
    try {
      return textResult(await bridge.sendCommand("restore_all", {}, 60_000));
    } catch (e) {
      return errResult(e);
    }
  }
);

// --- annotate: overlay bbox outline + dimension label ------------------------
server.registerTool(
  "rbx_annotate",
  {
    title: "Annotate target (bbox + dimensions)",
    description:
      "mode='on' overlays a bounding-box outline + a 'W×H×D studs' label on <target> so you can read scale/extent off the screenshot; mode='off' clears it. " +
      "Bracket the official screen_capture between on/off, or pass annotate=true to rbx_capture.",
    inputSchema: {
      mode: z.enum(["on", "off"]),
      target: z.string().optional().describe("on: instance to annotate (recursive)."),
    },
  },
  async (a) => run("annotate", { mode: a.mode, target: a.target })

);

// --- place routing: pin commands to one Studio when several are open ---------
server.registerTool(
  "rbx_use_place",
  {
    title: "Target a Studio place",
    description:
      "When more than one Studio runs BuildKit, route all subsequent commands only to the Studio whose place name contains <name> " +
      "(case-insensitive). Call with no name to clear the filter (route to any). Server-side; takes effect immediately.",
    inputSchema: { name: z.string().optional().describe("Substring of the target place's game.Name. Omit to clear.") },
  },
  async (a) => {
    bridge.setActivePlace(a.name ?? null);
    return textResult({ activePlace: bridge.getActivePlace(), connectedPlaces: bridge.listPlaces() });
  }
);

// --- runtime harness (LAST RESORT) -------------------------------------------
// PREFER the official mcp__Roblox_Studio__execute_luau(datamodel_type:"Server"|"Client")
// for play-mode testing — zero setup, both contexts. These exist only for a
// PERSISTENT/parallel in-game channel, and require LoadStringEnabled ticked.
server.registerTool(
  "rbx_runtime",
  {
    title: "Install/remove play-mode harness (last resort)",
    description:
      "LAST RESORT — prefer the official mcp__Roblox_Studio__execute_luau(datamodel_type:'Server'|'Client'), which runs Luau in the live game with no setup. " +
      "These tools only earn their keep for a PERSISTENT/parallel in-game channel (a resident coroutine holding state across many rbx_run calls). " +
      "install injects the BuildKitRuntime Script into ServerScriptService. PREREQUISITE the plugin CAN'T do: tick ServerScriptService.LoadStringEnabled in Properties (and ensure HttpService.HttpEnabled). " +
      "Workflow: rbx_runtime install -> (tick LoadStringEnabled) -> start_stop_play(true) -> rbx_run(code) -> start_stop_play(false) -> rbx_runtime remove.",
    inputSchema: { mode: z.enum(["install", "remove"]) },
  },
  async (a) => {
    try {
      const action = a.mode === "install" ? "runtime_install" : "runtime_remove";
      return textResult(await bridge.sendCommand(action, {}, 30_000));
    } catch (e) {
      return errResult(e);
    }
  }
);

server.registerTool(
  "rbx_run",
  {
    title: "Run Luau in the live game (last resort)",
    description:
      "LAST RESORT play-mode eval via the BuildKitRuntime harness — prefer the official execute_luau(datamodel_type:'Server'|'Client'). " +
      "Runs Luau in the RUNNING server datamodel and returns its JSON-safe result (Instances/Vectors come back as strings; large tables truncate at 500 nodes). " +
      "Requires: rbx_runtime install + ServerScriptService.LoadStringEnabled ticked + the game in Play. `return <value>` to get data back.",
    inputSchema: {
      code: z.string().describe("Luau source; `return <value>` to send data back. Runs in the live server datamodel."),
      timeout: z.number().optional().describe("Max wait in seconds. Default 30."),
    },
  },
  async (a) => {
    try {
      const ms = Math.max(1, Math.floor((a.timeout ?? 30) * 1000));
      return textResult(await bridge.sendCommand("eval", { code: a.code }, ms, "runtime"));
    } catch (e) {
      return errResult(e);
    }
  }
);

// --- style packs: extract / persist / apply / check -------------------------
// A style pack = profile.json (numbers) + shots/*.png (vibe) + brief.md (judgment).
// All three layers matter; ship all three or the feature doesn't work (§plan 0).
const KIND_RANK: Record<string, number> = { exterior: 0, interior: 1 };
const STYLE_LEASE_TTL_MS = 300_000;

async function releaseStyleLease(key: string): Promise<void> {
  try {
    await bridge.releaseLease(key);
  } catch (error) {
    console.error(`BuildKit: failed to release style-pack lease ${key}:`, error);
  }
}

async function withStylePackLease<T>(name: string, action: () => Promise<T>): Promise<T> {
  const slug = slugify(name);
  const key = `style:${slug}`;
  if (!(await bridge.acquireLease(key, STYLE_LEASE_TTL_MS))) {
    throw new Error(`style pack "${slug}" is busy; another style operation holds its lease`);
  }
  try {
    return await action();
  } finally {
    await releaseStyleLease(key);
  }
}
server.registerTool(
  "rbx_style",
  {
    title: "Style packs (extract / use / check)",
    description:
      "Distill an existing map into a reusable STYLE PACK, then build new maps that look like it. A pack has three layers — profile.json (palette/materials/proportions/density/environment), shots/*.png (what it looks like), brief.md (prose judgment) — and all three matter.\n" +
      "modes:\n" +
      "  extract: scan `target` (omit = whole workspace), or blend `sources:[{target,label,weight}]`; each source is normalized before weighting. Build a profile, save it as pack `name`, and shoot every source. REQUIRES STUDIO FOREGROUNDED for the sweep (OS window grab); pass shots:false for a headless scan. Then WRITE THE BRIEF via save_brief — a pack with an empty brief drifts.\n" +
      "  shots: import your own PNG/JPG screenshots into a pack (mode:'shots-only') — for reference maps you can't open in Studio. Valid and useful with no profile.\n" +
      "  list: one line per pack. load: profile + brief + up to 8 shots in one response — the payload that survives a session boundary.\n" +
      "  use: make the pack the server-side visual defaults for rbx_build/rbx_batch (fills only OMITTED color/material; construction dimensions come from explicit values or a selected building sheet).\n" +
      "  save_brief: write brief.md (silhouette, surface story, repetition, density gradient, light, and the three things that would instantly read as wrong).\n" +
      "  apply: push profile.environment onto the current place VERBATIM (what:['env']), and/or activate build defaults (what:['defaults']). One undo step.\n" +
      "  check: scan `target` and diff against the pack — drift report with actionable instance paths (off-palette offenders, density drift, foreign/missing materials, wall thickness, env drift).\n" +
      "LIMITS: the profile governs palette/material/proportion/density/atmosphere — composition comes from shots + brief. Door/window openings are read from NAMED instances only in v1. Heuristics assume rectilinear architecture; on organic maps they report confidence 'none' and check skips them. Requires a reference you can open in Studio (else use mode:'shots').",
    inputSchema: {
      mode: z.enum(["extract", "shots", "list", "load", "use", "save_brief", "apply", "check"]),
      name: z.string().optional().describe("Pack slug. extract/use/save_brief/apply/check/load: the pack; list: unused; shots: pack to import into (created if absent)."),
      target: z.string().optional().describe("Instance name to scan (recursive). Omit = whole workspace."),
      sources: z
        .array(
          z.object({
            target: z.string().optional().describe("Reference instance; omit for the whole workspace."),
            label: z.string().optional().describe("Human-readable provenance label."),
            weight: z.number().positive().optional().describe("Influence in the blended sheet; defaults to 1."),
            interiorAt: z.array(z.number()).length(3).optional().describe("Optional eye-level shot origin for this reference."),
          })
        )
        .optional()
        .describe("extract: multiple reference inputs. Each source is normalized before weighting so large maps do not drown out small references."),
      save: z.boolean().optional().describe("extract: persist the pack to disk (default true). shots:false + save:false = pure read-only scan."),
      shots: z.boolean().optional().describe("extract: run the shot sweep (default true). Needs Studio foregrounded; false works headless."),
      interiorAt: z.array(z.number()).length(3).optional().describe("extract: also shoot one eye-level interior at this [x,y,z] (camera at y+5)."),
      sampleLimit: z.number().optional().describe("extract/check: max parts to scan (default 60000; beyond that every Nth is sampled and marked sampled:true)."),
      files: z
        .array(z.object({ path: z.string().describe("Absolute path to a PNG/JPG on disk."), label: z.string(), kind: z.string().optional() }))
        .optional()
        .describe("shots: images to import (validated by magic bytes, not extension)."),
      brief: z.string().optional().describe("save_brief: the prose brief — max a paragraph each on silhouette/massing, surface story, repetition & rhythm, density gradient, light & time, and three things that would instantly read as wrong."),
      what: z.array(z.enum(["env", "defaults"])).optional().describe("apply: 'env' = apply environment verbatim (default), 'defaults' = activate build defaults. Default ['env','defaults']."),
      environmentMode: z
        .enum(["replace", "merge"])
        .optional()
        .describe("apply: 'replace' (default) removes extra managed Lighting children so the profile is reproduced verbatim; 'merge' preserves extras."),
    },
  },
  async (a) => {
    try {
      // --- extract: scan -> profile -> save -> shot sweep -----------------
      if (a.mode === "extract") {
        const name = (a.name || "style").trim();
        const persist = a.save !== false;
        const leaseKey = `style:${slugify(name)}`;
        if (persist && !(await bridge.acquireLease(leaseKey, STYLE_LEASE_TTL_MS))) {
          return errResult(`style pack "${slugify(name)}" is busy; another style operation holds its lease`);
        }
        try {
        const sourceDefs = a.sources?.length
          ? a.sources
          : [{ target: a.target, label: undefined, weight: 1, interiorAt: a.interiorAt }];
        const weightedScans: { scan: ScanResult; label?: string; weight?: number }[] = [];
        for (const source of sourceDefs) {
          const sourceScan = (await bridge.sendCommand("style_scan", { target: source.target, sampleLimit: a.sampleLimit }, 60_000)) as ScanResult;
          weightedScans.push({ scan: sourceScan, label: source.label, weight: source.weight });
        }
        const scan = combineStyleScans(weightedScans);
        const profile = buildProfile(scan, { name });
        let dir = "";
        if (persist) dir = await savePack(name, { profile });
        const dominant = profile.palette[0];
        const summary =
          `${profile.source.partsScanned} parts across ${sourceDefs.length} input(s) (${scan.tuples.length} collapsed tuples), ` +
          `dominant ${dominant?.hex ?? "?"} @ ${dominant?.areaPct ?? 0}% area, density ${profile.geometry.density.partsPer100Studs3}/100studs3, ` +
          `${profile.materials.length} materials, wallThickness ${profile.geometry.wallThickness.confidence}, ` +
          `floorToFloor ${profile.geometry.floorToFloor.confidence}.` +
          (persist ? ` Pack saved to ${dir}.` : " Not saved (save:false).") +
          // Reads the scan couldn't complete. Loud, because a property missing from the
          // profile is indistinguishable from one that was never set — and apply will
          // silently leave it alone either way.
          (profile.source.warnings?.length ? `\nINCOMPLETE: ${profile.source.warnings.join(" | ")}` : "") +
          " Next: write brief.md via rbx_style(save_brief) — the brief is what stops drift; a pack with an empty brief will drift.";
        const content: any[] = [
          { type: "text" as const, text: summary },
          { type: "text" as const, text: `PROFILE ${name}:\n` + JSON.stringify(profile, null, 2) },
        ];
        if (a.shots !== false) {
          // B.3 shot sweep — same save/restore-camera discipline as rbx_capture,
          // teardown in finally. Shots go through OUR capture (decision 0.5): the
          // official screen_capture returns bytes to the agent, never to the server.
          let savedCam: any = null;
          try {
            savedCam = await bridge.sendCommand("save_camera");
            const plan: { action: string; args: any; label: string; kind: string; desc: string }[] = [];
            for (let sourceIndex = 0; sourceIndex < sourceDefs.length; sourceIndex++) {
              const source = sourceDefs[sourceIndex];
              const prefix = slugify(source.label || `source-${sourceIndex + 1}`);
              const suffix = sourceDefs.length > 1 ? ` (${source.label || `source ${sourceIndex + 1}`})` : "";
              plan.push(
                { action: "frame", args: { target: source.target, view: "iso", zoom: 1.2 }, label: `${prefix}-iso-front`, kind: "exterior", desc: `exterior 3/4 from SE${suffix}` },
                { action: "frame_dir", args: { target: source.target, azimuth: 120, elevation: 20, zoom: 1.15 }, label: `${prefix}-az-120`, kind: "exterior", desc: `exterior azimuth 120${suffix}` },
                { action: "frame_dir", args: { target: source.target, azimuth: 240, elevation: 20, zoom: 1.15 }, label: `${prefix}-az-240`, kind: "exterior", desc: `exterior azimuth 240${suffix}` },
                { action: "frame", args: { target: source.target, view: "top", zoom: 1.05 }, label: `${prefix}-top-plan`, kind: "floorplan", desc: `top-down plan${suffix}` }
              );
              if (source.interiorAt) {
                const p = source.interiorAt;
                plan.push({
                  action: "set_camera",
                  args: { pos: [p[0], p[1] + 5, p[2]], look: [p[0], p[1] + 5, p[2] + 10] },
                  label: `${prefix}-interior-eye`,
                  kind: "interior",
                  desc: `eye-level interior${suffix}`,
                });
              }
            }
            for (const s of plan) {
              try {
                await bridge.sendCommand(s.action, s.args, FRAME_MS);
                // B.2: captureWindow writes the PNG straight into the pack via keepAt —
                // ONE persist path (no base64 round trip); recordShot only logs the
                // manifest entry. keepAt:undefined when save:false = ephemeral shots.
                const dest = persist
                  ? path.join(packDir(name), "shots", `${Date.now()}-${slugify(s.label)}-${randomUUID().slice(0, 12)}.png`)
                  : undefined;
                const base64 = await shot(savedCam?.viewport, dest);
                if (persist && dest) await recordShot(name, path.basename(dest), s.label, s.kind, "capture");
                content.push({ type: "text" as const, text: `--- ${s.desc} ---` });
                content.push({ type: "image" as const, data: base64, mimeType: "image/png" });
              } catch (e) {
                content.push({ type: "text" as const, text: `${s.desc}: ERROR ${e instanceof Error ? e.message : String(e)}` });
              }
            }
            content.push({
              type: "text" as const,
              text: "Look at the shots and write brief.md now (rbx_style mode:save_brief) — silhouette/massing, surface story, repetition & rhythm, density gradient, light & time, and the three things that would instantly read as wrong.",
            });
          } finally {
            await teardown([savedCam ? { action: "restore_camera", args: savedCam } : null]);
          }
        }
        return { content };
        } finally {
          if (persist) await releaseStyleLease(leaseKey);
        }
      }

      // --- shots: import user screenshots (shots-only packs are born here) ---
      if (a.mode === "shots") {
        if (!a.name || !a.files?.length) return errResult("shots mode needs a name and at least one file");
        return withStylePackLease(a.name, async () => {
          const manifest = await addShots(a.name!, a.files!);
          return textResult({ pack: a.name, dir: packDir(a.name!), manifest, note: "shots-only pack — profile is null by design; write the brief via save_brief" });
        });
      }

      // --- list -------------------------------------------------------------
      if (a.mode === "list") {
        const packs = await listPacks();
        if (packs.length === 0) return textResult("no style packs yet — rbx_style(extract) one from a map you can open in Studio");
        return textResult(
          packs
            .map((p) => `${p.hasProfile ? "[profile]" : "[shots-only]"} ${p.name} — ${p.created?.slice(0, 10) ?? "?"} — ${p.shotCount} shot(s)${p.hasBrief ? " — brief ✓" : " — NO brief ✗"}`)
            .join("\n")
        );
      }

      // --- load: profile + brief + shots in one payload ---------------------
      if (a.mode === "load") {
        if (!a.name) return errResult("load needs a name");
        const pack = await loadPack(a.name);
        const content: any[] = [];
        if (pack.profile) content.push({ type: "text" as const, text: `PROFILE ${pack.name}:\n` + JSON.stringify(pack.profile, null, 2) });
        if (pack.brief) content.push({ type: "text" as const, text: `BRIEF ${pack.name}:\n${pack.brief}` });
        const ranked = [...pack.manifest].sort((a2, b) => (KIND_RANK[a2.kind] ?? 2) - (KIND_RANK[b.kind] ?? 2));
        const shots = ranked.slice(0, 8);
        for (const s of shots) {
          try {
            const buf = await readFile(shotPath(pack.name, s.file));
            content.push({ type: "text" as const, text: `--- ${s.label} (${s.kind}, ${s.source}) ---` });
            const mimeType = imageMime(buf);
            if (!mimeType) throw new Error("unsupported image content");
            content.push({ type: "image" as const, data: buf.toString("base64"), mimeType });
          } catch (error) {
            content.push({ type: "text" as const, text: `shot ${s.file}: ${error instanceof Error ? error.message : String(error)}` });
          }
        }
        const omitted = ranked.length - shots.length;
        if (omitted > 0) content.push({ type: "text" as const, text: `(omitted ${omitted} more shots — load cap 8)` });
        if (content.length === 0) return textResult(`pack "${pack.name}" is empty (no profile/brief/shots)`);
        return { content };
      }

      // --- use: set the session build-defaults style without dumping payload --
      if (a.mode === "use") {
        if (!a.name) return errResult("use needs a name");
        const pack = await loadPack(a.name);
        if (!pack.profile) return errResult(`pack "${pack.name}" is shots-only — no numeric profile to drive build defaults (use it for reference, not defaults)`);
        activeStyle = { name: pack.name, profile: pack.profile };
        return textResult({ activeStyle: pack.name, note: "rbx_build/rbx_batch now fill ONLY omitted visual color/material from this pack; explicit values always win, and construction dimensions require explicit values or a selected building sheet" });
      }

      // --- save_brief: the authoring step that makes shots pay off -----------
      if (a.mode === "save_brief") {
        if (!a.name || a.brief === undefined) return errResult("save_brief needs a name and a brief string");
        return withStylePackLease(a.name, async () => {
          const p = await saveBrief(a.name!, a.brief!);
          return textResult({ pack: a.name, brief: p, chars: a.brief!.length, note: "mode:load returns this brief with the shots, so a later session gets the judgment back, not just pixels" });
        });
      }

      // --- apply: environment verbatim (C.1) + build defaults (C.2) ----------
      if (a.mode === "apply") {
        if (!a.name) return errResult("apply needs a name");
        const pack = await loadPack(a.name);
        if (!pack.profile) return errResult(`pack "${pack.name}" is shots-only — nothing to apply`);
        const what = a.what && a.what.length > 0 ? a.what : ["env", "defaults"];
        const report: Record<string, unknown> = { pack: pack.name };
        if (what.includes("env")) {
          report.env = await bridge.sendCommand("style_apply_env", { profile: pack.profile, mode: a.environmentMode ?? "replace" }, 60_000);
        }
        if (what.includes("defaults")) {
          activeStyle = { name: pack.name, profile: pack.profile };
          report.defaults = "active";
        }
        return textResult(report);
      }

      // --- check: lint a build against the pack (D) --------------------------
      if (a.mode === "check") {
        if (!a.name) return errResult("check needs a name (the reference pack) and optionally target");
        const pack = await loadPack(a.name);
        if (!pack.profile) return errResult(`pack "${pack.name}" is shots-only — no numeric profile to check against (the brief is the only reference)`);
        const scan = (await bridge.sendCommand("style_scan", { target: a.target, sampleLimit: a.sampleLimit, collectPaths: true }, 60_000)) as ScanResult;
        const candidate = buildProfile(scan, { name: `${pack.name}@${a.target ?? "workspace"}` });
        const { findings, skipped } = checkProfile(candidate, pack.profile, scan);
        const high = findings.filter((f) => f.severity === "high").length;
        const lines = [`${findings.length} findings, ${high} high — build vs "${pack.name}"`];
        for (const f of findings) {
          lines.push(`[${f.severity}] ${f.code}: ${f.message}`);
          for (const e of f.evidence ?? []) lines.push(`    - ${e}`);
        }
        if (findings.length === 0) lines.push("on-palette, on-material, on-density — no drift detected. Re-check after the next stage: drift compounds.");
        if (skipped.length > 0) lines.push(`skipped (confidence low/none): ${skipped.join("; ")}`);
        return textResult(lines.join("\n"));
      }
      return errResult(`unknown mode: ${String(a.mode)}`);
    } catch (e) {
      return errResult(e);
    }
  }
);

// --- building sheets: construction grammar from one or more real models -----
server.registerTool(
  "rbx_building_sheet",
  {
    title: "Building sheets (construction grammar)",
    description:
      "Extract HOW reference models are assembled, independent of visual style. A building sheet records hierarchy, normalized part recipes, joins, repeated modules, construction categories, and variation ranges. " +
      "Use multiple `sources` to form a broader grammar. Workflow: extract -> inspect/write brief -> author optional manifest/defaults with save_manifest -> combine with one or more style sheets in rbx_map -> check after each stage. Modes: extract/list/load/save_brief/save_manifest/check.",
    inputSchema: {
      mode: z.enum(["extract", "list", "load", "save_brief", "save_manifest", "check"]),
      name: z.string().optional().describe("Building-sheet name."),
      target: z.string().optional().describe("Single extract/check target. Omit for workspace."),
      sources: z.array(z.object({
        target: z.string().optional(),
        label: z.string().optional(),
        weight: z.number().positive().optional(),
      })).optional().describe("extract: multiple model references, normalized then weighted."),
      partLimit: z.number().int().positive().optional().describe("Maximum local part recipes per source; default 5000."),
      brief: z.string().optional().describe("Human/agent judgment: assembly order, structural logic, variation rules, and instant failure modes."),
      manifest: z.unknown().optional().describe("save_manifest: authored optional semantic manifest; omit to retain, null to clear."),
      constructionDefaults: z.object({
        wallThickness: z.number().positive().optional(), floorHeight: z.number().positive().optional(),
        roomSize: z.array(z.number()).length(3).optional(),
        confidence: z.object({ wallThickness: z.enum(["high", "low", "none"]), floorHeight: z.enum(["high", "low", "none"]), roomSize: z.enum(["high", "low", "none"]) }).optional(),
      }).optional().describe("save_manifest: authored high-confidence construction defaults; style profiles never populate these."),
      metrics: z.record(z.number()).optional().describe("save_manifest: authored reference performance metrics; advisory only."),
    },
  },
  async (a) => {
    try {
      if (a.mode === "extract") {
        const name = (a.name || "building-sheet").trim();
        const sourceDefs = a.sources?.length ? a.sources : [{ target: a.target, label: undefined, weight: 1 }];
        const scans: { scan: BuildingScanResult; label?: string; weight?: number }[] = [];
        for (const source of sourceDefs) {
          const scan = (await bridge.sendCommand("building_scan", { target: source.target, partLimit: a.partLimit }, 120_000)) as BuildingScanResult;
          scans.push({ scan, label: source.label, weight: source.weight });
        }
        const sheet = buildBuildingSheet(scans, name);
        const dir = await saveBuildingSheet(name, sheet);
        return textResult({
          sheet: sheet.name,
          dir,
          sources: sheet.sources,
          templates: sheet.templates.length,
          standards: sheet.standards,
          warnings: sheet.warnings,
          semantic: extractSemanticManifest(scans[0].scan, sheet.semanticManifest),
          constructionDefaults: sheet.constructionDefaults,
          metrics: sheet.metrics,
          next: "Inspect the templates and save a short brief naming construction order, invariant joins, allowed variation, and what would instantly read as structurally wrong.",
        });
      }
      if (a.mode === "list") {
        const sheets = await listBuildingSheets();
        return textResult(sheets.length ? sheets : "no building sheets yet");
      }
      if (a.mode === "load") {
        if (!a.name) return errResult("load needs a building sheet name");
        const stored = await loadBuildingSheet(a.name);
        return textResult({ sheet: stored.sheet, brief: stored.brief, dir: stored.dir });
      }
      if (a.mode === "save_brief") {
        if (!a.name || a.brief === undefined) return errResult("save_brief needs name and brief");
        await loadBuildingSheet(a.name);
        const file = await saveBuildingBrief(a.name, a.brief);
        return textResult({ sheet: slugify(a.name), brief: file, chars: a.brief.length });
      }
      if (a.mode === "save_manifest") {
        if (!a.name) return errResult("save_manifest needs a building sheet name");
        const stored = await loadBuildingSheet(a.name);
        let semanticManifest = stored.sheet.semanticManifest;
        if (a.manifest !== undefined) semanticManifest = a.manifest === null ? undefined : parseSemanticManifest(a.manifest);
        const updated: BuildingSheet = {
          ...stored.sheet,
          semanticManifest,
          constructionDefaults: { ...stored.sheet.constructionDefaults, ...(a.constructionDefaults as Partial<BuildingConstructionDefaults> | undefined) },
          metrics: { ...stored.sheet.metrics, ...(a.metrics ?? {}) },
        };
        const dir = await saveBuildingSheet(a.name, updated, stored.brief ?? undefined);
        let semantic;
        if (a.target) {
          const scan = await bridge.sendCommand("building_scan", { target: a.target, partLimit: a.partLimit }, 120_000) as BuildingScanResult;
          semantic = extractSemanticManifest(scan, semanticManifest);
        }
        return textResult({ sheet: slugify(a.name), dir, semanticManifest, constructionDefaults: updated.constructionDefaults, metrics: updated.metrics, semantic });
      }
      if (a.mode === "check") {
        if (!a.name) return errResult("check needs a building sheet name");
        const stored = await loadBuildingSheet(a.name);
        const scan = (await bridge.sendCommand("building_scan", { target: a.target, partLimit: a.partLimit }, 120_000)) as BuildingScanResult;
        const findings = checkBuildingSheet(scan, stored.sheet);
        const semantic = extractSemanticManifest(scan, stored.sheet.semanticManifest);
        const budget = checkBuildingSheetBudgets(scan, stored.sheet);
        return textResult({ sheet: stored.name, target: scan.target, findings, semantic, budget, advisoryBudget: budget, passed: !findings.some((finding) => finding.severity === "high") });
      }
      return errResult(`unknown building-sheet mode: ${String(a.mode)}`);
    } catch (e) {
      return errResult(e);
    }
  }
);

const SHEET_REF_SCHEMA = z.object({ name: z.string(), weight: z.number().positive().optional() });
const MAP_VEC3_SCHEMA = z.array(z.number()).length(3);
const MAP_EVIDENCE_REQUIREMENT_SCHEMA = z.union([
  z.string().min(1),
  z.object({
    kind: z.enum(["qa", "fit", "performance", "route", "clearance", "visibility", "legacy", "capture", "navigation"]),
    target: z.string().min(1).optional(),
    min: z.number().int().positive().optional(),
  }).strict(),
]);
const MAP_EVIDENCE_SCHEMA = z.object({
  id: z.string().min(1),
  planDigest: z.string().min(1),
  stageId: z.string().min(1),
  target: z.string().min(1),
  timestamp: z.string().min(1),
  passed: z.boolean(),
  kind: z.enum(["qa", "fit", "performance", "route", "clearance", "visibility", "legacy"]),
  metrics: z.record(z.unknown()),
}).strict();
const MAP_OPERATION_SCHEMA = z.object({
  id: z.string(),
  action: z.enum(["build", "edit", "template"]),
  args: z.object({}).passthrough(),
  structure: z.string().optional(),
  styleSheets: z.array(SHEET_REF_SCHEMA).optional(),
});
export const MAP_PLAN_INPUT = z.object({
  name: z.string(),
  intent: z.string(),
  site: z.object({ center: MAP_VEC3_SCHEMA, size: MAP_VEC3_SCHEMA }),
  styleSheets: z.array(SHEET_REF_SCHEMA),
  buildingSheets: z.array(SHEET_REF_SCHEMA),
  zones: z.array(z.object({ id: z.string(), purpose: z.string(), center: MAP_VEC3_SCHEMA, size: MAP_VEC3_SCHEMA, density: z.enum(["landmark", "dense", "medium", "open"]).optional(), entry: z.boolean().optional() })),
  connections: z.array(z.object({
    id: z.string(), from: z.string(), to: z.string(), kind: z.enum(["road", "path", "bridge", "transit"]),
    width: z.number().positive().optional(), bidirectional: z.boolean().optional(),
  })).optional(),
  structures: z.array(z.object({
    id: z.string(), role: z.string(), zone: z.string(), center: MAP_VEC3_SCHEMA, size: MAP_VEC3_SCHEMA,
    rotation: MAP_VEC3_SCHEMA.optional(), buildingSheet: z.string().optional(), template: z.string().optional(),
    landmark: z.boolean().optional(), allowOverlap: z.boolean().optional(), capacity: z.number().nonnegative().optional(), destination: z.boolean().optional(), notes: z.string().optional(),
  })),
  stages: z.array(z.object({
    id: z.string(), kind: z.enum(["site", "shell", "detail", "circulation", "interior", "dressing", "qa"]),
    description: z.string(), dependsOn: z.array(z.string()).optional(), operations: z.array(MAP_OPERATION_SCHEMA), requiredEvidence: z.array(MAP_EVIDENCE_REQUIREMENT_SCHEMA).optional(),
  })),
  manifest: z.unknown().optional(),
  semanticManifest: z.unknown().optional(),
  protectedCirculation: z.unknown().optional(),
  constraints: z.object({
    maxParts: z.number().int().positive().optional(),
    maxOperationsPerStage: z.number().int().positive().optional(),
    minBuildingSpacing: z.number().nonnegative().optional(),
    requireStageVerification: z.boolean().optional(),
    requireConnectedZones: z.boolean().optional(),
    requireZeroJump: z.boolean().optional(),
    maxRouteJumps: z.number().int().nonnegative().optional(),
    requiredCaptureRefs: z.array(z.string()).optional(),
  }).optional(),
}).passthrough();

async function styleFromRefs(refs: SheetReference[], label: string): Promise<{ name: string; profile: Profile }> {
  const inputs = [];
  for (const ref of refs) {
    const pack = await loadPack(ref.name);
    if (!pack.profile) throw new Error(`style sheet "${ref.name}" is shots-only and cannot drive ${label}`);
    inputs.push({ profile: pack.profile, weight: ref.weight, label: pack.name });
  }
  return { name: label, profile: blendProfiles(inputs, label) };
}

async function validatePersistedPlan(plan: MapPlan) {
  const availableStyles = new Set<string>();
  const unavailableStyles = new Map<string, string>();
  const profiles = new Map<string, Profile>();
  const allStyleRefs = [...plan.styleSheets, ...plan.stages.flatMap((stage) => stage.operations.flatMap((operation) => operation.styleSheets ?? []))];
  for (const ref of allStyleRefs) {
    const canonical = slugify(ref.name);
    if (profiles.has(canonical) || unavailableStyles.has(ref.name)) {
      if (profiles.has(canonical)) availableStyles.add(ref.name);
      continue;
    }
    try {
      const pack = await loadPack(ref.name);
      if (pack.profile) {
        profiles.set(canonical, pack.profile);
        availableStyles.add(ref.name);
      } else if (existsSync(pack.dir)) {
        unavailableStyles.set(ref.name, "is shots-only and cannot fill build defaults");
      }
    } catch (error) {
      unavailableStyles.set(ref.name, `could not be loaded: ${error instanceof Error ? error.message : String(error)}`);
    }
  }
  const availableBuildingSheets = new Map<string, Set<string>>();
  const buildingTemplateParts = new Map<string, Map<string, number>>();
  const buildingSheetData = new Map<string, BuildingSheet>();
  for (const ref of plan.buildingSheets) {
    try {
      const stored = await loadBuildingSheet(ref.name);
      availableBuildingSheets.set(ref.name, new Set(stored.sheet.templates.map((template) => template.id)));
      buildingTemplateParts.set(ref.name, new Map(stored.sheet.templates.map((template) => [template.id, template.recipe.length])));
      buildingSheetData.set(stored.name, stored.sheet);
    } catch {
      // The validator reports the missing reference.
    }
  }
  const blendCache = new Map<string, { name: string; profile: Profile }>();
  const styleForRefs = (refs: SheetReference[], label: string): { name: string; profile: Profile } | null => {
    // Reference order breaks equal-weight ties when selecting the environment,
    // so it is part of the cache identity just as it is at execution time.
    const key = refs.map((ref) => `${slugify(ref.name)}:${ref.weight ?? 1}`).join("|");
    const cached = blendCache.get(key);
    if (cached) return cached;
    const inputs = refs.map((ref) => {
      const profile = profiles.get(slugify(ref.name));
      return profile ? { profile, weight: ref.weight, label: ref.name } : null;
    });
    if (inputs.some((input) => input === null)) return null;
    const style = { name: label, profile: blendProfiles(inputs as { profile: Profile; weight?: number; label: string }[], label) };
    blendCache.set(key, style);
    return style;
  };
  return validateMapPlan(plan, {
    availableStyles,
    unavailableStyles,
    availableBuildingSheets,
    buildingTemplateParts,
    validateBuildSpec: (raw, operation) => {
      const parsed = BUILD_SPEC.safeParse(raw);
      if (!parsed.success) {
        const issue = parsed.error.issues[0];
        return `${issue.path.join(".") || "spec"}: ${issue.message}`;
      }
      try {
        const refs = operation.styleSheets?.length ? operation.styleSheets : plan.styleSheets;
        const style = styleForRefs(refs, `${plan.name}-${operation.id}-style`);
        if (!style) return `operation style references are missing or unusable: ${refs.map((ref) => ref.name).join(", ")}`;
        const rawSpec = parsed.data as unknown as Record<string, unknown>;
        const structure = operation.structure ? plan.structures.find((candidate) => candidate.id === operation.structure) : undefined;
        const sheetName = selectedBuildingSheet(rawSpec, structure?.buildingSheet);
        const seeded = sheetName && !selectedBuildingSheet(rawSpec) ? { ...rawSpec, buildingSheet: sheetName } : rawSpec;
        const styled = buildSpecWithStyle(seeded, style, "map plan").spec;
        if (sheetName) {
          const sheet = buildingSheetData.get(slugify(sheetName));
          if (!sheet) return `construction building sheet "${sheetName}" is missing or not listed in the plan`;
          const resolved = fillSpecFromBuildingSheet(styled, sheet);
          if (!resolved.complete) return `map plan: construction dimensions missing for operation "${operation.id}": ${resolved.missing.join(", ")}`;
        } else {
          const missing = missingExplicitConstructionDimensions(styled);
          if (missing.length) return `map plan: construction dimensions missing for operation "${operation.id}": ${missing.join(", ")}`;
        }
        return null;
      } catch (error) {
        return error instanceof Error ? error.message : String(error);
      }
    },
  });
}

export function canRecoverMapStageFromBuildMarkers(
  operations: readonly { id: string; action: string }[],
  models: readonly { opId?: string; batchComplete?: boolean }[] = [],
): boolean {
  if (!operations.some((operation) => operation.action === "edit")) return true;
  const expectedBuildOps = operations.filter((operation) => operation.action === "build" || operation.action === "template");
  return expectedBuildOps.length > 0 && expectedBuildOps.every((operation) => {
    const matching = models.filter((model) => model.opId === operation.id);
    return matching.length > 0 && matching.every((model) => model.batchComplete === true);
  });
}

const MAP_LEASE_TTL_MS = 300_000;

async function releaseMapLease(key: string): Promise<void> {
  try {
    await bridge.releaseLease(key);
  } catch (error) {
    // A lease expires even if its best-effort release cannot reach the current
    // bridge owner. Do not replace a successful map result with cleanup noise.
    console.error(`BuildKit: failed to release map lease ${key}:`, error);
  }
}

// --- full-map workflow: plan -> validate -> staged build -> verify ----------
server.registerTool(
  "rbx_map",
  {
    title: "Validated full-map build system",
    description:
      "Compose multiple style sheets and building sheets into a persisted map plan. The tool ENFORCES plan-before-build: save the macro layout and staged operations, run check, then start one bounded stage. " +
      "Use action:'template' to instantiate a structure's learned building-sheet recipe at its planned bounds. Every build is tagged with plan/stage/op identity. By default, a built stage must be verified with evidence before the next stage; plans may explicitly make verification optional. Modes: save/list/load/check/start/verify/status.",
    inputSchema: {
      mode: z.enum(["save", "list", "load", "check", "start", "verify", "status"]),
      name: z.string().optional().describe("Map-plan name for every mode except save (where plan.name is used)."),
      plan: MAP_PLAN_INPUT.optional().describe("save: complete macro layout plus staged build/edit operations."),
      stage: z.string().optional().describe("verify: stage id; defaults to the currently built stage."),
      evidence: z.array(MAP_EVIDENCE_SCHEMA).optional().describe("verify: typed evidence records. Each must carry id, planDigest, stageId, target, timestamp, passed, kind, and metrics."),
    },
  },
  async (a) => {
    try {
      if (a.mode === "save") {
        if (!a.plan) return errResult("save needs a complete plan");
        const plan = normalizeMapPlan(a.plan as unknown as Parameters<typeof normalizeMapPlan>[0]);
        const leaseKey = `plan:${slugify(plan.name)}`;
        if (!(await bridge.acquireLease(leaseKey, MAP_LEASE_TTL_MS))) return errResult(`map plan "${plan.name}" is busy; another map operation holds its lease`);
        try {
          const dir = await saveMapPlan(plan);
          return textResult({ plan: plan.name, dir, digest: mapPlanDigest(plan), next: "Run rbx_map(mode:'check',name) before start. Saving alone never authorizes a build." });
        } finally {
          await releaseMapLease(leaseKey);
        }
      }
      if (a.mode === "list") return textResult(await listMapPlans());
      if (!a.name) return errResult(`${a.mode} needs a map-plan name`);
      let stored = await loadMapPlan(a.name);
      if (a.mode === "load") return textResult({ plan: stored.plan, state: stored.state, dir: stored.dir });
      if (a.mode === "check") {
        const leaseKey = `plan:${stored.name}`;
        if (!(await bridge.acquireLease(leaseKey, MAP_LEASE_TTL_MS))) return errResult(`map plan "${stored.name}" is busy; another map operation holds its lease`);
        try {
          stored = await loadMapPlan(a.name);
          const validation = await validatePersistedPlan(stored.plan);
          // A changed plan is a new execution contract. Never carry "verified" stage
          // state across a new digest merely because the author reused the same ids.
          if (stored.state.planDigest !== validation.digest) stored.state.stages = {};
          stored.state.validation = validation;
          stored.state.planDigest = validation.digest;
          for (const stage of stored.plan.stages) stored.state.stages[stage.id] ??= { status: "pending" };
          await saveMapState(stored.name, stored.state);
          return textResult(validation);
        } finally {
          await releaseMapLease(leaseKey);
        }
      }
      if (a.mode === "status") {
        let live: unknown = null;
        try { live = await bridge.sendCommand("plan_scan", { planId: stored.name }, 30_000); } catch { live = "Studio unavailable; persisted state only"; }
        return textResult({ plan: stored.name, validation: stored.state.validation, stages: stored.state.stages, live });
      }
      if (a.mode === "start") {
        const leaseKey = `plan:${stored.name}`;
        if (!(await bridge.acquireLease(leaseKey, MAP_LEASE_TTL_MS))) return errResult(`map plan "${stored.name}" is busy; another map operation holds its lease`);
        try {
        stored = await loadMapPlan(a.name);
        const validation = await validatePersistedPlan(stored.plan);
        if (!validation.valid) return errResult({ message: "plan validation failed", validation });
        if (!stored.state.validation?.valid || stored.state.planDigest !== validation.digest) {
          return errResult("plan is new or changed since its last successful check; run rbx_map check before start");
        }
        for (const stage of stored.plan.stages) stored.state.stages[stage.id] ??= { status: "pending" };
        const blocking = stored.plan.stages.find((stage) => stored.state.stages[stage.id]?.status === "built");
        if (blocking && stored.plan.constraints.requireStageVerification) return errResult(`stage "${blocking.id}" is built but not verified; verify it before advancing`);
        const next = stored.plan.stages.find((stage) => {
          const state = stored.state.stages[stage.id];
          return state?.status === "pending" && (stage.dependsOn ?? []).every((dependency) => {
            const dependencyStatus = stored.state.stages[dependency]?.status;
            return dependencyStatus === "verified" || (!stored.plan.constraints.requireStageVerification && dependencyStatus === "built");
          });
        });
        if (!next) {
          const complete = stored.plan.stages.every((stage) => {
            const status = stored.state.stages[stage.id]?.status;
            return status === "verified" || (!stored.plan.constraints.requireStageVerification && status === "built");
          });
          return textResult(
            complete
              ? stored.plan.constraints.requireStageVerification ? "all map stages are built and verified" : "all map stages are built (verification optional)"
              : "no stage is ready; inspect dependency and verification state"
          );
        }
        const expectedBuildOps = next.operations.filter((operation) => operation.action === "build" || operation.action === "template").map((operation) => operation.id);
        if (expectedBuildOps.length) {
          const live = await bridge.sendCommand("plan_scan", { planId: stored.name }, 30_000) as { models?: { opId?: string; stageId?: string; planDigest?: string; batchComplete?: boolean }[] };
          const matchingStage = (live.models ?? []).filter((model) => model.stageId === next.id && expectedBuildOps.includes(model.opId ?? ""));
          const stale = matchingStage.filter((model) => model.planDigest !== validation.digest).map((model) => model.opId);
          if (stale.length) return errResult(`stage "${next.id}" has tagged builds from an older plan revision: ${[...new Set(stale)].join(", ")}; remove or reconcile them before starting the checked plan`);
          const currentOps = new Set(matchingStage.filter((model) => model.planDigest === validation.digest).map((model) => model.opId));
          if (currentOps.size) {
            const missing = expectedBuildOps.filter((opId) => !currentOps.has(opId));
            if (missing.length) return errResult(`stage "${next.id}" is partially present in Studio; refusing to duplicate it. Missing operations: ${missing.join(", ")}`);
            const currentModels = matchingStage.filter((model) => model.planDigest === validation.digest);
            if (!canRecoverMapStageFromBuildMarkers(next.operations, currentModels)) {
              return errResult(`stage "${next.id}" has all tagged builds but also contains edit operations without a complete atomic batch attestation; reconcile or remove the tagged builds, then rerun the stage`);
            }
            stored.state.stages[next.id] = { status: "built", builtAt: new Date().toISOString(), result: { recoveredFromLiveScene: true, operations: [...currentOps] } };
            await saveMapState(stored.name, stored.state);
            return textResult({
              plan: stored.name,
              stage: next.id,
              status: "built",
              recoveredFromLiveScene: true,
              requiredEvidence: next.requiredEvidence ?? [],
              next: stored.plan.constraints.requireStageVerification
                ? "The stage already existed after a lost result. Verify it before advancing."
                : "The stage already existed after a lost result. Verification is optional; the next dependency-ready stage may start.",
            });
          }
        }
        const compiled: { action: "build" | "edit"; args: Record<string, unknown> }[] = [];
        for (const operation of next.operations) {
          if (operation.action === "edit") {
            compiled.push({ action: "edit", args: operation.args });
            continue;
          }
          let rawSpec: Record<string, unknown>;
          if (operation.action === "template") {
            if (!operation.structure) throw new Error(`template operation "${operation.id}" needs a structure`);
            const structure = stored.plan.structures.find((candidate) => candidate.id === operation.structure);
            if (!structure?.buildingSheet || !structure.template) throw new Error(`structure "${operation.structure}" needs buildingSheet and template`);
            const buildingSheet = await loadBuildingSheet(structure.buildingSheet);
            rawSpec = compileBuildingTemplate(buildingSheet.sheet, structure.template, {
              center: structure.center,
              size: structure.size,
              name: typeof operation.args.name === "string" ? operation.args.name : `${slugify(stored.name)}-${slugify(operation.id)}`,
              mirrorX: operation.args.mirrorX === true,
              omitRoles: Array.isArray(operation.args.omitRoles) ? operation.args.omitRoles.filter((role): role is string => typeof role === "string") : undefined,
              rotation: structure.rotation,
            });
          } else {
            rawSpec = operation.args;
          }
          const parsed = BUILD_SPEC.parse(rawSpec);
          const refs = operation.styleSheets?.length ? operation.styleSheets : stored.plan.styleSheets;
          const style = await styleFromRefs(refs, `${stored.name}-${next.id}-${operation.id}`);
          const structureForBuild = operation.structure ? stored.plan.structures.find((candidate) => candidate.id === operation.structure) : undefined;
          const prepared = await prepareBuildSpec(parsed as unknown as Record<string, unknown>, style, `map operation ${operation.id}`, structureForBuild?.buildingSheet);
          const { spec } = prepared;
          compiled.push({
            action: "build",
            args: {
              ...spec,
              name: spec.name ?? `${slugify(stored.name)}-${slugify(operation.id)}`,
              planId: stored.name,
              planDigest: validation.digest,
              stageId: next.id,
              opId: operation.id,
              structureId: operation.structure,
              structureRotation: operation.structure ? stored.plan.structures.find((structure) => structure.id === operation.structure)?.rotation : undefined,
            },
          });
        }
        const result = compiled.length ? await bridge.sendCommand("batch", { ops: compiled }, 180_000) : { count: 0, note: "verification-only stage" };
        stored.state.stages[next.id] = { status: "built", builtAt: new Date().toISOString(), result };
        await saveMapState(stored.name, stored.state);
        return textResult({
          plan: stored.name,
          stage: next.id,
          kind: next.kind,
          result,
          requiredEvidence: next.requiredEvidence ?? [],
          next: stored.plan.constraints.requireStageVerification
            ? "Run the required captures/QA/nav checks, then rbx_map verify. The next stage is locked until verification."
            : "Verification is optional for this plan; the next dependency-ready stage may start.",
        });
        } finally {
          await releaseMapLease(leaseKey);
        }
      }
      if (a.mode === "verify") {
        const leaseKey = `plan:${stored.name}`;
        if (!(await bridge.acquireLease(leaseKey, MAP_LEASE_TTL_MS))) return errResult(`map plan "${stored.name}" is busy; another map operation holds its lease`);
        try {
        stored = await loadMapPlan(a.name);
        const stage = a.stage
          ? stored.plan.stages.find((candidate) => candidate.id === a.stage)
          : stored.plan.stages.find((candidate) => stored.state.stages[candidate.id]?.status === "built");
        if (!stage) return errResult("no built stage is waiting for verification");
        if (stored.state.stages[stage.id]?.status !== "built") return errResult(`stage "${stage.id}" is not awaiting verification`);
        const evidence = (a.evidence ?? []) as VerificationEvidence[];
        const verification = verifyMapStage(stored.plan, stored.state, stage.id, evidence);
        if (!verification.valid) return errResult({ message: `stage "${stage.id}" evidence rejected`, issues: verification.issues });
        const live = await bridge.sendCommand("plan_scan", { planId: stored.name }, 30_000) as { models?: { opId?: string; stageId?: string; planDigest?: string; center?: number[]; size?: number[]; structureRotation?: number[] }[] };
        const expectedOps = stage.operations.filter((operation) => operation.action === "build" || operation.action === "template").map((operation) => operation.id);
        const liveModels = (live.models ?? []).filter((model) => model.stageId === stage.id && model.planDigest === stored.state.planDigest);
        const liveOps = new Set(liveModels.map((model) => model.opId));
        const missingOps = expectedOps.filter((opId) => !liveOps.has(opId));
        if (missingOps.length) return errResult(`live scene is missing tagged build operations for stage "${stage.id}": ${missingOps.join(", ")}`);
        const duplicateOps = expectedOps.filter((opId) => liveModels.filter((model) => model.opId === opId).length !== 1);
        if (duplicateOps.length) return errResult(`live scene has duplicate tagged builds for stage "${stage.id}": ${duplicateOps.join(", ")}`);
        for (const operation of stage.operations.filter((candidate) => candidate.action === "template")) {
          const structure = stored.plan.structures.find((candidate) => candidate.id === operation.structure);
          const model = liveModels.find((candidate) => candidate.opId === operation.id);
          if (!structure || !model?.center || !model.size) continue;
          const expected = plannedStructureAabb(structure);
          const outside = [0, 1, 2].some((axis) => Math.abs(model.center![axis] - expected.center[axis]) + model.size![axis] / 2 > expected.size[axis] / 2 + Math.max(0.5, expected.size[axis] * 0.03));
          if (outside) return errResult(`template operation "${operation.id}" live bounds do not fit planned structure "${structure.id}"`);
          const expectedRotation = structure.rotation ?? [0, 0, 0];
          if (!model.structureRotation || expectedRotation.some((value, axis) => Math.abs(value - (model.structureRotation?.[axis] ?? 0)) > 0.01)) {
            return errResult(`template operation "${operation.id}" does not carry the planned structure rotation`);
          }
        }
        await saveMapState(stored.name, verification.state);
        return textResult({ plan: stored.name, stage: stage.id, status: "verified", evidence: verification.state.stages[stage.id]?.evidence, next: "The next dependency-ready stage may now start." });
        } finally {
          await releaseMapLease(leaseKey);
        }
      }
      return errResult(`unknown map mode: ${String(a.mode)}`);
    } catch (e) {
      return errResult(e);
    }
  }
);

// --- status ------------------------------------------------------------------
server.registerTool(
  "rbx_status",
  {
    title: "BuildKit status",
    description: "Check whether the Studio plugin is connected and polling, which places are connected, and the active place filter.",
    inputSchema: {},
  },
  async () => {
    const connectedPlaces = bridge.listPlaces();
    const activePlace = bridge.getActivePlace();
    const runtimePlaces = bridge.listRuntimePlaces();
    const cfg = bridge.getConfig() as Record<string, unknown>;
    const config = {
      path: bridge.configPath(),
      openCloudKeySet: !!cfg.openCloudKey, // never echo the key itself
      creatorId: cfg.creatorId ?? null,
      comfyUrl: cfg.comfyUrl ?? null,
    };
    try {
      const pong = await bridge.sendCommand("ping", {}, 6000);
      return textResult({ connected: true, plugin: pong, connectedPlaces, activePlace, runtimePlaces, config });
    } catch (e) {
      return textResult({
        connected: false,
        connectedPlaces,
        activePlace,
        runtimePlaces,
        config,
        hint: "Open Studio and ensure BuildKitPlugin is enabled (Plugins toolbar). " + (e instanceof Error ? e.message : ""),
      });
    }
  }
);

// --- navcheck: pathfinding / walkability QA -----------------------------------
server.registerTool(
  "rbx_navcheck",
  {
    title: "Navigation / walkability check",
    description:
      "Run PathfindingService between two points (each an instance NAME — uses its bbox center — or [x,y,z]) and report reachable?, path length, waypoint + jump counts, and (visualize:true) draw the path as neon dots in the editor (jump waypoints orange). " +
      "The official character_navigation only DRIVES a character; this QAs whether a layout is actually navigable for NPCs/players. Tune agentRadius/agentHeight/agentCanJump/waypointSpacing to the character.",
    inputSchema: {
      from: z.union([z.string(), z.array(z.number()).length(3)]).describe("Start: instance name or [x,y,z]."),
      to: z.union([z.string(), z.array(z.number()).length(3)]).describe("Goal: instance name or [x,y,z]."),
      agentRadius: z.number().optional().describe("Agent radius in studs (default 2)."),
      agentHeight: z.number().optional().describe("Agent height in studs (default 5)."),
      agentCanJump: z.boolean().optional().describe("Allow jump links (default true)."),
      waypointSpacing: z.number().optional().describe("Waypoint spacing in studs (default 4)."),
      visualize: z.boolean().optional().describe("Draw the path under workspace.BuildKitNavPath (delete the folder to clear). Default false."),
      planDigest: z.string().min(1).optional().describe("Optional V2 plan digest; with stageId emits typed route evidence."),
      stageId: z.string().min(1).optional().describe("Optional V2 stage identity for typed evidence."),
      evidenceTarget: z.string().min(1).optional().describe("Stable route id for typed evidence (defaults to from->to)."),
      captureRef: z.string().min(1).optional().describe("Optional capture reference included in route evidence."),
    },
  },
  async (a) => {
    try {
      const result = resultRecord(await bridge.sendCommand("navcheck", a, 30_000));
      if (a.planDigest || a.stageId) {
        const routeTarget = a.evidenceTarget ?? `${typeof a.from === "string" ? a.from : JSON.stringify(a.from)}->${typeof a.to === "string" ? a.to : JSON.stringify(a.to)}`;
        const identity = evidenceIdentity({ ...a, target: routeTarget });
        const jumps = Number(result.jumps ?? result.jumpCount ?? 0);
        result.evidence = [makeEvidence(identity!, "route", result.reachable === true, {
          reachable: result.reachable === true, status: result.status ?? null, pathLength: result.pathLength ?? null,
          waypointCount: result.waypointCount ?? null, jumpCount: jumps, jumps, zeroJump: jumps === 0,
          captureRefs: a.captureRef ? [a.captureRef] : [],
        })];
      }
      return textResult(result);
    } catch (e) {
      return errResult(e);
    }
  }

);

// --- tag: CollectionService gameplay wiring ----------------------------------
server.registerTool(
  "rbx_tag",
  {
    title: "CollectionService tags",
    description:
      "Manage CollectionService tags (gameplay wiring) without raw execute_luau — cheaper + multi-agent-safe. mode: 'add'/'remove' a tag on a target (one undo step), 'list' a target's tags, or 'query' every instance carrying a tag (returns their full paths).",
    inputSchema: {
      mode: z.enum(["add", "remove", "list", "query"]),
      target: z.string().optional().describe("add/remove/list: instance name (recursive)."),
      tag: z.string().optional().describe("add/remove/query: the tag name."),
    },
  },
  async (a) => run("tag", a)

);

// --- attr: instance attributes -----------------------------------------------
server.registerTool(
  "rbx_attr",
  {
    title: "Instance attributes",
    description:
      "Get/set/list instance Attributes (gameplay state) without raw execute_luau. mode: 'set' (one undo; value is a string/number/bool, or [x,y,z] → Vector3), 'get' a named attribute, or 'list' all attributes on a target. Non-JSON values (Vector3/Color3) come back stringified.",
    inputSchema: {
      mode: z.enum(["set", "get", "list"]),
      target: z.string().describe("Instance name (recursive)."),
      name: z.string().optional().describe("set/get: attribute name."),
      value: z
        .union([z.string(), z.number(), z.boolean(), z.array(z.number())])
        .optional()
        .describe("set: the value. A 3-number array becomes a Vector3."),
    },
  },
  async (a) => run("attr", a)

);

// --- diff: compare two trees / checkpoints -----------------------------------
server.registerTool(
  "rbx_diff",
  {
    title: "Diff two trees / checkpoints",
    description:
      "Compare two instance trees and report added/removed/changed (moved/resized/recolored/material/anchored), keyed by path RELATIVE to each root. Each of a,b is a CHECKPOINT name (from rbx_checkpoint) or a live instance name — e.g. rbx_checkpoint save 'before' → edit → rbx_diff('before','Cabinet'). 'Did my edit do what I meant' with no screenshot. (Lists cap at 100 entries.)",
    inputSchema: {
      a: z.string().describe("Checkpoint name or instance name (the 'before')."),
      b: z.string().describe("Checkpoint name or instance name (the 'after')."),
    },
  },
  async (a) => run("diff", a, 60_000)

);

// --- optimize: performance / streaming audit ---------------------------------
server.registerTool(
  "rbx_optimize",
  {
    title: "Performance / streaming audit",
    description:
      "Audit a target (or the whole workspace) for runtime cost: total parts, Precise-CollisionFidelity MeshParts (expensive), unanchored geometry, parts far from origin, big models, and StreamingEnabled. fix=true lowers Precise→Box CollisionFidelity (one undo). Complements rbx_qa (geometry lint) with the perf side.",
    inputSchema: {
      target: z.string().optional().describe("Instance name (recursive). Omit = whole workspace."),
      fix: z.boolean().optional().describe("Lower Precise MeshPart CollisionFidelity to Box (one undo step). Default false."),
      planDigest: z.string().min(1).optional().describe("Optional V2 plan digest; with stageId emits typed performance evidence."),
      stageId: z.string().min(1).optional().describe("Optional V2 stage identity for typed evidence."),
      evidenceTarget: z.string().min(1).optional().describe("Stable target id for typed evidence (defaults to target or workspace)."),
    },
  },
  async (a) => {
    try {
      const result = resultRecord(await bridge.sendCommand("optimize", a, 60_000));
      if (a.planDigest || a.stageId) {
        const identity = evidenceIdentity({ ...a, target: a.evidenceTarget ?? a.target ?? "workspace" });
        const performance = performanceEvidence(result);
        result.evidence = [makeEvidence(identity!, "performance", performance.passed, performance.metrics)];
      }
      return textResult(result);
    } catch (e) {
      return errResult(e);
    }
  }

);

// --- sync: push disk .luau file(s) into Studio ---
// A new .luau added mid-session often doesn't appear in Studio on its own, so
// require(WaitForChild) silently infinite-yields. This reads the file(s) off
// disk, maps each to its DataModel path from the service-named ancestor
// folder, and creates/updates the script in one undo step.
async function expandLuauPaths(paths: string[]): Promise<string[]> {
  const out: string[] = [];
  for (const p of paths) {
    let st;
    try {
      st = await stat(p);
    } catch {
      throw new Error(`path not found: ${p}`);
    }
    if (st.isDirectory()) {
      const walk = async (d: string) => {
        let entries;
        try {
          entries = await readdir(d, { withFileTypes: true });
        } catch {
          return; // unreadable/vanished subdir — skip it, keep syncing the rest
        }
        for (const e of entries) {
          const fp = path.join(d, e.name);
          if (e.isDirectory()) await walk(fp);
          else if (/\.luau?$/i.test(e.name)) out.push(fp);
        }
      };
      await walk(p);
    } else {
      out.push(p);
    }
  }
  return out;
}

server.registerTool(
  "rbx_sync",
  {
    title: "Sync disk script(s) into Studio",
    description:
      "Push one or more on-disk .luau files into the running Studio's DataModel — the deterministic fix for 'I edited/added a file but it didn't appear in Studio' (new files that make require(WaitForChild) hang). " +
      "Each file's target is derived from its service-named ancestor folder (ServerScriptService/, ReplicatedStorage/, StarterPlayerScripts/, …) plus suffix: .server.luau→Script, .client.luau→LocalScript, .luau→ModuleScript, init.luau→the parent folder. " +
      "Missing parent Folders are auto-created; existing scripts get their Source updated (a wrong-class instance is replaced, children preserved). One undo step. Pass a DIRECTORY to sync every .luau under it.",
    inputSchema: {
      paths: z.array(z.string()).min(1).describe("Absolute file paths and/or directories (a dir recurses for *.luau)."),
      target: z.string().optional().describe("Fallback DataModel path used ONLY when a single file has NO service-named ancestor folder (auto-mapping fails), dotted e.g. 'ServerScriptService.Foo.Bar'. Ignored when auto-mapping succeeds. Class is inferred from the filename suffix."),
      select: z.boolean().optional().describe("Select the synced instances in Studio so you can see them. Default true."),
    },
  },
  async (a) => {
    try {
      const files = await expandLuauPaths(a.paths);
      if (files.length === 0) return errResult("no .luau files found in the given paths");
      const items: { dmPath: string[]; className: string; source: string; file: string }[] = [];
      const skipped: { file: string; reason: string }[] = [];
      const useTarget = a.target && files.length === 1;
      for (const f of files) {
        const source = await readFile(f, "utf8");
        let map = mapFile(f);
        if (!map && useTarget) {
          const cls = classOf(path.basename(f));
          map = { dmPath: a.target!.split("."), className: cls?.className ?? "ModuleScript" };
        }
        if (!map) {
          skipped.push({ file: f, reason: "no service-named ancestor folder (pass `target` for a single file)" });
          continue;
        }
        items.push({ ...map, source, file: f });
      }
      if (items.length === 0) return errResult(`nothing mappable. skipped:\n${skipped.map((s) => `  ${s.file} — ${s.reason}`).join("\n")}`);
      const res = await bridge.sendCommand("sync", { items, select: a.select !== false }, 60_000);
      return textResult({ ...res, skipped: skipped.length ? skipped : undefined });
    } catch (e) {
      return errResult(e);
    }
  }
);

// --- watch: a burst of screenshots over time = a "live feed" for the agent ----
server.registerTool(
  "rbx_watch",
  {
    title: "Watch motion over time (sampled burst)",
    description:
      "THE tool for watching something MOVE: samples the viewport on a timer inside a single call and returns the frames as one labeled sequence (t=0.0s, t=0.5s, …) — NPCs walking, physics settling, a tween playing, play-mode action. " +
      "Nothing else can do this. Looping rbx_frame -> screen_capture samples at the speed of your own round trips (seconds apart at best), so fast motion is simply invisible to it; this loop runs server-side at ~1s intervals. " +
      "Grabs the OS window, so Studio must be VISIBLE in the foreground. If Studio/BuildKit isn't detected (or every grab fails), it returns a fallback directive — switch to looping rbx_frame -> the official screen_capture, or ask the user to open Studio. " +
      "Give `target` to frame it once and hold the camera steady (motion reads against a fixed view), or `follow:true` to re-frame each shot and track a mover. In Play mode pass play:true to just grab the running game's own camera.",
    inputSchema: {
      seconds: z.number().optional().describe("Total span to watch. Default 5 (capped so frames ≤ 40)."),
      interval: z.number().optional().describe("Seconds between frames. Default 0.5 (effective interval ≥ ~0.5-1s grab cost)."),
      target: z.string().optional().describe("Frame this instance once at the start and hold the camera (omit = use the current view)."),
      follow: z.boolean().optional().describe("Re-frame `target` every shot to track a moving object. Default false (steady cam shows motion better)."),
      view: z.enum(VIEWS).optional().describe("Camera angle for the framing. Default 'iso'."),
      zoom: z.number().optional().describe("Fit multiplier; >1 zooms out. Default 1.1."),
      play: z.boolean().optional().describe("Play mode: skip all camera ops, just grab frames of the running game. Default false."),
    },
  },
  async (a) => {
    const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
    // Fallback guidance the agent acts on — this MCP server can't call the
    // official screen_capture itself (separate server), so when the OS-grab
    // can't see Studio we tell the caller to switch to it, or to open Studio.
    const FALLBACK =
      "Watch via OS window-grab failed. FALLBACK: if the official Roblox_Studio MCP is connected, watch instead by looping " +
      "rbx_frame(target or azimuth) -> mcp__Roblox_Studio__screen_capture once per frame (works even when Studio is backgrounded). " +
      "If that MCP isn't available either, ASK the user to bring Roblox Studio to the foreground (BuildKit running, viewport visible), then retry.";
    // Pre-flight: is BuildKit/Studio even there? Ping cheaply before a long loop.
    try {
      await bridge.sendCommand("ping", {}, 6000);
    } catch {
      return textResult(`rbx_watch: BuildKit plugin / Roblox Studio not detected (ping timed out). ${FALLBACK}`);
    }
    const seconds = Math.max(0.5, a.seconds ?? 5);
    const interval = Math.max(0.25, a.interval ?? 0.5);
    let frames = Math.floor(seconds / interval + 1e-9) + 1;
    const capped = frames > 40;
    if (capped) frames = 40;
    const moveCam = !a.play && (a.target !== undefined);
    let saved: any = null;
    let grabbed = 0;
    // Only ever move the camera if save_camera succeeded — framing sets CameraType=Scriptable,
    // and restore_camera (the only thing that resets it) runs in finally ONLY when `saved`. If the
    // snapshot failed we'd otherwise leave the user's Edit camera frozen/locked with no restore.
    let canMove = false;
    try {
      if (moveCam) {
        saved = await bridge.sendCommand("save_camera").catch(() => null);
        canMove = !!saved;
        if (canMove && !a.follow) await bridge.sendCommand("frame", { target: a.target, view: a.view ?? "iso", zoom: a.zoom ?? 1.1 }, FRAME_MS);
      }
      const header =
        `watching ${a.target ?? "current view"} — ${frames} frames every ~${interval}s` +
        `${a.follow ? " (following)" : ""}${capped ? " [capped at 40 frames]" : ""}. OS window-grab: Studio must be the visible foreground window.`;
      const content: any[] = [{ type: "text" as const, text: header }];
      // Label the time in 100ms steps: (i*interval).toFixed(1) mislabels e.g. 0.25s as "0.3".
      const fmtT = (i: number) => String(Math.round(i * interval * 100) / 100);
      for (let i = 0; i < frames; i++) {
        const t = fmtT(i);
        try {
          if (canMove && a.follow) await bridge.sendCommand("frame", { target: a.target, view: a.view ?? "iso", zoom: a.zoom ?? 1.1 }, FRAME_MS);
          const b64 = await shot(saved?.viewport);
          content.push({ type: "text" as const, text: `--- t=${t}s ---` });
          content.push({ type: "image" as const, data: b64, mimeType: "image/png" });
          grabbed++;
        } catch (e) {
          content.push({ type: "text" as const, text: `t=${t}s: ERROR ${e instanceof Error ? e.message : String(e)}` });
        }
        if (i < frames - 1) await sleep(interval * 1000);
      }
      // Every grab failed (Studio connected but not the visible window) -> direct the fallback.
      if (grabbed === 0) content.push({ type: "text" as const, text: FALLBACK });
      return { content };
    } catch (e) {
      return errResult(e);
    } finally {
      await teardown([saved ? { action: "restore_camera", args: saved } : null]);
    }
  }
);

// --- local-gen pipeline: prompt/image -> mesh -> Roblox asset -> insert ------
// The pipeline is an OPTIONAL local component (ComfyUI + Hunyuan3D + Blender on your own
// GPU) and is not part of the repo, so it's absent in a plain clone. rbx_gen_mesh is
// therefore registered only when the script is actually present — advertising a tool that
// can only fail costs every session manifest tokens and hands the agent a dead end.
const PIPELINE_PY = path.resolve(__dirname, "..", "pipeline", "gen_to_roblox.py");
const HAS_PIPELINE = existsSync(PIPELINE_PY);

function runPipeline(args: string[], env: Record<string, string>): Promise<any> {
  return new Promise((resolve, reject) => {
    const py = process.env.BK_PYTHON || "python";
    const child = spawn(py, [PIPELINE_PY, ...args], { env: { ...process.env, ...env } });
    let out = "";
    let err = "";
    child.stdout.on("data", (d) => (out += d.toString()));
    child.stderr.on("data", (d) => (err += d.toString()));
    child.on("error", reject);
    child.on("close", (code) => {
      if (code !== 0) return reject(new Error(`pipeline exited ${code}: ${err.slice(-800)}`));
      const line = out.trim().split(/\r?\n/).filter(Boolean).pop() || "";
      try {
        resolve(JSON.parse(line));
      } catch {
        reject(new Error(`pipeline gave no JSON result. stderr tail: ${err.slice(-800)}`));
      }
    });
  });
}

if (HAS_PIPELINE)
  server.registerTool(
  "rbx_gen_mesh",
  {
    title: "Generate a 3D mesh and import it to Roblox",
    description:
      "Local AI-gen -> Roblox pipeline: a text PROMPT (or an existing IMAGE) becomes a 3D mesh inserted into Studio as a MeshPart. " +
      "Chain: ComfyUI (RealVisXL concept image) -> Hunyuan3D (shape, ~20s on the local GPU) -> Blender glb->fbx -> Roblox Open Cloud upload -> InsertService:LoadAsset. " +
      "Shape-only by default (gray/untextured — color it with rbx_edit material/recolor); texture:true bakes a texture (~60s, heavier on the GPU). " +
      "REQUIRES the Open Cloud key + Creator ID in the BuildKit Settings panel (held server-side, never in a place file). Slow (~60-90s): it runs real generation locally.",
    inputSchema: {
      prompt: z.string().optional().describe("What to generate, e.g. 'a wooden barrel with iron hoops'. Omit if using image."),
      image: z.string().optional().describe("Absolute path to an existing concept image (skips ComfyUI)."),
      name: z.string().optional().describe("Name for the asset + inserted model. Default 'GenAsset'."),
      place: z.array(z.number()).length(3).optional().describe("[x,y,z] world position. Default near origin."),
      size: z.number().optional().describe("Target largest dimension in studs (auto-scales the import). Default 4."),
      texture: z.boolean().optional().describe("Bake a texture via Hunyuan3D-Paint (~60s). Default false (shape-only)."),
      split: z.boolean().optional().describe("Split into a base + opening lid (chest/box/crate) — inserts an openable assembly with a ProximityPrompt open/close. Default false."),
      faces: z.number().optional().describe("Triangle budget. Default 6000."),
    },
  },
  async (a) => {
    try {
      if (!a.prompt && !a.image) return errResult("need a prompt or an image");
      const cfg = bridge.getConfig() as Record<string, string>;
      const key = cfg.openCloudKey || process.env.RBX_KEY;
      if (!key) return errResult("Open Cloud key not set — enter it in the BuildKit Settings panel and hit Save.");
      const creator = cfg.creatorId || "0";
      const args: string[] = [
        "--name", a.name || "GenAsset",
        "--creator-id", String(creator),
        "--faces", String(a.faces ?? 6000),
      ];
      if (a.prompt) args.push("--prompt", a.prompt);
      if (a.image) args.push("--image", a.image);
      if (a.texture) args.push("--texture");
      if (a.split) args.push("--split");
      const env: Record<string, string> = { RBX_KEY: String(key) };
      if (cfg.comfyUrl) env.BK_COMFY_URL = String(cfg.comfyUrl);
      const res = await runPipeline(args, env);
      // The pipeline's shape is opaque (local script, not in-repo) — guard the deref so a
      // result that omits a promised field fails with an actionable message instead of a
      // cryptic "Cannot read properties of undefined".
      if (!res || typeof res !== "object" || typeof res.name !== "string") {
        return errResult(new Error(`pipeline returned a malformed result: ${JSON.stringify(res)}`));
      }
      if (!res.split && typeof res.assetId !== "number") {
        return errResult(new Error(`pipeline result missing assetId (split=false): ${JSON.stringify(res)}`));
      }
      if (res.split && (typeof res.base?.assetId !== "number" || typeof res.lid?.assetId !== "number")) {
        return errResult(new Error(`pipeline result missing base/lid assetIds (split=true): ${JSON.stringify(res)}`));
      }
      const place = a.place ?? [0, (a.size ?? 4) / 2 + 0.5, 0];
      const onErr = (e: unknown) => ({ insertError: e instanceof Error ? e.message : String(e) });
      const inserted = res.split
        ? await bridge
            .sendCommand("insertChest", { baseAssetId: res.base.assetId, lidAssetId: res.lid.assetId, name: res.name, place, size: a.size ?? 4 }, 60_000)
            .catch(onErr)
        : await bridge
            .sendCommand("insertAsset", { assetId: res.assetId, name: res.name, place, size: a.size ?? 4 }, 60_000)
            .catch(onErr);
      return textResult({ ...res, inserted });
    } catch (e) {
      return errResult(e);
    }
  }
  );

async function main() {
  await bridge.start(PORT);
  const transport = new StdioServerTransport();
  await server.connect(transport);
  console.error("[buildkit] MCP server ready (stdio)");
  if (!HAS_PIPELINE) {
    console.error(`[buildkit] rbx_gen_mesh disabled — no local-gen pipeline at ${PIPELINE_PY}`);
  }
  // Exit when the MCP host (our stdin peer) goes away, so we don't orphan and
  // squat port 44760 — that EADDRINUSE squat breaks the next client's reconnect.
  process.stdin.on("end", () => process.exit(0));
  process.stdin.on("close", () => process.exit(0));
}

// Boot only when run directly (node dist/index.js / npm start), so tests can import
// the module to assert on registered tools without spawning a bridge/server.
const isMain = process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (isMain) {
  main().catch((e) => {
    console.error("[buildkit] fatal:", e);
    process.exit(1);
  });
}
