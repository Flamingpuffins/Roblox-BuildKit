// Post-build step: prepend the node shebang to dist/index.js so the `bin` entry works
// when installed globally / run as a script. It lives in the built artifact (not the
// source) because a shebang in src breaks vitest's esbuild transform when tests import
// the module.
import { readFile, writeFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import path from "node:path";
import { compiledRevision, sourceProvenance } from "./build-info.mjs";

const out = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..", "dist", "index.js");
const src = await readFile(out, "utf8");
if (!src.startsWith("#!")) {
  await writeFile(out, "#!/usr/bin/env node\n" + src);
  console.error("[postbuild] added shebang to dist/index.js");
}
const root = path.resolve(path.dirname(out), "..");
const plugin = await readFile(path.join(root, "plugin", "BuildKitPlugin.rbxmx"), "utf8");
const pluginStamp = plugin.match(/-- BUILDKIT_BUILD_INFO (\{[^\r\n]+\})/);
if (!pluginStamp) throw new Error("Plugin is missing build metadata; run gen-rbxmx before postbuild");
const expectedPluginRevision = JSON.parse(pluginStamp[1]).revision;
const metadata = { schemaVersion: 1, ...sourceProvenance(root), revision: compiledRevision(path.dirname(out)), expectedPluginRevision };
await writeFile(path.join(path.dirname(out), "build-info.json"), JSON.stringify(metadata, null, 2) + "\n");
console.error(`[postbuild] stamped server ${metadata.gitCommit ?? "unknown commit"}, plugin ${expectedPluginRevision}`);
