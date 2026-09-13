// roblox-buildkit MCP server.
// Pairs with BuildKitPlugin (Luau) running in Studio: this process queues
// commands the plugin executes in the Edit datamodel, and screenshots the
// Studio window for captures the plugin has framed.
import { McpServer, type RegisteredTool } from "@modelcontextprotocol/sdk/server/mcp.js";
import { BuildKitStdioTransport as StdioServerTransport } from "./stdio-transport.js";
import { z } from "zod";
import { fileURLToPath } from "node:url";
import path from "node:path";
import { spawn, execFile, type ChildProcess } from "node:child_process";
import { createHash, randomUUID } from "node:crypto";
import { createServer } from "node:http";
import { readFile, readdir, stat, mkdir } from "node:fs/promises";
import { existsSync } from "node:fs";
import { Bridge } from "./bridge.js";
import { RUNTIME_IDENTITY } from "./runtime-info.js";
import { captureWindow } from "./capture.js";
import { guiNode, normalizeGuiSpec, THEME_NAMES } from "./gui.js";
import { mapFile, classOf } from "./sync.js";
import { BUILD_SPEC, EDIT_ARGS, targetReference, targetReferences, validateBatchOps, rgb255, cap } from "./schemas.js";
import { GeneratorWatcher } from "./generators.js";
import { StageState, type StageOp } from "./stage-state.js";
import { StageSessionRegistry, stageSessionId } from "./stage-sessions.js";
import { createStageLifetime, stageIsBusy, stageCanEvict, acquireStageOperation, retainStageOperation, refreshStageGenerations, advanceStageRevision, type StageLifetime } from "./stage-lifecycle.js";
import { StageHistory, type StageEditState } from "./stage-history.js";
import { StageVisibilityStore } from "./stage-visibility.js";
import { decodeStageArtifact, MAX_STAGE_ITEMS } from "./stage-share.js";
import { loadAsset, parseAssetId } from "./assets.js";
import { AvatarCatalog, avatarInsertRequest } from "./avatar-catalog.js";
import { AvatarAssets, avatarCookie } from "./avatar-assets.js";
import { AvatarLibrary, avatarSaveRequest } from "./avatar-library.js";
import { hudLayoutSchema } from "./ui-hud-layout.js";
import { WORKBENCH_TOOLS, WORKBENCH_SKILLS, guidanceForTools } from "./workbench-catalog.js";
import { GUIDANCE_INSTRUCTIONS, readGuidance } from "./guidance.js";
import { textResult, mapToolResult, animationSummary, compactUiToolResult, compactMeshToolResult } from "./tool-results.js";
import { liveSyncPayload, MAX_SYNC_PARTS, normalizeSyncScope, requireRegionEcho } from "./sync-scope.js";
import { buildDetachedRestartCommand, findListenerPid, runDetachedRestart } from "./dev-reload.js";
import { LibraryStore, libraryPreview, validateLibraryPreset, type LibraryEntry } from "./library.js";
import { StageRenderer } from "./stage-render.js";
import { verifyStage } from "./stage-verify.js";
import { prepareStageCommit, StageCommitReviews, STAGE_COMMIT_MODES, validateStageCommitOptions, type StageCommitOptions } from "./stage-commit.js";
import { applyStageAgentPatch, ChangeLedger, ensureStageIds, type StageAgentPatch, type StageAgentPatchResult } from "./stage-agent-edits.js";
import { alignSockets, type AssemblySocket, type SocketTransform } from "./stage-sockets.js";
import { applyStageConnection, previewStageConnection, type StageConnectionRequest } from "./stage-connect.js";
import { normalizeStageConnections } from "./stage-connections.js";
import { scanStageIssues, compareStageGeometry } from "../viewer/seam-qa.js";
import { applyStageReparent, parseStageReparentRequest } from "./stage-reparent.js";
import { applyStudioMirrorTransforms, refreshStudioMirror, type MirrorTransform } from "./mirror-sync.js";
import { configureMirrorSync, getMirrorOptions } from "./mirror-options.js";
import { terrainStreamRequest } from "./terrain-stream.js";
import { writeAtomicFile } from "./atomic-file.js";
import { UiService, savedUiInsert } from "./ui-service.js";
import { ReactWorkspace, readReactBundle, hudReactBundle } from "./react-workspace.js";
import { createScriptTools, canOverwriteGeneratedMarkdown } from "./script-tools.js";
import { DEFAULT_DIRECTOR_SCENE, directorSceneSchema, terrainRegionSchema, DirectorStore, handleDirectorRequest } from "./director.js";
import { DirectorRenderer } from "./director-render.js";
import { renderWorkbenchVideo, videoRequestSchema, readVideoArtifact } from "./video-render.js";
import { DirectorStudioStore, handleDirectorStudioRequest } from "./director-studio.js";
import { animationRequestSchema, animationToolHandler, animationHttpHandler, animationOperations } from "./animation.js";
import { createVfxHttpHandler, VfxLibrary, saveVfxExport, toRobloxInsert } from "./vfx.js";
import { MeshImportService } from "./mesh-import.js";
import { MeshStudio, meshStudioRequest, meshStudioBuildOps } from './mesh-studio.js';
import { uploadMeshGlb, pollMeshUpload } from './ui-images.js';
import { runInputQa } from "./input-qa.js";
import { addNativeContactReport, nativeContactOptionsSchema } from "./native-contact-qa.js";
import { handlePlaytestRequest } from "./playtest-service.js";
import { createTelemetryRouter, TelemetryStore, summarizeTelemetry } from "./telemetry.js";
import { handleGenerateDataStore, handleGenerateMonetization, handleSimulateEconomy } from "./game-scaffolds.js";
import { loadPreviewImage, readRobloxContent } from "./react-assets.js";
import { DATA_DIR } from "./data-paths.js";
import { ForgeLibrary, forgeScene } from './forge.js';
import { libraryImagePreview } from './library-image-preview.js';
import { deleteAnimationLibrary } from './animation-store.js';
import { readUiSettings, uploadUiImage, pollUiImage } from './ui-images.js';
import { migrateLegacyData } from "./data-migration.js";
import { saveGeneratedFiles } from "./generated-files.js";
import { loadAnimation, saveAnimation, saveAnimationExport, listAnimationLibrary, saveAnimationLibrary } from "./animation-store.js";
import { validateAnimation, animationSceneInsert } from "./animation-project.js";
import { UI_WORKBENCH_DIRECTORY } from "./ui-workbench.js";
import { diffMapRules, MapWatcher, type MapFileState, type MapPlacementRule } from "./map-workflow.js";
import {
  compareConformance,
  createConformanceProfile,
  serializeConformanceProfile,
  validateConformanceProfile,
  type ConformanceProfile,
  type SceneDump,
} from "./conformance.js";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const CAPTURE_PS1 = path.resolve(__dirname, "..", "scripts", "capture.ps1");
const PORT = Number(process.env.BUILDKIT_PORT || 44760);
const VIEWER_PORT = Number(process.env.BUILDKIT_VIEWER_PORT || 8642);
const GENERATORS_DIR = path.resolve(__dirname, "..", "generators");
const MAPS_DIR = path.resolve(__dirname, "..", "map");
const LIBRARY_DIR = path.resolve(process.env.BUILDKIT_LIBRARY_DIR || path.resolve(__dirname, "..", "library"));
const PROFILES_DIR = path.resolve(__dirname, "..", "profiles");

// Single source of truth for the version: package.json. Read at startup so a version
// bump is one edit instead of two (previously hardcoded here AND in package.json).
const SERVER_VERSION = (await readFile(path.resolve(__dirname, "..", "package.json"), "utf8"))
  .match(/"version":\s*"([^"]+)"/)?.[1] ?? "0.0.0";

const bridge = new Bridge();
const avatarCatalog = new AvatarCatalog();
const avatarAssets = new AvatarAssets();
const avatarLibrary = new AvatarLibrary();
// The saved .ROBLOSECURITY (if any) is the user's Roblox session; it stays server-side and is
// only ever attached to Roblox asset requests. Re-read per request so saving takes effect at once.
function syncAvatarCookie(): boolean {
  try {
    avatarAssets.setCookie(avatarCookie(bridge.getConfig().robloSecurity));
  } catch {
    avatarAssets.setCookie(null);
  }
  return avatarAssets.hasCookie();
}
const UI_DIR = path.resolve(process.env.BUILDKIT_UI_DIR || path.join(DATA_DIR, UI_WORKBENCH_DIRECTORY));
const uiService = new UiService({ bridge, directory: UI_DIR, viewerUrl: `http://127.0.0.1:${VIEWER_PORT}/ui.html` });
const reactWorkspace = new ReactWorkspace(`http://127.0.0.1:${VIEWER_PORT}/react.html`, () => uiService.snapshot(true), uiService.library);
const directorStore = new DirectorStore();
const directorRenderer = new DirectorRenderer({ viewerUrl: `http://127.0.0.1:${VIEWER_PORT}/director.html` });
const directorStudio = new DirectorStudioStore({ captureView: options => captureView({ ...options, strictRestore: true }), sendCommand: (action, args) => bridge.sendCommand(action, args, 12000) });
const vfxLibrary = new VfxLibrary();
const vfxHttp = createVfxHttpHandler(vfxLibrary, request => bridge.sendCommand("vfx_insert", request, 120_000));
let videoCapture: AbortController | undefined;
async function captureVideo(input: unknown, signal?: AbortSignal) {
  if (videoCapture) throw Error("A video is already rendering; wait for it to finish");
  const controller = new AbortController(); videoCapture = controller;
  const abort = () => controller.abort(); signal?.addEventListener("abort", abort, { once: true });
  if (signal?.aborted) controller.abort();
  const timeout = setTimeout(abort, 15 * 60_000);
  try {
    const request = videoRequestSchema.parse(input);
    if (request.source === "stage" && !request.session) throw Error("Stage video requires a session");
    const render = () => renderWorkbenchVideo(request, `http://127.0.0.1:${VIEWER_PORT}/`, { signal: controller.signal });
    const result = request.source === "stage"
      ? await retainStageOperation(stageRuntime(stageSessionId(request.session)), render)
      : await render();
    const id = path.basename(result.directory);
    return { ok: true, ...result, url: `/render/video/${id}/preview.${result.format}`, posterUrl: `/render/video/${id}/poster.png` };
  } finally { clearTimeout(timeout); signal?.removeEventListener("abort", abort); videoCapture = undefined; }
}
const telemetryStore = new TelemetryStore();
const telemetry = createTelemetryRouter(telemetryStore);
bridge.setTelemetryHandler((req, res) => telemetry.handle(req, res, "/telemetry/ingest"));
const readScriptSnapshot = async () => {
  const result = await bridge.sendCommand("script", { mode: "snapshot" }, 30_000);
  if (!Array.isArray(result?.scripts)) throw new Error("Studio plugin does not support script snapshots; reload the updated plugin");
  return result.scripts.map((item: any) => ({ ...item, revision: createHash("sha256").update(item.source).digest("hex") }));
};
const scriptTools = createScriptTools({
  getScripts: readScriptSnapshot,
  applyEdit: async request => {
    const matches = (await readScriptSnapshot()).filter((item: any) => item.path === request.path);
    if (matches.length !== 1) throw new Error("Script target is missing or ambiguous");
    const item = matches[0];
    if (item.source !== request.expectedSource || (request.expectedRevision && item.revision !== request.expectedRevision)) throw new Error("Script changed after preview");
    return bridge.sendCommand("sync", { select: false, items: [{ dmPath: item.dmPath, className: item.class, source: request.source, expectedSource: request.expectedSource }] }, 60_000);
  },
  writeDocs: async ({ path: target, content }) => {
    if (typeof target !== "string" || !path.isAbsolute(target) || path.extname(target).toLowerCase() !== ".md") throw new Error("Choose an absolute .md path in your project");
    const existing = await readFile(target, "utf8").catch((error: NodeJS.ErrnoException) => { if (error.code === "ENOENT") return null; throw error; });
    if (!canOverwriteGeneratedMarkdown(existing)) throw new Error("Refusing to overwrite a hand-written document");
    await writeAtomicFile(target, content);
    return { path: target, bytes: Buffer.byteLength(content), generated: true };
  },
});
const reactPreviewSchema = z.object({
  action: z.enum(["state", "select", "render", "libraryList", "librarySave", "libraryLoad"]),
  id: z.string().optional().describe("libraryLoad: linked React item id from the shared Connections/React library."),
  name: z.string().max(100).optional(), category: z.string().max(100).optional(), bucket: z.enum(["my", "ai"]).optional(),
  source: z.enum(["workspace", "hud"]).optional().describe("hud previews the shared HUD builder document as a generated React story; edit it with rbx_ui, no workspace/source file changes."),
  device: hudLayoutSchema.shape.device.optional().describe("render: target device for the returned HUD layout guidance."),
  avoidDefaultHud: z.boolean().optional().describe("render: default true; false only when the user explicitly opts out of avoiding Roblox HUD."),
  root: z.string().optional(), story: z.string().optional(), expectedRevision: z.string().optional(),
  controls: z.record(z.string(), z.union([z.string().max(4096), z.number().finite(), z.boolean()])).optional(),
  width: z.number().int().min(256).max(2000).optional(), height: z.number().int().min(256).max(2000).optional(),
});

