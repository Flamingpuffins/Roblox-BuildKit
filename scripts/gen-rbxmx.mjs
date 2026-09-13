// Build the nested Studio model from the explicit plugin/src module table.
// Studio's loose Plugins folder loads .rbxm/.rbxmx, not loose source files.
import { readFileSync, writeFileSync, copyFileSync, existsSync } from "node:fs";
import path from "node:path";
import os from "node:os";
import { fileURLToPath } from "node:url";
import { pluginBuildInfo, pluginRevision, validatePluginBuildInfo } from "./build-info.mjs";

const dir = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(dir, "..");

export const MODULES = [
	["ctx.luau", "Ctx"],
	["00-header.luau", "Core"],
	["10-geometry.luau", "Geometry"],
	["20-detail.luau", "Detail"],
	["30-parametric.luau", "Parametric"],
	["40-quality.luau", "Quality"],
	["50-fx-parts.luau", "FxParts"],
	["60-prop-regen.luau", "PropRegen"],
	["70-prop-presets.luau", "PropPresets"],
	["80-builders.luau", "Builders"],
	["90-gui.luau", "Gui"],
	["92-ui-effects.luau", "UiEffects"],
	["100-handlers.luau", "Handlers"],
	["105-stage-commit.luau", "StageCommit"],
	["108-mirror-cache.luau", "MirrorCache"],
	["110-poll.luau", "Poll"],
	["112-terrain-stream.luau", "TerrainStream"],
	["115-forge.luau", "Forge"],
	["120-toolbar.luau", "Toolbar"],
	["125-library.luau", "Library"],
	["130-telemetry.luau", "Telemetry"],
	["135-animation.luau", "Animation"],
	["140-vfx.luau", "Vfx"],
	["../../viewer/vfx-runtime.luau", "VfxRuntime"],
	["145-mesh-import.luau", "MeshImport"],
	["150-avatar-preview.luau", "AvatarPreview"],
];

const entryTemplate = `--!nocheck
-- BuildKit's entry Script wires the shared context before loading modules.
local Modules = script.Modules
require(Modules.Ctx).plugin = plugin
-- BUILD_INFO_PLACEHOLDER
require(Modules.Core)
require(Modules.Geometry)
require(Modules.Detail)
require(Modules.Parametric)
require(Modules.Quality)
require(Modules.FxParts)
require(Modules.PropRegen)
require(Modules.PropPresets)
require(Modules.MeshImport)
require(Modules.Builders)
require(Modules.Gui)
require(Modules.StageCommit)
require(Modules.AvatarPreview)
require(Modules.Handlers)
require(Modules.Telemetry)
require(Modules.Handlers).handlers.animation_apply = require(Modules.Animation).apply
require(Modules.Vfx)
require(Modules.Poll)
require(Modules.Toolbar)
`;

function cdata(source, label) {
	const normalized = source.replace(/\r\n/g, "\n");
	if (normalized.includes("]]>") ) throw new Error(`${label} contains ']]>' which breaks the CDATA wrapper`);
	return `<![CDATA[${normalized}]]>`;
}

function readSources(root) {
	const srcDir = path.join(root, "plugin", "src");
	return MODULES.map(([file, name]) => {
		const source = readFileSync(path.join(srcDir, file), "utf8");
		return { file, name, source: source.replace(/\r\n/g, "\n") };
	});
}

