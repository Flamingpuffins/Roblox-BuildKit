import { readFile, realpath } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";

const root = fileURLToPath(new URL("../", import.meta.url));
export const GUIDANCE_INSTRUCTIONS = "Before authoring BuildKit content (including local generator, animation, VFX, UI or Luau files), call rbx_guidance, then read the matching skill and relevant references using its path parameter. The general buildkit skill at skills/buildkit/SKILL.md routes uncertain or cross-feature tasks. Tool discovery returns related skill paths. This also applies before specialist tool use; guidance does not authorize mutations.";

export async function readGuidance(relative?: string): Promise<string> {
  if (relative === undefined) {
    const index = (await readFile(path.join(root, "skills/README.md"), "utf8")).split(/^## Install\s*$/m)[0];
    return `${await readFile(path.join(root, "AGENTS.md"), "utf8")}\n${index}\nInstallation: read skills/README.md explicitly for complete setup instructions.`;
  }
  // Only packaged Markdown, including referenced pages; never arbitrary project files.
  if (!/^skills\/(?:[a-zA-Z0-9_-]+\/)*[a-zA-Z0-9_-]+\.md$/.test(relative)) {
    throw new Error("Choose a repo-relative Markdown path under skills/");
  }
  const skillsRoot = await realpath(path.join(root, "skills"));
  const target = await realpath(path.join(root, relative));
  const resolved = path.relative(skillsRoot, target);
  if (resolved.startsWith("..") || path.isAbsolute(resolved)) throw new Error("Guidance path escapes skills/");
  return readFile(target, "utf8");
}
