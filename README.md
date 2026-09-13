<p align="center"><img src="viewer/buildkit-hammer.png" alt="BuildKit hammer logo" width="140"></p>

# BuildKit

Build Roblox stuff with your AI agent, then tweak it yourself.

BuildKit connects your agent, a browser workspace, and Roblox Studio. Make models,
maps, outfits, animations, effects, icons, and HUDs without doing everything through
long chains of Studio commands. Preview your work, keep reusable assets in libraries,
and send it to Studio when you're ready.

## What's inside?

| Workspace | What you can do |
|---|---|
| Stage / Mirror | Build scenes, or inspect your existing Studio place. |
| Mesh Studio | Make and edit meshes, UVs and textures; check gaps and optimization candidates. |
| Avatar / Animator | Dress R6/R15 characters and animate them with props, cameras and effects. |
| Director / Forge | Stage a shot or turn a model into an icon with image effects. |
| VFX | Create layered particles, beams and trails. |
| HUD / React | Design interfaces, connect interactions and preview React-Lua stories. |
| Insights | Review local Studio test-session samples. |

The Studio plugin has **BuildKit**, **Forge**, and **Library** buttons. Your agent
gets task-specific tools and skills on demand, so it doesn't have to load every
tool just to get started.

## Install it

You'll need Windows 10/11, Git, Node.js 22.12+ (22 or 24 LTS), Roblox Studio,
and an AI app that supports local MCP servers.
Mesh Studio also needs **Blender 5.1+**. Video capture needs **FFmpeg**.

Run this in PowerShell:

```powershell
git clone https://github.com/zouploop/BuildkitMCP.git
cd BuildkitMCP
npm ci
npm run build
npm run setup
```

Setup installs the Studio plugin and the bundled agent skills, then prints the MCP
configuration to add to your AI app. By default, skills go in `~/.agents/skills`.
It backs up changed copies and leaves unrelated plugins and skills alone.

Using Codex or Claude Code? These register the server through the installed client CLI:

```powershell
npm run setup -- --client codex
# Or:
npm run setup -- --client claude
```

Restart Studio, reconnect your agent's MCP server, and reload its skills. With
BuildKit running, open [the workspace](http://localhost:8642/stage.html).
The highlighted BuildKit button in Studio means the plugin is polling.

Need a different destination? Use `--skills-dir` or `--plugin-dir`.
`npm run setup -- --print` previews the setup without changing anything.
See [all setup options](skills/README.md#install) for more.

## Want your agent to install it?

Give it this prompt:

> Install BuildKit from https://github.com/zouploop/BuildkitMCP in a folder I choose.
> Check Git, Node and Roblox Studio first; reuse an existing checkout if there is
> one, and preserve my local changes. Read the setup instructions, run npm ci and
> npm run build, then preview npm run setup -- --print. Install the plugin and
> skills into my client's actual directories. Use the matching --client option
> for Codex or Claude; otherwise show me the generated MCP configuration without
> overwriting unrelated settings. Don't print credentials, restart unsaved Studio
> work, or upload test assets. Tell me what I need to reconnect, then verify the
> server and intended Studio place are connected before calling setup complete.

For agents: start with [AGENTS.md](AGENTS.md) and the [skill index](skills/README.md).
Use `rbx_guidance` when accessing instructions through MCP. Missing Blender or
FFmpeg affects their features, not basic setup; report missing dependencies rather
than silently installing extra software. Native playtest/input tools require the
separate official Roblox Studio MCP.

## A few things worth knowing

- Open **BuildKit → Universal Settings** for your Open Cloud key, creator and
  other connection settings. Keep credentials out of prompts and source control.
- Previewing, saving, exporting and uploading are separate actions. A local export
  isn't automatically a Roblox asset, and browser rendering isn't Studio parity.
- Your scenes, libraries, captures and credentials stay local. Runtime data defaults
  to `.buildkit/`; Stage presets use `library/`. A fresh clone won't include your work.
- Studio textures are discovered from the current computer's installation/cache,
  not a developer's personal path. Missing local textures can affect previews.
- Mesh Studio uses BuildKit's renderer and Blender for geometry work. Ranked warnings
  are review aids, not proof of perfect topology, cosmetic fit or native collision.

## Updating and contributing

After updating your checkout, rerun `npm ci`, `npm run build`, and `npm run setup`
with your original setup flags. Save your work before refreshing pages or restarting
Studio. Reconnect MCP and reload skills to pick up changes.

Checks: `npm test` and `npm run build`.

[Full guide](GUIDE.md) · [Agent skills](skills/README.md) ·
[Contributing](CONTRIBUTING.md) · [License](LICENSE)