function renderPlugin(sources, buildInfo) {
	const metadataJson = JSON.stringify(buildInfo);
	const entrySource = entryTemplate.replace("-- BUILD_INFO_PLACEHOLDER", `-- BUILDKIT_BUILD_INFO ${metadataJson}
require(Modules.Ctx).build = game:GetService("HttpService"):JSONDecode(${JSON.stringify(metadataJson)})
require(Modules.Ctx).sessionId = game:GetService("HttpService"):GenerateGUID(false)`);
	const moduleItems = sources.map(({ name, source }, index) => `
			<Item class="ModuleScript" referent="RBX${index + 2}">
				<Properties>
					<string name="Name">${name}</string>
					<ProtectedString name="Source">${cdata(source, name)}</ProtectedString>
				</Properties>
			</Item>`).join("");
	return `<roblox version="4">
	<Item class="Script" referent="RBX0">
		<Properties>
			<string name="Name">BuildKitPlugin</string>
			<token name="RunContext">0</token>
			<ProtectedString name="Source">${cdata(entrySource, "entry Script")}</ProtectedString>
		</Properties>
		<Item class="Folder" referent="RBX1">
			<Properties>
				<string name="Name">Modules</string>
			</Properties>${moduleItems}
		</Item>
	</Item>
</roblox>
`;
}

export function checkPluginArtifact(root = ROOT) {
	const out = path.join(root, "plugin", "BuildKitPlugin.rbxmx");
	const xml = readFileSync(out, "utf8").replace(/\r\n/g, "\n");
	const stamps = [...xml.matchAll(/^-- BUILDKIT_BUILD_INFO (\{[^\n]+\})$/gm)];
	if (stamps.length !== 1) throw new Error("Plugin artifact must contain exactly one embedded build metadata record; regenerate it");
	let metadata;
	try { metadata = validatePluginBuildInfo(JSON.parse(stamps[0][1])); }
	catch { throw new Error("Plugin artifact has invalid embedded build metadata; regenerate it"); }
	const sources = readSources(root);
	if (metadata.revision !== pluginRevision(entryTemplate, sources)) throw new Error("Plugin artifact revision is stale for its current source; regenerate it");
	// Build time/commit/dirty state describe when this artifact was produced. Reuse
	// that valid provenance while checking every emitted module, entrypoint and the
	// actual metadata assignment, instead of requiring a fresh timestamp or HEAD.
	if (xml !== renderPlugin(sources, metadata)) throw new Error("Plugin artifact content does not match its source and embedded revision; regenerate it");
	return { out, revision: metadata.revision, checked: true };
}

function defaultPluginsDirectory() {
	const localAppData = process.env.LOCALAPPDATA || path.join(os.homedir(), "AppData", "Local");
	return path.join(localAppData, "Roblox", "Plugins");
}

export function generatePlugin(argv = [], { root = ROOT, pluginsDir = defaultPluginsDirectory(), log = console.error } = {}) {
	if (argv.some(arg => !["--check", "--no-install"].includes(arg))) throw new Error("Usage: node scripts/gen-rbxmx.mjs [--check] [--no-install]");
	if (argv.includes("--check")) {
		const result = checkPluginArtifact(root);
		log(`[gen-rbxmx] source and embedded revision match ${result.out} (check only; no writes or installation)`);
		return result;
	}
	const out = path.join(root, "plugin", "BuildKitPlugin.rbxmx");
	const sources = readSources(root);
	const xml = renderPlugin(sources, pluginBuildInfo(root, entryTemplate, sources));

	writeFileSync(out, xml, "utf8");
	log(`[gen-rbxmx] wrote ${out} (${sources.length} ModuleScripts)`);

	// Refresh the installed artifact when requested. A plugin already loaded by
	// Studio keeps its previous code until Studio reloads that installed artifact.
	if (argv.includes("--no-install")) {
		log("[gen-rbxmx] installation skipped (--no-install)");
	} else if (existsSync(pluginsDir)) {
		const installed = path.join(pluginsDir, "BuildKitPlugin.rbxmx");
		copyFileSync(out, installed);
		log(`[gen-rbxmx] installed -> ${installed} (restart Studio to load)`);
	} else {
		log(`[gen-rbxmx] Plugins folder not found (${pluginsDir}); skipped install`);
	}
	return { out, checked: false };
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
	try { generatePlugin(process.argv.slice(2)); }
	catch (error) { console.error(`[gen-rbxmx] ${error.message}`); process.exitCode = 1; }
}