function imageResult(base64: string, note?: string) {
  const content: any[] = [{ type: "image" as const, data: base64, mimeType: "image/png" }];
  if (note) content.push({ type: "text" as const, text: note });
  return { content };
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
function shot(viewport?: any) {
  return captureWindow(CAPTURE_PS1, viewport, bridge.getActivePlace() ?? undefined);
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

const server = new McpServer({ name: "roblox-buildkit", version: SERVER_VERSION }, {
  debouncedNotificationMethods: ["notifications/tools/list_changed"],
  instructions: GUIDANCE_INSTRUCTIONS + " Stage is the prop/map construction workbench; Mirror is a read-only spatial preview of the current Studio place. Discover specialist tools and authoritative schemas with rbx_list_tools schemas=true, then rbx_enable_tools; rbx_stage_invoke supports Stage calls when the client catalog does not refresh. Before HUD layout, call rbx_ui action=hudLayout for the target device and avoid default Roblox HUD unless the user explicitly opts out. React Stories supports source=hud from the shared rbx_ui document. Use the verification contract at skills/buildkit-mirror/references/verification.md: Stage for construction, fresh Mirror plus native readback for committed spatial claims, and relevant native appearance/runtime evidence when the task includes those outcomes. Check coverage and unsupported geometry. Existing task authorization applies; no second approval is required merely to use an authorized asset source. Stage saves do not publish: rbx_stage_commit previews and guards the exact revision, payload, managed root and Studio target before commit.",
});

const configuredShutdownTimeout = Number(process.env.BUILDKIT_SHUTDOWN_TIMEOUT_MS || 5_000);
const SHUTDOWN_TIMEOUT_MS = Number.isFinite(configuredShutdownTimeout)
  ? Math.max(1_000, Math.min(60_000, configuredShutdownTimeout))
  : 5_000;
let shutdownStarted = false;
let shutdownCode = 0;
let shutdownReason = "";
let shutdownPromise: Promise<void> | undefined;
let parentPollTimer: NodeJS.Timeout | undefined;
let stdioTransport: StdioServerTransport | undefined;
let viewerServer: ReturnType<typeof createServer> | undefined;
let viewerServerOwner = false;
let viewerStartPromise: Promise<void> | undefined;
let viewerStartCancel: (() => void) | undefined;
const viewerHandlers = new Set<Promise<void>>();
const pipelineChildren = new Set<ChildProcess>();

type ToolCatalogEntry = {
  handle: RegisteredTool;
  title?: string;
  description?: string;
  schema: z.ZodType;
};

// Keep registration syntax unchanged while retaining the SDK handles needed to toggle
// visibility in tools/list. The SDK's registerTool config has no enabled field; disable
// handles after every tool has been registered, before the stdio transport connects.
const toolCatalog = new Map<string, ToolCatalogEntry>();
let sharedViewer = false;
async function viewerRuntimeStatus() {
  const endpoint = `http://127.0.0.1:${VIEWER_PORT}`;
  if (!sharedViewer) return { endpoint, mode: "owner", owner: RUNTIME_IDENTITY };
  try {
    const response = await fetch(`${endpoint}/runtime/status`, { signal: AbortSignal.timeout(2_000) });
    if (!response.ok) throw new Error(`viewer status HTTP ${response.status}`);
    const data = await response.json() as any;
    return { endpoint, mode: "client", owner: data.server ?? null };
  } catch (error) {
    return { endpoint, mode: "client", owner: null, error: error instanceof Error ? error.message : String(error) };
  }
}
const sharedStageTools = new Map<string, { schema: z.ZodType; run: (args: any) => Promise<any> }>();
const stageInvocations = new Map<string, (args: any) => Promise<any>>();
const sharedUiTools = new Map<string, { schema: z.ZodType; run: (args: any) => Promise<any> }>();
const nativeRegisterTool = server.registerTool.bind(server);
const registerTool = ((name: string, config: any, callback: any) => {
  // The SDK accepts both raw field maps and complete Zod objects. Preserve
  // object-level refinements rather than wrapping an existing schema as fields.
  const schema = config.inputSchema instanceof z.ZodType ? config.inputSchema : z.object(config.inputSchema);
  const shared = ["rbx_stage_session", "rbx_stage_build", "rbx_stage_clear", "rbx_stage_commit", "rbx_stage_status", "rbx_stage_inspect", "rbx_stage_patch", "rbx_stage_qa", "rbx_stage_render", "rbx_stage_verify", "rbx_stage_connect", "rbx_socket_align"].includes(name);
  const sharedUi = name === "rbx_ui" || name === "rbx_avatar_library" || name === "rbx_react_preview" || name === "rbx_mirror_render" || name === "rbx_render_video" || /^rbx_(animation|vfx|director|script_|system_inspect|onboarding_docs|telemetry)/.test(name);
  if (shared) sharedStageTools.set(name, { schema, run: callback });
  if (sharedUi) sharedUiTools.set(name, { schema, run: callback });
  const invoke = async (...args: any[]) => {
    if (shutdownStarted) return errResult(new Error("BuildKit shutdown requested"));
    if ((!shared && !sharedUi) || !sharedViewer) return callback(...args);
    try {
      const response = await fetch(`http://127.0.0.1:${VIEWER_PORT}/${sharedUi ? "ui" : "stage"}/tool`, {
        method: "POST", headers: { "content-type": "application/json" },
        body: JSON.stringify({ name, args: args[0], place: bridge.getActivePlace() }), signal: AbortSignal.timeout(name === "rbx_render_video" ? 16 * 60_000 : 180_000),
      });
      const result = await response.json() as any;
      if (!response.ok || !Array.isArray(result.content)) throw new Error(result.error || `viewer owner does not support shared ${sharedUi ? "UI" : "Stage"} tools; restart it with the updated build`);
      return result;
    } catch (error) { return errResult(error); }
  };
  if (shared) stageInvocations.set(name, invoke);
  const handle = nativeRegisterTool(name, config, invoke);
  if (handle) {
    toolCatalog.set(name, { handle, title: config.title, description: config.description, schema });
  }
  return handle;
}) as McpServer["registerTool"];

const VIEWS = ["front", "back", "left", "right", "iso", "top"] as const;
const scriptEditFields = {
  path: z.string().min(1).max(2048), expectedSource: z.string().max(2 * 1024 * 1024),
  expectedRevision: z.string().optional(), oldSource: z.string().min(1).max(2 * 1024 * 1024), newSource: z.string().max(2 * 1024 * 1024),
};
registerTool("rbx_script_search", { title: "Search place scripts", description: "Ranked literal search over an editor-source snapshot of the selected Studio place.", inputSchema: { query: z.string().min(1).max(256), limit: cap(500).optional() } }, async args => {
  try { return textResult(await scriptTools.tools.rbx_script_search(args)); } catch (error) { return errResult(error); }
});
registerTool("rbx_system_inspect", { title: "Inspect script systems", description: "Report client/server scripts, service usage, requires and remote references; dynamic references remain unresolved.", inputSchema: {} }, async () => {
  try { return textResult(await scriptTools.tools.rbx_system_inspect()); } catch (error) { return errResult(error); }
});
registerTool("rbx_script_edit_preview", { title: "Preview a script edit", description: "Preview one exact snippet replacement against current editor source, rejecting stale or ambiguous matches.", inputSchema: scriptEditFields }, async args => {
  try { return textResult(await scriptTools.tools.rbx_script_edit_preview(args)); } catch (error) { return errResult(error); }
});
registerTool("rbx_script_edit_apply", { title: "Apply a previewed script edit", description: "Confirm one previewed script edit through sync, with an editor-source compare at the Studio write boundary.", inputSchema: { ...scriptEditFields, confirm: z.literal(true) } }, async args => {
  try { return textResult(await scriptTools.tools.rbx_script_edit_apply(args)); } catch (error) { return errResult(error); }
});
registerTool("rbx_onboarding_docs", { title: "Generate script architecture documentation", description: "Write fully generated Markdown at an absolute project .md path. Refuses to overwrite hand-written files.", inputSchema: { path: z.string().min(1).max(2048) } }, async args => {
  try { return textResult(await scriptTools.tools.rbx_onboarding_docs(args)); } catch (error) { return errResult(error); }
});
async function insertAnimation(args: any) {
  const document = validateAnimation(args.document);
  const parent = z.string().trim().min(1).max(512).parse(args.parent ?? "ReplicatedStorage");
  const { command } = animationOperations(document, parent);
  const saved = await saveAnimation(document);
  return { ok: true, result: await bridge.sendCommand(command.action, command.args, 60_000), saved };
}
registerTool("rbx_animation", { title: "Author Roblox animations", description: "Read/save/validate v2 multi-avatar projects with per-body-part eased/commented tracks and camera quaternion/FOV keys; v1 imports remain supported. Export per-avatar native .rbxmx assets, source JSON and camera companion, or insert KeyframeSequences into Studio. Exports are local files, not published asset IDs. state returns the saved document; other actions return summaries/file paths unless details=true. Reloading the page loads saved changes; preserve unsaved browser edits first.", inputSchema: { ...animationRequestSchema.shape, document: z.unknown().optional(), action: z.enum(["state", "save", "validate", "export", "insert"]), details: z.boolean().optional().describe("Include full normalized documents and generated pose trees. Default false; export files always contain full data.") } }, async args => {
  try {
    if (args.action === "state") return textResult({ document: await loadAnimation() });
    const document = validateAnimation(args.document), summary = animationSummary(document);
    if (args.action === "save") {
      const saved = await saveAnimation(document);
      return textResult(args.details ? saved : { ok: true, summary, directory: saved.directory, paths: saved.paths });
    }
    if (args.action === "export") {
      const saved = await saveAnimationExport(document);
      return textResult(args.details ? { ...animationToolHandler(args), saved } : { ok: true, summary, saved });
    }
    if (args.action === "insert") {
      const result = await insertAnimation(args);
      return textResult(args.details ? result : { ...result, summary, saved: { directory: result.saved.directory, paths: result.saved.paths } });
    }
    return textResult(args.details ? animationToolHandler(args) : { ok: true, summary, quality:animationToolHandler({action:'validate', document}).quality });
  } catch (error) { return errResult(error); }
});
registerTool("rbx_vfx", { title: "Author Roblox effects", description: "List/save reusable VFX presets, export or insert ParticleEmitter, Beam and Trail effects.", inputSchema: { action: z.enum(["list", "save", "export", "insert"]), effect: z.unknown().optional(), name: z.string().max(80).optional(), id: z.string().optional(), parent: z.string().max(512).optional() } }, async args => {
  try {
    if (args.action === "list") return textResult({ presets: await vfxLibrary.list() });
    if (args.action === "save") return textResult({ preset: await vfxLibrary.save(args) });
    const { request, saved } = await saveVfxExport(args.effect, args.parent);
    return textResult(args.action === "insert" ? { result: await bridge.sendCommand("vfx_insert", request, 60_000), saved } : { request, saved });
  } catch (error) { return errResult(error); }
});
registerTool("rbx_render_video", { title: "Capture shared renderer video", description: "Render exact-timed MP4/WebM/GIF with the universal viewport. VFX/animation documents are copied into an isolated preview (unsaved editor work and Studio are untouched); Director scenes, Avatar outfits and shared Stage sessions also work. Supports portrait/square/landscape/1080p, frame rate, trim range and turntable. Requires local FFmpeg. Returns absolute video/poster paths. Browser preview, not native Studio footage.", inputSchema: videoRequestSchema.shape }, async args => {
  try { return textResult(await captureVideo(args)); } catch (error) { return errResult(error); }
});
registerTool("rbx_director", {
  title: "Validate and capture Director scenes",
  description: "Get defaults, validate an explicit scene, capture a saved PNG, or list/get/delete saved shots. Uses the same 3D renderer and shot store as Director; never changes Studio or an open browser's unsaved scene. Joint pose rotations are radians (renderer convention); skybox takes a 2:1 panorama in lighting.backdrop. List/capture return compact metadata; get includes the scene for editing and recapture.",
  inputSchema: {
    action: z.enum(["defaults", "validate", "capture", "captureTerrain", "captureEnvironment", "list", "get", "delete"]),
    region: terrainRegionSchema.optional().describe('captureTerrain: bounded Studio terrain min/max in studs. Read-only smooth preview; put returned terrain in scene.terrain for capture/save. Chunked capture: up to 1048576 sampled / 262144 occupied voxels.'),
    scene: directorSceneSchema.optional(),
    name: z.string().trim().min(1).max(80).optional(),
    id: z.string().regex(/^[a-z0-9-]{8,80}$/).optional(),
  },
}, async args => {
  try {
    if (args.action === "defaults") return textResult({ scene: DEFAULT_DIRECTOR_SCENE });
    if (args.action === "captureTerrain") return textResult({ terrain: await directorStudio.captureTerrain(args.region), limitations: 'Bounded smooth occupancy-isosurface approximation; not native renderer parity. Studio is unchanged.' });
    if (args.action === 'captureEnvironment') return textResult({ environment:await directorStudio.captureEnvironment(), limitations:'Put environment into scene.environment. Browser approximation, not Roblox rendering parity.' });
    if (args.action === "validate") return textResult({ scene: directorSceneSchema.parse(args.scene) });
    const summary = ({ scene, ...shot }: Awaited<ReturnType<DirectorStore["add"]>>) => ({ ...shot, image: `/director/${shot.image}` });
    if (args.action === "list") return textResult({ shots: (await directorStore.list()).map(summary) });
    if (args.action === "capture") {
      const shot = await directorStore.add(args.name ?? "Director shot", args.scene, directorRenderer.capture.bind(directorRenderer));
      return { content: [{ type: "image" as const, data: (await readFile(directorStore.imagePath(shot))).toString("base64"), mimeType: "image/png" }, ...textResult({ shot: summary(shot) }).content] };
    }
    if (!args.id) throw new Error("id is required for get/delete");
    if (args.action === "delete") return textResult({ ok: await directorStore.remove(args.id) });
    const shot = await directorStore.get(args.id);
    if (!shot) throw new Error("shot not found");
    return textResult({ shot: { ...summary(shot), scene: shot.scene } });
  } catch (error) { return errResult(error); }
});
const telemetrySettingsSchema = z.object({ enabled: z.boolean().optional(), intervalSeconds: z.number().finite().min(.1).max(60).optional(), maxSamples: z.number().int().min(1).max(100000).optional() });
const inputQaSchema = z.object({ document: z.unknown(), compiledOps: z.unknown().optional(), target: z.object({ width: z.number().finite().positive().max(16384), height: z.number().finite().positive().max(16384) }).optional(), failOnWarnings: z.boolean().optional() });
registerTool("rbx_input_qa", { title: "Check touch and gamepad UI readiness", description: "Read-only static checks of a UiDocument at a target resolution. Reports unsupported or unresolved checks explicitly; does not simulate touch or gamepad input.", inputSchema: inputQaSchema.shape }, async args => {
  try { return textResult(runInputQa(args, args)); } catch (error) { return errResult(error); }
});
registerTool("rbx_playtest", { title: "Run bounded Studio keyboard and mouse tests", description: "Run ordered inputs and Luau assertions against an explicitly selected studioId through the configured official Studio MCP. Requires an already running test session. Releases held inputs on failure/cancellation; no touch or gamepad simulation.", inputSchema: { studioId: z.string().min(1).max(256), steps: z.array(z.unknown()).min(1).max(128), defaultTimeoutMs: z.number().int().min(1).max(300000).optional(), maxDurationMs: z.number().int().min(1).max(600000).optional() } }, async (args, extra) => {
  try { return textResult(await handlePlaytestRequest(args, { signal: extra.signal })); } catch (error) { return errResult(error); }
});
registerTool("rbx_telemetry", { title: "Configure and read test-session telemetry", description: "List/read local Studio test-session performance samples and custom analytics events; configure persisted test-only logging. Sampled Stats, not raw MicroProfiler traces.", inputSchema: { action: z.enum(["list", "read", "status", "configure"]).optional(), sessionId: z.string().min(1).max(96).optional(), ...telemetrySettingsSchema.shape } }, async args => {
  try {
    if (args.action === "status" || args.action === "configure") return textResult(await bridge.sendCommand("telemetry", { ...telemetrySettingsSchema.parse(args), action: args.action }, 12000));
    return textResult(args.sessionId ? summarizeTelemetry(await telemetryStore.read(args.sessionId)) : { sessions: await telemetryStore.sessions() });
  } catch (error) { return errResult(error); }
});
registerTool("rbx_game_scaffold", { title: "Generate player-data and purchase scaffolds", description: "Generate a versioned DataStore module or separate developer-product/gamepass flows from a shared game schema. Returns source for review and sync.", inputSchema: { kind: z.enum(["datastore", "monetization"]), schema: z.record(z.string(), z.unknown()) } }, async args => {
  try {
    const result = args.kind === "datastore" ? handleGenerateDataStore(args.schema) : handleGenerateMonetization(args.schema);
    return textResult({ ...result, saved: await saveGeneratedFiles("scaffolds", [{ name: `${args.kind}.json`, source: JSON.stringify(result, null, 2) }]) });
  } catch (error) { return errResult(error); }
});
registerTool("rbx_economy_simulate", { title: "Simulate game economy", description: "Run a bounded seeded simulation using the same currency, item and drop-table schema as the player-data scaffold.", inputSchema: { schema: z.record(z.string(), z.unknown()), options: z.record(z.string(), z.unknown()).optional() } }, async args => {
  try { return textResult(handleSimulateEconomy(args)); } catch (error) { return errResult(error); }
});
registerTool("rbx_react_preview", {
  title: "Preview React Lua stories in browser",
  description: "Run .story.luau modules in a browser-only Luau preview subset. No Studio calls. Pass source=hud with select/render to preview the shared HUD document as a generated React story; build/customize panels using rbx_ui or the embedded HUD builder on React Stories. HUD edits refresh the generated preview without modifying handwritten Luau. Missing uploaded images use labeled placeholders. For existing files, pass source=workspace and an absolute Synced root and service-relative story path. Later renders reuse selection and read fresh files. Returns a screenshot and fidelity diagnostics; effects, Roblox services and 3D require final Studio verification. state lists stories; select changes preview-only scalar controls. Use rbx_ui hudLayout for the intended target device before HUD positioning.",
  inputSchema: reactPreviewSchema.shape,
}, async args => {
  try {
    const result = await reactWorkspace.action(reactPreviewSchema.parse(args));
    if (result.image) { const { image, ...report } = result; return imageResult(image, JSON.stringify(report)); }
    const { bundle, ...metadata } = result;
    return textResult({ ...metadata, root: bundle?.root, stories: bundle?.stories ?? [], viewerUrl: `http://127.0.0.1:${VIEWER_PORT}/react.html` });
  } catch (error) { return errResult(error); }
});
const SYNC_REGION = z.union([
  z.object({ center: z.array(z.number()).length(3), radius: z.number().positive() }),
  z.object({ min: z.array(z.number()).length(3), max: z.array(z.number()).length(3) }),
]);

registerTool(
  "rbx_build",
  {
    title: "Build primitive",
    description:
      "Create a parametric build — prefer this over hand-writing geometry: every piece is z-fight- and gap-free by construction, with textured-material defaults. " +
      "Structure: 'slab' (one box), 'room' (walls+floor+ceiling, with door/window openings), 'stairs'. " +
      "Furniture: 'cabinet', 'table', 'shelf', 'bed', 'chair', 'sofa'/'armchair', 'desk', 'nightstand', 'dresser', 'wardrobe', 'fridge', 'stove', 'toilet', 'bathtub'. " +
      "Props: kind='prop' with either a `prop` preset or a custom `parts` list. " +
      "\n\nConventions that apply throughout: everything faces +Z. Furniture auto-sizes to real proportions when `size` is omitted, and is PARAMETRIC — each piece carries " +
      "Width/Height/Depth/Color attributes, and editing those in the Properties panel regenerates it in place. Storage pieces (cabinet/desk/nightstand/dresser/wardrobe/fridge/stove) " +
      "get real pull-out drawers and swing-out doors driven by a ProximityPrompt controller Script; chair/sofa/armchair get a sit-on Seat. " +
      "`csg:true` unions the static shell into one smooth solid (moving parts stay separate), and inside a prop each part may set `op:'union'|'subtract'|'intersect'` (`negate:true` aliases subtract) — that's how you get " +
      "genuinely hollow mugs/bowls and clipped shapes. CSG output is a final bake, no longer parametric. " +
      "\n\nReturns the model name and part count. Verify with rbx_qa, then capture (rbx_frame + the official screen_capture). Per-kind options are documented on the fields below.",
    inputSchema: {
      spec: BUILD_SPEC,
    },
  },
  async (a) => {
    try {
      // a.spec is validated against BUILD_SPEC by the MCP SDK before we get here, so
      // kind is guaranteed present — no need for the old kindless-spec check.
      return textResult(await bridge.sendCommand("build", a.spec, 60_000));
    } catch (e) {
      return errResult(e);
    }
  }
);

// --- Avatar: insert an outfit built in the browser Avatar Builder as a rig ----
registerTool(
  "rbx_avatar_insert",
  {
    title: "Insert avatar rig",
    description:
      "Insert a character rig assembled from avatar catalog assets (body parts, classic clothing, rigid and layered accessories, skin tone, scales) " +
      "via Players:CreateHumanoidModelFromDescriptionAsync. Build the outfit visually at http://localhost:" + VIEWER_PORT + "/avatar.html, or pass asset ids directly. " +
      "Studio must be able to fetch the assets; a few catalog items are account-restricted and will fail.",
    inputSchema: avatarInsertRequest.shape,
  },
  async (a) => run("avatar_insert", a, 120_000)
);

// --- Insert a marketplace/toolbox asset by id (no official insert_model needed) ---
registerTool("rbx_avatar_library", {
  title: "Edit Avatar workbench outfits",
  description: "List or save outfits in the Avatar page's shared saved-outfit library. Same-name saves replace the saved outfit, not unsaved browser edits. Refresh/load the outfit in Avatar; use rbx_avatar_insert only for explicit Studio insertion.",
  inputSchema: { action: z.enum(["list", "save"]), name: avatarSaveRequest.shape.name.optional(), outfit: avatarSaveRequest.shape.outfit.optional() },
}, async args => {
  try { return textResult(args.action === "list" ? { outfits: await avatarLibrary.list() } : { saved: await avatarLibrary.save({ name: args.name, outfit: args.outfit }) }); }
  catch (error) { return errResult(error); }
});
registerTool(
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
registerTool(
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
        .union([z.enum(THEME_NAMES as [string, ...string[]]), z.object({}).passthrough()])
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
registerTool(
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

// --- UI workbench: shared editable simulation + portable Studio publication ---
registerTool(
  "rbx_ui",
  {
    title: "Edit UI workbench",
    description:
      "Inspect and edit the shared declarative UI workbench, save/load portable documents, interact with its bounded preview state, render the actual browser UI, upload retained PNG/JPEG sources, or publish the current document to the selected Studio Edit plugin. Before positioning, use hudLayout(device,width,height) for reserved Roblox HUD rectangles and optional placement overlap checks. Avoid these by default; avoidDefaultHud=false requires an explicit user opt-out. state/document include guidance. These are preview estimates, not measured Roblox CoreGui bounds. " +
      "Mutating actions require expectedRevision from the latest snapshot. state/mutations return revision, preview state and history without echoing the document; use document for editable JSON or details=true for full responses. Export defaults to saved file metadata. State/document readbacks omit image bytes. A redacted document may be submitted again at the same document id and expectedRevision: retained source bytes are hydrated for matching image ids and mime types. New or mismatched documents must provide their own sources. importImage is MCP-only and accepts one explicitly chosen absolute local file. " +
      "Nodes support shape:{kind:rectangle|ellipse|triangle|diamond|star|polygon|path,points?,path?}, texture:{kind:image|checker|dots|stripes|diamonds|studs,image?,tint?,opacity?,size?,offset?,fit?}, rotation, opacity, clip, mask, locked, textStroke, dropShadow, highlight, and animations. Animation clips use {id,trigger:mount|show|hide|hover|press|state|action,sourceId?,stateKey?,stateValue?,delay?,repeat?,direction?,easing?,fill?,reducedMotion?,keyframes:[{time,values}]}; times start at zero, share properties, and are seconds. Tracks include offset/size vectors, rotation/opacity, RGB bg/color/strokeColor, strokeThickness/cornerRadius, textureOffset/textureOpacity and gradientRotation. Source/state/image references are validated; hide clips must finish. The inspector exposes these fields and a non-saving timeline preview. " +
      "publish uses the compiled UI runtime and document.initialState by default, not the current preview state; set includePreviewState=true only when that override is intentional. UI documents may declare connections:[{id,fromPanelId,toPanelId,triggerNodeId,hideStartingPanel}] for runtime panel transitions and positioning:{panelIds:string[]} for the shared positioning view. Positioning automatically derives layers from all connection chains; positioningLayers reports depths, with the deepest UI determining the total. importLibrary appends a saved HUD with collision-safe IDs and requires expectedRevision. Legacy importPositioning remains supported but is not needed in the viewer. MCP setDocument automatically records durable AI and Recent UI generation history; browser edits are not recorded. list exposes HUD and linked React items across My Library, AI Library, and Recent; use rbx_react_preview libraryLoad for React entries; Studio Play-mode publication is refused by the plugin. " +
      "exportReact generates React Lua source (a visual component plus a standalone React.useReducer demo wrapper, and by default a mount/unmount example) for the current supported document schema; it saves local source files without changing the document or uploading assets, and the output is a plain-text artifact that is never run on this server -- use it alongside export/publish, not instead of them. exportSettings/updateExportSettings hold only the browser/MCP's preselected default export format (json or react); this preference never mutates the document, runs a conversion, or affects publish, and is unrelated to the openCloud/creator upload settings.",
    inputSchema: {
      action: z.enum(["state", "document", "hudLayout", "positioningLayers", "interact", "setDocument", "setState", "reset", "undo", "redo", "restoreHistory", "save", "load", "deleteLibrary", "deleteImage", "importLibrary", "list", "listImages", "libraryImage", "reuseImage", "createCategory", "setCategory", "export", "exportReact", "exportSettings", "updateExportSettings", "importPositioning", "publish", "upload", "importImage", "render"]),
      details: z.boolean().optional().describe("Include full snapshots and inline export source. Default false; document always returns editable JSON, and saved exports are complete."),
      device: hudLayoutSchema.shape.device.optional().describe("hudLayout/state/document: target HUD device; default pc."),
      avoidDefaultHud: z.boolean().optional().describe("Default true. Set false only if the user explicitly says to ignore/replace Roblox HUD. ignoreInset does not opt out."),
      placements: hudLayoutSchema.shape.placements.optional().describe("hudLayout: optional full-screen pixel bounding boxes to check against reserved Roblox HUD regions."),
      expectedRevision: z.number().int().nonnegative().optional().describe("Required for every mutating action; use the revision from the latest state snapshot."),
      historyLabel: z.string().trim().min(1).max(120).optional().describe("setDocument: short label for the authoring history entry."),
      index: z.number().int().nonnegative().optional().describe("restoreHistory: history entry index."),
      document: z.object({}).passthrough().optional().describe("setDocument: UiDocument v1 with version,id,name,theme?,root,initialState,interactions,bindings,images,connections?,positioning?; connections are {id,fromPanelId,toPanelId,triggerNodeId,hideStartingPanel:boolean}; positioning is {panelIds:string[]} and is derived by importPositioning. Node ids are unique and image refs use image:<id>. Redacted current images may omit dataBase64."),
      nodeId: z.string().optional().describe("interact: target node id."),
      event: z.enum(["click", "input"]).optional().describe("interact: click or input."),
      value: z.union([z.string(), z.number(), z.boolean()]).optional().describe("interact: input value for an input action; document actions are set/increment/toggle and '$input' uses this value."),
      state: z.object({}).passthrough().optional().describe("setState: complete scalar preview state from the latest snapshot.state (including compiled panel visibility keys)."),
      name: z.string().optional().describe("save/createCategory or importImage: document/category/image name; createCategory requires a non-empty name."),
      id: z.string().optional().describe("load/setCategory/deleteLibrary: saved UI library item id; libraryImage/reuseImage: 64-character image SHA256 id."),
      bucket: z.enum(["my", "ai", "recent"]).optional().describe("list filter, save destination, or load/setCategory disambiguator. Required with deleteLibrary: moves the saved bundle to local trash without changing the open document or shared images. save accepts my or ai."),
      category: z.string().optional().describe("list/save/setCategory category; empty string is Uncategorized."),
      imageId: z.string().optional().describe("upload: portable image id."),
      path: z.string().optional().describe("importImage: absolute local PNG/JPEG path chosen by the user or agent."),
      autoUpload: z.boolean().optional().describe("importImage/publish: explicit override for persisted autoUploadImages."),
      includePreviewState: z.boolean().optional().describe("save/export/exportReact/publish: explicitly include current preview state; default false."),
      placeholderImages: z.boolean().optional().describe("exportReact: render a labeled gray placeholder for image:<id> refs missing an approved asset id, instead of blocking the export."),
      includeMountExample: z.boolean().optional().describe("exportReact: emit a <Name>.example.client.luau mount/unmount example alongside the component; default true."),
      includeStory: z.boolean().optional().describe("exportReact: include a .story.luau wrapper alongside the generated HUD component for React Stories; default false."),
      defaultExportFormat: z.enum(["json", "react"]).optional().describe("updateExportSettings: the browser/MCP's preselected export format. Preference only -- never mutates the document, runs a conversion, or affects publish."),
      width: z.number().int().min(256).max(1600).optional().describe("render width in pixels."),
      height: z.number().int().min(256).max(1600).optional().describe("render height in pixels."),
    },
  },
  async (a) => {
    try {
      const result = compactUiToolResult(a.action, await uiService.action(a as any, { allowLocalImport: true, includeImageData: false, source: "ai" }), a.details === true);
      if (a.action === "render") {
        return imageResult(result.imageBase64, `UI render at revision ${result.revision}; this is browser simulation only and has no Studio side effects.`);
      }
      if (a.action === "exportReact") {
        return textResult({ ...result, note: "React Lua source export. This is a generated artifact, not trusted executable input; it is never run on this server. Portable JSON export and native Send to Studio publication are unaffected." });
      }
      return textResult(result);
    } catch (e) {
      return errResult(e);
    }
  }
);

// --- lighting toggle for clear captures --------------------------------------
registerTool(
  "rbx_set_lighting",
  {
    title: "Set lighting",
    description: "Toggle scene lighting: 'day' for bright neutral capture, 'noir' to restore a dark moody look.",
    inputSchema: { mode: z.enum(["day", "noir"]) },
  },
  async (a) => run("set_lighting", { mode: a.mode })

);

// --- frame: compute camera coords WITHOUT moving the camera ------------------
registerTool(
  "rbx_frame",
  {
    title: "Frame coords (PRIMARY capture path)",
    description:
      "THE primary capture path. Compute camera_position + look_at_position framing a target's bbox, WITHOUT moving the camera, then feed them to the " +
      "official mcp__Roblox_Studio__screen_capture — a clean chrome-free shot that works even when Studio is BACKGROUNDED or MINIMIZED. " +
      "Use a named `view`, OR `azimuth`/`elevation` (degrees) for any angle — loop azimuths for a turntable, calling screen_capture each. " +
      "Prefer this for a plain screenshot; reach for rbx_view for guaranteed setup/teardown (isolate/cutaway/contrast) or a batched turntable.",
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
registerTool(
  "rbx_edit",
  {
    title: "Edit existing instance",
    description:
      "Modify an existing target in place (build -> see -> fix without raw Luau). Each edit is one undo step (rbx_undo / Ctrl+Z). " +
      "ops: move (delta or to), rotate (degrees about bbox center), scale (model: number factor; part: number or [x,y,z]), transform (absolute BasePart position/rotation/size), " +
      "recolor (color), material (name), anchor (anchored bool, default true — fixes qa unanchored), rename (name), delete, clone (offset + optional name). " +
      "Transforms apply to a Model as a whole; recolor/material apply to every BasePart under the target.",
    inputSchema: EDIT_ARGS,
  },
  async (a) => run("edit", a, 60_000)

);

// --- qa: geometric lint ------------------------------------------------------
registerTool(
  "rbx_qa",
  {
    title: "QA lint a build",
    description:
      "Geometric lint you can't eyeball: unanchored parts, duplicate-placed parts (same pos+size), deep interpenetrations, " +
      "Z-FIGHTS (coplanar/overlapping surfaces fighting over depth → the flicker), UNJOINED ASSEMBLY PIECES (a drawer front split from its tray, " +
      "a handle off its panel → 'X splits into N groups'), and part-budget warnings, plus the overall bounding box. " +
      "Pair fresh Mirror images with geometry/property readback for spatial verification. " +
      "fix=true auto-nudges each z-fighting part 0.06 off the shared plane (one undo step) — re-run to confirm. " +
      "fit=true adds heuristic cross-assembly fit hints. " +
      "contacts declares physical assemblies and required part-local attachment points: precise native box contacts ignore CanQuery/collision flags and replace inferred leaf grouping. " +
      "Check contacts.clean/coverage and separate queryEvidence; unsupported surfaces, incomplete snapshots and exhausted budgets stay unverified.",
    inputSchema: {
      target: z.string().optional().describe("Instance name to lint (searched recursively); defaults to Workspace."),
      fix: z.boolean().optional().describe("Auto-resolve z-fights by nudging coplanar parts 0.06 apart (one undo step)."),
      fit: z.boolean().optional().describe("Also report heuristic cross-assembly fit-gaps; verify intended clearance with Mirror and measurements."),
      region: SYNC_REGION.optional().describe("Limit QA to intersecting parts in a center/radius or min/max region; filtering happens before the 1200-part cap."),
      contacts: nativeContactOptionsSchema.optional().describe("Explicit exact native part paths; assemblies may include other declared assembly IDs. Required attachment endpoints are part-local XYZ. Checks unmeshed Part/Block geometry only; does not infer physics constraints or runtime behavior."),
    },
  },
  async (a) => {
    try {
      const result = await bridge.sendCommand("qa", { target: a.target, fix: a.fix ?? false, fit: a.fit ?? false, region: a.region, contactGeometry: a.contacts !== undefined }, 60_000);
      const scoped = requireRegionEcho(a.region, result);
      return textResult(a.contacts ? addNativeContactReport(scoped, a.contacts) : scoped);
    } catch (e) {
      return errResult(e);
    }
  }

);

// --- undo/redo Studio waypoints ----------------------------------------------
registerTool(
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

// --- terrain: the voxel layer BuildKit never had -----------------------------
// Terrain is a separate system from BaseParts; without this every hill/lake/cave fell
// back to raw execute_luau. Voxels are on a 4-stud grid, so regions snap outward.
registerTool(
  "rbx_terrain",
  {
    title: "Sculpt Roblox Terrain",
    description:
      "Fill / clear / repaint the voxel Terrain — ground, hills, water, caves. " +
      "mode 'fill' + shape block|ball|cylinder|wedge|region; 'clear' (a region, or ALL terrain when min/max omitted); " +
      "'paint' swaps one material for another inside a region. Materials: grass sand rock slate concrete brick sandstone mud " +
      "basalt ground crackedlava asphalt cobblestone ice leafygrass salt limestone pavement snow woodplanks water air. " +
      "Regions snap outward to Terrain's 4-stud voxel grid. Use this for ground/hills/water; use parts for built form.",
    inputSchema: {
      mode: z.enum(["fill", "clear", "paint"]).optional().describe("Default fill."),
      shape: z.enum(["block", "ball", "cylinder", "wedge", "region"]).optional().describe("fill shape. Default block."),
      material: z.string().optional().describe("Terrain material name. Default grass."),
      center: z.array(z.number()).length(3).optional().describe("block/ball/cylinder/wedge centre."),
      size: z.array(z.number()).length(3).optional().describe("block/wedge [x,y,z] size."),
      radius: z.number().optional().describe("ball/cylinder radius."),
      height: z.number().optional().describe("cylinder height."),
      rotation: z.array(z.number()).length(3).optional().describe("block/cylinder/wedge [rx,ry,rz] degrees."),
      min: z.array(z.number()).length(3).optional().describe("region/clear/paint lower corner."),
      max: z.array(z.number()).length(3).optional().describe("region/clear/paint upper corner."),
      from: z.string().optional().describe("paint: material to replace."),
      to: z.string().optional().describe("paint: material to replace it with."),
    },
  },
  async (a) => run("terrain", a, 60_000)
);

// --- collision groups --------------------------------------------------------
registerTool(
  "rbx_collision",
  {
    title: "Collision groups",
    description:
      "Register collision groups and assign parts to them, so scenery can stop blocking NPCs (or vice versa) " +
      "WITHOUT switching CanCollide off entirely. mode: list | create | delete | assign (target/targets/select) | " +
      "collidable (name + other + canCollide).",
    inputSchema: {
      mode: z.enum(["list", "create", "delete", "assign", "collidable"]).optional().describe("Default list."),
      name: z.string().optional().describe("Group name."),
      other: z.string().optional().describe("collidable: the second group."),
      canCollide: z.boolean().optional().describe("collidable: should the two groups collide."),
      target: z.string().optional().describe("assign: instance name."),
      targets: z.array(z.string()).optional().describe("assign: several instance names."),
      select: z.object({}).passthrough().optional().describe("assign: rbx_map-style filter."),
    },
  },
  async (a) => run("collision", a)
);

// --- sound -------------------------------------------------------------------
registerTool(
  "rbx_sound",
  {
    title: "Place sounds",
    description:
      "Add / remove / list Sounds. Parented to a BasePart it is positional 3D audio; with no target it lands in " +
      "SoundService as global ambience. soundId accepts a bare numeric id or an rbxassetid:// string.",
    inputSchema: {
      mode: z.enum(["add", "remove", "list"]).optional().describe("Default add."),
      target: z.string().optional().describe("Part/instance to host the sound. Omit = SoundService (global)."),
      soundId: z.union([z.number(), z.string()]).optional().describe("add: asset id."),
      name: z.string().optional().describe("Sound name (also filters remove)."),
      volume: z.number().optional().describe("0-10. Default 0.5."),
      looped: z.boolean().optional(),
      speed: z.number().optional().describe("PlaybackSpeed. Default 1."),
      rollOffMin: z.number().optional().describe("Positional: full-volume radius."),
      rollOffMax: z.number().optional().describe("Positional: silence radius."),
    },
  },
  async (a) => run("sound", a)
);

// --- physical constraints ----------------------------------------------------
registerTool(
  "rbx_constraint",
  {
    title: "Physical constraints (hinges, welds, motors)",
    description:
      "Create real physical joints — the articulation ProximityPrompt scripts can't do. kind: hinge | weld | motor | " +
      "spring | prismatic | ball | rope | rod. Attachment-based kinds accept offsetA/offsetB (local) and an `axis` " +
      "(hinge swings about it). hinge also takes limits+lower/upper, or motor+velocity/torque for a powered joint. " +
      "`weld` uses a WeldConstraint on the parts directly.",
    inputSchema: {
      mode: z.enum(["add", "remove", "list"]).optional().describe("Default add."),
      kind: z.string().optional().describe("hinge (default) | weld | motor | spring | prismatic | ball | rope | rod."),
      a: z.string().optional().describe("First BasePart name."),
      b: z.string().optional().describe("Second BasePart name."),
      offsetA: z.array(z.number()).length(3).optional().describe("Attachment offset inside a."),
      offsetB: z.array(z.number()).length(3).optional().describe("Attachment offset inside b."),
      axis: z.array(z.number()).length(3).optional().describe("Hinge/prismatic axis, e.g. [0,1,0] for a door."),
      limits: z.boolean().optional().describe("hinge: enable angle limits."),
      lower: z.number().optional().describe("hinge: LowerAngle degrees."),
      upper: z.number().optional().describe("hinge: UpperAngle degrees."),
      motor: z.boolean().optional().describe("hinge: drive it as a motor."),
      velocity: z.number().optional().describe("hinge motor: AngularVelocity."),
      torque: z.number().optional().describe("hinge motor: MotorMaxTorque."),
      name: z.string().optional(),
      target: z.string().optional().describe("remove/list: scope. Default workspace."),
    },
  },
  async (a) => run("constraint", a)
);

// --- batch: many build/edit ops as one undo step + one round trip -----------
// Batch op args are passthrough (each op is {action, args}) — validate build ops against
// the SAME spec schema rbx_build uses, so a malformed op (bad size, unknown kind) is
// rejected here with an actionable message + op index instead of reaching the plugin and
// throwing a cryptic error (or worse, silently building wrong geometry through the

registerTool(
  "rbx_batch",
  {
    title: "Batch build/edit (one undo)",
    description:
      "Run several build/edit ops in ONE call = one undo step + one round trip (place N props, multi-edit a model). " +
      "ops: [{action:'build'|'edit', args:{...}}] where for a build op args is the spec FIELDS DIRECTLY (e.g. {kind:'slab',center:[x,y,z],size:[w,h,d]}) — NOT wrapped in {spec:...} like rbx_build; prop parts may use op:'union'|'subtract'|'intersect' (negate:true aliases subtract); for an edit op args is exactly what rbx_edit takes. " +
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
    },
  },
  async (a) => {
    try {
      const validated = validateBatchOps(a.ops);
      return textResult(await bridge.sendCommand("batch", { ops: validated }, 120_000));
    } catch (e) {
      return errResult(e);
    }
  }
);

// --- stage: build ops previewed live in a browser BEFORE touching Studio -----
// Reuses validateBatchOps (same as rbx_batch) so a staged op is guaranteed byte-identical
// to what rbx_batch would send Studio — no separate translation step to drift out of sync.
type StagedOp = StageOp;
const stageSessions = new StageSessionRegistry();
const stageVisibility = new StageVisibilityStore();
const libraryStore = new LibraryStore(LIBRARY_DIR);
const meshImports = new MeshImportService(bridge, libraryStore);
const stageRenderer = new StageRenderer({
  viewerUrl: `http://127.0.0.1:${VIEWER_PORT}/stage.html`,
  maxPages: 6,
});
let stageReady = false;

type StageRuntime = StageLifetime & {
  id: string;
  state: StageState;
  manualOps: StageOp[];
  history: StageHistory;
  revision: number;
  dirty: boolean;
  committing: boolean;
  csgMax: number;
  clients: Set<import("node:http").ServerResponse>;
  ledger: ChangeLedger;
};

const stageRuntimes = new Map<string, StageRuntime>();
let latestGenerations: Parameters<StageState["setGenerations"]>[0] = [];

function stageRuntime(value?: unknown, initialization?: { mode: "empty" | "inherit"; generators?: string[] }): StageRuntime {
  const id = stageSessionId(value);
  const existing = stageRuntimes.get(id);
  if (existing) {
    stageSessions.lookup(id);
    return existing;
  }
  let state: StageState;
  try {
    state = stageSessions.get(id);
  } catch (error) {
    if (!(error instanceof Error) || !error.message.startsWith("maximum of")) throw error;
    const activity = new Map(stageSessions.list().map((session) => [session.id, session.lastActive]));
    const evict = [...stageRuntimes.values()]
      .filter(stageCanEvict)
      .sort((a, b) => (activity.get(a.id) ?? 0) - (activity.get(b.id) ?? 0))[0];
    if (!evict) throw new Error(`${error.message}; dirty drafts and active sessions are retained. Save an owned draft and explicitly close its session before retrying.`);
    stageRuntimes.delete(evict.id);
    stageSessions.remove(evict.id);
    state = stageSessions.get(id);
  }
  if (initialization) {
    try { stageVisibility.initialize(id, initialization.mode, initialization.generators); }
    catch (error) { stageSessions.remove(id); throw error; }
  }
  const runtime: StageRuntime = {
    ...createStageLifetime(),
    id,
    state,
    manualOps: [],
    history: new StageHistory(),
    revision: 0,
    dirty: false,
    committing: false,
    csgMax: 100,
    clients: new Set(),
    ledger: new ChangeLedger(50),
  };
  // Generator files are library sources, never live owners of placed geometry.
  // Inherit (including legacy visibility) takes a one-time editable snapshot.
  const sources = stageVisibility.apply(id, latestGenerations);
  setManualStage(runtime, sources.filter(source => source.enabled).flatMap(source => source.ops));
  runtime.state.setGenerations(sources.map(source => ({ ...source, enabled: false })));
  runtime.ledger.record(runtime.revision, runtime.instance, runtime.state.getOps());
  stageRuntimes.set(id, runtime);
  return runtime;
}

type StageBounds = { min: number[]; max: number[] };

function finiteVec3(value: unknown): number[] | null {
  if (!Array.isArray(value) || value.length !== 3) return null;
  const result = value.map(Number);
  return result.every(Number.isFinite) ? result : null;
}

function includeStageBounds(current: StageBounds | null, center: number[], size: number[]): StageBounds {
  const half = size.map((value) => Math.abs(value) / 2);
  const min = center.map((value, index) => value - half[index]);
  const max = center.map((value, index) => value + half[index]);
  if (!current) return { min, max };
  return {
    min: current.min.map((value, index) => Math.min(value, min[index])),
    max: current.max.map((value, index) => Math.max(value, max[index])),
  };
}

function stageOpBounds(op: StageOp): StageBounds | null {
  if (op.action !== "build") return null;
  const args = op.args;
  const center = finiteVec3(args.center);
  if (!center) return null;
  if (Array.isArray(args.parts)) {
    let bounds: StageBounds | null = null;
    for (const rawPart of args.parts) {
      if (!rawPart || typeof rawPart !== "object" || Array.isArray(rawPart)) continue;
      const part = rawPart as Record<string, unknown>;
      const size = finiteVec3(part.size);
      if (!size || size.some((value) => value <= 0)) continue;
      const offset = finiteVec3(part.pos) ?? [0, 0, 0];
      bounds = includeStageBounds(bounds, center.map((value, index) => value + offset[index]), size);
    }
    return bounds;
  }
  const size = finiteVec3(args.size);
  return size && size.every((value) => value > 0) ? includeStageBounds(null, center, size) : null;
}

function stageOpStatus(op: StageOp, index: number) {
  if (op.action !== "build") return { index, action: op.action, renderable: false, empty: false, bounds: null };
  const kind = typeof op.args.kind === "string" ? op.args.kind : undefined;
  const name = typeof op.args.name === "string" ? op.args.name : undefined;
  const hasParts = Array.isArray(op.args.parts) && op.args.parts.length > 0;
  const hasPreset = kind === "prop" && typeof op.args.prop === "string" && op.args.prop.trim() !== "";
  const empty = !kind || (kind === "prop" && !hasParts && !hasPreset);
  return {
    index,
    action: op.action,
    ...(typeof op.args.id === "string" ? { id: op.args.id } : {}),
    ...(kind ? { kind } : {}),
    ...(name ? { name } : {}),
    renderable: !empty,
    empty,
    bounds: stageOpBounds(op),
    ...(empty ? { reason: kind === "prop" ? "prop has no preset or parts" : "build has no kind" } : {}),
  };
}

function stageStatusSummary(stage: StageRuntime, detail = false) {
  const snapshot = stage.state.snapshot();
  const ops = snapshot.ops;
  const details = ops.map(stageOpStatus);
  const builds = details.filter((op) => op.action === "build");
  const knownBounds = builds.map((op) => op.bounds).filter((value): value is StageBounds => value !== null);
  const combined = knownBounds.reduce<StageBounds | null>((current, value) => includeStageBounds(current, value.min.map((n, i) => (n + value.max[i]) / 2), value.max.map((n, i) => n - value.min[i])), null);
  const history = stage.history.serialize();
  const historyPosition = history.history.findIndex((entry) => entry.current);
  const empty = details.filter((op) => op.empty);
  const bounds = combined
    ? {
        min: combined.min,
        max: combined.max,
        center: combined.min.map((value, index) => (value + combined.max[index]) / 2),
        size: combined.min.map((value, index) => combined.max[index] - value),
      }
    : null;
  return {
    session: stage.id,
    initialization: stageVisibility.initialization(stage.id),
    instance: stage.instance,
    revision: stage.revision,
    dirty: stage.dirty,
    activeOperations: stage.activeOperations,
    pending: {
      commit: stage.dirty,
      undo: historyPosition > 0,
      redo: historyPosition >= 0 && historyPosition < history.history.length - 1,
    },
    ops: {
      total: ops.length,
      builds: builds.length,
      edits: ops.length - builds.length,
      renderable: builds.filter((op) => op.renderable).length,
      empty: empty.length,
      emptyIndices: empty.slice(0, 20).map((op) => op.index),
      ...(empty.length > 20 ? { emptyIndicesTruncated: true } : {}),
      ...(detail ? { details } : {}),
    },
    generators: snapshot.generations.map((generation) => ({
      name: generation.name,
      enabled: generation.enabled,
      ops: generation.ops.length,
      ...(generation.error ? { error: generation.error } : {}),
    })),
    errors: snapshot.errors,
    bounds,
    boundsComplete: builds.every((op) => op.bounds !== null),
    history: { index: history.index, entries: history.history.length },
  };
}

function stageSnapshot(stage: StageRuntime) {
  return { ...stage.state.snapshot(), session: stage.id, instance: stage.instance, revision: stage.revision };
}

function identityValue(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(identityValue);
  if (!value || typeof value !== "object") return value;
  const result: Record<string, unknown> = {};
  for (const [key, item] of Object.entries(value as Record<string, unknown>)) {
    if (key !== "id") result[key] = identityValue(item);
  }
  return result;
}

function identityKey(value: unknown): string {
  return JSON.stringify(identityValue(value));
}

// Generator source files generally do not carry IDs. Reconcile a refresh with the
// previous canonical generation by semantic/name or unchanged content before filling
// genuinely new IDs; never reuse an ID merely because an item moved to the same index.
function carryStageIds(nextOps: readonly StageOp[], previousOps: readonly StageOp[] = []): StageOp[] {
  const next = structuredClone(nextOps);
  const previous = structuredClone(previousOps);
  const unused = new Set(previous.map((_, index) => index));
  const uniqueMatch = (value: unknown, candidates: readonly unknown[]) => {
    const matches = candidates.map((candidate, index) => ({ candidate, index })).filter(({ candidate, index }) => unused.has(index) && identityKey(candidate) === identityKey(value));
    return matches.length === 1 ? matches[0].index : undefined;
  };
  next.forEach((op, opIndex) => {
    let matchedOpIndex: number | undefined;
    if (typeof op.args.id !== "string" || op.args.id.trim() === "") {
      const semantic = typeof op.args.name === "string" && op.args.name.trim()
        ? previous.map((item) => ({ action: item.action, kind: item.args.kind, name: item.args.name, parent: item.args.parent }))
        : [];
      let match = semantic.length
        ? semantic.map((item, index) => ({ item, index })).filter(({ item, index }) => unused.has(index) && identityKey(item) === identityKey({ action: op.action, kind: op.args.kind, name: op.args.name, parent: op.args.parent }))
        : [];
      matchedOpIndex = match.length === 1 ? match[0].index : uniqueMatch(op, previous);
      if (matchedOpIndex !== undefined) {
        op.args.id = previous[matchedOpIndex].args.id;
        unused.delete(matchedOpIndex);
      }
    } else {
      const existing = previous.findIndex((item) => item.args.id === op.args.id);
      if (existing >= 0) {
        matchedOpIndex = existing;
        unused.delete(existing);
      }
    }
    const oldOp = matchedOpIndex === undefined ? undefined : previous[matchedOpIndex];
    if (!Array.isArray(op.args.parts) || !Array.isArray(oldOp?.args.parts)) return;
    const oldParts = oldOp.args.parts as unknown[];
    const oldUnused = new Set(oldParts.map((_, index) => index));
    for (const rawPart of (op.args.parts as unknown[])) {
      if (!rawPart || typeof rawPart !== "object" || Array.isArray(rawPart)) continue;
      const part = rawPart as Record<string, unknown>;
      if (typeof part.id === "string" && part.id.trim() !== "") {
        const existing = oldParts.findIndex((old) => old && typeof old === "object" && !Array.isArray(old) && (old as Record<string, unknown>).id === part.id);
        if (existing >= 0) oldUnused.delete(existing);
        continue;
      }
      const named = typeof part.name === "string" && part.name.trim()
        ? oldParts.map((old) => (old && typeof old === "object" && !Array.isArray(old) ? { name: (old as Record<string, unknown>).name } : {}))
        : [];
      const matches = named.length
        ? named.map((item, index) => ({ item, index })).filter(({ item, index }) => oldUnused.has(index) && identityKey(item) === identityKey({ name: part.name }))
        : oldParts.map((old, index) => ({ old, index })).filter(({ old, index }) => oldUnused.has(index) && identityKey(old) === identityKey(part));
      const matched = matches.length === 1 ? matches[0].index : undefined;
      if (matched !== undefined) {
        const old = oldParts[matched] as Record<string, unknown>;
        if (typeof old.id === "string" && old.id.trim() !== "") part.id = old.id;
        oldUnused.delete(matched);
      }
    }
  });
  return ensureStageIds(next);
}

function stageRefIds(ops: readonly StageOp[]): Set<string> {
  const ids = new Set<string>();
  for (const op of ops) {
    if (typeof op.args.id === "string") ids.add(op.args.id);
    if (Array.isArray(op.args.parts)) for (const part of op.args.parts) {
      if (part && typeof part === "object" && !Array.isArray(part) && typeof (part as Record<string, unknown>).id === "string") ids.add((part as Record<string, unknown>).id as string);
    }
  }
  return ids;
}

function remapStageIdCollisions(ops: readonly StageOp[], reserved: Set<string>): StageOp[] {
  const next = structuredClone(ops);
  const used = new Set(reserved);
  const remapped = new Map<string, string>();
  const take = (owner: Record<string, unknown>) => {
    if (typeof owner.id !== "string" || owner.id.trim() === "") return;
    if (used.has(owner.id)) {
      const oldId = owner.id;
      let replacement = randomUUID();
      while (used.has(replacement)) replacement = randomUUID();
      owner.id = replacement;
      used.add(replacement);
      remapped.set(oldId, replacement);
      return;
    }
    used.add(owner.id);
  };
  for (const op of next) {
    take(op.args);
    if (Array.isArray(op.args.parts)) for (const part of op.args.parts) {
      if (part && typeof part === "object" && !Array.isArray(part)) take(part as Record<string, unknown>);
    }
  }
  if (remapped.size) {
    const owners = next.flatMap((op) => [op.args, ...(Array.isArray(op.args.parts) ? op.args.parts : [])]);
    for (const owner of owners) {
      if (!owner || typeof owner !== "object" || Array.isArray(owner)) continue;
      const connections = (owner as Record<string, unknown>).connections;
      if (!Array.isArray(connections)) continue;
      for (const rule of connections) {
        if (!rule || typeof rule !== "object" || Array.isArray(rule)) continue;
        for (const side of ["a", "b"]) {
          const endpoint = (rule as Record<string, unknown>)[side];
          if (!endpoint || typeof endpoint !== "object" || Array.isArray(endpoint)) continue;
          const id = (endpoint as Record<string, unknown>).part;
          const replacement = typeof id === "string" ? remapped.get(id) : undefined;
          if (replacement) (endpoint as Record<string, unknown>).part = replacement;
        }
      }
    }
  }
  return ensureStageIds(next);
}

function appendManualStageOps(stage: StageRuntime, incoming: readonly StageOp[]): StageOp[] {
  const copied = remapStageIdCollisions(incoming, stageRefIds(stage.state.getOps()));
  return [...stage.manualOps, ...copied];
}

function stageItemCount(ops: readonly StageOp[]): number {
  return ops.length + ops.reduce((total, op) => total + (Array.isArray(op.args.parts) ? op.args.parts.length : 0), 0);
}

function captureStageEdit(stage: StageRuntime): StageEditState {
  const enabled: Record<string, boolean> = {};
  for (const generation of stage.state.snapshot().generations) enabled[generation.name] = generation.enabled;
  return { manualOps: structuredClone(stage.manualOps), enabled };
}

function setManualStage(stage: StageRuntime, ops: StageOp[]) {
  stage.manualOps = structuredClone(ensureStageIds(normalizeStageConnections(ops)));
  stage.state.clearManual();
  stage.state.appendManual(stage.manualOps);
}

function restoreStageEdit(stage: StageRuntime, state: StageEditState) {
  setManualStage(stage, state.manualOps);
  for (const generation of stage.state.snapshot().generations) {
    const enabled = state.enabled[generation.name];
    if (typeof enabled === "boolean") stage.state.setGenerationEnabled(generation.name, enabled);
  }
}

function mutateStage(stage: StageRuntime, change: () => void, label = "Stage edit", recordHistory = true): boolean {
  const before = captureStageEdit(stage);
  try {
    change();
    const after = captureStageEdit(stage);
    stageVisibility.commit(stage.id, after.enabled);
    return recordHistory ? stage.history.record(before, after, label) : JSON.stringify(before) !== JSON.stringify(after);
  } catch (error) {
    restoreStageEdit(stage, before);
    throw error;
  }
}

function parseStageOps(value: unknown): StageOp[] {
  if (!Array.isArray(value)) throw new Error("stage ops must be an array");
  const raw = value.map((op, index) => {
    if (!op || typeof op !== "object" || Array.isArray(op)) throw new Error(`stage op ${index + 1} must be an object`);
    const item = op as Record<string, unknown>;
    if (item.action !== "build" && item.action !== "edit") throw new Error(`stage op ${index + 1} has an invalid action`);
    if (!item.args || typeof item.args !== "object" || Array.isArray(item.args)) throw new Error(`stage op ${index + 1} args must be an object`);
    return { action: item.action, args: item.args as Record<string, unknown> } as StagedOp;
  });
  const parts = raw.reduce((total, op) => total + (Array.isArray(op.args.parts) ? op.args.parts.length : 0), 0);
  if (raw.length + parts > MAX_STAGE_ITEMS) throw new Error(`stage ops exceed the ${MAX_STAGE_ITEMS}-item cap`);
  return ensureStageIds(normalizeStageConnections(validateBatchOps(raw).map((op) => ({ action: op.action, args: { ...(op.args as Record<string, unknown>) } }))));
}

function applyStageAgentResult(stage: StageRuntime, result: StageAgentPatchResult, label = "Stage agent patch"): boolean {
  const snapshot = stage.state.snapshot();
  const visibleOwners: (string | null)[] = [];
  const generationOps = new Map<string, StageOp[]>();
  for (const generation of snapshot.generations) {
    if (!generation.enabled) continue;
    const ops = parseStageOps(generation.ops);
    generationOps.set(generation.name, ops);
    for (const _op of ops) visibleOwners.push(generation.name);
  }
  for (const _op of snapshot.ops.slice(visibleOwners.length)) visibleOwners.push(null);
  const promotedOwners = new Set<string>();
  for (const index of result.affectedIndices) {
    const owner = visibleOwners[index];
    if (owner !== null && owner !== undefined) promotedOwners.add(owner);
  }
  const nextById = new Map<string, StageOp>();
  for (const op of result.ops) if (typeof op.args.id === "string") nextById.set(op.args.id, op);
  const currentManual = snapshot.ops.slice(visibleOwners.filter((owner) => owner !== null).length);
  const promoted: StageOp[] = [];
  for (const [name, ops] of generationOps) {
    if (!promotedOwners.has(name)) continue;
    for (const op of ops) {
      const id = op.args.id;
      if (typeof id === "string") {
        const next = nextById.get(id);
        if (next) promoted.push(next);
      }
    }
  }
  const nextManual = [...promoted];
  for (const op of currentManual) {
    const id = op.args.id;
    if (typeof id === "string") {
      const next = nextById.get(id);
      if (next) nextManual.push(next);
    }
  }
  return mutateStage(stage, () => {
    for (const owner of promotedOwners) stage.state.setGenerationEnabled(owner, false);
    setManualStage(stage, nextManual);
  }, label);
}

function applyStageAgentRequest(stage: StageRuntime, request: {
  expectedRevision: number;
  expectedInstance: string;
  patches: StageAgentPatch[];
}, label = "Stage agent patch", details = false) {
  const result = applyStageAgentPatch(stage.state.getOps(), request, { revision: stage.revision, instance: stage.instance });
  const changed = applyStageAgentResult(stage, result, label);
  if (changed) broadcastStage(stage);
  return {
    changedIds: result.changedIds,
    affectedOpIndices: result.affectedIndices,
    revision: stage.revision,
    instance: stage.instance,
    changed,
    ...(details ? { ops: result.ops } : {}),
  };
}

// Stage-wide CSG part budget, settable from the viewer. An op that names its own csgMax
// keeps it — the per-op value always wins over the global default.
function applyCsgMax(stage: StageRuntime, ops: StageOp[]): StageOp[] {
  return ops.map((op) => {
    if (op.action !== "build") return op;
    const args = op.args as Record<string, unknown>;
    if (!args?.csg || args.csgMax !== undefined) return op;
    return { action: op.action, args: { ...args, csgMax: stage.csgMax } };
  });
}

const commitReviews = new StageCommitReviews();
type CommitInput = StageCommitOptions & { action?: "preview" | "commit"; reviewToken?: string; instanceEpoch?: string; expectedRevision?: number };

async function commitStage(stage: StageRuntime, origin: "user" | "ai", options: CommitInput): Promise<unknown> {
  if (stage.committing) throw new Error("A commit is already in progress for this session");
  if (stage.state.snapshot().generations.some(g => g.enabled && g.error)) throw new Error("Enabled generators have errors; repair them before reviewing a commit");
  if (options.expectedRevision !== stage.revision || options.instanceEpoch !== stage.instance) throw new Error("Commit requires the current expectedRevision and instanceEpoch from Stage status");
  const ops = applyCsgMax(stage, stage.state.getOps());
  const request = prepareStageCommit(ops, { ...options, expectedExisting: options.expectedExisting ?? options.mode === "update-existing" });
  const commitRevision = stage.revision;
  const generators = stage.state.snapshot().generations.filter(g => g.enabled).map(g => g.name).sort();
  const target = await bridge.resolveEditTarget();
  if (stage.revision !== commitRevision) throw new Error("Stage changed while resolving the Studio target; review again");
  if (options.action === "preview") {
    const native = await bridge.sendCommand("stage_commit", { ...request, preview: true }, 30_000, "edit", target.sessionId) as any;
    if (stage.revision !== commitRevision) throw new Error("Stage changed during commit preview; review again");
    if (typeof native?.targetToken !== "string" || typeof native?.root?.name !== "string") throw new Error("Loaded plugin does not support guarded commit previews; rebuild and reload it");
    request.rootName = native.root.name;
    const review = commitReviews.create({ session: stage.id, instanceEpoch: stage.instance, expectedRevision: commitRevision, target, targetToken: native.targetToken, request, generators });
    const { request: reviewed, targetToken, ...summary } = review;
    return { action: "preview", ...summary, mode: reviewed.mode, buildId: reviewed.buildId, rootName: reviewed.rootName, expectedExisting: reviewed.expectedExisting, root: native.root, ops: reviewed.ops.length, replacementScope: "complete owned payload of this managed Workspace root; unrelated siblings remain", rollback: "temporary transaction recovery, not a permanent archive" };
  }
  const review = commitReviews.consume(options.reviewToken, { session: stage.id, instanceEpoch: stage.instance, expectedRevision: commitRevision, target, request, generators });
  stage.committing = true;
  try {
    const result = await bridge.sendCommand("stage_commit", { ...request, targetToken: review.targetToken }, 120_000, "edit", target.sessionId);
    const recent = await saveRecentGeneration(`stage-${new Date().toISOString().replace(/[:.]/g, "-")}`, ops, origin);
    if (stage.revision === commitRevision) stage.dirty = false;
    return { result, recent, mode: request.mode, buildId: request.buildId, payloadDigest: review.payloadDigest, target, revision: commitRevision };
  } finally { stage.committing = false; }
}

async function saveRecentGeneration(name: string, ops: StageOp[], origin: "user" | "ai") {
  const entry = await libraryStore.save({
    name,
    ops,
    origin,
    kind: "recent",
    filename: `recent-${randomUUID()}`,
  });
  return { ...entry, id: entry.file };
}

const liveClients = new Set<import("node:http").ServerResponse>();
function liveBroadcast(event: string, data: unknown) {
  const chunk = `event: ${event}\ndata: ${JSON.stringify(data)}\n\n`;
  for (const res of liveClients) {
    if (res.writableEnded) {
      liveClients.delete(res);
      continue;
    }
    res.write(chunk);
  }
}
function broadcastStage(stage: StageRuntime, artifactChanged = true) {
  if (advanceStageRevision(stage, artifactChanged, stageReady)) {
    stage.ledger.record(stage.revision, stage.instance, stage.state.getOps());
  }
  const send = (event: string, data: unknown) => {
    const chunk = `event: ${event}\ndata: ${JSON.stringify(data)}\n\n`;
    for (const res of stage.clients) {
      if (res.writableEnded) stage.clients.delete(res);
      else res.write(chunk);
    }
  };
  send("stage-sync", stageSnapshot(stage));
  send("stage-history", stage.history.serialize());
}

const generatorWatcher = new GeneratorWatcher(GENERATORS_DIR, {
  onChange: (states) => {
    if (shutdownStarted) return;
    latestGenerations = states.map((generation) => {
      const previous = latestGenerations.find((item) => item.name === generation.name);
      return { ...generation, ops: carryStageIds(generation.ops, previous?.ops) };
    });
    for (const stage of stageRuntimes.values()) {
      const artifactChanged = refreshStageGenerations(stage.state, latestGenerations.map(source => ({ ...source, enabled: false })));
      broadcastStage(stage, artifactChanged);
    }
  },
  onError: (error) => { if (!shutdownStarted) console.error("[buildkit] generator watcher error:", error); },
});

type AppliedMapState = {
  rules: MapPlacementRule[];
  lastApply: string;
  result: unknown;
};

const mapStates = new Map<string, MapFileState>();
const appliedMaps = new Map<string, AppliedMapState>();
let mapAutoApply = false;
let mapApplyTail: Promise<void> = Promise.resolve();

type GroundTargetState = {
  target: string;
  name: string;
  class: string;
  place: string | null;
};

let currentGroundTarget: GroundTargetState | null = null;

function groundTargetName(value: unknown): string {
  if (typeof value !== "string" || !value.trim()) throw new Error("ground target must be a non-empty instance path or name");
  const target = value.trim();
  if (target.length > 512) throw new Error("ground target is too long");
  return target;
}

async function validateGroundTarget(value: unknown): Promise<GroundTargetState> {
  const requested = groundTargetName(value);
  const description = await bridge.sendCommand("describe", { target: requested, depth: 0 }, 30_000);
  if (!description || typeof description !== "object") throw new Error("ground target describe returned no instance");
  const detail = description as Record<string, unknown>;
  const isBasePart = detail.isBasePart === true || detail.anchored !== undefined;
  const isModel = detail.isModel === true || detail.class === "Model";
  if (!isBasePart && !isModel) throw new Error("ground target must be a BasePart or Model with geometry");
  if (detail.hasGeometry === false) throw new Error("ground target must contain geometry");
  if (typeof detail.name !== "string" || typeof detail.class !== "string") throw new Error("ground target describe returned an invalid instance");
  return {
    target: typeof detail.path === "string" && detail.path ? detail.path : requested,
    name: detail.name,
    class: detail.class,
    place: bridge.getActivePlace(),
  };
}

function groundTargetStatus() {
  if (currentGroundTarget) {
    const storedPlace = currentGroundTarget.place?.trim().toLowerCase() ?? null;
    const activePlace = bridge.getActivePlace()?.trim().toLowerCase() ?? null;
    if (storedPlace !== activePlace) currentGroundTarget = null;
  }
  return { groundTarget: currentGroundTarget };
}

async function groundTargetAction(mode: unknown, target?: unknown) {
  if (mode === "get") return { mode, ...groundTargetStatus() };
  if (mode === "clear") {
    currentGroundTarget = null;
    return { mode, ...groundTargetStatus() };
  }
  if (mode !== "set") throw new Error("ground target mode must be set, clear, or get");
  const next = await validateGroundTarget(target);
  currentGroundTarget = next;
  return { mode, ...groundTargetStatus() };
}

function mapHasChanges(diff: ReturnType<typeof diffMapRules>) {
  return diff.added + diff.changed + diff.removed > 0;
}

function mapStatusSummary() {
  return {
    directory: MAPS_DIR,
    autoApply: mapAutoApply,
    ...groundTargetStatus(),
    maps: [...mapStates.values()].map((state) => {
      const applied = appliedMaps.get(state.name);
      const diff = diffMapRules(applied?.rules ?? [], state.rules);
      return {
        name: state.name,
        rules: state.rules.length,
        ...(state.error ? { error: state.error } : {}),
        applied: !!applied,
        ...(applied ? { lastApply: applied.lastApply } : {}),
        pending: mapHasChanges(diff),
      };
    }),
  };
}

function queueMapApply<T>(work: () => Promise<T>): Promise<T> {
  if (shutdownStarted) return Promise.reject(new Error("BuildKit shutdown requested"));
  const request = mapApplyTail.then(work, work);
  mapApplyTail = request.then(() => undefined, () => undefined);
  return request;
}

async function applyMapFile(name: string, rules: readonly MapPlacementRule[]) {
  return queueMapApply(async () => {
    const previous = appliedMaps.get(name)?.rules ?? [];
    const nextRules = structuredClone(rules) as MapPlacementRule[];
    const groundTarget = groundTargetStatus().groundTarget;
    const diff = diffMapRules(previous, nextRules);
    const checkpointName = `BuildKitMap_${name.replace(/[^A-Za-z0-9_.-]/g, "_")}_${Date.now()}`;
    await bridge.sendCommand("checkpoint", { mode: "save", name: checkpointName, target: "Workspace" }, 60_000);
    const result = await bridge.sendCommand("map_apply", {
      map: name,
      rules: nextRules,
      groundTarget: groundTarget?.target ?? null,
    }, 120_000);
    appliedMaps.set(name, { rules: nextRules, lastApply: new Date().toISOString(), result });
    liveBroadcast("map-sync", mapStatusSummary());
    return { ok: true, file: name, diff, groundTarget, result };
  });
}

function mapNameFromInput(value: unknown): string {
  if (typeof value === "string" && value.trim()) {
    const name = value.trim();
    if (!mapStates.has(name)) throw new Error(`map file not found: ${name}`);
    return name;
  }
  const names = [...mapStates.keys()];
  if (names.length === 0) throw new Error(`no map files in ${MAPS_DIR}`);
  if (names.length !== 1) throw new Error("map file is required when more than one map/*.js file exists");
  return names[0];
}

async function applyCurrentMap(name: string) {
  const state = mapStates.get(name);
  if (!state) throw new Error(`map file not found: ${name}`);
  if (state.error) throw new Error(state.error);
  return applyMapFile(name, state.rules);
}

async function autoApplyMaps(states: MapFileState[], removed: string[]) {
  if (shutdownStarted || !mapAutoApply) return;
  for (const state of states) {
    if (state.error) continue;
    const previous = appliedMaps.get(state.name)?.rules ?? [];
    if (appliedMaps.has(state.name) && !mapHasChanges(diffMapRules(previous, state.rules))) continue;
    await applyMapFile(state.name, state.rules);
  }
  for (const name of removed) {
    if (appliedMaps.has(name)) await applyMapFile(name, []);
  }
}

const mapWatcher = new MapWatcher(MAPS_DIR, {
  onChange: async (states, removed) => {
    if (shutdownStarted) return;
    mapStates.clear();
    for (const state of states) mapStates.set(state.name, state);
    liveBroadcast("map-sync", mapStatusSummary());
    await autoApplyMaps(states, removed);
  },
  onError: (error) => { if (!shutdownStarted) console.error("[buildkit] map watcher error:", error); },
});

registerTool(
  "rbx_map_status",
  {
    title: "Read declarative map status",
    description: "List repo-local map/*.js files, rule counts, parse errors, pending changes, and the explicit auto-apply state.",
    inputSchema: {},
  },
  async () => textResult(mapStatusSummary()),
);

registerTool(
  "rbx_map_apply",
  {
    title: "Apply one declarative map",
    description: "Checkpoint Studio, then replace this map file's owned MapPlacements groups in one recorded operation. Omit file only when exactly one map file exists.",
    inputSchema: { file: z.string().min(1).optional().describe("map/*.js filename; omit only when there is one map file") },
  },
  async (args) => {
    try {
      return textResult(await applyCurrentMap(mapNameFromInput(args.file)));
    } catch (error) {
      return errResult(error);
    }
  },
);

registerTool(
  "rbx_map_auto_apply",
  {
    title: "Toggle declarative map auto-apply",
    description: "Explicitly enable or disable applying valid map/*.js edits as they are saved. Defaults OFF; enabling applies current valid maps once.",
    inputSchema: { enabled: z.boolean().describe("true enables the file watcher to apply valid map edits") },
  },
  async (args) => {
    try {
      mapAutoApply = args.enabled;
      if (mapAutoApply) await autoApplyMaps([...mapStates.values()], []);
      return textResult(mapStatusSummary());
    } catch (error) {
      return errResult(error);
    }
  },
);

registerTool(
  "rbx_ground_part",
  {
    title: "Set the map ground target",
    description: "Set, clear, or read the in-memory BasePart/Model used by grounded rbx_place and map placements. Setting validates the target through Studio's describe route; it is cleared by restarting this bridge.",
    inputSchema: z.object({
      mode: z.enum(["set", "clear", "get"]),
      target: z.string().min(1).max(512).optional().describe("set: full instance path preferred; an unambiguous instance name is also accepted."),
    }).superRefine((args, ctx) => {
      if (args.mode === "set" && args.target === undefined) {
        ctx.addIssue({ code: "custom", path: ["target"], message: "set requires target" });
      }
      if (args.mode !== "set" && args.target !== undefined) {
        ctx.addIssue({ code: "custom", path: ["target"], message: "target is only valid with mode='set'" });
      }
    }),
  },
  async (args) => {
    try {
      return textResult(await groundTargetAction(args.mode, args.target));
    } catch (error) {
      return errResult(error);
    }
  },
);

function conformanceProfileFile(value: unknown): { name: string; path: string } {
  if (typeof value !== "string") throw new Error("profile must be a safe name");
  const name = value.trim();
  if (!/^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/.test(name)) {
    throw new Error("profile must be a safe name (letters, numbers, ., _ and - only)");
  }
  const profilePath = path.resolve(PROFILES_DIR, `${name}.json`);
  const relative = path.relative(PROFILES_DIR, profilePath);
  if (relative === ".." || relative.startsWith(`..${path.sep}`) || path.isAbsolute(relative)) {
    throw new Error("profile path must stay inside the repo-local profiles directory");
  }
  return { name, path: profilePath };
}

function conformanceSummary(profile: ConformanceProfile) {
  return {
    coverage: profile.coverage,
    incomplete: profile.incomplete,
    partCount: profile.partCount,
    capturedPartCount: profile.capturedPartCount,
    bounds: profile.bounds,
  };
}

async function freshConformanceSnapshot(target: string | undefined, maxParts: number | undefined) {
  const scope = normalizeSyncScope({ target, lod: "parts", maxParts });
  const dump = await bridge.sendCommand("scene_dump", scope, 30_000) as SceneDump;
  return { dump, profile: createConformanceProfile(dump) };
}

async function readConformanceProfile(value: unknown) {
  const file = conformanceProfileFile(value);
  const raw = await readFile(file.path, "utf8");
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    throw new Error(`profile '${file.name}' is not valid JSON`);
  }
  return { ...file, profile: validateConformanceProfile(parsed) };
}

const CONFORMANCE_TOLERANCE = z.union([
  z.number().nonnegative(),
  z.object({
    partCount: z.number().nonnegative().optional(),
    bounds: z.number().nonnegative().optional(),
    materialShare: z.number().nonnegative().optional(),
    classCount: z.number().nonnegative().optional(),
    part: z.number().nonnegative().optional(),
  }),
]);

registerTool(
  "rbx_conformance",
  {
    title: "Capture or check a scene conformance profile",
    description:
      "Capture a fresh bounded Studio scene profile into repo-local profiles/, or check a fresh scene against a saved profile or a second live target. " +
      "Checks are never clean when either snapshot is truncated or missing.",
    inputSchema: {
      mode: z.enum(["capture", "check"]).describe("capture saves a profile; check compares a fresh scene"),
      target: z.string().min(1).optional().describe("Actual scene target; omit for Workspace."),
      referenceTarget: z.string().min(1).optional().describe("Live reference target for check mode; mutually exclusive with profile."),
      profile: z.string().min(1).optional().describe("Safe repo-local profile name, without .json."),
      maxParts: z.number().int().min(1).max(MAX_SYNC_PARTS).optional().describe("Maximum parts read per snapshot (cap 20000; default 800)."),
      tolerance: CONFORMANCE_TOLERANCE.optional().describe("One non-negative tolerance, or per-metric tolerances."),
    },
  },
  async (args) => {
    try {
      if (args.mode === "capture") {
        const file = conformanceProfileFile(args.profile);
        const current = await freshConformanceSnapshot(args.target, args.maxParts);
        await mkdir(PROFILES_DIR, { recursive: true });
        await writeAtomicFile(file.path, serializeConformanceProfile(current.profile));
        return textResult({ mode: "capture", profile: file.name, path: file.path, ...conformanceSummary(current.profile) });
      }

      const hasProfile = args.profile !== undefined;
      const hasReferenceTarget = args.referenceTarget !== undefined;
      if (hasProfile === hasReferenceTarget) {
        throw new Error("check mode requires exactly one of profile or referenceTarget");
      }

      const current = await freshConformanceSnapshot(args.target, args.maxParts);
      const reference = hasProfile
        ? await readConformanceProfile(args.profile)
        : { name: args.referenceTarget, profile: (await freshConformanceSnapshot(args.referenceTarget, args.maxParts)).profile };
      const report = compareConformance(current.profile, reference.profile, { tolerance: args.tolerance });
      return textResult({
        mode: "check",
        ...(hasProfile ? { profile: reference.name } : { referenceTarget: reference.name }),
        actual: conformanceSummary(current.profile),
        reference: conformanceSummary(reference.profile),
        report,
      });
    } catch (error) {
      return errResult(error);
    }
  },
);

function libraryEntrySummary(entry: LibraryEntry) {
  const { ops, preview, ...metadata } = entry;
  return {
    ...metadata,
    opCount: ops.length,
    partCount: ops.reduce((n, op) => n + (Array.isArray(op.args.parts) ? op.args.parts.length : 0), 0),
    hasPreview: !!preview,
    socketCount: entry.sockets?.length ?? 0,
    ...(entry.sockets?.length ? { socketNames: entry.sockets.slice(0, 50).map((socket) => socket.name), ...(entry.sockets.length > 50 ? { socketNamesTruncated: true } : {}) } : {}),
  };
}

const stageSocketSchema = z.object({
  name: z.string().min(1).max(64),
  pos: z.array(z.number().finite()).length(3),
  rot: z.array(z.number().finite()).length(3),
});
const stageSocketTransformSchema = z.object({
  position: z.array(z.number().finite()).length(3),
  rotation: z.array(z.number().finite()).length(3),
});

registerTool(
  "rbx_library_save",
  {
    title: "Save staged prop ops to the AI library",
    description: "Save an independent prop snapshot without touching Studio or placed copies. New saves never replace an existing file. To explicitly update a saved My Library item, pass its exact overwriteFile from rbx_library_list; its name/category are preserved. detail:true includes full ops and preview.",
    inputSchema: {
      name: z.string().min(1),
      overwriteFile: z.string().min(1).max(256).optional().describe("Explicitly replace this existing My Library snapshot with ops; does not change placed objects or generator code."),
      ops: z.array(z.object({ action: z.enum(["build", "edit"]), args: z.object({}).passthrough() })),
      sockets: z.array(z.object({
        name: z.string().min(1).max(64),
        pos: z.array(z.number().finite()).length(3),
        rot: z.array(z.number().finite()).length(3),
      })).max(50).optional().describe("Optional named assembly sockets; explicit [] clears sockets when updating a preset."),
      category: z.string().min(1).optional(),
      detail: z.boolean().optional().describe("Include full saved ops and preview; default false."),
    },
  },
  async (args) => {
    try {
      const ops = parseStageOps(args.ops);
      const preview = libraryPreview(ops);
      const entry = await libraryStore.save({ name: args.name, ops, sockets: args.sockets, preview: preview ? JSON.stringify(preview) : undefined, origin: "ai", kind: "saved", category: args.category ?? null, filename: args.overwriteFile, mode: args.overwriteFile ? "overwrite" : "create" });
      return textResult(args.detail ? entry : libraryEntrySummary(entry));
    } catch (error) {
      return errResult(error);
    }
  },
);

registerTool(
  "rbx_library_list",
  {
    title: "List saved and recent library props",
    description: "List compact library metadata by default. Filter by file and set detail:true to read one preset's full ops/preview; avoid dumping all geometry into context.",
    inputSchema: {
      origin: z.enum(["user", "ai"]).optional(),
      kind: z.enum(["saved", "recent"]).optional(),
      category: z.string().optional(),
      file: z.string().optional().describe("Exact library filename to read."),
      detail: z.boolean().optional().describe("Include full ops and preview; default false."),
    },
  },
  async (args) => {
    let entries = await libraryStore.discover();
    if (args.origin) entries = entries.filter((entry) => entry.origin === args.origin);
    if (args.kind) entries = entries.filter((entry) => entry.kind === args.kind);
    if (args.category !== undefined) entries = entries.filter((entry) => entry.category === (args.category || null));
    if (args.file !== undefined) entries = entries.filter((entry) => entry.file === args.file);
    return textResult({ entries: args.detail ? entries : entries.map(libraryEntrySummary), categories: libraryStore.listCategories() });
  },
);

registerTool(
  "rbx_library_category_create",
  {
    title: "Create an AI library category",
    description: "Create or return a persistent library category. Category deletion remains viewer-only.",
    inputSchema: { name: z.string().min(1) },
  },
  async (args) => {
    try {
      return textResult(await libraryStore.createCategory(args.name, "ai"));
    } catch (error) {
      return errResult(error);
    }
  },
);

registerTool(
  "rbx_socket_align",
  {
    title: "Calculate assembly socket alignment",
    description: "Read-only socket transform calculator. Aligns one named source socket to a target socket and returns compact root delta/residual data; it never mutates Stage, Studio, or library state.",
    inputSchema: {
      source: stageSocketSchema,
      target: stageSocketSchema,
      sourceRoot: stageSocketTransformSchema.optional(),
      targetRoot: stageSocketTransformSchema.optional(),
      opposite: z.boolean().optional().describe("Reverse the target-local frame while preserving Y/up."),
    },
  },
  async (args) => {
    try {
      return textResult(alignSockets(args.source as AssemblySocket, args.target as AssemblySocket, {
        sourceRoot: args.sourceRoot as SocketTransform | undefined,
        targetRoot: args.targetRoot as SocketTransform | undefined,
        opposite: args.opposite,
      }));
    } catch (error) {
      return errResult(error);
    }
  },
);

registerTool(
  "rbx_stage_connect",
  {
    title: "Preview or apply a stable-ID Stage connection",
    description: "Preview or apply a seat, join, or align intent between canonical Stage part IDs. Apply requires expectedRevision and recomputes the plan from the current server Stage; client-supplied plan/actions are not accepted. Preview is read-only; apply records one undo entry and broadcasts once.",
    inputSchema: {
      session: z.string().optional().describe("Independent stage session id. Default 'default'."),
      action: z.enum(["preview", "apply"]).optional().describe("preview is read-only; apply requires expectedRevision."),
      intent: z.enum(["seat", "join", "align"]),
      source: z.string().min(1).max(256).describe("Stable source part id from rbx_stage_inspect; names and numeric indices are not accepted."),
      target: z.string().min(1).max(256).describe("Stable target part id from rbx_stage_inspect; names and numeric indices are not accepted."),
      expectedRevision: z.number().int().nonnegative().optional().describe("Required for apply; must be the current Stage revision."),
      tolerance: z.number().min(0).max(100).optional(),
    },
  },
  async (a) => {
    try {
      const stage = stageRuntime(a.session);
      const ops = structuredClone(stage.state.getOps());
      const revision = stage.revision;
      const refs = stageRefIds(ops);
      if (!refs.has(a.source)) throw new Error(`stable source ref not found: ${a.source}`);
      if (!refs.has(a.target)) throw new Error(`stable target ref not found: ${a.target}`);
      const request: StageConnectionRequest = {
        intent: a.intent,
        source: a.source,
        target: a.target,
        ...(a.expectedRevision === undefined ? {} : { expectedRevision: a.expectedRevision }),
        ...(a.tolerance === undefined ? {} : { tolerance: a.tolerance }),
      };
      const plan = previewStageConnection({ ops, revision }, request);
      if ((a.action ?? "preview") !== "apply") return textResult(plan);
      if (a.expectedRevision === undefined) throw new Error("expectedRevision is required for Stage connection apply");
      const applied = applyStageConnection({ ops, revision }, plan, a.expectedRevision);
      if (!applied.ok || !applied.ops) {
        return textResult({ ok: false, code: applied.code, revision: applied.revision, expectedRevision: applied.expectedRevision, residual: applied.residual, findings: applied.findings });
      }
      const changedIds = [...new Set(plan.actions.map((action) => action.targetId).filter((id): id is string => typeof id === "string"))];
      const affectedIndices = [...new Set(plan.actions.map((action) => action.index))].sort((left, right) => left - right);
      const changed = applyStageAgentResult(stage, { ok: true, ops: applied.ops, changedIds, affectedIndices }, "Stage connection");
      if (changed) broadcastStage(stage);
      return textResult({ ok: true, action: "apply", intent: a.intent, source: a.source, target: a.target, changed, changedIds, affectedOpIndices: affectedIndices, revision: stage.revision, expectedRevision: a.expectedRevision, residual: applied.residual, findings: applied.findings });
    } catch (error) {
      return errResult(error);
    }
  },
);

registerTool("rbx_stage_session", {
  title: "Open or inspect an isolated Stage session",
  description: "Open a session with empty or inherited snapshot initialization. Requested generators are copied once as editable objects, never linked to files. Later generator changes do not affect the scene. Reopening never resets a session. status looks up without creating; dirty drafts cannot be evicted.",
  inputSchema: {
    session: z.string().min(1).max(64),
    action: z.enum(["open", "status", "close"]).optional(),
    initialization: z.enum(["empty", "inherit"]).optional(),
    generators: z.array(z.string().min(1).max(256).regex(/^[^\\/]+$/)).max(500).optional(),
    discard: z.boolean().optional().describe("close only: explicitly discard an unsaved draft after saving any wanted output; active viewers/commits must finish first."),
  },
}, async args => {
  try {
    const id = stageSessionId(args.session);
    if (args.action === "close") {
      const existing = stageRuntimes.get(id);
      if (!existing) return textResult({ closed: false, session: id });
      if (id === "default") throw new Error("The default Stage cannot be closed");
      if (stageIsBusy(existing)) throw new Error("Close this session's viewer tabs and wait for active renders/readbacks/commits before closing it");
      if (existing.dirty && args.discard !== true) throw new Error("Session has an unsaved draft; save it first, then explicitly close with discard:true");
      stageRuntimes.delete(id);
      stageSessions.remove(id);
      return textResult({ closed: true, session: id, discarded: existing.dirty });
    }
    if (args.action === "status") {
      const existing = stageRuntimes.get(id);
      if (existing) stageSessions.lookup(id);
      return textResult(existing ? { exists: true, ...stageStatusSummary(existing) } : { exists: false, session: id });
    }
    const existed = stageRuntimes.has(id);
    const mode = args.initialization ?? (id === "default" ? "inherit" : "empty");
    if (!existed && mode === "inherit" && args.generators?.length) throw new Error("generators requires empty initialization");
    const stage = stageRuntime(id, { mode, generators: args.generators });
    return textResult({ exists: true, created: !existed, ...stageStatusSummary(stage) });
  } catch (error) { return errResult(error); }
});

registerTool(
  "rbx_stage_build",
  {
      title: "Stage build ops in the live three.js preview (no Studio round-trip)",
      description:
      "Validates ops (same rules as rbx_batch) and appends independent editable snapshots, broadcast live to any open " +
      "viewer/stage.html tab. Does NOT touch Studio — free, instant iteration. Only kind:'prop' (raw parts) renders " +
      "with real geometry in the preview; other kinds show as a labeled bbox placeholder (their fine detail only " +
      "exists in the Studio-side builders). Call rbx_stage_commit when the layout looks right.",
    inputSchema: {
      session: z.string().optional().describe("Independent stage session id. Default 'default'."),
      ops: z
        .array(z.object({ action: z.enum(["build", "edit"]), args: z.object({}).passthrough() }))
        .describe("Same shape as rbx_batch's ops."),
    },
  },
  async (a) => {
    try {
      const stage = stageRuntime(a.session);
      const validated = parseStageOps(a.ops);
      mutateStage(stage, () => setManualStage(stage, appendManualStageOps(stage, validated)), "Stage build");
      broadcastStage(stage);
      return textResult(`staged ${validated.length} ops (${stage.state.getOps().length} total) at http://localhost:${VIEWER_PORT}/stage.html?session=${encodeURIComponent(stage.id)}`);
    } catch (e) {
      return errResult(e);
    }
  }
);

registerTool(
  "rbx_stage_clear",
  {
    title: "Clear the staged build (reset the live preview)",
    description: "Clears manual stage ops while keeping enabled generator files live; tells open viewer/stage.html tabs to resync. Studio is untouched.",
    inputSchema: { session: z.string().optional().describe("Independent stage session id. Default 'default'.") },
  },
  async (a) => {
    const stage = stageRuntime(a.session);
    mutateStage(stage, () => setManualStage(stage, []), "Clear stage");
    broadcastStage(stage);
    return textResult("stage cleared");
  }
);

registerTool(
  "rbx_stage_commit",
  {
    title: "Commit the staged build into real Studio",
    description:
      "Commits every enabled generator op plus manual staged build ops into one stable Studio-owned root. " +
      "mode='append' creates a new root and rejects an existing buildId; mode='update-existing' atomically replaces only that buildId root. " +
      "Studio must be connected for this call only (staging itself works offline). Returns compact QA counts/warnings and saved-file metadata by default; detail:true includes full output.",
    inputSchema: {
      session: z.string().optional().describe("Independent stage session id. Default 'default'."),
      mode: z.enum(STAGE_COMMIT_MODES).describe("append creates a new stable root; update-existing replaces the same buildId root."),
      buildId: z.string().min(1).max(64).regex(/^[A-Za-z0-9][A-Za-z0-9_-]*$/).describe("Stable managed-root id."),
      rootName: z.string().min(1).max(100).optional().describe("Optional printable Studio root name; display-only and stable across updates."),
      action: z.enum(["preview", "commit"]).optional().describe("Preview first to review target, generators, digest and complete replacement scope; default commit requires its reviewToken."),
      expectedExisting: z.boolean().describe("true for update-existing; false for append. A missing update target is an error."),
      instanceEpoch: z.string().min(1).describe("Current instance from Stage status."),
      expectedRevision: z.number().int().nonnegative(),
      reviewToken: z.string().optional().describe("Token returned by preview; required to commit the same payload/root/Studio target."),
      detail: z.boolean().optional().describe("Include full commit QA and recent preset ops; default compact counts/warnings."),
    },
  },
  async (a) => {
    try {
      const stage = stageRuntime(a.session);
      const committed = await retainStageOperation(stage, () => commitStage(stage, "ai", a)) as { result: any; recent: LibraryEntry; mode: string; buildId: string };
      if (a.action === "preview" || a.detail) return textResult(committed);
      const { result, recent, ...metadata } = committed;
      return textResult({ ...metadata, result: { ...result, results: Array.isArray(result?.results) ? result.results.map(({ qa, ...row }: any) => ({ ...row, ...(qa ? { qa: { counts: qa.counts, coverage: qa.coverage, warnings: qa.warnings } } : {}) })) : result?.results }, recent: libraryEntrySummary(recent) });
    } catch (e) {
      return errResult(e);
    }
  }
);

registerTool(
  "rbx_stage_qa",
  {
    title: "Inspect Stage seams and authored joints",
    description: "Report-only local face/endcap seam checks and authored connections. Returns measured endpoints, repair candidates, total counts and explicit coverage limits. action=preview proposes one translation; action=apply requires that issue id and expectedRevision, records undo. Never certifies arbitrary mesh/CSG contacts.",
    inputSchema: {
      session: z.string().optional(),
      action: z.enum(["scan", "preview", "apply", "compare"]).optional(),
      target: z.string().optional().describe("compare: exact Studio model/path corresponding to these Stage ops. Read-only primitive transform parity; requires precise-readback plugin version."),
      issueId: z.string().optional(),
      expectedRevision: z.number().int().nonnegative().optional(),
      limit: cap(500).optional(),
    },
  },
  async (a) => {
    try {
      const stage = stageRuntime(a.session);
      if (a.action === "compare") {
        if (!a.target) throw new Error("compare requires an exact Studio target");
        const ops = structuredClone(stage.state.getOps()), revision = stage.revision;
        const dump = await retainStageOperation(stage, () => bridge.sendCommand("scene_dump", { target: a.target, precise: true })) as { parts?: unknown; coverage?: unknown; truncated?: boolean };
        const result = compareStageGeometry(ops, dump), stale = stage.revision !== revision;
        return textResult({ revision, stale, ...result, clean: !stale && result.clean });
      }
      const report = scanStageIssues(stage.state.getOps(), { maxIssues: a.limit ?? 100 });
      if (!a.action || a.action === "scan") return textResult({ revision: stage.revision, ...report });
      if (a.expectedRevision !== stage.revision) throw new Error("Stage changed: rescan before previewing or applying a repair");
      const issue = report.issues.find(issue => issue.id === a.issueId);
      if (!issue?.fix) throw new Error("Issue is stale, outside the result limit, locked, or has no supported repair");
      const proposed = structuredClone(stage.state.getOps());
      (proposed[issue.fix.index].args.parts as unknown[])[issue.fix.partIndex] = issue.fix.patch;
      const after = scanStageIssues(proposed, { maxIssues: a.limit ?? 100 });
      if (a.action === "preview") return textResult({ revision: stage.revision, patch: issue.fix, before: report, after });
      const knownErrors = new Set(report.issues.filter(issue => issue.severity === "error").map(issue => issue.id));
      if (after.counts.errors > knownErrors.size || after.issues.some(issue => issue.severity === "error" && !knownErrors.has(issue.id))) throw new Error("Repair would introduce authored-joint failures; adjust manually");
      applyStagePatches(stage, { patches: [issue.fix], expectedRevision: a.expectedRevision }, "Repair seam");
      broadcastStage(stage);
      return textResult({ revision: stage.revision, ...scanStageIssues(stage.state.getOps(), { maxIssues: a.limit ?? 100 }) });
    } catch (e) { return errResult(e); }
  },
);

registerTool(
  "rbx_stage_status",
  {
    title: "Read staged build status",
    description:
      "Return a compact summary of the browser stage without the full ops payload: instance epoch, revision, renderable/empty build counts, generator enabled/error state, approximate bounds, dirty/pending commit state, and undo/redo availability. Use the returned instance with stable-ID edits; set detail=true for per-op summaries.",
    inputSchema: {
      session: z.string().optional().describe("Independent stage session id. Default 'default'."),
      detail: z.boolean().optional().describe("Include per-op kind/name/renderability details. Default false."),
    },
  },
  async (a) => textResult(stageStatusSummary(stageRuntime(a.session), a.detail === true)),
);

registerTool(
  "rbx_stage_inspect",
  {
    title: "Inspect stable Stage IDs and changes",
    description: "Return a bounded stable-ID inventory for the current Stage revision. Pass sinceRevision plus the instanceEpoch returned by status/inspect to receive added, removed, changed, and QA new/resolved deltas. IDs are canonical Stage identities; revision or instance mismatches fail closed. An opt-in render is focused on an explicit or affected operation and is marked stale if Stage changes while awaiting capture.",
    inputSchema: {
      session: z.string().optional().describe("Independent stage session id. Default 'default'."),
      instanceEpoch: z.string().min(1).optional().describe("Required with sinceRevision; must match the retained Stage instance."),
      sinceRevision: z.number().int().nonnegative().optional().describe("Earlier retained revision for a bounded change-aware delta."),
      offset: z.number().int().nonnegative().max(5000).optional().describe("Inventory/delta page offset; default 0."),
      limit: z.number().int().min(1).max(5000).optional().describe("Inventory/delta page size; default 50."),
      details: z.boolean().optional().describe("Include bounded operation details; default false."),
      render: z.object({
        angles: z.array(z.object({ azimuth: z.number(), elevation: z.number() })).min(1).max(8).optional(),
        width: z.number().int().min(256).max(1600).optional(),
        height: z.number().int().min(256).max(1600).optional(),
        opIndex: z.number().int().nonnegative().optional().describe("Explicit focused Stage operation; otherwise the first affected operation is used."),
      }).optional().describe("Opt-in focused Stage render; pixels never certify Studio fidelity."),
    },
  },
  async (a) => {
    try {
      const stage = stageRuntime(a.session);
      if (a.sinceRevision !== undefined && !a.instanceEpoch) throw new Error("instanceEpoch is required when sinceRevision is provided");
      const revision = stage.revision;
      const inspection: any = stage.ledger.inspect({
        revision: stage.revision,
        instance: a.instanceEpoch ?? stage.instance,
        since: a.sinceRevision,
        detail: a.details === true,
        ops: a.details === true ? stage.state.getOps() : undefined,
        offset: a.offset,
        limit: a.limit,
      });
      const images: any[] = [];
      if (a.render) {
        const focusedOpIndex = a.render.opIndex
          ?? inspection.changed?.[0]?.after?.opIndex
          ?? inspection.added?.[0]?.opIndex;
        if (!Number.isInteger(focusedOpIndex) || focusedOpIndex < 0) throw new Error("focused Stage render needs render.opIndex or an affected operation from sinceRevision");
        const render = a.render;
        const captured = await retainStageOperation(stage, () => stageRenderer.render(stage.id, render.angles, {
          width: render.width,
          height: render.height,
          opIndex: focusedOpIndex,
        }));
        const currentRevision = stage.revision;
        inspection.render = {
          count: captured.length,
          revision,
          currentRevision,
          stale: currentRevision !== revision,
          focusedOpIndex,
        };
        images.push(...captured.map((image) => ({ type: "image" as const, data: image.toString("base64"), mimeType: "image/png" })));
      }
      if (inspection.render?.stale) inspection.renderNote = `STALE focused Stage render: captured at revision ${inspection.render.revision}, current revision ${inspection.render.currentRevision}; rerun inspection before relying on it.`;
      return { content: [...images, ...textResult(inspection).content] };
    } catch (error) {
      return errResult(error);
    }
  },
);

registerTool(
  "rbx_stage_patch",
  {
    title: "Patch Stage by stable ID",
    description: "Apply a bounded all-or-nothing stable-ID patch to Stage. Send the current instanceEpoch and expectedRevision from rbx_stage_status/inspect; malformed, ambiguous, locked, stale, or partially invalid batches leave Stage and undo history unchanged. Changes cannot replace action, identity, or parts arrays.",
    inputSchema: {
      session: z.string().optional().describe("Independent stage session id. Default 'default'."),
      instanceEpoch: z.string().min(1).describe("Stage instance epoch returned as instance."),
      expectedRevision: z.number().int().nonnegative(),
      patches: z.array(z.object({
        id: z.string().min(1).max(256),
        changes: z.object({}).passthrough().optional(),
        remove: z.boolean().optional(),
      })).min(1).max(50),
      details: z.boolean().optional().describe("Include the full patched ops only when explicitly requested."),
    },
  },
  async (a) => {
    try {
      const stage = stageRuntime(a.session);
      return textResult(applyStageAgentRequest(stage, {
        expectedRevision: a.expectedRevision,
        expectedInstance: a.instanceEpoch,
        patches: a.patches,
      }, "Stage agent patch", a.details === true));
    } catch (error) {
      return errResult(error);
    }
  },
);

registerTool(
  "rbx_stage_render",
  {
    title: "Render a headless Stage session",
    description: "Preferred visual inspection during Stage building: chrome-free browser render, no Studio round-trip. Start with one angle; use opIndex to frame the changed prop and smaller width/height for an overview. Use Studio captures for final materials/CSG/lighting checks and play tests. Image-token savings depend on the model, not PNG byte size.",
    inputSchema: {
      session: z.string().optional().describe("Independent stage session id. Default 'default'."),
      angles: z.array(z.object({ azimuth: z.number(), elevation: z.number() })).min(1).max(8).optional(),
      width: z.number().int().min(256).max(1600).optional().describe("Image width, default 800."),
      height: z.number().int().min(256).max(1600).optional().describe("Image height, default 600."),
      opIndex: z.number().int().nonnegative().optional().describe("Frame one Stage operation (zero-based) instead of the entire map. Other geometry remains visible."),
    },
  },
  async (args) => {
    try {
      const session = stageSessionId(args.session);
      const stage = stageRuntime(session);
      const revision = stage.revision;
      const images = await retainStageOperation(stage, () => stageRenderer.render(session, args.angles, args));
      return {
        content: [...images.flatMap((image, index) => [
          { type: "image" as const, data: image.toString("base64"), mimeType: "image/png" },
          ...(images.length > 1 ? [{ type: "text" as const, text: `angle ${index + 1}/${images.length}` }] : []),
        ]), ...textResult({ session, instance: stage.instance, revision, currentRevision: stage.revision, stale: stage.revision !== revision }).content],
      };
    } catch (error) {
      return errResult(error);
    }
  },
);

registerTool(
  "rbx_stage_verify",
  {
    title: "Verify staged geometry",
    description:
      "Return a bounded Stage verification summary: current Stage errors, seam findings, and explicit QA coverage. " +
      "Issue details, a focused Stage render, and read-only Studio primitive parity are opt-in. " +
      "Revision drift during render/readback is stale and never clean. This does not commit or mutate Studio; rendered pixels, materials, lighting, CSG fidelity, meshes, and undeclared openings remain uncertified.",
    inputSchema: {
      session: z.string().optional().describe("Independent stage session id. Default 'default'."),
      details: z.boolean().optional().describe("Include bounded issue and unsupported-surface details. Default false."),
      render: z.object({
        angles: z.array(z.object({ azimuth: z.number(), elevation: z.number() })).min(1).max(8).optional(),
        width: z.number().int().min(256).max(1600).optional(),
        height: z.number().int().min(256).max(1600).optional(),
        opIndex: z.number().int().nonnegative().optional().describe("Focus one Stage operation in the render."),
      }).optional().describe("Opt-in headless Stage render; omit for a text-only verification."),
      target: z.string().min(1).max(512).optional().describe("Opt-in exact Studio target for read-only primitive transform parity."),
      tolerance: z.number().min(0).max(100).optional().describe("Studio parity tolerance in studs/normalized matrix units. Default 0.001."),
    },
  },
  async (a) => {
    try {
      const stage = stageRuntime(a.session);
      const snapshot = stage.state.snapshot();
      const result = await retainStageOperation(stage, () => verifyStage({
        session: stage.id,
        ops: structuredClone(snapshot.ops),
        errors: snapshot.errors,
        details: a.details === true,
        render: a.render ? {
          angles: a.render.angles,
          options: { width: a.render.width, height: a.render.height, opIndex: a.render.opIndex },
        } : undefined,
        parity: a.target ? { target: a.target, tolerance: a.tolerance } : undefined,
      }, {
        getRevision: () => stage.revision,
        render: (session, angles, options) => stageRenderer.render(session, angles, options),
        readback: (target) => bridge.sendCommand("scene_dump", { target, precise: true }, 30_000) as Promise<Parameters<typeof compareStageGeometry>[1]>,
      }));
      const content: any[] = result.images.map((image) => ({ type: "image" as const, data: image.toString("base64"), mimeType: "image/png" }));
      const render = result.summary.render;
      if (render) {
        content.push({
          type: "text" as const,
          text: render.stale
            ? `STALE Stage render: captured at revision ${render.revision}, current revision ${render.currentRevision}; rerun verification before relying on the image.`
            : `Stage render captured at revision ${render.revision}; visual fidelity is not certified.`,
        });
      }
      content.push(...textResult({ ...result.summary, instance: stage.instance }).content);
      return { content };
    } catch (e) {
      return errResult(e);
    }
  },
);

// --- describe: compact text scene readback (cheap "eyes") --------------------


// --- scene_dump: flat pos+rotation+shape+color dump for the three.js mirror viewer -
const VIEWER_DIR = path.resolve(__dirname, "..", "viewer");
const ASSET_CACHE_DIR = path.join(VIEWER_DIR, ".assetcache");
const DEFAULT_LIVE_SYNC_INTERVAL_MS = 1_500;
let mirrorContentJson: string | null = null;
let mirrorDump: Record<string, unknown> | null = null;
let mirrorRevision = 0;
let mirrorWriteTail: Promise<void> = Promise.resolve();

function withoutMirrorRevision(value: unknown): Record<string, unknown> | null {
  if (!value || typeof value !== "object" || Array.isArray(value)) return null;
  const copy = structuredClone(value) as Record<string, unknown>;
  delete copy._buildkitMirrorRevision;
  return copy;
}

async function loadMirrorFromDisk() {
  if (mirrorDump) return;
  try {
    const raw = await readFile(path.join(VIEWER_DIR, "scene.json"), "utf8");
    const parsed = JSON.parse(raw);
    const dump = withoutMirrorRevision(parsed);
    if (!dump || !Array.isArray(dump.parts)) return;
    mirrorDump = parsed as Record<string, unknown>;
    mirrorContentJson = JSON.stringify(dump);
    const revision = Number((parsed as Record<string, unknown>)._buildkitMirrorRevision);
    if (Number.isInteger(revision) && revision >= 0) mirrorRevision = revision;
  } catch {
    // The first plugin push or scene_dump seeds the mirror when no file exists yet.
  }
}

async function writeMirror(dump: unknown, notify: boolean) {
  if (shutdownStarted) return false;
  const candidate = withoutMirrorRevision(dump);
  if (!candidate || !Array.isArray(candidate.parts)) return false;
  const contentJson = JSON.stringify(candidate) ?? "null";
  const write = mirrorWriteTail.then(async () => {
    if (contentJson === mirrorContentJson) return false;
    const revision = mirrorRevision + 1;
    const published = { ...candidate, _buildkitMirrorRevision: revision };
    const json = JSON.stringify(published) ?? "null";
    await mkdir(VIEWER_DIR, { recursive: true });
    await writeAtomicFile(path.join(VIEWER_DIR, "scene.json"), json);
    mirrorRevision = revision;
    mirrorDump = published;
    mirrorContentJson = contentJson;
    if (notify) liveBroadcast("mirror-sync", published);
    return true;
  });
  mirrorWriteTail = write.then(() => {}, () => {});
  return write;
}

function currentMirrorSnapshot(): Record<string, unknown> | null {
  return mirrorDump ? structuredClone(mirrorDump) as Record<string, unknown> : null;
}

const forgeLibrary = new ForgeLibrary(path.join(DATA_DIR, 'forge-library.json'), path.join(DATA_DIR, 'photobooth-library.json'));
const meshStudio = new MeshStudio(path.join(DATA_DIR,'mesh-studio'), {upload:(name,bytes)=>uploadMeshGlb(bridge,name,bytes),poll:operation=>pollMeshUpload(bridge,operation),owner:()=>{const c=bridge.getConfig();return `${c.creatorType||'user'}:${c.creatorId||'not configured'}`;}},undefined,`http://127.0.0.1:${VIEWER_PORT}/mesh-studio.html`);
registerTool('rbx_mesh_studio', {
  title:'Mesh Studio',
  description:'AI/manual mesh projects in BuildKit renderer. Read returns revision, topology IDs, diagnostics and history. Edit accepts allowlisted Blender operations; mutations require revision. Import copies supplied GLB/glTF/OBJ/FBX/STL files (base64) with explicit companions. Optimize creates a candidate; accept commits it. Publish uploads only with autoUpload:true; export never uploads. Blender 5.1+ required. No arbitrary code execution.',
  inputSchema:{...meshStudioRequest.shape,details:z.boolean().optional().describe('Return full documents/previews instead of compact metadata. Required before whole-document replacement; inspect pages geometry. Exports remain complete either way.')},
}, async input=>{try{const {details,...request}=input;const result=await meshStudio.request(request);if(input.action==='capture')return {content:[...textResult({revision:result.revision,views:result.images.map((i:any)=>i.view)}).content,...result.images.map((i:any)=>({type:'image' as const,mimeType:'image/png',data:i.dataUrl.split(',')[1]}))]};return textResult(compactMeshToolResult(result,details));}catch(error){return errResult(error);}});
const photoUploads = new Map<string,Promise<unknown>>();
// Studio reads the same stores as the workbench. It never evaluates generator files
// or changes the active browser document just to insert a saved item.
bridge.setLibraryHandler(async query => {
  const tab = z.enum(['Stage','Avatar','Animator','VFX','HUD / React','Images','Mesh Studio']).parse(query.get('tab') || 'Stage');
  const id = query.get('id'), action = z.enum(['list','read','copy','preview']).parse(query.get('action') || 'list');
  const offset = z.coerce.number().int().min(0).max(10000).parse(query.get('offset') || 0);
  const search = z.string().max(200).parse(query.get('search') || '').toLowerCase();
  type Row = {id:string;name:string;assetId?:string;kind:string;note?:string;payload?:unknown};
  let rows: Row[] = [];
  if(tab==='Mesh Studio')rows=(await meshStudio.request({action:'library'})).entries.map((entry:any)=>({id:entry.id,name:entry.name,assetId:entry.assetId,kind:entry.assetId?'build':'reference',payload:entry.id,note:entry.assetId?'Published custom mesh · full Roblox model':'Local mesh project · publish before Studio insertion'}));
  if (tab === 'Stage') rows = (await libraryStore.discover()).filter(entry=>entry.kind==='saved').map(entry=>({id:entry.file,name:entry.name,kind:'build',payload:entry.ops,note:entry.origin === 'ai' ? 'AI Library' : 'My Library'}));
  if (tab === 'Avatar') rows = (await avatarLibrary.list()).map(entry=>({id:entry.id,name:entry.name,kind:'avatar_insert',payload:{...entry.outfit,name:entry.name,anchored:true}}));
  if (tab === 'Animator') rows = (await listAnimationLibrary()).map(entry=>({id:entry.id,name:entry.name,kind:'animation_scene',payload:entry.document,note:'Full scene · avatars, props, sequences, camera and VFX companions'}));
  if (tab === 'VFX') rows = (await vfxLibrary.list()).map(entry=>({id:entry.id,name:entry.name,kind:'vfx_insert',payload:entry.effect}));
  if (tab === 'Images') rows = [
    ...(await directorStore.list()).map(entry=>({id:'director:'+entry.id,name:entry.name,kind:'reference',note:'Director image',payload:entry})),
    ...(await forgeLibrary.list()).filter(entry=>entry.image).map(entry=>({id:'forge:'+entry.id,name:entry.name,kind:entry.upload?.assetId?'image':'reference',assetId:entry.upload?.assetId,payload:entry.image,note:'Forge image'+(entry.folder?' · '+entry.folder:'')})),
    ...(await uiService.library.listImages()).map(entry=>({id:'hud:'+entry.id,name:entry.name,kind:entry.assetId?'image':'reference',assetId:entry.assetId,note:entry.assetId?'HUD image · ImageLabel in a new ScreenGui':'HUD image · upload explicitly in HUD first'})),
  ];
  if (tab === 'HUD / React') rows = (await uiService.library.list()).map(entry=>({id:entry.bucket+':'+entry.id,name:entry.name,kind:entry.type==='react'?'reference':'publish_ui',payload:entry,note:entry.type==='react'?'React workspace — use React export/sync':entry.bucket+' HUD Library'}));
  if (action === 'list') {
    rows = rows.filter(row=>`${row.name} ${row.assetId || ''}`.toLowerCase().includes(search));
    return {ok:true,total:rows.length,offset,entries:rows.slice(offset,offset+24).map(({payload,...row})=>({...row,insertable:row.kind!=='reference'}))};
  }
  const row = rows.find(row=>row.id===id); if (!row) throw Error('Saved library item not found; refresh the library');
  if(action==='preview') {
    if(tab==='Mesh Studio'){const entry=await meshStudio.request({action:'library_item',id:row.id});if(!entry.preview)throw Error('Save a preview in Mesh Studio first');return {ok:true,preview:libraryImagePreview(Buffer.from(entry.preview.split(',')[1],'base64'))};}
    if(tab!=='Images') throw Error('No local image preview for this item');
    let png:Buffer;
    if(row.id.startsWith('director:')) png=await readFile(directorStore.imagePath(row.payload as Awaited<ReturnType<DirectorStore['list']>>[number]));
    else if(row.id.startsWith('forge:')) png=Buffer.from(String(row.payload).slice(22),'base64');
    else {
      const image=await uiService.library.loadImage(row.id.slice(4),true);
      if(image.mimeType!=='image/png' || !image.dataBase64) throw Error('Local preview requires a PNG image');
      png=Buffer.from(image.dataBase64,'base64');
    }
    return {ok:true,preview:libraryImagePreview(png)};
  }
  if (action==='copy') {
    const assetId = z.string().regex(/^[1-9]\d{0,16}$/).parse(row.assetId);
    if (process.platform !== 'win32') throw Error('Use the selected asset-ID field and your system Copy shortcut on this platform');
    await new Promise<void>((resolve,reject)=>execFile('powershell.exe',['-NoProfile','-NonInteractive','-Command',`Set-Clipboard -Value '${assetId}'`],{windowsHide:true,timeout:5000},error=>error?reject(error):resolve()));
    return {ok:true,assetId};
  }
  if (row.kind==='animation_scene') row.payload = animationSceneInsert(row.payload);
  if(tab==='Mesh Studio'&&row.assetId){const entry=await meshStudio.request({action:'library_item',id:row.id});row.payload=await meshStudioBuildOps(entry.document,row.assetId);}
  if (row.kind==='vfx_insert') row.payload = toRobloxInsert(row.payload,'Workspace');
  if (row.kind==='publish_ui') {
    const entry = row.payload as {id:string;bucket:string};
    const loaded = await uiService.library.load(entry.id,entry.bucket);
    row.payload = savedUiInsert(loaded.document);
  }
  return {ok:true,entry:row};
});
let forgeCapture: { id: string; place: string; scene: z.infer<typeof forgeScene> } | null = null;
bridge.setForgeHandler(async (place, dump) => {
  const activePlace = bridge.getActivePlace();
  if (activePlace && !place.toLowerCase().includes(activePlace.toLowerCase())) return false;
  const scene = z.object({ models: forgeScene.shape.models }).parse(dump);
  forgeCapture = { id: crypto.randomUUID(), place, scene };
  return true;
});

bridge.setMirrorHandler(async (place, dump) => {
  const activePlace = bridge.getActivePlace();
  if (activePlace && !place.toLowerCase().includes(activePlace.toLowerCase())) return false;
  await writeMirror(dump, true);
  return true;
});
bridge.setMirrorWarningHandler(message => liveBroadcast("mirror-warning", { message }));

const mirrorScopeFields = {
  target: z.string().optional().describe("Instance full path preferred; an unambiguous name is also accepted. Omit = whole workspace."),
  region: z.union([
    z.object({ center: z.array(z.number()).length(3), radius: z.number().positive() }),
    z.object({ min: z.array(z.number()).length(3), max: z.array(z.number()).length(3) }),
  ]).optional().describe("Optional world scope: center/radius or min/max."),
  lod: z.enum(["parts", "bbox"]).optional().describe("parts sends leaves; bbox sends only the scope bounds, not detailed geometry."),
  maxParts: z.number().int().min(1).max(MAX_SYNC_PARTS).optional().describe("Maximum parts in the snapshot (cap 20000; default 800). Check truncation before claiming whole-place coverage."),
};

registerTool(
  "rbx_mirror_render",
  {
    title: "Inspect the current Studio place through Mirror",
    description: "Read a fresh Studio scene snapshot and return chrome-free Mirror images plus coverage. Preferred for existing-place spatial layout and where objects are, without foregrounding Studio. Uses one pinned snapshot for all angles; does not change live-sync settings, Stage, or Studio. Pair with rbx_map for instance paths and transforms. Includes captured lighting, sky, glow and progressively streamed four-stud voxel terrain when the updated plugin supplies them. Automatic terrain bounds expand toward Studio's cell-count estimate; explicit bounds constrain capture. Images await terrain loading; budget/stream errors are reported. Unsupported assets and effects remain approximations; this is not Roblox renderer parity. Use Studio capture for final fidelity or runtime tests.",
    inputSchema: {
      ...mirrorScopeFields,
      focusPath: z.string().min(1).max(512).optional().describe("Exact full instance/model path to frame within the captured scope; surrounding geometry stays visible."),
      angles: z.array(z.object({ azimuth: z.number(), elevation: z.number() })).min(1).max(8).optional(),
      cameras: z.array(z.object({
        position: z.array(z.number().finite()).length(3).describe("Camera world position [x,y,z] in Roblox studs; Y is up."),
        lookAt: z.array(z.number().finite()).length(3).describe("World point to look toward; must differ from position."),
        fov: z.number().min(10).max(120).optional().describe("Vertical field of view in degrees; default 60."),
      }).refine(c => Math.hypot(...c.position.map((v, i) => v - c.lookAt[i])) >= 0.001, "Camera position and lookAt must be distinct")).min(1).max(8).optional().describe("Explicit model-controlled Mirror cameras, one image per camera. Use instead of angles/focusPath. Does not move Studio's camera."),
      width: z.number().int().min(256).max(1600).optional(),
      height: z.number().int().min(256).max(1600).optional(),
    },
  },
  async (a) => {
    try {
      if (a.cameras && (a.angles !== undefined || a.focusPath !== undefined)) throw new Error("cameras cannot be combined with angles or focusPath");
      const scope = normalizeSyncScope({ target: a.target, region: a.region, lod: a.lod, maxParts: a.maxParts });
      const place = bridge.getActivePlace();
      const dump = await bridge.sendCommand("scene_dump", scope, 30_000);
      if (!dump || !Array.isArray(dump.parts)) throw new Error("Studio returned an invalid Mirror snapshot");
      const capturedAt = new Date().toISOString();
      const images = await stageRenderer.renderMirror(dump, a.angles, a);
      return { content: [
        ...textResult({ place, capturedAt, scope, coverage: dump.coverage ?? (dump.truncated ? "truncated" : "unknown"), dumped: dump.dumped ?? dump.parts.length, totalParts: dump.totalParts, omittedTerrain: dump.omittedTerrain ?? dump.parts.filter((part: any) => part.class === "Terrain").length, terrain: dump.terrainStream ? { resolution:4, estimatedCells:dump.terrainStream.estimatedCells, initialRegion:dump.terrainStream.region, coverage:dump.terrainStream.autoBounds?'automatic bounds; native cell-count estimate, not exact whole-world coverage':'explicit bounds' } : dump.terrain ? { origin:dump.terrain.origin, dimensions:dump.terrain.dimensions, resolution:4, voxels:dump.terrain.cells.length, coverage:'bounded region only' } : { error:dump.terrainError??'not captured' }, lightingCaptured:dump.environment?.version===1, warnings:dump.environment?.warnings??[], limitations: "Browser approximation. Smooth terrain reconstruction, unsupported assets, CSG, atmosphere and light/shadow models may differ from Studio. Coverage applies to parts in the requested scope, not every visual surface." }).content,
        ...images.map(image => ({ type: "image" as const, data: image.toString("base64"), mimeType: "image/png" })),
      ] };
    } catch (error) { return errResult(error); }
  },
);

registerTool(
  "rbx_scene_dump",
  {
    title: "Dump scene for the local three.js mirror viewer",
    description:
      "Refreshes the read-only Mirror viewer with Studio part transforms, hierarchy, lighting/sky and bounded voxel terrain. Approximate browser preview, not native rendering parity. " +
      `Open http://localhost:${VIEWER_PORT}/stage.html?mirror=1 for a free-camera local render — cheaper than a screenshot, no Studio foreground needed. ` +
      "Returns confirmation, not an image: use rbx_mirror_render for AI visual inspection, rbx_map for structured spatial data. Copy to Stage to construct edits; publishing to Studio requires an explicit commit.",
    inputSchema: mirrorScopeFields,
  },
  async (a) => {
    try {
      const scope = normalizeSyncScope({ target: a.target, region: a.region, lod: a.lod, maxParts: a.maxParts });
      const dump = await bridge.sendCommand("scene_dump", scope, 30_000);
      await writeMirror(dump, false);
      const d = dump as any;
      return textResult(
        `wrote ${d.dumped}/${d.totalParts} parts to viewer/scene.json` +
          (d.truncated ? ` (truncated — target has more parts than the ${scope.maxParts} cap, narrow the target)` : "")
      );
    } catch (e) {
      return errResult(e);
    }
  }
);

registerTool(
  "rbx_live_sync_start",
  {
    title: "Start live Studio mirror sync",
    description:
      "Enables the plugin-side Studio→browser autosync and sets its snapshot interval. The plugin reads the Edit datamodel " +
      "directly and pushes changed scene dumps to the local bridge; browser stage→Studio still requires rbx_stage_commit.",
    inputSchema: {
      intervalMs: z.number().int().min(100).max(60_000).optional().describe("Polling interval in milliseconds. Default 1500."),
      target: z.string().optional().describe("Optional instance name to mirror instead of the whole workspace."),
      region: z
        .union([
          z.object({ center: z.array(z.number()).length(3), radius: z.number().positive() }),
          z.object({ min: z.array(z.number()).length(3), max: z.array(z.number()).length(3) }),
        ])
        .optional()
        .describe("Optional world scope: center/radius or min/max."),
      lod: z.enum(["parts", "bbox"]).optional().describe("parts sends leaves; bbox sends one box for the scope."),
      maxParts: z.number().int().min(1).max(MAX_SYNC_PARTS).optional().describe("Maximum parts in each snapshot (cap 20000; default 800)."),
    },
  },
  async (a) => {
    try {
      const payload = liveSyncPayload(
        { target: a.target, region: a.region, lod: a.lod, maxParts: a.maxParts },
        a.intervalMs ?? DEFAULT_LIVE_SYNC_INTERVAL_MS,
      );
      const status = await bridge.sendCommand("live_sync", payload, 30_000);
      return textResult({ ...status, viewer: `http://localhost:${VIEWER_PORT}/index.html` });
    } catch (e) {
      return errResult(e);
    }
  }
);

registerTool(
  "rbx_live_sync_stop",
  {
    title: "Stop live Studio mirror sync",
    description: "Disables the plugin-side Studio→browser autosync. The last mirror remains available in viewer/scene.json.",
    inputSchema: {},
  },
  async () => {
    try {
      const status = await bridge.sendCommand("live_sync", { enabled: false }, 30_000);
      return textResult(`plugin live sync stopped (${status.intervalMs}ms configured)`);
    } catch (e) {
      return errResult(e);
    }
  }
);

type DumpPart = Record<string, any>;

function globMatch(value: string, pattern?: string): boolean {
  if (!pattern) return true;
  const escaped = pattern.replace(/[.*+?^${}()|[\]\\]/g, "\\$&").replace(/\\\*/g, ".*").replace(/\\\?/g, ".");
  return new RegExp(`^${escaped}$`, "i").test(value);
}

function mapBounds(parts: DumpPart[]) {
  let min: number[] | undefined;
  let max: number[] | undefined;
  for (const part of parts) {
    if (!Array.isArray(part.pos) || !Array.isArray(part.size) || part.pos.length !== 3 || part.size.length !== 3) continue;
    const lo = part.pos.map((n: number, i: number) => n - Math.abs(part.size[i]) / 2);
    const hi = part.pos.map((n: number, i: number) => n + Math.abs(part.size[i]) / 2);
    min = min ? min.map((n, i) => Math.min(n, lo[i])) : lo;
    max = max ? max.map((n, i) => Math.max(n, hi[i])) : hi;
  }
  if (!min || !max) return null;
  const center = min.map((n, i) => (n + max![i]) / 2);
  return { center, size: min.map((n, i) => max![i] - n) };
}

function partInRegion(part: DumpPart, region: any): boolean {
  if (!region) return true;
  if (!Array.isArray(part.pos) || part.pos.length !== 3) return false;
  const position = part.pos.map(Number);
  if (!position.every(Number.isFinite)) return false;
  const size = Array.isArray(part.size) && part.size.length === 3
    ? part.size.map((value: number) => Math.abs(Number(value)) / 2)
    : [0, 0, 0];
  if (region.center) {
    const distance = position.reduce((sum, value, index) => {
      const delta = Math.max(Math.abs(value - Number(region.center[index])) - size[index], 0);
      return sum + delta * delta;
    }, 0);
    return distance <= Number(region.radius) ** 2;
  }
  return position.every((value, index) =>
    value + size[index] >= Number(region.min[index]) && value - size[index] <= Number(region.max[index]),
  );
}

async function getMapDump(filter: any) {
  if (filter.selection && (filter.target !== undefined || filter.region !== undefined)) {
    throw new Error("map selection cannot be combined with target or region");
  }
  const scope = normalizeSyncScope({ target: filter.target, region: filter.region, lod: filter.lod, maxParts: filter.maxParts });
  let dumps: any[];
  if (filter.selection) {
    const selected = await bridge.sendCommand("selection", { mode: "get" }, 30_000);
    const targets = Array.isArray(selected?.selection) ? selected.selection : [];
    dumps = await Promise.all(targets.map((entry: any) => bridge.sendCommand("scene_dump", { target: targetReference(entry), lod: scope.lod, maxParts: scope.maxParts }, 30_000)));
  } else {
    dumps = [await bridge.sendCommand("scene_dump", scope, 30_000)];
  }
  const tagPaths = filter.tag
    ? new Set<string>((await bridge.sendCommand("tag", { mode: "query", tag: filter.tag }, 30_000))?.instances ?? [])
    : undefined;
  const parts: DumpPart[] = dumps
    .flatMap((dump) => Array.isArray(dump?.parts) ? dump.parts : [])
    .filter((part: DumpPart) => {
      if (!partInRegion(part, filter.region)) return false;
      if (!globMatch(String(part.name ?? ""), filter.name)) return false;
      const className = filter.className ?? filter.class;
      if (className && String(part.class ?? "").toLowerCase() !== String(className).toLowerCase()) return false;
      if (filter.material && String(part.material ?? "").toLowerCase() !== String(filter.material).toLowerCase()) return false;
      if (tagPaths && ![...tagPaths].some((path) => String(part.path ?? "") === path || String(part.path ?? "").startsWith(`${path}.`))) return false;
      return true;
    });
  const counts = { classes: {} as Record<string, number>, materials: {} as Record<string, number> };
  for (const part of parts) {
    const cls = String(part.class ?? "Unknown");
    const mat = String(part.material ?? "Unknown");
    counts.classes[cls] = (counts.classes[cls] ?? 0) + 1;
    counts.materials[mat] = (counts.materials[mat] ?? 0) + 1;
  }
  const truncated = dumps.some((dump) => dump?.coverage === "truncated" || dump?.truncated === true || (Number(dump?.totalParts) || 0) > scope.maxParts);
  return {
    scope: filter.selection ? { target: "selection", lod: scope.lod, maxParts: scope.maxParts } : scope,
    totalParts: dumps.reduce((total, dump) => total + (Number(dump?.totalParts) || 0), 0),
    matchedParts: parts.length,
    truncated,
    coverage: dumps.some((dump) => dump?.coverage === "missing") ? "missing" : truncated ? "truncated" : "complete",
    bounds: mapBounds(parts),
    counts,
    parts,
    tree: dumps.length === 1 ? dumps[0]?.tree : undefined,
  };
}

registerTool(
  "rbx_map",
  {
    title: "Map the live place",
    description:
      "Read a scoped live scene as data. Filter by name glob, class, material, region, tag, or current Studio selection. " +
      "Returns counts, an approximate bounds box, samples by default, and full part details when detail='parts'.",
    inputSchema: {
      target: z.string().optional().describe("Instance full path preferred; an unambiguous name is also accepted."),
      name: z.string().optional().describe("Part name glob, e.g. 'Oak*'."),
      className: z.string().optional().describe("Exact Roblox class name."),
      material: z.string().optional().describe("Exact Roblox material name."),
      region: SYNC_REGION.optional().describe("World scope: center/radius or min/max."),
      tag: z.string().optional().describe("CollectionService tag."),
      selection: z.boolean().optional().describe("Map the current Studio selection."),
      lod: z.enum(["parts", "bbox"]).optional().describe("parts sends leaves; bbox sends one box per target."),
      maxParts: z.number().int().min(1).max(800).optional().describe("Map-specific maximum parts (cap 800)."),
      detail: z.enum(["summary", "parts"]).optional().describe("summary returns samples; parts returns every matched part."),
      includeTree: z.boolean().optional().describe("Include the instance hierarchy. Default false; counts, coverage and samples remain available."),
    },
  },
  async (a) => {
    try {
      const result = await getMapDump(a);
      return textResult(mapToolResult(result, a.detail, a.includeTree));
    } catch (e) {
      return errResult(e);
    }
  },
);

async function captureView(options: any) {
  const target = options.target as string | undefined;
  const angles = Math.max(1, Math.min(24, Math.floor(options.angles ?? 1)));
  const elevation = options.elevation ?? 20;
  const zoom = options.zoom ?? 1.1;
  let saved: any = null;
  let isolateToken: string | null = null;
  try {
    if (options.isolate && target) {
      const isolated = await bridge.sendCommand("isolate", { target, mode: "on" }, 60_000);
      isolateToken = isolated?.token ?? null;
    }
    if (options.cutawayY !== undefined || options.cutaway === "roof") {
      await bridge.sendCommand(
        "cutaway",
        options.cutaway === "roof" ? { target, mode: "roof" } : { target, mode: "y", y: options.cutawayY },
        60_000,
      );
    }
    if (options.annotate && target) await bridge.sendCommand("annotate", { target, mode: "on" }, 60_000);
    if (options.contrast && target) await bridge.sendCommand("contrast", { target, mode: "on" }, 60_000);
    saved = await bridge.sendCommand("save_camera", {}, FRAME_MS);
    const content: any[] = [{ type: "text" as const, text: `view of ${target ?? "workspace"}` }];
    for (let i = 0; i < angles; i += 1) {
      const azimuth = Math.round((360 / angles) * i);
      if (angles === 1) {
        await bridge.sendCommand("frame", { target, view: options.view ?? "iso", zoom }, FRAME_MS);
      } else {
        await bridge.sendCommand("frame_dir", { target, azimuth, elevation, zoom }, FRAME_MS);
      }
      content.push({ type: "text" as const, text: angles === 1 ? `--- ${options.view ?? "iso"} ---` : `--- az ${azimuth}° el ${elevation}° ---` });
      content.push({ type: "image" as const, data: await shot(saved?.viewport), mimeType: "image/png" });
    }
    return { content };
  } finally {
    if (options.restore !== false) {
      const restoreOps = [
        saved ? { action: "restore_camera", args: saved } : null,
        isolateToken ? { action: "restore", args: { token: isolateToken } } : null,
        options.annotate && target ? { action: "annotate", args: { mode: "off" } } : null,
        options.contrast && target ? { action: "contrast", args: { mode: "off" } } : null,
      ];
      if (options.strictRestore) {
        const results = await Promise.allSettled(restoreOps.filter(op => op !== null).map(op => bridge.sendCommand(op.action, op.args, TEARDOWN_MS)));
        if (results.some(result => result.status === "rejected")) throw new Error(`Studio capture restoration failed; reconnect Studio and restore visibility token ${isolateToken ?? "none"}. Camera restore may also be needed.`);
      } else await teardown(restoreOps);
    }
  }
}

registerTool(
  "rbx_view",
  {
    title: "View the live place",
    description: "Compose camera framing, isolation, cutaway, annotation, contrast, and optional turntable angles into one inspected view.",
    inputSchema: {
      target: z.string().optional(),
      view: z.enum(VIEWS).optional(),
      angles: z.number().int().min(1).max(24).optional().describe("Turntable count; default 1."),
      elevation: z.number().optional(),
      zoom: z.number().optional(),
      isolate: z.boolean().optional(),
      cutaway: z.enum(["none", "roof"]).optional(),
      cutawayY: z.number().optional(),
      annotate: z.boolean().optional(),
      contrast: z.boolean().optional(),
      restore: z.boolean().optional().describe("Restore camera/visibility changes after capture. Default true."),
    },
  },
  async (a) => {
    try {
      return await captureView(a);
    } catch (e) {
      return errResult(e);
    }
  },
);

const APPLY_SELECT = z.object({
  target: z.string().optional(),
  name: z.string().optional(),
  className: z.string().optional(),
  material: z.string().optional(),
  region: SYNC_REGION.optional(),
  tag: z.string().optional(),
  selection: z.boolean().optional(),
  lod: z.enum(["parts", "bbox"]).optional(),
  maxParts: z.number().int().min(1).max(MAX_SYNC_PARTS).optional(),
}).passthrough();
const APPLY_ITEM = z.object({
  target: z.string().optional(),
  select: APPLY_SELECT.optional(),
  op: z.enum(["move", "rotate", "scale", "recolor", "material", "anchor", "rename", "delete", "clone", "replace", "scatter", "distribute", "align", "ground"]),
  delta: z.array(z.number()).length(3).optional(),
  to: z.array(z.number()).length(3).optional(),
  degrees: z.array(z.number()).length(3).optional(),
  scale: z.union([z.number(), z.array(z.number()).length(3)]).optional(),
  color: rgb255.optional(),
  material: z.string().optional(),
  name: z.string().optional(),
  offset: z.union([z.array(z.number()).length(3), z.number()]).optional().describe("clone: [dx,dy,dz]; ground: vertical offset."),
  maxDistance: z.number().positive().optional().describe("ground: downward ray distance."),
  anchored: z.boolean().optional(),
  spec: z.object({}).passthrough().optional().describe("replace: build spec for the replacement."),
  count: z.number().int().min(1).max(100).optional().describe("scatter: clone count."),
  seed: z.number().int().optional(),
  region: SYNC_REGION.optional().describe("scatter: placement region."),
  from: z.array(z.number()).length(3).optional().describe("distribute: first point."),
  via: z.array(z.number()).length(3).optional().describe("distribute: optional control point — bends the run into a quadratic Bezier instead of a straight line."),
  axis: z.enum(["x", "y", "z"]).optional().describe("align: axis to set."),
  value: z.number().optional().describe("align: axis value."),
}).passthrough().superRefine((item, ctx) => {
  if (["move", "rotate", "scale", "recolor", "material", "anchor", "rename", "delete", "clone"].includes(item.op)) {
    const check = EDIT_ARGS.safeParse({ ...item, target: item.target ?? "__selection__" });
    if (!check.success) {
      for (const issue of check.error.issues) {
        ctx.addIssue({ code: "custom", path: issue.path.filter((key) => key !== "target"), message: issue.message });
      }
    }
  }
});

function seeded(seed: number) {
  let state = (Math.floor(seed) >>> 0) || 1;
  return () => {
    state = (state * 1664525 + 1013904223) >>> 0;
    return state / 4294967296;
  };
}

function randomPoint(region: any, random: () => number): number[] {
  if (!region) throw new Error("scatter needs region");
  if (region.center) {
    const radius = region.radius;
    return region.center.map((n: number) => n + (random() * 2 - 1) * radius);
  }
  return region.min.map((n: number, i: number) => n + random() * (region.max[i] - n));
}

async function targetInfo(target: string) {
  const dump = await getMapDump({ target, lod: "bbox", maxParts: 1, detail: "parts" });
  return dump.parts[0] as DumpPart | undefined;
}

type ExpandedApplyOp = StagedOp | { action: "ground"; args: Record<string, unknown> };

async function expandApply(items: any[]): Promise<ExpandedApplyOp[]> {
  const expanded: ExpandedApplyOp[] = [];
  for (const item of items) {
    const selection = item.select ?? (item.target ? null : undefined);
    const map = selection ? await getMapDump(selection) : null;
    const selectedParts = Array.isArray(map?.parts) ? map.parts as DumpPart[] : [];
    if (!item.target) targetReferences(selectedParts);
    const targets = item.target
      ? [{ target: item.target, part: await targetInfo(item.target) }]
      : [...new Map(selectedParts.map((part) => {
        const target = targetReference(part);
        return [target, { target, part }];
      })).values()];
    if (targets.length === 0) throw new Error(`apply ${item.op}: selection matched no parts`);
    if (item.op === "ground") {
      if (item.offset !== undefined && typeof item.offset !== "number") throw new Error("ground offset must be a number");
      const args: Record<string, unknown> = item.target
        ? { target: item.target }
        : { targets: targets.map((target) => target.target) };
      if (item.maxDistance !== undefined) args.maxDistance = item.maxDistance;
      if (item.offset !== undefined) args.offset = item.offset;
      expanded.push({ action: "ground", args });
      continue;
    }
    if (item.op === "replace") {
      if (!item.spec) throw new Error("replace needs spec");
      for (const target of targets) {
        const spec = { ...item.spec };
        if (spec.center === undefined && target.part?.pos) spec.center = target.part.pos;
        if (spec.size === undefined && target.part?.size) spec.size = target.part.size;
        const build = parseStageOps([{ action: "build", args: spec }])[0];
        expanded.push({ action: "edit", args: { target: target.target, op: "delete" } }, build);
      }
      continue;
    }
    if (item.op === "scatter") {
      if (!item.target) throw new Error("scatter needs an explicit source target");
      const source = targets[0].part;
      if (!source?.pos) throw new Error("scatter source has no position");
      const random = seeded(item.seed ?? 1);
      for (let i = 0; i < (item.count ?? 1); i += 1) {
        const point = randomPoint(item.region, random);
        expanded.push({ action: "edit", args: { target: item.target, op: "clone", offset: point.map((n, j) => n - source.pos[j]), ...(item.name ? { name: `${item.name}${i + 1}` } : {}) } });
      }
      continue;
    }
    if (item.op === "distribute") {
      if (!item.from || !item.to || targets.length < 2) throw new Error("distribute needs from, to, and at least two targets");
      for (let i = 0; i < targets.length; i += 1) {
        const t = i / (targets.length - 1);
        expanded.push({ action: "edit", args: { target: targets[i].target, op: "move", to: item.from.map((n: number, j: number) => n + (item.to[j] - n) * t) } });
      }
      continue;
    }
    if (item.op === "align") {
      if (!item.axis || item.value === undefined) throw new Error("align needs axis and value");
      const axis = ({ x: 0, y: 1, z: 2 } as Record<string, number>)[item.axis];
      for (const target of targets) {
        if (!target.part?.pos) continue;
        const to = [...target.part.pos];
        to[axis] = item.value;
        expanded.push({ action: "edit", args: { target: target.target, op: "move", to } });
      }
      continue;
    }
    for (const target of targets) {
      // NOTE: `op` is deliberately KEPT. Every apply-level verb (replace/scatter/
      // distribute/align/ground) has already `continue`d above, so anything reaching here
      // is a plain edit verb — and handlers.edit dispatches on args.op. Deleting it made
      // all nine of move/rotate/scale/recolor/material/anchor/rename/delete/clone fail
      // with "unknown edit op: nil".
      const args: any = { ...item, target: target.target };
      delete args.select;
      delete args.spec;
      delete args.count;
      delete args.seed;
      delete args.region;
      delete args.from;
      delete args.via;
      delete args.axis;
      delete args.value;
      expanded.push({ action: "edit", args });
    }
  }
  return expanded;
}

registerTool(
  "rbx_apply",
  {
    title: "Apply bulk edits",
    description:
      "Apply explicit or filtered edits as one atomic Studio undo step. Supports move/rotate/scale/recolor/material/anchor/rename/delete/clone plus replace, scatter, distribute, align, and ground.",
    inputSchema: {
      ops: z.array(APPLY_ITEM).min(1).describe("Ordered edit operations; each uses target or select."),
      view: z.object({}).passthrough().optional().describe("Optional rbx_view options after the edit."),
    },
  },
  async (a) => {
    try {
      const ops = await expandApply(a.ops);
      const command = ops.some((op) => op.action === "ground") ? "apply" : "batch";
      const result = await bridge.sendCommand(command, { ops }, 120_000);
      if (a.view) {
        const view = await captureView(a.view);
        view.content.unshift({ type: "text", text: JSON.stringify({ applied: ops.length, result }) });
        return view;
      }
      return textResult({ applied: ops.length, result });
    } catch (e) {
      return errResult(e);
    }
  },
);

const PLACE_POINT = z.array(z.number()).length(3);
const PLACE_COUNT = z.number().int().min(1).max(500);
const PLACE_VERBS = ["place", "line", "grid", "ring", "scatter"] as const;
const PLACE_LINE = z.object({
  from: PLACE_POINT,
  to: PLACE_POINT,
  spacing: z.number().positive().optional(),
  count: PLACE_COUNT.optional(),
  via: PLACE_POINT.optional(),
});
const PLACE_INPUT = z
  .object({
    mode: z.literal("palette").optional().describe("'palette' returns the direct-child prefab manifest."),
    prefab: z.string().min(1).optional().describe("Direct child name in Workspace.Palette."),
    name: z.string().min(1).optional().describe("Placement group name; defaults to <prefab>s."),
    ground: z.boolean().optional().describe("Drop each clone onto the first surface below it."),
    groundTarget: z.string().min(1).max(512).optional().describe("Grounding target path/name; used with ground=true and limited to that BasePart/Model and descendants."),
    snap: z.number().positive().optional().describe("Quantise generated positions to this many studs."),
    abut: z.boolean().optional().describe("For line/grid, derive spacing from the prefab bbox so consecutive clones touch."),
    rotate: z.enum(["none", "random", "align"]).optional().describe("Yaw policy: none (default), random, or line/ring tangent."),
    jitter: z
      .union([
        z.number().nonnegative(),
        PLACE_POINT.refine((values) => values.every((value) => value >= 0), "jitter components must be non-negative"),
      ])
      .optional()
      .describe("Random position offset in studs; requires seed."),
    seed: z.number().int().optional().describe("Deterministic seed; required for scatter or jitter."),
    place: z
      .object({ at: PLACE_POINT, rotation: PLACE_POINT.optional() })
      .optional()
      .describe("Place one clone at [x,y,z]."),
    at: PLACE_POINT.optional().describe("Place one clone at [x,y,z] (shorthand for place.at)."),
    rotation: PLACE_POINT.optional().describe("Place shorthand rotation [rx,ry,rz] in degrees."),
    line: PLACE_LINE.optional().describe("Place along from -> to using spacing or count; via bends it with a quadratic curve."),
    grid: z
      .object({
        origin: PLACE_POINT,
        rows: PLACE_COUNT,
        cols: PLACE_COUNT,
        spacingX: z.number().positive().optional(),
        spacingZ: z.number().positive().optional(),
      })
      .optional()
      .describe("Place a rows x cols grid from origin."),
    ring: z
      .object({
        center: PLACE_POINT,
        radius: z.number().positive(),
        count: PLACE_COUNT,
        startAngle: z.number().optional(),
      })
      .optional()
      .describe("Place count clones around a ring."),
    scatter: z
      .object({ region: SYNC_REGION, count: PLACE_COUNT })
      .optional()
      .describe("Place count clones randomly in a center/radius or min/max region."),
  })
  .superRefine((args, ctx) => {
    const verbs = PLACE_VERBS.filter((verb) => args[verb] !== undefined);
    if (args.at !== undefined) verbs.push("place");
    if (args.mode === "palette") {
      if (
        verbs.length > 0 ||
        args.prefab !== undefined ||
        args.name !== undefined ||
        args.ground !== undefined ||
        args.groundTarget !== undefined ||
        args.snap !== undefined ||
        args.abut !== undefined ||
        args.rotate !== undefined ||
        args.jitter !== undefined ||
        args.seed !== undefined ||
        args.at !== undefined ||
        args.rotation !== undefined
      ) {
        ctx.addIssue({ code: "custom", path: ["mode"], message: "mode='palette' cannot include placement fields" });
      }
      return;
    }
    if (verbs.length !== 1) {
      ctx.addIssue({ code: "custom", path: ["mode"], message: "placement needs exactly one of place, line, grid, ring, or scatter" });
    }
    if (args.prefab === undefined) {
      ctx.addIssue({ code: "custom", path: ["prefab"], message: "placement needs prefab" });
    }
    if (args.groundTarget !== undefined && args.ground !== true) {
      ctx.addIssue({ code: "custom", path: ["groundTarget"], message: "groundTarget requires ground=true" });
    }
    if (args.abut && !args.line && !args.grid) {
      ctx.addIssue({ code: "custom", path: ["abut"], message: "abut only supports line or grid" });
    }
    if (args.line) {
      const sizing = Number(args.line.spacing !== undefined) + Number(args.line.count !== undefined);
      if (args.abut && sizing > 0) ctx.addIssue({ code: "custom", path: ["line"], message: "abut line cannot include spacing or count" });
      if (!args.abut && sizing !== 1) ctx.addIssue({ code: "custom", path: ["line"], message: "line needs exactly one of spacing or count" });
      if (args.abut && args.line.via) ctx.addIssue({ code: "custom", path: ["line", "via"], message: "abut line does not support via" });
    }
    if (args.grid) {
      const hasX = args.grid.spacingX !== undefined;
      const hasZ = args.grid.spacingZ !== undefined;
      if (args.abut && (hasX || hasZ)) ctx.addIssue({ code: "custom", path: ["grid"], message: "abut grid cannot include spacingX or spacingZ" });
      if (!args.abut && (!hasX || !hasZ)) ctx.addIssue({ code: "custom", path: ["grid"], message: "grid needs spacingX and spacingZ" });
    }
    if ((args.jitter !== undefined || verbs.includes("scatter")) && args.seed === undefined) {
      ctx.addIssue({ code: "custom", path: ["seed"], message: "scatter and jitter need seed" });
    }
    if (args.grid && args.grid.rows * args.grid.cols > 500) {
      ctx.addIssue({ code: "custom", path: ["grid"], message: "grid is capped at 500 instances" });
    }
  });
type PlaceInput = z.infer<typeof PLACE_INPUT>;

function cleanPlacePayload(args: PlaceInput) {
  if (args.mode === "palette") return { mode: "palette" };
  const { mode: _mode, ...payload } = args;
  return payload;
}

registerTool(
  "rbx_place",
  {
    title: "Place palette prefabs",
    description:
      "mode='palette' returns the direct-child prefab manifest. Otherwise clone the required prefab into Placements/<name> with exactly one verb object: place, line, grid, ring, or scatter. " +
      "Shared modifiers are ground, snap, rotate, jitter, seed, and abut; abut derives line/grid spacing from the prefab bbox. Placements include an O(n) adjacency-gap report and remain one undoable group (max 500 instances).",
    inputSchema: PLACE_INPUT,
  },
  async (raw) => {
    const args = raw as PlaceInput;
    try {
      const payload = cleanPlacePayload(args) as Record<string, unknown>;
      if (args.groundTarget !== undefined) {
        const validated = await validateGroundTarget(args.groundTarget);
        payload.groundTarget = validated.target;
      }
      return textResult(await bridge.sendCommand("place", payload, 120_000));
    } catch (e) {
      return errResult(e);
    }
  },
);

// --- selection bridge: read what the user clicked / show what you mean -------
registerTool(
  "rbx_selection",
  {
    title: "Get/set Studio selection",
    description:
      "mode='get' returns the instances the user has selected in Studio (name/class/path/bbox) — operate on 'this'. " +
      "mode='set' selects <target> so the user SEES what you're referring to (the blue selection box).",
    inputSchema: {
      mode: z.enum(["get", "set"]).describe("'get' read selection, 'set' select target."),
      target: z.string().optional().describe("set: instance full path preferred; an unambiguous name is also accepted."),
    },
  },
  async (a) => run("selection", { mode: a.mode, target: a.target })

);

// --- cast: raycast / volume overlap query ------------------------------------
registerTool(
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
    },
  },
  async (a) => run("cast", a, 15_000)

);

// --- script: READ Luau source (the read side sync never had) -----------------
registerTool(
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
registerTool(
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
registerTool(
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
registerTool(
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
registerTool(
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


// --- restore: sweep-undo every outstanding hide/recolor ----------------------
registerTool(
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


// --- place routing: pin commands to one Studio when several are open ---------
registerTool(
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
registerTool(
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

registerTool(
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

async function waitForListener(port: number, expectedPid: number | undefined, timeoutMs = 5_000) {
  const deadline = Date.now() + timeoutMs;
  let last: number | null = null;
  while (Date.now() < deadline) {
    last = await findListenerPid(port);
    if (last !== null && (expectedPid === undefined || last === expectedPid)) return last;
    await new Promise((resolve) => setTimeout(resolve, 100));
  }
  throw new Error(`BuildKit listener did not come up on port ${port} (last PID: ${last ?? "none"})`);
}

registerTool(
  "rbx_dev_reload",
  {
    title: "Rebuild and reload the BuildKit server",
    description:
      "Rebuilds the repo, verifies the viewer listener still belongs to the stale server, replaces that process with the new dist build, and verifies the new listener PID. " +
      "Refuses to terminate the current MCP process or a listener whose ownership changed during the build.",
    inputSchema: {},
  },
  async () => {
    try {
      const stalePid = await findListenerPid(VIEWER_PORT);
      if (stalePid === null) return errResult(new Error(`no BuildKit viewer listener found on port ${VIEWER_PORT}`));
      if (stalePid === process.pid) return errResult(new Error("current MCP process owns the bridge; restart it from the MCP host"));
      const command = buildDetachedRestartCommand({
        cwd: path.resolve(__dirname, ".."),
        port: VIEWER_PORT,
        stalePid,
        currentPid: process.pid,
      });
      const result = await runDetachedRestart(command);
      const listenerPid = await waitForListener(VIEWER_PORT, result.newPid);
      return textResult({ ...result, listenerPid, build: "ok", verified: listenerPid === result.newPid });
    } catch (e) {
      return errResult(e);
    }
  },
);

// --- status ------------------------------------------------------------------
registerTool(
  "rbx_status",
  {
    title: "BuildKit status",
    description: "Check connected Studio targets and the active place filter; report loaded server and bridge-owner build commits/timestamps/revisions, plugin session identities and loaded plugin revisions. Unknown metadata means that component needs rebuilding/reloading; source HEAD and installed files are not runtime evidence.",
    inputSchema: {},
  },
  async () => {
    const activePlace = bridge.getActivePlace();
    const cfg = bridge.getConfig() as Record<string, unknown>;
    const config = {
      path: bridge.configPath(),
      openCloudKeySet: !!cfg.openCloudKey, // never echo the key itself
      robloSecuritySet: !!cfg.robloSecurity, // avatar-preview session cookie; never echoed either
      creatorId: cfg.creatorId ?? null,
      comfyUrl: cfg.comfyUrl ?? null,
    };
    const runtimeStatus = async () => {
      const status = await bridge.getStatus();
      const expectedRevision = status.owner?.build.expectedPluginRevision;
      return {
        server: RUNTIME_IDENTITY,
        viewer: await viewerRuntimeStatus(),
        bridge: status,
        connectedPlaces: status.connectedPlaces,
        runtimePlaces: status.runtimePlaces,
        loadedPlugins: status.plugins.map(plugin => ({ ...plugin,
          matchesBridgeBuild: expectedRevision && plugin.build?.revision ? expectedRevision === plugin.build.revision : null,
        })),
      };
    };
    try {
      const pong = await bridge.sendCommand("ping", {}, 6000);
      return textResult({ connected: true, plugin: pong, ...await runtimeStatus(), activePlace, config });
    } catch (e) {
      return textResult({
        connected: false,
        ...await runtimeStatus(),
        activePlace,
        config,
        hint: "Open Studio and ensure BuildKitPlugin is enabled (Plugins toolbar). " + (e instanceof Error ? e.message : ""),
      });
    }
  }
);

// --- navcheck: pathfinding / walkability QA -----------------------------------
registerTool(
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
    },
  },
  async (a) => run("navcheck", a, 30_000)

);

// --- tag: CollectionService gameplay wiring ----------------------------------
registerTool(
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
registerTool(
  "rbx_attr",
  {
    title: "Instance attributes",
    description:
      "Get/set/list instance Attributes (gameplay state) without raw execute_luau. mode: 'set' (one undo; value is a string/number/bool, or [x,y,z] → Vector3), 'get' a named attribute, or 'list' all attributes on a target. Non-JSON values (Vector3/Color3) come back stringified.",
    inputSchema: {
      mode: z.enum(["set", "get", "list"]),
      target: z.string().describe("Instance full path preferred; an unambiguous name is also accepted."),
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
registerTool(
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
registerTool(
  "rbx_optimize",
  {
    title: "Performance / streaming audit",
    description:
      "Audit a target (or the whole workspace) for runtime cost: total parts, Precise-CollisionFidelity MeshParts (expensive), unanchored geometry, parts far from origin, big models, and StreamingEnabled. fix=true lowers Precise→Box CollisionFidelity (one undo). Complements rbx_qa (geometry lint) with the perf side.",
    inputSchema: {
      target: z.string().optional().describe("Instance full path preferred; an unambiguous name is also accepted. Omit = whole workspace."),
      fix: z.boolean().optional().describe("Lower Precise MeshPart CollisionFidelity to Box (one undo step). Default false."),
    },
  },
  async (a) => run("optimize", a, 60_000)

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

registerTool(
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
registerTool(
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
  if (shutdownStarted) return Promise.reject(new Error("BuildKit shutdown requested"));
  return new Promise((resolve, reject) => {
    const py = process.env.BK_PYTHON || "python";
    const child = spawn(py, [PIPELINE_PY, ...args], { env: { ...process.env, ...env } });
    pipelineChildren.add(child);
    let out = "";
    let err = "";
    let settled = false;
    const finish = (work: () => void) => {
      if (settled) return;
      settled = true;
      pipelineChildren.delete(child);
      work();
    };
    child.stdout?.on("data", (d) => (out += d.toString()));
    child.stderr?.on("data", (d) => (err += d.toString()));
    child.on("error", (error) => finish(() => reject(error)));
    child.on("close", (code) => {
      finish(() => {
        if (code !== 0) return reject(new Error(`pipeline exited ${code}: ${err.slice(-800)}`));
        const line = out.trim().split(/\r?\n/).filter(Boolean).pop() || "";
        try {
          resolve(JSON.parse(line));
        } catch {
          reject(new Error(`pipeline gave no JSON result. stderr tail: ${err.slice(-800)}`));
        }
      });
    });
  });
}

if (HAS_PIPELINE)
  registerTool(
  "rbx_gen_mesh",
  {
    title: "Generate a 3D mesh and import it to Roblox",
    description:
      "Local AI-gen -> Roblox pipeline: a text PROMPT (or an existing IMAGE) becomes a 3D mesh inserted into Studio as a MeshPart. " +
      "Chain: ComfyUI (RealVisXL concept image) -> Hunyuan3D (shape, ~20s on the local GPU) -> Blender glb->fbx -> Roblox Open Cloud upload -> InsertService:LoadAsset. " +
      "Shape-only by default (gray/untextured — color it with rbx_edit material/recolor); texture:true bakes a texture (~60s, heavier on the GPU). " +
      "REQUIRES the Open Cloud key + Creator ID in the website settings (held server-side, never in a place file). Slow (~60-90s): it runs real generation locally.",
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
      if (!key) return errResult("Open Cloud key not set — enter it in the website settings and hit Save.");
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

const ALWAYS_ENABLED_TOOLS = new Set([
  "rbx_map",
  "rbx_mirror_render",
  "rbx_view",
  "rbx_apply",
  "rbx_dev_reload",
  "rbx_status",
  "rbx_qa",
  "rbx_checkpoint",
  "rbx_enable_tools",
  "rbx_list_tools",
  "rbx_guidance",
  "rbx_stage_invoke",
]);

registerTool(
  "rbx_guidance",
  {
    title: "Read BuildKit authoring guidance",
    description: GUIDANCE_INSTRUCTIONS + " Omit path for the feature-to-skill index. Read full skill files and linked references with repo-relative skills/.../*.md paths. Read-only; always available.",
    inputSchema: { path: z.string().max(300).optional().describe("Repo-relative Markdown path under skills/. Omit for the routing index.") },
    annotations: { readOnlyHint: true },
  },
  async (a) => {
    try { return textResult(await readGuidance(a.path)); }
    catch (e) { return errResult(e); }
  }
);

registerTool(
  "rbx_enable_tools",
  {
    title: "Enable BuildKit tools",
    description: "Enable one or more lazy-loaded BuildKit tools by exact name. Use rbx_list_tools first when you need to search the catalog.",
    inputSchema: {
      names: z.array(z.string().min(1)).min(1).max(50).describe("Exact tool names to enable."),
    },
  },
  async (a) => {
    const enabled: string[] = [];
    const unknown: string[] = [];
    for (const name of new Set(a.names)) {
      const entry = toolCatalog.get(name);
      if (!entry) {
        unknown.push(name);
        continue;
      }
      if (!entry.handle.enabled) entry.handle.enable();
      enabled.push(name);
    }
    return textResult({ enabled, unknown, clientCatalog: "unknown; server enablement does not prove the client refreshed tools/list", fallback: "rbx_stage_invoke for the listed Stage tools", skills: guidanceForTools(enabled), guidance: "Read these skill paths with rbx_guidance before first use; reuse guidance already read in this context." });
  }
);

registerTool(
  "rbx_list_tools",
  {
    title: "Search BuildKit tools",
    description: "Search all BuildKit tools, including lazy-loaded tools. Returns a compact page of names/titles and workbench entry points. Search by page, tool name, title or description; use nextOffset for more, details=true for full descriptions.",
    inputSchema: {
      query: z.string().max(256).optional().describe("Case-insensitive search. Omit to browse the catalog."),
      offset: z.number().int().min(0).optional().describe("Result offset; default 0."),
      limit: z.number().int().min(1).max(100).optional().describe("Page size; default 20, maximum 100."),
      details: z.boolean().optional().describe("Include full descriptions and workbench notes. Default false."),
      schemas: z.boolean().optional().describe("Include authoritative JSON input schemas, even for disabled tools. Use a narrow query to limit output."),
    },
  },
  async (a) => {
    const query = a.query?.trim().toLowerCase() ?? "";
    const workbenches = WORKBENCH_TOOLS.filter(page => !query || `${page.page} ${page.title} ${page.tools.join(" ")}`.toLowerCase().includes(query))
      .map(page => ({ ...page, skills: WORKBENCH_SKILLS[page.page].map(name => `skills/${name}/SKILL.md`) }));
    const pageTools = new Set<string>(workbenches.flatMap(page => [...page.tools]));
    const tools = [...toolCatalog.entries()]
      .filter(([name, entry]) => !query || pageTools.has(name) || `${name} ${entry.title ?? ""} ${entry.description ?? ""}`.toLowerCase().includes(query))
      .map(([name, entry]) => ({ name, title: entry.title, skills: guidanceForTools([name]), ...(a.details ? { description: entry.description } : {}), ...(a.schemas ? { inputSchema: z.toJSONSchema(entry.schema, { target: "draft-7", io: "input" }) } : {}), ...(stageInvocations.has(name) ? { invoke: "rbx_stage_invoke" } : {}), enabled: entry.handle.enabled }));
    const rank = (name: string) => name === query ? 0 : pageTools.has(name) ? 1 : name.includes(query) ? 2 : 3;
    tools.sort((left, right) => rank(left.name) - rank(right.name) || left.name.localeCompare(right.name));
    const offset = a.offset ?? 0, limit = a.limit ?? 20, page = tools.slice(offset, offset + limit);
    return textResult({ tools: page, total: tools.length, offset, limit, nextOffset: offset + page.length < tools.length ? offset + page.length : null,
      workbenches: a.details ? workbenches : workbenches.map(({ page, tools, skills }) => ({ page, tools, skills })), guidance: "rbx_guidance" });
  }
);

registerTool("rbx_stage_invoke", {
  title: "Invoke a supported Stage tool without client catalog refresh",
  description: "Always-available, narrow Stage invocation route. Discover authoritative schemas with rbx_list_tools schemas=true, then send an exact listed Stage name and arguments. Reuses the same validation, shared-owner routing and commit guards, and returns original text/image results. Does not invoke arbitrary MCP or Studio tools.",
  inputSchema: { name: z.string().min(1).max(100), args: z.record(z.string(), z.unknown()).optional() },
}, async args => {
  try {
    const invoke = stageInvocations.get(args.name);
    const contract = sharedStageTools.get(args.name);
    if (!invoke || !contract) throw new Error("unsupported Stage tool; discover supported names with rbx_list_tools");
    return await invoke(contract.schema.parse(args.args ?? {}));
  } catch (error) { return errResult(error); }
});

// The SDK filters disabled handles out of tools/list and emits tools/list_changed. Do this
// before connecting the transport so the first client snapshot is already lazy-loaded.
for (const [name, entry] of toolCatalog) {
  if (!ALWAYS_ENABLED_TOOLS.has(name)) entry.handle.disable();
}

// Static viewer files and the shared SSE stream live in this process so stage ops and
// mirror sync reach open browser tabs directly.
const VIEWER_MIME: Record<string, string> = {
  ".html": "text/html",
  ".json": "application/json",
  ".js": "text/javascript",
  ".mjs": "text/javascript",
  ".css": "text/css",
};
const MAX_VIEWER_BODY_BYTES = 2 * 1024 * 1024;
const MAX_UI_BODY_BYTES = 64 * 1024 * 1024;
const MAX_UI_SETTINGS_BODY_BYTES = 128 * 1024;
const UI_ALLOWED_HOSTS = new Set([`127.0.0.1:${VIEWER_PORT}`, `localhost:${VIEWER_PORT}`]);
const UI_ALLOWED_ORIGINS = new Set([...UI_ALLOWED_HOSTS].map((host) => `http://${host}`));

function viewerJson(res: import("node:http").ServerResponse, status: number, value: unknown) {
  res.writeHead(status, { "content-type": "application/json", "cache-control": "no-store" });
  res.end(JSON.stringify(value));
}

function readViewerJson(req: import("node:http").IncomingMessage, maxBytes = MAX_VIEWER_BODY_BYTES): Promise<any> {
  return new Promise((resolve, reject) => {
    let body = "";
    let bytes = 0;
    let tooLarge = false;
    req.setEncoding("utf8");
    req.on("data", (chunk) => {
      if (tooLarge) return;
      bytes += Buffer.byteLength(chunk);
      if (bytes > maxBytes) {
        tooLarge = true;
        return;
      }
      body += chunk;
    });
    req.on("error", reject);
    req.on("end", () => {
      if (tooLarge) {
        reject(new Error(`request body exceeds ${maxBytes} bytes`));
        return;
      }
      try {
        resolve(JSON.parse(body || "{}"));
      } catch {
        reject(new Error("bad json"));
      }
    });
  });
}

function isJsonRequest(req: import("node:http").IncomingMessage): boolean {
  return String(req.headers["content-type"] || "").split(";", 1)[0].trim().toLowerCase() === "application/json";
}

function guardUiRequest(req: import("node:http").IncomingMessage, res: import("node:http").ServerResponse, internal = false): boolean {
  const host = String(req.headers.host || "").toLowerCase();
  if (!UI_ALLOWED_HOSTS.has(host)) {
    viewerJson(res, 403, { ok: false, error: "foreign host" });
    return false;
  }
  const origin = req.headers.origin;
  if (origin !== undefined && !UI_ALLOWED_ORIGINS.has(String(origin).toLowerCase())) {
    viewerJson(res, 403, { ok: false, error: "foreign origin" });
    return false;
  }
  if (internal && (origin !== undefined || req.headers["sec-fetch-site"] !== undefined)) {
    viewerJson(res, 403, { ok: false, error: "internal UI relay only" });
    return false;
  }
  return true;
}

function applyStageOpPatch(current: StageOp, data: any): StageOp | null {
  const patch = data.patch;
  const patchObject = patch && typeof patch === "object" && !Array.isArray(patch) ? patch as Record<string, unknown> : null;
  const patchIsOp = !!patchObject && (patchObject.action === "build" || patchObject.action === "edit") && patchObject.args && typeof patchObject.args === "object" && !Array.isArray(patchObject.args);
  const partIndex = data.partIndex;
  if (partIndex !== undefined && (!Number.isInteger(partIndex) || partIndex < 0)) throw new Error("stage patch partIndex must be a non-negative integer");
  if (data.remove === true || (patchObject?.remove === true && !patchIsOp)) {
    if (partIndex === undefined) return null;
    if (current.action !== "build" || current.args.kind !== "prop" || !Array.isArray(current.args.parts)) throw new Error("stage patch partIndex requires a prop with parts");
    if (partIndex >= current.args.parts.length) throw new Error("stage patch partIndex is out of range");
    return parseStageOps([{ action: current.action, args: { ...current.args, parts: current.args.parts.filter((_, index) => index !== partIndex) } }])[0];
  }
  if (partIndex !== undefined) {
    if (current.action !== "build" || current.args.kind !== "prop" || !Array.isArray(current.args.parts)) throw new Error("stage patch partIndex requires a prop with parts");
    if (patchIsOp) {
      const replacement = parseStageOps([patch])[0];
      if (replacement.action !== "build" || replacement.args.kind !== "prop" || !Array.isArray(replacement.args.parts)) throw new Error("stage patch partIndex requires a prop with parts");
      if (partIndex >= replacement.args.parts.length) throw new Error("stage patch partIndex is out of range");
      return replacement;
    }
    if (!patchObject) throw new Error("stage patch must be an operation or part object");
    if (partIndex >= current.args.parts.length) throw new Error("stage patch partIndex is out of range");
    return parseStageOps([{ action: current.action, args: { ...current.args, parts: current.args.parts.map((part, index) => index === partIndex ? patchObject : part) } }])[0];
  }
  return parseStageOps([patch])[0];
}

function applyStagePatch(stage: StageRuntime, data: any, label = "Edit stage") {
  if (data && data.index !== undefined) {
    if (!Number.isInteger(data.index) || data.index < 0) throw new Error("stage patch index must be a non-negative integer");
    const snapshot = stage.state.snapshot();
    let generated = 0;
    let target: { owner: string | null; manualIndex: number; current: StageOp; next: StageOp[] } | undefined;
    for (const generation of snapshot.generations) {
      if (!generation.enabled) continue;
      const count = generation.ops.length;
      if (data.index < generated + count) {
        const promoted = parseStageOps(generation.ops);
        const manualIndex = data.index - generated;
        target = {
          owner: generation.name,
          manualIndex,
          current: promoted[manualIndex],
          next: [...promoted, ...stage.manualOps],
        };
        break;
      }
      generated += count;
    }
    if (!target) {
      const manualIndex = data.index - generated;
      if (manualIndex < 0 || manualIndex >= stage.manualOps.length) throw new Error("stage patch index is not a manual op");
      target = { owner: null, manualIndex, current: stage.manualOps[manualIndex], next: [...stage.manualOps] };
    }
    const { owner, manualIndex, current, next } = target;
    const patched = applyStageOpPatch(current, data);
    if (patched === null) next.splice(manualIndex, 1);
    else next[manualIndex] = patched;
    return mutateStage(stage, () => {
      if (owner !== null) stage.state.setGenerationEnabled(owner, false);
      setManualStage(stage, next);
    }, label);
  }
  const ops = parseStageOps(data?.ops);
  if (data?.mode === "append" || data?.append === true) return mutateStage(stage, () => setManualStage(stage, [...stage.manualOps, ...ops]), label);
  return mutateStage(stage, () => setManualStage(stage, ops), label);
}

type StagePatchRequest = { index: number; patch: Record<string, unknown>; partIndex?: number };

function parseStagePatchRequest(value: unknown, itemIndex: number): StagePatchRequest {
  if (!value || typeof value !== "object" || Array.isArray(value)) throw new Error(`stage patches item ${itemIndex + 1} must be an object`);
  const item = value as Record<string, unknown>;
  if (!Number.isInteger(item.index) || (item.index as number) < 0) throw new Error(`stage patches item ${itemIndex + 1} index must be a non-negative integer`);
  if (!item.patch || typeof item.patch !== "object" || Array.isArray(item.patch)) throw new Error(`stage patches item ${itemIndex + 1} patch must be an object`);
  if (item.partIndex !== undefined && (!Number.isInteger(item.partIndex) || (item.partIndex as number) < 0)) {
    throw new Error(`stage patches item ${itemIndex + 1} partIndex must be a non-negative integer`);
  }
  return {
    index: item.index as number,
    patch: item.patch as Record<string, unknown>,
    ...(item.partIndex === undefined ? {} : { partIndex: item.partIndex as number }),
  };
}

function applyStagePatches(stage: StageRuntime, data: unknown, label = "Edit stage"): boolean {
  if (!data || typeof data !== "object" || Array.isArray(data) || !Array.isArray((data as Record<string, unknown>).patches)) {
    throw new Error("stage patches must be an object with a non-empty patches array");
  }
  const expectedRevision = (data as Record<string, unknown>).expectedRevision;
  if (expectedRevision !== undefined && expectedRevision !== stage.revision) throw new Error("Stage changed: refresh before applying this edit");
  const rawPatches = (data as { patches: unknown[] }).patches;
  if (rawPatches.length === 0) throw new Error("stage patches must contain at least one patch");
  const patches = rawPatches.map(parseStagePatchRequest);
  const snapshot = stage.state.snapshot();
  const entries: { owner: string | null; working: StageOp | null }[] = [];
  const generatedEntries = new Map<string, { owner: string | null; working: StageOp | null }[]>();
  const manualEntries: { owner: string | null; working: StageOp | null }[] = [];

  for (const generation of snapshot.generations) {
    if (!generation.enabled) continue;
    const ownerEntries: { owner: string | null; working: StageOp | null }[] = [];
    for (const op of parseStageOps(generation.ops)) {
      const entry = { owner: generation.name, working: structuredClone(op) };
      entries.push(entry);
      ownerEntries.push(entry);
    }
    generatedEntries.set(generation.name, ownerEntries);
  }
  // Keep request indices aligned with the actual visible snapshot. The append route has
  // historically updated StageState before its canonical manualStageOps mirror, so using
  // the latter here could apply a valid batch to the wrong manual op.
  for (const op of snapshot.ops.slice(entries.length)) {
    const entry = { owner: null, working: structuredClone(op) };
    entries.push(entry);
    manualEntries.push(entry);
  }

  const promotedOwners = new Set<string>();
  for (const patch of patches) {
    const entry = entries[patch.index];
    if (!entry) throw new Error(`stage patches index ${patch.index} is out of range`);
    if (entry.working === null) throw new Error(`stage patches index ${patch.index} was already removed`);
    entry.working = applyStageOpPatch(entry.working, patch);
    if (entry.owner !== null) promotedOwners.add(entry.owner);
  }

  const next: StageOp[] = [];
  for (const generation of snapshot.generations) {
    if (!generation.enabled || !promotedOwners.has(generation.name)) continue;
    for (const entry of generatedEntries.get(generation.name) ?? []) {
      if (entry.working !== null) next.push(entry.working);
    }
  }
  for (const entry of manualEntries) {
    if (entry.working !== null) next.push(entry.working);
  }
  const validated = parseStageOps(next);
  return mutateStage(stage, () => {
    for (const owner of promotedOwners) stage.state.setGenerationEnabled(owner, false);
    setManualStage(stage, validated);
  }, label);
}

function applyStageReparentRoute(stage: StageRuntime, data: unknown, label = "Reparent stage"): boolean {
  const request = parseStageReparentRequest(data);
  const snapshot = stage.state.snapshot();
  const entries: { owner: string | null; op: StageOp }[] = [];
  for (const generation of snapshot.generations) {
    if (!generation.enabled) continue;
    for (const op of parseStageOps(generation.ops)) entries.push({ owner: generation.name, op });
  }
  for (const op of snapshot.ops.slice(entries.length)) entries.push({ owner: null, op: structuredClone(op) });
  const result = applyStageReparent(entries, request);
  const next: StageOp[] = [];
  for (const generation of snapshot.generations) {
    if (!generation.enabled) continue;
    if (!result.promotedOwners.has(generation.name)) {
      next.push(...generation.ops.map((op) => structuredClone(op)));
      continue;
    }
    next.push(...result.entries.filter((entry) => entry.owner === generation.name).map((entry) => entry.op));
  }
  next.push(...result.entries.filter((entry) => entry.owner === null).map((entry) => entry.op));
  const validated = parseStageOps(next);
  return mutateStage(stage, () => {
    for (const owner of result.promotedOwners) stage.state.setGenerationEnabled(owner, false);
    setManualStage(stage, validated);
  }, label);
}

function parseMirrorTransform(data: any) {
  if (!data || typeof data.target !== "string" || !data.target.startsWith("Workspace.")) {
    throw new Error("mirror transform target must be a Workspace path");
  }
  const vector = (key: string) => {
    const value = data[key];
    if (!Array.isArray(value) || value.length !== 3 || !value.every((entry) => typeof entry === "number" && Number.isFinite(entry))) {
      throw new Error(`mirror transform ${key} must be [x,y,z]`);
    }
    return value;
  };
  const position = vector("position");
  const rotation = vector("rotation");
  const size = vector("size");
  if (size.some((entry: number) => entry <= 0)) throw new Error("mirror transform size must be positive");
  return { target: data.target, position, rotation, size };
}

function parseMirrorTransforms(data: unknown) {
  if (!data || typeof data !== "object" || Array.isArray(data) || !Array.isArray((data as Record<string, unknown>).transforms)) {
    throw new Error("mirror transforms must be an object with a non-empty transforms array");
  }
  const transforms = (data as { transforms: unknown[] }).transforms;
  if (transforms.length === 0) throw new Error("mirror transforms must contain at least one transform");
  return transforms.map((transform, index) => {
    try {
      return parseMirrorTransform(transform);
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      throw new Error(`mirror transforms item ${index + 1}: ${message}`);
    }
  });
}

function parseClientTransformMeta(data: any) {
  if (data?.clientRevision !== undefined && (!Number.isInteger(data.clientRevision) || data.clientRevision < 1)) {
    throw new Error("clientRevision must be a positive integer");
  }
  if (data?.requestId !== undefined && (typeof data.requestId !== "string" || data.requestId.length < 1 || data.requestId.length > 120)) {
    throw new Error("requestId must be a non-empty string of at most 120 characters");
  }
  return {
    clientRevision: data?.clientRevision as number | undefined,
    requestId: data?.requestId as string | undefined,
  };
}

function parseStageClientRevision(data: any): number | undefined {
  if (data?.clientRevision === undefined) return undefined;
  if (!Number.isInteger(data.clientRevision) || data.clientRevision < 1) {
    throw new Error("clientRevision must be a positive integer");
  }
  return data.clientRevision;
}

let mirrorTransformTail: Promise<void> = Promise.resolve();
function queueMirrorTransform<T>(work: () => Promise<T>): Promise<T> {
  const request = mirrorTransformTail.then(work, work);
  mirrorTransformTail = request.then(() => undefined, () => undefined);
  return request;
}

async function applyClientMirrorTransforms(
  transforms: MirrorTransform[],
  meta: { clientRevision?: number; requestId?: string },
) {
  await loadMirrorFromDisk();
  const result = await applyStudioMirrorTransforms(bridge, transforms, dump => writeMirror(dump, true));
  return {
    ok: true,
    count: transforms.length,
    result,
    ...meta,
    revision: mirrorRevision,
    mirror: currentMirrorSnapshot(),
  };
}

function startViewerServer(): Promise<void> {
  if (shutdownStarted) return Promise.reject(new Error("BuildKit shutdown requested"));
  const startPromise = new Promise<void>((resolve, reject) => {
  let settled = false;
  let cancel: (() => void) | undefined;
  const finish = (error?: Error) => {
    if (settled) return;
    settled = true;
    if (viewerStartCancel === cancel) viewerStartCancel = undefined;
    if (error) reject(error);
    else resolve();
  };
  const server = createServer((req, res) => {
    const retainedSessions = new Map<StageRuntime, () => void>();
    const handler = (async () => {
    if (!guardUiRequest(req, res)) return;
    if (shutdownStarted) {
      viewerJson(res, 503, { ok: false, error: "BuildKit is shutting down" });
      return;
    }
    // Legacy bookmarks and clients use the same store, never a second library.
    const url = (req.url || "/").replace(/^\/photobooth(?=[/.?-]|$)/, '/forge');
    const requestUrl = new URL(url, `http://127.0.0.1:${VIEWER_PORT}`);
    const eventPath = requestUrl.pathname;
    if(eventPath==='/mesh-studio/api'){
      if(req.method==='GET'){viewerJson(res,200,await meshStudio.request({action:requestUrl.searchParams.get('action')||'read'}));return;}
      if(req.method==='POST'&&isJsonRequest(req)){viewerJson(res,200,await meshStudio.request(await readViewerJson(req,48*1024*1024)));return;}
      viewerJson(res,405,{error:'Expected GET or JSON POST'});return;
    }
    if (eventPath === '/forge/upload') {
      if (req.method === 'GET') {
        const { openCloudKeySet, creatorId, creatorType } = readUiSettings(bridge);
        viewerJson(res, 200, { openCloudKeySet, creatorId, creatorType }); return;
      }
      if (req.method !== 'POST' || !isJsonRequest(req)) { viewerJson(res, 405, { error: 'Expected GET or JSON POST' }); return; }
      const body = await readViewerJson(req, 28 * 1024 * 1024);
      if (body.entryId !== undefined) {
        const {entryId}=z.object({entryId:z.string().uuid()}).strict().parse(body);
        let task=photoUploads.get(entryId);
        if (!task) {
          task=(async()=>{
            const item=(await forgeLibrary.list()).find(item=>item.id===entryId);
            if (!item?.image) throw Error('Saved image not found');
            if (item.upload?.status==='ready') return item.upload;
            const result=item.upload?.operationPath ? await pollUiImage(bridge,item.upload.operationPath) : await uploadUiImage(bridge,{id:item.id,name:item.name,dataBase64:item.image.slice(22),mimeType:'image/png'});
            return forgeLibrary.updateUpload(entryId,result);
          })();
          photoUploads.set(entryId,task);task.finally(()=>photoUploads.delete(entryId)).catch(()=>{});
        }
        viewerJson(res,200,{result:await task});return;
      }
      if (body.operationPath !== undefined) {
        const operation = z.object({ operationPath: z.string().regex(/^operations\/[A-Za-z0-9_-]+$/) }).strict().parse(body);
        viewerJson(res, 200, { result: await pollUiImage(bridge, operation.operationPath) }); return;
      }
      const image = z.object({ name: z.string().trim().min(1).max(80), dataBase64: z.string().min(1).max(28 * 1024 * 1024) }).strict().parse(body);
      viewerJson(res, 200, { result: await uploadUiImage(bridge, { ...image, id: randomUUID(), mimeType: 'image/png' }) }); return;
    }
    if (eventPath === '/forge/library') {
      if (req.method === 'GET') { viewerJson(res, 200, { entries: await forgeLibrary.list() }); return; }
      if (req.method === 'DELETE') { const removed = await forgeLibrary.remove(requestUrl.searchParams.get('id') || ''); viewerJson(res, removed ? 200 : 404, {ok:removed}); return; }
      if (req.method === 'POST' && isJsonRequest(req)) { viewerJson(res, 200, { entry: await forgeLibrary.save(await readViewerJson(req, 32 * 1024 * 1024)) }); return; }
      viewerJson(res, 405, { error: 'Expected GET or JSON POST' }); return;
    }
    if (eventPath === '/forge/scene' && req.method === 'POST') {
      const input=z.object({terrainRegion:terrainRegionSchema.optional()}).strict().parse(await readViewerJson(req));
      const captured:any=await bridge.sendCommand('forge_scene',{},120000);
      if(input.terrainRegion) captured.models[0].terrain=await directorStudio.captureTerrain(input.terrainRegion);
      const scene=forgeScene.parse(captured);
      viewerJson(res,200,{scene});return;
    }
    if (eventPath === '/forge/selection' && req.method === 'GET') {
      viewerJson(res, 200, { capture: forgeCapture }); return;
    }
    if (eventPath === "/runtime/status" && req.method === "GET") {
      if (!guardUiRequest(req, res)) return;
      viewerJson(res, 200, { server: RUNTIME_IDENTITY });
      return;
    }
    const requestedSession = () => {
      const stage = stageRuntime(requestUrl.searchParams.get("session") ?? undefined);
      if (!retainedSessions.has(stage)) retainedSessions.set(stage, acquireStageOperation(stage));
      return stage;
    };
    if (eventPath.startsWith("/mesh/")) {
      if (!guardUiRequest(req, res)) return;
      if (eventPath === "/mesh/imports" && req.method === "GET") { viewerJson(res, 200, { ok: true, imports: await meshImports.list() }); return; }
      if (req.method !== "POST") { viewerJson(res, 405, { ok: false, error: "method not allowed" }); return; }
      if (!isJsonRequest(req)) { viewerJson(res, 415, { ok: false, error: "expected application/json" }); return; }
      if (eventPath === "/mesh/import") {
        const body = await readViewerJson(req, 32 * 1024 * 1024);
        const name = z.string().min(1).max(160).parse(body.name);
        if (typeof body.base64 !== "string" || body.base64.length > 28 * 1024 * 1024 || body.base64.length % 4 !== 0 || !/^[A-Za-z0-9+/]+={0,2}$/.test(body.base64)) throw new Error("invalid FBX base64 payload");
        viewerJson(res, 200, { ok: true, result: await meshImports.import({ name, bytes: Buffer.from(body.base64, "base64"), preview: body.preview }) }); return;
      }
      if (eventPath === "/mesh/resume") {
        const body = await readViewerJson(req, 4096);
        viewerJson(res, 200, { ok: true, result: await meshImports.resume(z.string().regex(/^[a-f0-9]{64}$/).parse(body.hash)) }); return;
      }
      viewerJson(res, 404, { ok: false, error: "unknown mesh route" }); return;
    }
    if (await handleDirectorStudioRequest(req, res, { store: directorStudio, guardUiRequest, isJsonRequest, readJson: readViewerJson, json: viewerJson })) return;
    if (await handleDirectorRequest(req, res, {
      guardUiRequest, isJsonRequest, readJson: readViewerJson, json: viewerJson,
      store: directorStore, capture: directorRenderer.capture.bind(directorRenderer),
    })) return;
    if (eventPath.startsWith("/scripts/")) {
      if (!guardUiRequest(req, res)) return;
      if (req.method === "POST" && !isJsonRequest(req)) { viewerJson(res, 415, { ok: false, error: "expected application/json" }); return; }
      try {
        const result = await scriptTools.route(req.method ?? "GET", eventPath, req.method === "POST" ? await readViewerJson(req, 8 * 1024 * 1024) : {});
        if (result === null || result === undefined) viewerJson(res, 404, { ok: false, error: "Unknown Scripts route" });
        else viewerJson(res, 200, result);
      } catch (error) { viewerJson(res, 400, { ok: false, error: error instanceof Error ? error.message : String(error) }); }
      return;
    }
    if (eventPath === '/animation/library') {
      if (req.method === 'DELETE') { const removed = await deleteAnimationLibrary(requestUrl.searchParams.get('id') || ''); viewerJson(res, removed ? 200 : 404, {ok:removed}); return; }
      if (req.method === 'GET') { viewerJson(res, 200, { ok:true, entries:await listAnimationLibrary() }); return; }
      if (req.method === 'POST' && isJsonRequest(req)) { viewerJson(res, 200, { ok:true, entry:await saveAnimationLibrary(await readViewerJson(req, 8 * 1024 * 1024)) }); return; }
      viewerJson(res, 405, {ok:false, error:'Expected GET or JSON POST'}); return;
    }
    if (eventPath === "/animation/saved" && (req.method === "GET" || req.method === "POST")) {
      if (!guardUiRequest(req, res)) return;
      if (req.method === "GET") { viewerJson(res, 200, { ok: true, document: await loadAnimation() }); return; }
      if (!isJsonRequest(req)) { viewerJson(res, 415, { ok: false, error: "expected application/json" }); return; }
      const input = await readViewerJson(req);
      let document;
      try { document = validateAnimation(input.document); }
      catch (error) { viewerJson(res, 400, { ok: false, error: String(error) }); return; }
      viewerJson(res, 200, { ok: true, ...await saveAnimation(document) }); return;
    }
    if (eventPath === "/animation/insert" && req.method === "POST") {
      if (!guardUiRequest(req, res)) return;
      if (!isJsonRequest(req)) { viewerJson(res, 415, { ok: false, error: "expected application/json" }); return; }
      const input=z.object({document:z.unknown()}).strict().parse(await readViewerJson(req));
      const payload=animationSceneInsert(input.document);
      viewerJson(res,200,await bridge.sendCommand('animation_scene_insert',payload,120000)); return;
    }
    if (eventPath === "/animation/action" && req.method === "POST") {
      if (!guardUiRequest(req, res)) return;
      if (!isJsonRequest(req)) { viewerJson(res, 415, { ok: false, error: "expected application/json" }); return; }
      const result = animationHttpHandler(req.method, await readViewerJson(req));
      if (result.status === 200 && "sequence" in result.body && "document" in result.body) {
        viewerJson(res, result.status, { ...result.body, saved: await saveAnimationExport(result.body.document) }); return;
      }
      viewerJson(res, result.status, result.body); return;
    }
    if (eventPath === "/render/video" && req.method === "POST") {
      if (!guardUiRequest(req, res)) return;
      if (!isJsonRequest(req)) { viewerJson(res, 415, { ok: false, error: "expected application/json" }); return; }
      const controller = new AbortController();
      const disconnected = () => { if (!res.writableEnded) controller.abort(); }; res.on("close", disconnected);
      try { viewerJson(res, 200, await captureVideo(await readViewerJson(req, 8 * 1024 * 1024), controller.signal)); }
      catch (error) { if (!res.destroyed) viewerJson(res, 400, { ok: false, error: error instanceof Error ? error.message : String(error) }); }
      finally { res.removeListener("close", disconnected); }
      return;
    }
    if (eventPath.startsWith("/render/video/") && req.method === "GET") {
      if (!guardUiRequest(req, res)) return;
      const match = /^\/render\/video\/([^/]+)\/([^/]+)$/.exec(eventPath);
      try {
        if (!match) throw Error("Invalid video URL");
        const bytes = await readVideoArtifact(DATA_DIR, match[1], match[2]);
        const mime: Record<string, string> = { mp4: "video/mp4", webm: "video/webm", gif: "image/gif", png: "image/png" };
        res.writeHead(200, { "content-type": mime[match[2].split(".").pop()!], "content-length": bytes.length, "cache-control": "private, max-age=3600", "x-content-type-options": "nosniff" }); res.end(bytes);
      } catch { viewerJson(res, 404, { ok: false, error: "Video artifact not found" }); }
      return;
    }
    if (eventPath.startsWith("/vfx/")) {
      if (!guardUiRequest(req, res)) return;
      if (req.method === "POST" && !isJsonRequest(req)) { viewerJson(res, 415, { ok: false, error: "expected application/json" }); return; }
      await vfxHttp({ method: req.method, path: eventPath, query: requestUrl.searchParams, readJson: () => readViewerJson(req, MAX_UI_SETTINGS_BODY_BYTES), json: (status, value) => viewerJson(res, status, value) });
      return;
    }
    if (eventPath === "/analytics/settings" && (req.method === "GET" || req.method === "POST")) {
      if (!guardUiRequest(req, res)) return;
      if (req.method === "POST" && !isJsonRequest(req)) { viewerJson(res, 415, { ok: false, error: "expected application/json" }); return; }
      const settings = req.method === "POST" ? telemetrySettingsSchema.parse(await readViewerJson(req, 4096)) : {};
      viewerJson(res, 200, await bridge.sendCommand("telemetry", { ...settings, action: req.method === "GET" ? "status" : "configure" }, 12000)); return;
    }
    if (eventPath.startsWith("/analytics/")) {
      if (!guardUiRequest(req, res)) return;
      if (!(await telemetry.handle(req, res, eventPath))) viewerJson(res, 404, { ok: false, error: "Unknown analytics route" });
      return;
    }
    if (eventPath.startsWith("/avatar/vendor/") && req.method === "GET") {
      const files: Record<string, string> = { "renderer.js": "dist/index.js", "draco_decoder.js": "dist/draco_decoder.js", "LICENSE": "LICENSE" };
      const file = files[eventPath.slice("/avatar/vendor/".length)];
      if (!file) { viewerJson(res, 404, { ok: false, error: "Unknown renderer file" }); return; }
      const bytes = await readFile(path.resolve(__dirname, "..", "node_modules", "roavatar-renderer", file));
      res.writeHead(200, { "content-type": file.endsWith(".js") ? "text/javascript" : "text/plain", "x-content-type-options": "nosniff" });
      res.end(bytes); return;
    }
    if (eventPath === "/avatar/library" && ["GET", "POST", "DELETE"].includes(req.method ?? "")) {
      if (!guardUiRequest(req, res)) return;
      try {
        if (req.method === "POST") {
          if (!isJsonRequest(req)) { viewerJson(res, 415, { ok: false, error: "expected application/json" }); return; }
          const saved = await avatarLibrary.save(await readViewerJson(req, MAX_UI_SETTINGS_BODY_BYTES));
          viewerJson(res, 200, { ok: true, saved, outfits: await avatarLibrary.list() });
          return;
        }
        if (req.method === "DELETE") {
          const removed = await avatarLibrary.remove(requestUrl.searchParams.get("id") ?? "");
          viewerJson(res, removed ? 200 : 404, { ok: removed, ...(removed ? { outfits: await avatarLibrary.list() } : { error: "no saved outfit with that id" }) });
          return;
        }
        viewerJson(res, 200, { ok: true, outfits: await avatarLibrary.list() });
      } catch (error) { viewerJson(res, 400, { ok: false, error: error instanceof Error ? error.message : String(error) }); }
      return;
    }
    if (eventPath === "/avatar/auth" && (req.method === "GET" || req.method === "POST")) {
      if (!guardUiRequest(req, res)) return;
      try {
        if (req.method === "POST") {
          if (!isJsonRequest(req)) { viewerJson(res, 415, { ok: false, error: "expected application/json" }); return; }
          const body = await readViewerJson(req, MAX_UI_SETTINGS_BODY_BYTES);
          const cookie = body.cookie === "" ? "" : avatarCookie(body.cookie);
          if (cookie === null) throw new Error("cookie is required");
          if (!(await bridge.persistConfig({ robloSecurity: cookie }))) throw new Error("the cookie could not be saved");
        }
        viewerJson(res, 200, { ok: true, signedIn: syncAvatarCookie() });
      } catch (error) { viewerJson(res, 400, { ok: false, error: error instanceof Error ? error.message : String(error) }); }
      return;
    }
    if (eventPath === "/avatar/local-only" && req.method === "GET") {
      if (!guardUiRequest(req, res)) return;
      viewerJson(res, 200, { ok: true, localOnly: true });
      return;
    }
    if (eventPath === "/avatar/asset" && req.method === "GET") {
      if (!guardUiRequest(req, res)) return;
      syncAvatarCookie();
      try {
        const asset = await avatarAssets.get(requestUrl.searchParams.get("url") ?? "", requestUrl.searchParams.get("format") ?? "", requestUrl.searchParams.get("localOnly") === "1");
        res.writeHead(200, { "content-type": asset.contentType, "cache-control": "private, max-age=300", "x-content-type-options": "nosniff" });
        res.end(asset.bytes);
      } catch (error) { viewerJson(res, 502, { ok: false, error: error instanceof Error ? error.message : String(error) }); }
      return;
    }
    if (eventPath === "/avatar/insert" && req.method === "POST") {
      if (!guardUiRequest(req, res)) return;
      if (!isJsonRequest(req)) { viewerJson(res, 415, { ok: false, error: "expected application/json" }); return; }
      try {
        const request = avatarInsertRequest.parse(await readViewerJson(req, MAX_UI_SETTINGS_BODY_BYTES));
        viewerJson(res, 200, { ok: true, result: await bridge.sendCommand("avatar_insert", request, 120_000) });
      } catch (error) { viewerJson(res, 400, { ok: false, error: error instanceof Error ? error.message : String(error) }); }
      return;
    }
    if (eventPath.startsWith("/avatar/catalog") && req.method === "GET") {
      if (!guardUiRequest(req, res)) return;
      try {
        let result;
        if (eventPath === "/avatar/catalog/categories") result = { categories: await avatarCatalog.categories() };
        else if (eventPath === "/avatar/catalog/search") result = await avatarCatalog.search(Object.fromEntries(requestUrl.searchParams));
        else if (eventPath === "/avatar/catalog/bundle") result = await avatarCatalog.bundle(Number(requestUrl.searchParams.get("id")));
        else if (eventPath === "/avatar/catalog/thumbnails") {
          const kind = requestUrl.searchParams.get("kind") === "Bundle" ? "Bundle" : "Asset";
          const ids = (requestUrl.searchParams.get("ids") ?? "").split(",").filter(Boolean).map(Number);
          result = { thumbnails: await avatarCatalog.thumbnails(kind, ids) };
        }
        else if (eventPath === "/avatar/catalog/details") {
          const ids = (requestUrl.searchParams.get("ids") ?? "").split(",").filter(Boolean).map(Number);
          result = { details: await avatarCatalog.details(ids) };
        }
        else if (eventPath === "/avatar/catalog/user") result = { avatar: await avatarCatalog.user(requestUrl.searchParams.get("query")) };
        else { viewerJson(res, 404, { ok: false, error: "Unknown avatar catalog route" }); return; }
        viewerJson(res, 200, { ok: true, ...result });
      } catch (error) {
        viewerJson(res, 400, { ok: false, error: error instanceof Error ? error.message : String(error) });
      }
      return;
    }
    if (eventPath === "/mirror/terrain" && req.method === "POST") {
      if (!guardUiRequest(req, res)) return;
      if (!isJsonRequest(req)) { viewerJson(res, 415, { ok:false, error:"expected application/json" }); return; }
      try {
        viewerJson(res, 200, { ok:true, result:await terrainStreamRequest(bridge, await readViewerJson(req, 8192)) });
      } catch (error) {
        viewerJson(res, 400, { ok:false, error:error instanceof Error ? error.message : String(error) });
      }
      return;
    }
    if (eventPath === "/mirror/refresh" && req.method === "POST") {
      if (!guardUiRequest(req, res)) return;
      if (!isJsonRequest(req)) { viewerJson(res, 415, { ok: false, error: "expected application/json" }); return; }
      try {
        await readViewerJson(req, 8192);
        const activePlace = bridge.getActivePlace();
        const target = await bridge.resolveEditTarget();
        const pinnedBridge = { sendCommand: (action: string, args: unknown, timeoutMs: number) =>
          bridge.sendCommand(action, args, timeoutMs, "edit", target.sessionId) };
        await refreshStudioMirror(pinnedBridge, async dump => {
          if (activePlace !== bridge.getActivePlace()) throw new Error("active Studio place changed during refresh; retry");
          if (shutdownStarted) throw new Error("server is shutting down");
          await writeMirror(dump, true);
        });
        viewerJson(res, 200, { ok: true, dump: currentMirrorSnapshot() });
      } catch (error) {
        viewerJson(res, 503, { ok: false, error: `Studio refresh failed: ${error instanceof Error ? error.message : String(error)}` });
      }
      return;
    }
    if (eventPath === '/forge/import' && req.method === 'POST') {
      if (!isJsonRequest(req)) {viewerJson(res,415,{error:'Expected JSON'});return;}
      const input = z.object({kind:z.enum(['asset','mesh']),ids:z.array(z.number().int().positive().max(Number.MAX_SAFE_INTEGER)).min(1).max(20)}).strict().parse(await readViewerJson(req,4096));
      const scene = forgeScene.parse(await bridge.sendCommand('forge_import',input,120000));
      viewerJson(res,200,{ok:true,scene});return;
    }
    if (eventPath === "/mirror/warning" && req.method === "GET") {
      viewerJson(res, 200, { message: bridge.getMirrorWarning() });
      return;
    }
    if (eventPath === "/mirror/options" && req.method === "GET") {
      try {
        viewerJson(res, 200, await getMirrorOptions(bridge));
      } catch (error) {
        const message = error instanceof Error ? error.message : String(error);
        viewerJson(res, message.includes("stale") ? 409 : 400, { ok: false, error: message });
      }
      return;
    }
    if (eventPath === "/mirror/options" && req.method === "POST") {
      const origin = req.headers.origin;
      if (origin && ![`http://127.0.0.1:${VIEWER_PORT}`, `http://localhost:${VIEWER_PORT}`].includes(origin)) {
        viewerJson(res, 403, { ok: false, error: "foreign origin" });
        return;
      }
      if (String(req.headers["content-type"] || "").split(";", 1)[0].trim().toLowerCase() !== "application/json") {
        viewerJson(res, 415, { ok: false, error: "Content-Type must be application/json" });
        return;
      }
      try {
        const data = await readViewerJson(req);
        viewerJson(res, 200, await configureMirrorSync(bridge, { enabled: data?.enabled, intervalMs: data?.intervalMs, maxParts: data?.maxParts }, (dump, notify) => writeMirror(dump, notify)));
      } catch (error) {
        const message = error instanceof Error ? error.message : String(error);
        const status = message.includes("request body exceeds") ? 413 : message.includes("stale") ? 409 : 400;
        const applied = error && typeof error === "object" && "applied" in error ? (error as { applied?: unknown }).applied : undefined;
        viewerJson(res, status, { ok: false, error: message, ...(applied ? { applied } : {}) });
      }
      return;
    }
    if (req.method === "POST" && eventPath === "/stage/tool") {
      // Only the Stage contract is exposed; never relay arbitrary MCP or Studio tools.
      const origin = req.headers.origin;
      if (origin && ![`http://127.0.0.1:${VIEWER_PORT}`, `http://localhost:${VIEWER_PORT}`].includes(origin)) {
        viewerJson(res, 403, { error: "foreign origin" }); return;
      }
      if (!String(req.headers["content-type"] || "").includes("application/json")) {
        viewerJson(res, 415, { error: "Content-Type must be application/json" }); return;
      }
      try {
        const data = await readViewerJson(req);
        const tool = sharedStageTools.get(data?.name);
        if (!tool) { viewerJson(res, 404, { error: "unknown shared Stage tool" }); return; }
        if ((data.name === "rbx_stage_commit" || (data.name === "rbx_stage_qa" && data.args?.action === "compare") || (data.name === "rbx_stage_verify" && typeof data.args?.target === "string")) && data.place !== bridge.getActivePlace()) {
          viewerJson(res, 409, { error: "agent and viewer owner have different active Studio place filters; align them before commit/compare" }); return;
        }
        viewerJson(res, 200, await tool.run(tool.schema.parse(data.args ?? {})));
      } catch (error) { viewerJson(res, 400, { error: error instanceof Error ? error.message : String(error) }); }
      return;
    }
    if (eventPath.startsWith('/mirror/texture/') && req.method === 'GET') {
      if (!guardUiRequest(req, res)) return;
      const match = /^\/mirror\/texture\/([1-9][0-9]{0,15})\/([012])$/.exec(eventPath);
      if (!match) { viewerJson(res, 400, { error: 'Invalid local texture request' }); return; }
      try {
        const { readStudioTexture } = await import('./studio-textures.js');
        const asset = await readStudioTexture(Number(match[1]), Number(match[2]));
        res.writeHead(200, { 'content-type': 'image/vnd-ms.dds', 'cache-control': 'private, max-age=3600', 'x-buildkit-image-source': 'studio-local-cache' });
        res.end(asset.bytes);
      } catch { viewerJson(res, 404, { error: 'Texture unavailable in Studio local cache; no texture was downloaded' }); }
      return;
    }
    if ((eventPath.startsWith("/react/image/") || eventPath.startsWith("/react/content/")) && req.method === "GET") {
      if (!guardUiRequest(req, res)) return;
      try {
        if (eventPath.startsWith("/react/image/")) {
          const asset=await loadPreviewImage(eventPath.slice("/react/image/".length),{cacheDir:path.join(ASSET_CACHE_DIR,"react-preview")});
          res.writeHead(200,{"content-type":asset.contentType,"cache-control":"private, max-age=3600","x-buildkit-image-source":asset.source});res.end(asset.bytes);
        } else {
          const asset=await readRobloxContent(eventPath.slice("/react/content/".length));
          res.writeHead(200,{"content-type":asset.contentType,"cache-control":"private, max-age=3600"});res.end(asset.bytes);
        }
      } catch (error) { viewerJson(res, 502, { ok: false, error: error instanceof Error ? error.message : String(error) }); }
      return;
    }
    if (eventPath === "/react/state" && req.method === "GET") {
      if (!guardUiRequest(req, res)) return;
      try {
        const state = await reactWorkspace.state();
        viewerJson(res, 200, { ok: true, ...(requestUrl.searchParams.get("revision") === state.revision ? { revision: state.revision, unchanged: true } : state) });
      }
      catch (error) { viewerJson(res, 400, { ok: false, error: error instanceof Error ? error.message : String(error) }); }
      return;
    }
    if (eventPath === "/react/action" && req.method === "POST") {
      if (!guardUiRequest(req, res)) return;
      if (!isJsonRequest(req)) { viewerJson(res, 415, { ok: false, error: "Content-Type must be application/json" }); return; }
      try {
        const args = reactPreviewSchema.parse(await readViewerJson(req, 64 * 1024));
        viewerJson(res, 200, { ok: true, ...(await reactWorkspace.action(args)) });
      } catch (error) { viewerJson(res, 400, { ok: false, error: error instanceof Error ? error.message : String(error) }); }
      return;
    }
    if (eventPath === "/ui/input-qa" && req.method === "POST") {
      if (!guardUiRequest(req, res)) return;
      if (!isJsonRequest(req)) { viewerJson(res, 415, { ok: false, error: "Content-Type must be application/json" }); return; }
      try {
        const args = inputQaSchema.parse(await readViewerJson(req, 4 * 1024 * 1024));
        viewerJson(res, 200, { report: runInputQa(args, args) });
      } catch (error) { viewerJson(res, 400, { ok: false, error: error instanceof Error ? error.message : String(error) }); }
      return;
    }
    if (eventPath === '/ui/library-preview' && req.method === 'GET') {
      if (!guardUiRequest(req,res)) return;
      const query = new URL(req.url!, 'http://localhost').searchParams;
      const id = query.get('id'), bucket = query.get('bucket') || 'my';
      if (query.get('type') === 'react') {
        const saved = await uiService.library.loadReact(id,bucket), bundle = await readReactBundle(saved.root);
        viewerJson(res,200,{bundle,story:saved.story,controls:saved.controls});
      } else {
        const {document} = await uiService.library.load(id,bucket), bundle = hudReactBundle({revision:0,document});
        viewerJson(res,200,{bundle,story:bundle.stories[0],controls:{}});
      }
      return;
    }
    if (eventPath === "/ui/state" && req.method === "GET") {
      if (!guardUiRequest(req, res)) return;
      try {
        const requestedRevision = requestUrl.searchParams.get("revision");
        if (requestedRevision !== null && !/^\d+$/.test(requestedRevision)) throw new Error("revision must be a non-negative integer");
        const revision = uiService.revision();
        if (requestedRevision !== null && Number(requestedRevision) === revision) {
          viewerJson(res, 200, { ok: true, revision, unchanged: true });
        } else {
          const current = await uiService.action({ action: "state" }, { includeImageData: true });
          viewerJson(res, 200, { ok: true, ...current });
        }
      } catch (error) {
        const message = error instanceof Error ? error.message : String(error);
        viewerJson(res, 400, { ok: false, error: message });
      }
      return;
    }
    if (eventPath === "/ui/settings" && req.method === "GET") {
      if (!guardUiRequest(req, res)) return;
      try {
        const settings = await uiService.settings();
        viewerJson(res, 200, { ok: true, ...settings });
      } catch (error) {
        viewerJson(res, 400, { ok: false, error: error instanceof Error ? error.message : String(error) });
      }
      return;
    }
    if (eventPath === "/ui/settings" && req.method === "POST") {
      if (!guardUiRequest(req, res) || !isJsonRequest(req)) {
        if (res.writableEnded) return;
        viewerJson(res, 415, { ok: false, error: "Content-Type must be application/json" });
        return;
      }
      try {
        const data = await readViewerJson(req, MAX_UI_SETTINGS_BODY_BYTES);
        const settings = data?.settings && typeof data.settings === "object" && !Array.isArray(data.settings)
          ? data.settings
          : (() => {
            if (!data || typeof data !== "object" || Array.isArray(data)) return data;
            const copy = { ...data };
            delete copy.expectedRevision;
            return copy;
          })();
        const updated = await uiService.updateSettings(settings, data?.expectedRevision, true);
        viewerJson(res, 200, { ok: true, ...updated });
      } catch (error) {
        const message = error instanceof Error ? error.message : String(error);
        const status = message.includes("request body exceeds") ? 413 : message.includes("UI changed") ? 409 : 400;
        viewerJson(res, status, { ok: false, error: message });
      }
      return;
    }
    // Website-owned plugin settings (the Studio Settings panel is gone): forwards
    // plugin-local keys to the connected plugin's set_setting command.
    if (eventPath === "/plugin/settings" && req.method === "POST") {
      if (!guardUiRequest(req, res)) return;
      if (!isJsonRequest(req)) { viewerJson(res, 415, { ok: false, error: "Content-Type must be application/json" }); return; }
      try {
        const data = await readViewerJson(req, MAX_UI_SETTINGS_BODY_BYTES);
        if (!data || typeof data.key !== "string") throw new Error("plugin setting needs a key");
        viewerJson(res, 200, { ok: true, result: await bridge.sendCommand("set_setting", { key: data.key, value: data.value }, 30_000) });
      } catch (error) {
        viewerJson(res, 400, { ok: false, error: error instanceof Error ? error.message : String(error) });
      }
      return;
    }
    if (eventPath === "/ui/action" && req.method === "POST") {
      if (!guardUiRequest(req, res) || !isJsonRequest(req)) {
        if (res.writableEnded) return;
        viewerJson(res, 415, { ok: false, error: "Content-Type must be application/json" });
        return;
      }
      try {
        const data = await readViewerJson(req, MAX_UI_BODY_BYTES);
        viewerJson(res, 200, { ok: true, ...(await uiService.action(data, { includeImageData: true })) });
      } catch (error) {
        const message = error instanceof Error ? error.message : String(error);
        const status = message.includes("request body exceeds") ? 413 : message.includes("revision") || message.includes("UI changed") ? 409 : 400;
        viewerJson(res, status, { ok: false, error: message });
      }
      return;
    }
    if (eventPath === "/ui/tool" && req.method === "POST") {
      if (!guardUiRequest(req, res, true) || !isJsonRequest(req)) {
        if (res.writableEnded) return;
        viewerJson(res, 415, { ok: false, error: "Content-Type must be application/json" });
        return;
      }
      try {
        const data = await readViewerJson(req, MAX_UI_BODY_BYTES);
        const tool = sharedUiTools.get(data?.name);
        if (!tool) { viewerJson(res, 404, { ok: false, error: "unknown shared UI tool" }); return; }
        const studioTool = data.name.startsWith("rbx_script_") || data.name === "rbx_system_inspect" || data.name === "rbx_onboarding_docs" || data.name === "rbx_mirror_render"
          || (["rbx_animation", "rbx_vfx"].includes(data.name) && data.args?.action === "insert")
          || (data.name === "rbx_telemetry" && ["status", "configure"].includes(data.args?.action))
          || (data.name === "rbx_ui" && data.args?.action === "publish");
        if (studioTool && (data.place ?? null) !== (bridge.getActivePlace() ?? null)) {
          viewerJson(res, 409, { ok: false, error: "agent and viewer owner have different active Studio place filters; align them before using shared tools" });
          return;
        }
        viewerJson(res, 200, await tool.run(tool.schema.parse(data.args ?? {})));
      } catch (error) {
        viewerJson(res, 400, { ok: false, error: error instanceof Error ? error.message : String(error) });
      }
      return;
    }
    if (req.method === "GET" && eventPath.startsWith("/asset/")) {
      const id = parseAssetId(eventPath.slice("/asset/".length));
      if (id === null) {
        viewerJson(res, 400, { ok: false, error: "asset path must contain a positive numeric id" });
        return;
      }
      try {
        const asset = await loadAsset(id, { cacheDir: ASSET_CACHE_DIR });
        res.writeHead(200, {
          "content-type": asset.contentType,
          "cache-control": "public, max-age=31536000, immutable",
          "x-buildkit-cache": asset.fromCache ? "hit" : "miss",
        });
        res.end(asset.bytes);
      } catch (e) {
        viewerJson(res, 502, { ok: false, error: e instanceof Error ? e.message : String(e) });
      }
      return;
    }
    if (req.method === "GET" && (eventPath === "/ground-part" || eventPath === "/mirror/ground-part" || eventPath === "/mirror/ground-target")) {
      viewerJson(res, 200, { ok: true, ...groundTargetStatus() });
      return;
    }
    if (req.method === "POST" && (eventPath === "/ground-part" || eventPath === "/mirror/ground-part" || eventPath === "/mirror/ground-target")) {
      if (!String(req.headers["content-type"] || "").includes("application/json")) {
        viewerJson(res, 415, { ok: false, error: "Content-Type must be application/json" });
        return;
      }
      try {
        const data = await readViewerJson(req);
        const result = await groundTargetAction(data?.mode, data?.target);
        viewerJson(res, 200, { ok: true, ...result });
      } catch (e) {
        const message = e instanceof Error ? e.message : String(e);
        viewerJson(res, message.includes("request body exceeds") ? 413 : 400, { ok: false, error: message });
      }
      return;
    }
    if (req.method === "POST" && eventPath === "/mirror/transforms") {
      if (!String(req.headers["content-type"] || "").includes("application/json")) {
        viewerJson(res, 415, { ok: false, error: "Content-Type must be application/json" });
        return;
      }
      try {
        const data = await readViewerJson(req);
        const transforms = parseMirrorTransforms(data);
        const meta = parseClientTransformMeta(data);
        const result = await queueMirrorTransform(() => applyClientMirrorTransforms(transforms, meta));
        viewerJson(res, 200, result);
      } catch (e) {
        const message = e instanceof Error ? e.message : String(e);
        viewerJson(res, 400, { ok: false, error: message });
      }
      return;
    }
    if (req.method === "GET" && eventPath === "/library") {
      try {
        // Listing assets must not instantiate a scene or inherit every generator.
        const session = stageSessionId(requestUrl.searchParams.get("session") ?? undefined);
        const generations = stageRuntimes.get(session)?.state.snapshot().generations
          ?? latestGenerations.map(generation => ({ ...generation, enabled: false }));
        let presets = await libraryStore.discover();
        const origin = requestUrl.searchParams.get("origin");
        const kind = requestUrl.searchParams.get("kind");
        const category = requestUrl.searchParams.get("category");
        if (origin !== null && origin !== "user" && origin !== "ai") throw new Error("library origin filter must be user or ai");
        if (kind !== null && kind !== "saved" && kind !== "recent") throw new Error("library kind filter must be saved or recent");
        if (origin !== null) presets = presets.filter((entry) => entry.origin === origin);
        if (kind !== null) presets = presets.filter((entry) => entry.kind === kind);
        if (category !== null) presets = presets.filter((entry) => entry.category === (category || null));
        const sources = generations.map((generation) => ({
          source: "generator" as const,
          name: generation.name,
          enabled: generation.enabled,
          ops: generation.ops,
          ...(generation.error ? { error: generation.error } : {}),
        }));
        viewerJson(res, 200, { ok: true, folder: libraryStore.directory, directory: libraryStore.directory, presets, categories: libraryStore.listCategories(), sources });
      } catch (e) {
        const message = e instanceof Error ? e.message : String(e);
        viewerJson(res, message.startsWith("session must") || message.startsWith("maximum of") || message.startsWith("library ") ? 400 : 500, { ok: false, error: message });
      }
      return;
    }
    if (req.method === "GET" && eventPath === "/stage/history") {
      try {
        const stage = requestedSession();
        viewerJson(res, 200, { ok: true, ...stage.history.serialize() });
      } catch (error) {
        viewerJson(res, 400, { ok: false, error: error instanceof Error ? error.message : String(error) });
      }
      return;
    }
    if (req.method === "GET" && eventPath === "/stage/qa") {
      try {
        const stage = requestedSession();
        viewerJson(res, 200, { ok: true, revision: stage.revision, ...scanStageIssues(stage.state.getOps()) });
      } catch (error) {
        viewerJson(res, 400, { ok: false, error: error instanceof Error ? error.message : String(error) });
      }
      return;
    }
    if (req.method === "GET" && eventPath === "/stage/snapshot") {
      try {
        const stage = requestedSession();
        viewerJson(res, 200, {
          ok: true,
          snapshot: stageSnapshot(stage),
          ...stage.history.serialize(),
        });
      } catch (error) {
        viewerJson(res, 400, { ok: false, error: error instanceof Error ? error.message : String(error) });
      }
      return;
    }
    if (req.method === "POST" && eventPath === "/library") {
      if (!String(req.headers["content-type"] || "").includes("application/json")) {
        viewerJson(res, 415, { ok: false, error: "Content-Type must be application/json" });
        return;
      }
      try {
        const data = await readViewerJson(req);
        if (data?.action === "category-create") {
          const category = await libraryStore.createCategory(data.name, "user");
          viewerJson(res, 200, { ok: true, category, categories: libraryStore.listCategories() });
          return;
        }
        if (data?.action === 'category-set') {
          const input = z.object({action:z.literal('category-set'),filename:z.string().min(1).max(256),category:z.string().min(1).max(100).nullable()}).strict().parse(data);
          viewerJson(res, 200, {ok:true,preset:await libraryStore.setCategory(input.filename,input.category)}); return;
        }
        if (data?.action === "category-delete") {
          const deleted = await libraryStore.deleteCategory(data.id);
          if (!deleted) {
            viewerJson(res, 404, { ok: false, error: "library category not found" });
            return;
          }
          viewerJson(res, 200, { ok: true, deleted: data.id, categories: libraryStore.listCategories() });
          return;
        }
        if (data?.action === "save" || data?.action === "overwrite") {
          if (typeof data.name !== "string" || data.name.trim() === "") throw new Error("library name must be non-empty");
           const entry = await libraryStore.save({ name: data.name, ops: data.ops, sockets: data.sockets, preview: data.preview, filename: data.filename, origin: "user", kind: "saved", category: data.category ?? null, mode: data.action === "overwrite" ? "overwrite" : "create" });
          viewerJson(res, 200, { ok: true, preset: entry });
          return;
        }
        if (data?.action === "import") {
          const raw = data.preset ?? data.library ?? data.artifact ?? data.data ?? (data.format ? data : undefined);
          const preset = validateLibraryPreset(raw);
          const entry = await libraryStore.save({
            name: typeof data.name === "string" && data.name.trim() ? data.name : preset.name,
             ops: preset.ops,
             sockets: preset.sockets,
             preview: data.preview ?? preset.preview,
            filename: data.filename,
            created: preset.created,
            origin: "user",
            kind: "saved",
            category: data.category !== undefined ? data.category : preset.category,
            mode: "create",
          });
          viewerJson(res, 200, { ok: true, preset: entry });
          return;
        }
        if (data?.action === "delete") {
          const name = typeof data.filename === "string" ? data.filename : data.name;
          if (typeof name !== "string" || name.trim() === "") throw new Error("library delete requires filename or name");
          const deleted = await libraryStore.remove(name);
          if (!deleted) {
            viewerJson(res, 404, { ok: false, error: "library preset not found" });
            return;
          }
          viewerJson(res, 200, { ok: true, deleted: name });
          return;
        }
        throw new Error("library action must be save, import, delete, category-create, or category-delete");
      } catch (e) {
        const message = e instanceof Error ? e.message : String(e);
        viewerJson(res, message.includes("request body exceeds") ? 413 : 400, { ok: false, error: message });
      }
      return;
    }
    if (req.method === "POST" && eventPath === "/mirror/transform") {
      if (!String(req.headers["content-type"] || "").includes("application/json")) {
        viewerJson(res, 415, { ok: false, error: "Content-Type must be application/json" });
        return;
      }
      try {
        const data = await readViewerJson(req);
        const transform = parseMirrorTransform(data);
        const meta = parseClientTransformMeta(data);
        const result = await queueMirrorTransform(() => applyClientMirrorTransforms([transform], meta));
        viewerJson(res, 200, result);
      } catch (e) {
        const message = e instanceof Error ? e.message : String(e);
        viewerJson(res, 400, { ok: false, error: message });
      }
      return;
    }
    if (req.method === "POST" && eventPath.startsWith("/stage/")) {
      const route = eventPath.slice("/stage/".length);
      const requiresJsonBody = route === "patch" || route === "patches" || route === "reparent" || route === "import" || route === "append" || route === "paste" || route === "detach" || route === "options" || route === "history/restore";
      if (requiresJsonBody && !String(req.headers["content-type"] || "").includes("application/json")) {
        viewerJson(res, 415, { ok: false, error: "Content-Type must be application/json" });
        return;
      }
      try {
        const stage = requestedSession();
        if (route === "history/restore") {
          const data = await readViewerJson(req);
          const index = data?.index;
          if (!Number.isInteger(index) || index < 0) throw new Error("stage history index must be a non-negative integer");
          const previous = stage.history.currentIndex();
          const state = stage.history.jump(index);
          if (!state) {
            viewerJson(res, 409, {
              ok: false,
              error: "stage history entry not found",
              ...stage.history.serialize(),
              snapshot: stageSnapshot(stage),
            });
            return;
          }
          if (previous !== index) {
            try {
              mutateStage(stage, () => restoreStageEdit(stage, state), "Restore stage", false);
            } catch (error) {
              stage.history.jump(previous);
              throw error;
            }
            broadcastStage(stage);
          }
          viewerJson(res, 200, {
            ok: true,
            snapshot: stageSnapshot(stage),
            ...stage.history.serialize(),
          });
          return;
        }
        if (route === "patches") {
          const data = await readViewerJson(req);
          const clientRevision = parseStageClientRevision(data);
          const changed = applyStagePatches(stage, data, "Edit stage");
          if (changed) broadcastStage(stage);
          viewerJson(res, 200, { ok: true, changed, clientRevision, snapshot: stageSnapshot(stage) });
          return;
        }
        if (route === "reparent") {
          const changed = applyStageReparentRoute(stage, await readViewerJson(req), "Reparent stage");
          if (changed) broadcastStage(stage);
          viewerJson(res, 200, { ok: true, changed, snapshot: stageSnapshot(stage) });
          return;
        }
        if (route === "patch") {
          const data = await readViewerJson(req);
          const clientRevision = parseStageClientRevision(data);
          const changed = applyStagePatch(stage, data, "Edit stage");
          if (changed) broadcastStage(stage);
          viewerJson(res, 200, { ok: true, changed, clientRevision, snapshot: stageSnapshot(stage) });
          return;
        }
        if (route === "import") {
          const data = await readViewerJson(req);
          const artifact = decodeStageArtifact(data?.artifact ?? data?.stage ?? data?.data ?? data);
          const changed = mutateStage(stage, () => setManualStage(stage, artifact.ops), "Import stage");
          const recent = await saveRecentGeneration(artifact.name, artifact.ops, "user");
          if (changed) broadcastStage(stage);
          viewerJson(res, 200, { ok: true, name: artifact.name, created: artifact.created, recent, changed, snapshot: stageSnapshot(stage) });
          return;
        }
        // Append ops to the manual stage without clearing what's already there — used by
        // the mirror's "Copy to stage", so a part built in Studio can be pulled back into
        // the stage to save/export. Validated through the same parseStageOps as every
        // other path, so a copied op is committable unchanged.
        if (route === "append" || route === "paste") {
          const data = await readViewerJson(req);
          const ops = parseStageOps(Array.isArray(data?.ops) ? data.ops : []);
          if (ops.length === 0) throw new Error("append needs a non-empty ops array");
          const changed = mutateStage(stage,
            () => setManualStage(stage, appendManualStageOps(stage, ops)),
            route === "paste" ? "Paste into stage" : "Append to stage",
          );
          if (changed) broadcastStage(stage);
          viewerJson(res, 200, { ok: true, appended: ops.length, snapshot: stageSnapshot(stage) });
          return;
        }
        // Compatibility for legacy enabled-source scenes. New library additions are
        // already independent manual snapshots and never require this operation.
        if (route === "detach") {
          const data = await readViewerJson(req);
          const rawNames = data?.names !== undefined ? data.names : [data?.name];
          if (!Array.isArray(rawNames)) throw new Error("stage detach names must be an array");
          const names: string[] = [];
          const seen = new Set<string>();
          for (const rawName of rawNames) {
            if (typeof rawName !== "string") throw new Error("stage detach names must contain strings");
            const name = rawName.trim();
            if (!name || seen.has(name)) continue;
            seen.add(name);
            names.push(name);
          }
          if (names.length === 0) throw new Error("stage detach needs a non-empty name or names array");
          const snapshot = stage.state.snapshot();
          const targets = names.map((name) => {
            const generation = snapshot.generations.find((g) => g.name === name);
            if (!generation) throw new Error(`unknown generator: ${name}`);
            if (!generation.enabled) throw new Error(`${name} is already disabled`);
            return { name, ops: parseStageOps(generation.ops) };
          });
          const detachedOps = targets.flatMap((target) => target.ops);
          const targetNames = new Set(names);
          const remainingGeneratedOps = snapshot.generations
            .filter((generation) => generation.enabled && !targetNames.has(generation.name))
            .flatMap((generation) => parseStageOps(generation.ops));
          const existingManualOps = structuredClone(stage.manualOps);
          const copiedDetachedOps = remapStageIdCollisions(
            detachedOps,
            stageRefIds([...remainingGeneratedOps, ...existingManualOps]),
          );
          const finalManualOps = parseStageOps([...existingManualOps, ...copiedDetachedOps]);
          if (stageItemCount([...remainingGeneratedOps, ...finalManualOps]) > MAX_STAGE_ITEMS) {
            throw new Error(`stage detach would exceed the ${MAX_STAGE_ITEMS}-item cap`);
          }
          const changed = mutateStage(stage, () => {
            for (const target of targets) stage.state.setGenerationEnabled(target.name, false);
            stage.manualOps = structuredClone(finalManualOps);
            stage.state.clearManual();
            stage.state.appendManual(stage.manualOps);
          }, `Detach ${names.join(", ")}`);
          if (changed) broadcastStage(stage);
          viewerJson(res, 200, {
            ok: true,
            detached: names.length === 1 ? names[0] : names,
            ops: detachedOps.length,
            snapshot: stageSnapshot(stage),
          });
          return;
        }
        // Stage-wide CSG budget from the viewer. Deliberately unbounded-ish: the useful
        // value depends on the geometry, so it is the caller's judgement, not a rule.
        if (route === "options") {
          const data = await readViewerJson(req);
          if (data?.csgMax !== undefined) {
            const value = Number(data.csgMax);
            if (!Number.isFinite(value) || value < 1) throw new Error("csgMax must be a positive number");
            stage.csgMax = Math.floor(value);
          }
          viewerJson(res, 200, { ok: true, csgMax: stage.csgMax });
          return;
        }
        if (route === "undo" || route === "redo") {
          const direction = route === "undo" ? -1 : 1;
          const previous = stage.history.currentIndex();
          const state = stage.history.move(direction);
          if (!state) {
            viewerJson(res, 409, {
              ok: false,
              error: route === "undo" ? "nothing to undo" : "nothing to redo",
              snapshot: stageSnapshot(stage),
              ...stage.history.serialize(),
            });
            return;
          }
          try {
            mutateStage(stage, () => restoreStageEdit(stage, state), route === "undo" ? "Undo stage" : "Redo stage", false);
          } catch (error) {
            stage.history.jump(previous);
            throw error;
          }
          broadcastStage(stage);
          viewerJson(res, 200, {
            ok: true,
            action: route,
            snapshot: stageSnapshot(stage),
            ...stage.history.serialize(),
          });
          return;
        }
        if (route === "commit") {
          const data = await readViewerJson(req);
          if (data?.place !== undefined && data.place !== bridge.getActivePlace()) {
            viewerJson(res, 409, { ok: false, error: "agent and viewer owner have different active Studio place filters; align them before commit" });
            return;
          }
          const options = sharedStageTools.get("rbx_stage_commit")!.schema.parse(data ?? {}) as CommitInput;
          const result = await commitStage(stage, "user", options);
          viewerJson(res, 200, { ok: true, result, snapshot: stageSnapshot(stage) });
          return;
        }
        viewerJson(res, 404, { ok: false, error: "unknown stage route" });
      } catch (e) {
        const message = e instanceof Error ? e.message : String(e);
        const status = message.includes("nothing staged") ? 409 : message.includes("request body exceeds") ? 413 : 400;
        viewerJson(res, status, { ok: false, error: message });
      }
      return;
    }
    if (eventPath === "/live/events" || eventPath === "/stage/events") {
      let stage: StageRuntime;
      try {
        stage = requestedSession();
      } catch (error) {
        viewerJson(res, 400, { ok: false, error: error instanceof Error ? error.message : String(error) });
        return;
      }
      // NOTE: no explicit "connection" header — Firefox's networking stack hangs an
      // EventSource indefinitely (never fires open/error) against a manually-set
      // "Connection: keep-alive" on a chunked response; Node handles keep-alive itself.
      res.writeHead(200, {
        "content-type": "text/event-stream",
        "cache-control": "no-cache",
      });
      // writeHead alone doesn't flush over the wire — Node buffers headers until the
      // first write()/end(). Force an immediate flush so the client's EventSource fires
      // 'open' right away, even when the stage is empty and the replay loop below writes nothing.
      res.flushHeaders();
      // Replay the complete stage so a late-joining tab sees generator and manual state.
      res.write(`event: stage-sync\ndata: ${JSON.stringify(stageSnapshot(stage))}\n\n`);
      res.write(`event: stage-history\ndata: ${JSON.stringify(stage.history.serialize())}\n\n`);
      liveClients.add(res);
      stage.clients.add(res);
      req.on("close", () => {
        liveClients.delete(res);
        stage.clients.delete(res);
      });
      return;
    }
    if (req.method === "GET" && eventPath === "/generations") {
      try {
        const stage = requestedSession();
        const generations = stage.state.snapshot().generations.map(({ name, enabled, error }) => ({ name, enabled, ...(error ? { error } : {}) }));
        const recent = libraryStore.list().filter((entry) => entry.kind === "recent")
          .sort((a, b) => b.created.localeCompare(a.created)).map((entry) => ({ ...entry, id: entry.file }));
        viewerJson(res, 200, { generations, recent });
      } catch (error) {
        viewerJson(res, 400, { ok: false, error: error instanceof Error ? error.message : String(error) });
      }
      return;
    }
    if (req.method === "POST" && eventPath === "/generations") {
      if (!String(req.headers["content-type"] || "").includes("application/json")) {
        viewerJson(res, 415, { ok: false, error: "Content-Type must be application/json" });
        return;
      }
      try {
        const stage = requestedSession();
        const data = await readViewerJson(req);
        if (data?.action === "clear") {
          await Promise.all(libraryStore.list().filter((entry) => entry.kind === "recent").map((entry) => libraryStore.remove(entry.file)));
          viewerJson(res, 200, { ok: true, recent: [] });
          return;
        }
        if (data?.action === "save" || data?.ops !== undefined) {
          if (typeof data.name !== "string" || data.name.trim() === "") throw new Error("recent generation name must be non-empty");
          const recent = await saveRecentGeneration(data.name, parseStageOps(data.ops), "user");
          viewerJson(res, 200, { ok: true, recent });
          return;
        }
        if (!data || typeof data.name !== "string" || !data.name || typeof data.enabled !== "boolean") {
          viewerJson(res, 400, { ok: false, error: "expected {name, enabled} or {action:'save', name, ops}" });
          return;
        }
        if (!stage.state.snapshot().generations.some((generation) => generation.name === data.name)) {
          viewerJson(res, 404, { ok: false, error: "generation not found" });
          return;
        }
        if (!data.enabled) throw new Error("Placed objects are independent snapshots. Delete them in Stage; Undo restores them.");
        const source = latestGenerations.find(generation => generation.name === data.name)!;
        if (source.error) throw new Error(source.error);
        const changed = mutateStage(stage,
          () => setManualStage(stage, appendManualStageOps(stage, parseStageOps(source.ops))),
          `Add snapshot ${data.name}`,
        );
        if (changed) broadcastStage(stage);
        viewerJson(res, 200, { ok: true, name: data.name, enabled: data.enabled, changed, snapshot: stageSnapshot(stage) });
      } catch (e) {
        const message = e instanceof Error ? e.message : String(e);
        viewerJson(res, message.includes("request body exceeds") ? 413 : 400, { ok: false, error: message });
      }
      return;
    }
    const reqPath = url === "/" ? "/index.html" : url.split("?")[0];
    const requested = decodeURIComponent(reqPath).replace(/^[/\\]+/, "");
    const filePath = path.resolve(VIEWER_DIR, requested);
    const relative = path.relative(VIEWER_DIR, filePath);
    if (relative === ".." || relative.startsWith(`..${path.sep}`) || path.isAbsolute(relative)) {
      res.writeHead(403);
      res.end("forbidden");
      return;
    }
    try {
      const body = await readFile(filePath);
      const extension = path.extname(filePath);
      res.writeHead(200, {
        "content-type": VIEWER_MIME[extension] || "application/octet-stream",
        // The workbench pages are edited constantly; a cached copy silently hides the newest build.
        ...([".html", ".js", ".mjs", ".css"].includes(extension) ? { "cache-control": "no-store" } : {}),
      });
      res.end(body);
    } catch {
      res.writeHead(404);
      res.end("not found");
    }
    })();
    viewerHandlers.add(handler);
    void handler.catch((error) => {
      if (!shutdownStarted) console.error(`[buildkit] viewer request failed: ${error instanceof Error ? error.message : String(error)}`);
      if (!res.writableEnded && !res.destroyed) {
        if (res.headersSent) res.end();
        else viewerJson(res, 500, { ok: false, error: "viewer request failed" });
      }
    }).finally(() => {
      for (const release of retainedSessions.values()) release();
      viewerHandlers.delete(handler);
    });
  });
  viewerServer = server;
  viewerServerOwner = false;
  cancel = () => {
    try { server.close(); } catch { /* listener may not have started */ }
    finish(new Error("viewer startup cancelled"));
  };
  viewerStartCancel = cancel;
  // One viewer owns Stage state per port; other MCP processes relay to that owner.
  // Explicitly different viewer ports still provide independent headless workspaces.
  server.on("error", (err: NodeJS.ErrnoException) => {
    if (err.code === "EADDRINUSE") {
      sharedViewer = true;
      if (viewerServer === server) viewerServer = undefined;
      try { server.close(() => finish()); } catch { finish(); }
      console.error(`[buildkit] viewer port ${VIEWER_PORT} already owned; forwarding Stage tools to its owner`);
    } else {
      console.error(`[buildkit] viewer server error: ${err.message}`);
      finish(err);
    }
  });
  server.listen(VIEWER_PORT, "127.0.0.1", () => {
    if (settled || shutdownStarted) {
      cancel?.();
      return;
    }
    viewerServerOwner = true;
    console.error(`[buildkit] viewer: http://localhost:${VIEWER_PORT}`);
    finish();
  });
  });
  viewerStartPromise = startPromise;
  return startPromise;
}

function closeHttpServer(httpServer: ReturnType<typeof createServer>): Promise<void> {
  return new Promise((resolve) => {
    let settled = false;
    const finish = () => {
      if (settled) return;
      settled = true;
      resolve();
    };
    if (!httpServer.listening) {
      finish();
      return;
    }
    try {
      httpServer.close(() => finish());
      httpServer.closeAllConnections?.();
      httpServer.closeIdleConnections?.();
    } catch {
      finish();
    }
  });
}

function closeViewerClients() {
  for (const res of liveClients) {
    liveClients.delete(res);
    try { res.end(); } catch { /* best effort */ }
    try { res.destroy(); } catch { /* best effort */ }
  }
  for (const stage of stageRuntimes.values()) {
    for (const res of stage.clients) {
      stage.clients.delete(res);
      try { res.end(); } catch { /* best effort */ }
      try { res.destroy(); } catch { /* best effort */ }
    }
  }
}

async function closeViewerServer(): Promise<void> {
  viewerStartCancel?.();
  closeViewerClients();
  const httpServer = viewerServer;
  const owned = viewerServerOwner;
  viewerServer = undefined;
  viewerServerOwner = false;
  if (!httpServer || (!owned && sharedViewer)) return;
  const httpClose = closeHttpServer(httpServer);
  const handlers = Promise.allSettled([...viewerHandlers]);
  await Promise.allSettled([httpClose, handlers]);
}

function stopPipelineChildren() {
  for (const child of pipelineChildren) {
    try { child.kill(); } catch { /* best effort; only owned children are tracked */ }
  }
}

function ensureRunning() {
  if (shutdownStarted) throw new Error("BuildKit shutdown requested");
}

async function performShutdown(): Promise<void> {
  if (parentPollTimer) {
    clearInterval(parentPollTimer);
    parentPollTimer = undefined;
  }

  stopPipelineChildren();
  videoCapture?.abort();
  const viewerClose = closeViewerServer();
  const watcherClose = Promise.allSettled([generatorWatcher.close(), mapWatcher.close()]);
  const bridgeClose = bridge.stop();
  const uiClose = uiService.close();
  const stageClose = stageRenderer.close();
  const directorClose = directorRenderer.close();
  const reactClose = reactWorkspace.close();
  const libraryDrain = libraryStore.drain();

  await Promise.allSettled([
    viewerClose,
    viewerStartPromise,
    watcherClose,
    bridgeClose,
    uiClose,
    stageClose,
    directorClose,
    reactClose,
    libraryDrain,
  ]);
  await Promise.allSettled([mapApplyTail, mirrorWriteTail, mirrorTransformTail]);
  await Promise.allSettled([
    Promise.resolve().then(() => server.close()),
    Promise.resolve().then(() => stdioTransport?.close()),
  ]);
}

function requestShutdown(code: number, reason: string): Promise<void> {
  if (shutdownPromise) return shutdownPromise;
  shutdownStarted = true;
  shutdownCode = code;
  shutdownReason = reason;
  shutdownPromise = (async () => {
    console.error(`[buildkit] shutdown requested: ${shutdownReason}`);
    let timer: NodeJS.Timeout | undefined;
    let timedOut = false;
    const drain = performShutdown().catch((error) => {
      console.error(`[buildkit] shutdown cleanup error: ${error instanceof Error ? error.message : String(error)}`);
    });
    await Promise.race([
      drain,
      new Promise<void>((resolve) => {
        timer = setTimeout(() => {
          timedOut = true;
          resolve();
        }, SHUTDOWN_TIMEOUT_MS);
      }),
    ]);
    if (timer) clearTimeout(timer);
    if (timedOut) console.error(`[buildkit] shutdown cleanup exceeded ${SHUTDOWN_TIMEOUT_MS}ms; forcing exit`);
    process.exit(shutdownCode);
  })();
  return shutdownPromise;
}

function installLifecycle(transport: StdioServerTransport, standalone = false) {
  stdioTransport = transport;
  const onStdinEnd = () => { void requestShutdown(0, "stdio EOF"); };
  if (!standalone) {
    process.stdin.on("end", onStdinEnd);
    process.stdin.on("close", onStdinEnd);
  }
  const onStdioError = (stream: string, error: Error) => {
    if (!shutdownStarted) console.error(`[buildkit] ${stream} error: ${error.message}`);
    void requestShutdown(1, `${stream} error`);
  };
  process.stdin.on("error", (error) => onStdioError("stdin", error));
  process.stdout.on("error", (error) => onStdioError("stdout", error));

  const onSignal = (signal: string) => { void requestShutdown(0, signal); };
  const signals: NodeJS.Signals[] = ["SIGINT", "SIGTERM", "SIGHUP"];
  if (process.platform === "win32") signals.push("SIGBREAK");
  for (const signal of signals) process.on(signal, onSignal);

  server.server.onclose = () => { void requestShutdown(0, "MCP transport closed"); };
  server.server.onerror = (error) => {
    if (!shutdownStarted) console.error(`[buildkit] MCP transport error: ${error.message}`);
  };

  const parentPid = process.ppid;
  if (!standalone && parentPid > 0 && parentPid !== process.pid) {
    parentPollTimer = setInterval(() => {
      try {
        process.kill(parentPid, 0);
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code === "ESRCH") {
          console.error(`[buildkit] parent process ${parentPid} is gone — exiting to avoid orphaning`);
          void requestShutdown(0, "parent disappeared");
        }
      }
    }, 5_000);
    parentPollTimer.unref();
  }
  if (!standalone && process.stdin.readableEnded) queueMicrotask(onStdinEnd);
}

async function main() {
  const standalone = process.argv.includes("--standalone");
  const transport = new StdioServerTransport();
  installLifecycle(transport, standalone);
  try {
    const migratedData = await migrateLegacyData();
    if (migratedData.copied.length) console.error(`[buildkit] generated data copied into ${DATA_DIR}; original files preserved`);
    if (migratedData.existing.length) console.error(`[buildkit] existing generated stores kept: ${migratedData.existing.join(", ")}`);
    await bridge.start(PORT);
    ensureRunning();
    await stageVisibility.load();
    ensureRunning();
    await generatorWatcher.start();
    ensureRunning();
    await mapWatcher.start();
    ensureRunning();
    stageReady = true;
    for (const stage of stageRuntimes.values()) stage.dirty = false;
    await libraryStore.start();
    ensureRunning();
    await startViewerServer();
    ensureRunning();
    if (!standalone) await server.connect(transport);
    ensureRunning();
    console.error(standalone ? "[buildkit] standalone viewer/bridge ready" : "[buildkit] MCP server ready (stdio)");
    if (!HAS_PIPELINE) {
      console.error(`[buildkit] rbx_gen_mesh disabled — no local-gen pipeline at ${PIPELINE_PY}`);
    }
  } catch (error) {
    if (!shutdownStarted) console.error("[buildkit] fatal:", error);
    await requestShutdown(shutdownStarted ? 0 : 1, shutdownStarted ? "startup interrupted" : "startup failure");
  }
}

// Boot only when run directly (node dist/index.js / npm start), so tests can import
// the module to assert on registered tools without spawning a bridge/server.
const isMain = process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (isMain) {
  main().catch((e) => {
    console.error("[buildkit] fatal:", e);
    void requestShutdown(1, "unhandled startup failure");
  });
}
