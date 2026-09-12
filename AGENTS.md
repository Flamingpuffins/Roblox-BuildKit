# BuildKit authoring guidance

Before authoring or changing BuildKit content, use the [BuildKit skill index](skills/buildkit/SKILL.md) and read [skills/README.md](skills/README.md),
choose the skill matching what you are making, and read that skill's `SKILL.md`
plus its task-relevant references before writing. This applies to local generator
files, animation/VFX/UI JSON, React stories and Luau, even when no MCP tool is used.
Use the Feature coverage table for routing; do not load the whole skill collection.

The files under `skills/` are the source of truth. With MCP but no checkout access,
call `rbx_guidance` for the same index, then pass a repo-relative Markdown path
(for example `skills/buildkit-character-animation/SKILL.md`) to read a skill or reference.
Live schemas win over old examples. User scope wins over suggested workflows:
file-only work does not authorize Stage changes, Studio insertion, or publication.
Report what was actually validated; file/schema checks are not visual or runtime tests.
