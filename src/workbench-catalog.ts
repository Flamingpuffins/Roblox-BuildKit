// Model entry points for every page in viewer/workbench-nav.js. No browser-only draft is implied.
export const WORKBENCH_TOOLS = [
  { page: "forge", title: "Forge", tools: [], note: "Browser/plugin isolated model capture workflow; read buildkit-forge. No dedicated Forge MCP tool. Capture, local library save, PNG export and Roblox upload are separate actions." },
  { page: "mesh-studio", title: "Mesh Studio", tools: ["rbx_mesh_studio"], note: "Shared revision-checked mesh project. Blender is a local allowlisted geometry worker; the browser uses BuildKit's renderer. Read before edits; optimization candidates require accept. Reference geometry is excluded from export. Publish uploads only with explicit autoUpload=true; never on import/save." },
  { page: "stage", title: "Stage", tools: ["rbx_stage_inspect", "rbx_stage_patch", "rbx_stage_build", "rbx_stage_render", "rbx_render_video"], note: "Shared Stage state; revision-guarded edits. Studio commit is separate." },
  { page: "mirror", title: "Mirror", tools: ["rbx_map", "rbx_mirror_render", "rbx_script_search", "rbx_script_edit_preview", "rbx_script_edit_apply"], note: "Read Studio geometry and preview/apply explicit script edits. No blind browser mutations." },
  { page: "avatar", title: "Avatar", tools: ["rbx_avatar_library", "rbx_avatar_insert", "rbx_render_video"], note: "List/save the shared outfit library, then load the saved outfit in Avatar. Studio insertion is separate." },
  { page: "director", title: "Director", tools: ["rbx_director", "rbx_render_video"], note: "Get defaults or saved shot scenes, edit explicit scene data, validate and capture; browser drafts are not overwritten." },
  { page: "vfx", title: "VFX creator", tools: ["rbx_vfx", "rbx_render_video"], note: "Layered compositions, deterministic timeline, shared presets, runtime export or explicit Studio insertion. Capture video exports MP4/WebM/GIF from the universal renderer." },
  { page: "animation", title: "Animator", tools: ["rbx_animation", "rbx_render_video"], note: "V2 multi-avatar projects have independent body-part tracks, eased/commented keys, camera keys and attached VFX cues. Read/save/validate, export native per-avatar .rbxmx plus camera/VFX companions, insert sequences into Studio, or capture MP4/WebM/GIF. Exports do not publish asset IDs. Reload only after preserving unsaved edits." },
  { page: "connections", title: "HUD Connections", tools: ["rbx_ui"], note: "Shared UI document, panel/interaction/binding authoring, preview actions and React export; use expectedRevision." },
  { page: "positioning", title: "HUD Positioning", tools: ["rbx_ui", "rbx_input_qa"], note: "positioningLayers reports connection depth across imported UIs; the deepest UI sets the layer count. Get hudLayout before placement. list/importLibrary add saved HUDs without replacing existing UIs. Imports and setDocument are revision guarded; visual layer hiding never changes runtime visibility." },
  { page: "react", title: "React stories", tools: ["rbx_react_preview", "rbx_ui"], note: "Select/render workspace stories or source=hud. libraryList/librarySave/libraryLoad share the Connections library; React entries link to current workspace source and saved controls. rbx_ui list/save/load handles HUD documents." },
  { page: "analytics", title: "Test-session analytics", tools: ["rbx_telemetry"], note: "List/read shared test-session samples; configure explicit test-only collection." },
] as const;

export const WORKBENCH_SKILLS: Record<string, string[]> = {
  forge: ["buildkit-forge"],
  'mesh-studio': ["buildkit-mesh-studio"],
  stage: ["roblox-building"], mirror: ["buildkit-mirror", "buildkit-gameplay"],
  avatar: ["buildkit-character-animation"], animation: ["buildkit-character-animation"],
  director: ["buildkit-director"], vfx: ["buildkit-vfx"],
  connections: ["roblox-gui", "buildkit-ui-design"], positioning: ["roblox-gui", "buildkit-ui-design"],
  react: ["buildkit-react"], analytics: ["buildkit-testing"],
};

export function guidanceForTools(names: string[]): string[] {
  const skills = WORKBENCH_TOOLS.filter(page => page.tools.some(name => names.includes(name)))
    .flatMap(page => WORKBENCH_SKILLS[page.page]);
  if (names.some(name => name.startsWith("rbx_stage_"))) skills.push("roblox-building");
  if (names.some(name => /^(rbx_script(?:_|$)|rbx_system_inspect$|rbx_onboarding_docs$|rbx_game_scaffold$|rbx_economy_simulate$)/.test(name))) skills.push("buildkit-gameplay");
  if (names.some(name => ["rbx_sync", "rbx_dev_reload"].includes(name))) skills.push("buildkit-tooling");
  if (names.some(name => ["rbx_status", "rbx_view", "rbx_apply", "rbx_checkpoint", "rbx_sync", "rbx_dev_reload"].includes(name))) skills.push("buildkit-studio-mcp");
  if (names.some(name => ["rbx_input_qa", "rbx_qa"].includes(name))) skills.push("buildkit-testing");
  return [...new Set(skills.length ? skills : ["buildkit"])].map(name => `skills/${name}/SKILL.md`);
}
