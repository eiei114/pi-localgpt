# Pi LocalGPT

[![Join dotfield.xyz on Discord](https://img.shields.io/badge/Join%20dotfield.xyz%20on%20Discord-5865F2?logo=discord&logoColor=white)](https://discord.gg/4945dXZVW5)

[![CI](https://github.com/eiei114/pi-localgpt/actions/workflows/ci.yml/badge.svg)](https://github.com/eiei114/pi-localgpt/actions/workflows/ci.yml)
[![Publish](https://github.com/eiei114/pi-localgpt/actions/workflows/publish.yml/badge.svg)](https://github.com/eiei114/pi-localgpt/actions/workflows/publish.yml)
[![npm version](https://img.shields.io/npm/v/pi-localgpt.svg)](https://www.npmjs.com/package/pi-localgpt)
[![npm downloads](https://img.shields.io/npm/dm/pi-localgpt.svg)](https://www.npmjs.com/package/pi-localgpt)
[![License: MIT](https://img.shields.io/badge/License-MIT-yellow.svg)](LICENSE)
[![Pi package](https://img.shields.io/badge/pi-package-purple.svg)](https://pi.dev/packages)
[![Trusted Publishing](https://img.shields.io/badge/npm-Trusted%20Publishing-blue.svg)](docs/release.md)
<a href="https://buymeacoffee.com/ekawano114m"><img src="https://cdn.buymeacoffee.com/buttons/v2/default-yellow.png" alt="Buy Me A Coffee" width="217" height="60"></a>

> 51 curated tools for LocalGPT Gen 3D world building, via unified 1-shot MCP bridge.

## What this is

`pi-localgpt` gives Pi agents tools to work with **[LocalGPT](https://localgpt.app/)** — a Rust-powered real-time 3D level design tool (Bevy engine, 80+ MCP tools).

All tools use a **1-shot MCP bridge**: each call spawns `localgpt-gen mcp-server --connect`, sends one request, and exits. No persistent background process.

> **Not** the unrelated Python RAG project also named "LocalGPT".

## Features

- **Scene building** — spawn/modify/delete entities, camera, lighting, environment
- **WorldGen pipeline** — text description → layout plan → blockout → populate → evaluate → refine
- **Game mechanics** — player, NPC, triggers, teleporters, collectibles, doors, physics
- **Terrain & environment** — procedural terrain, water, foliage, sky, audio
- **Export** — screenshot (including vault `4_Project/<project>/screenshots/`), glTF, HTML, world skills, prompt-pack (vault `4_Project/<project>/prompt-packs/`)
- **Generic call** — unwrapped tools accessible via `localgpt_gen_call`

## Prerequisites

- `localgpt-gen` installed (`cargo install localgpt-gen`)
- **localgpt-gen running interactively** (Bevy window open) — all tools connect via `--connect` relay on port 9878

## Install

Install the published npm package with Pi:

```bash
pi install npm:pi-localgpt
```

Install into the current project instead of your user Pi settings:

```bash
pi install npm:pi-localgpt -l
```

Pin a specific version when you want reproducible installs. The version you pin must be **published on npm** — check the latest with `npm view pi-localgpt version` — not the version merged to `main`, which may not be released yet:

```bash
pi install npm:pi-localgpt@0.10.23
```

Or install from GitHub:

```bash
pi install git:github.com/eiei114/pi-localgpt
```

Try it without permanently installing:

```bash
pi -e npm:pi-localgpt
```

Local development:

```bash
git clone https://github.com/eiei114/pi-localgpt.git
cd pi-localgpt
npm install
pi -e .
```

### Alternative: raw `.mcp.json`

If you only need the upstream LocalGPT MCP server (without Pi extension tools, skills, or curated wrappers), add this to your Pi `.mcp.json`:

```json
{
  "mcpServers": {
    "localgpt-gen": {
      "command": "localgpt-gen",
      "args": ["mcp-server", "--connect"]
    }
  }
}
```

`localgpt-gen` must still be running interactively (Bevy window open) so the `--connect` relay on port 9878 is available. Bridge failures may include a short, sanitized `localgpt-gen` stderr excerpt to help identify relay, protocol, binary, or missing-window causes. Prefer `pi install npm:pi-localgpt` when you want the curated tool surface, Agent Skills, and vault workflows documented in this repo.

## Quick start

1. Start `localgpt-gen` interactively (Bevy window opens)
2. Check relay: `/localgpt:gen-status` or `localgpt_gen_status`. An unreachable relay prints the captured failure `cause:` followed by the recovery steps: keep the interactive Bevy window open, verify `127.0.0.1:9878`, and confirm `localgpt-gen` is on this Pi session's `PATH`.
3. Build world: `localgpt_gen_plan_from_roblox_trend` (Roblox trend summary), `localgpt_gen_plan_from_note` (vault memo), or `localgpt_gen_plan` (short text) → `localgpt_gen_blockout` → `localgpt_gen_populate`
4. Save design: `localgpt_design_log_save`

See [`skills/localgpt-gen/SKILL.md`](skills/localgpt-gen/SKILL.md) for the full workflow guide.

End-to-end WorldGen transcript: [`examples/worldgen-pipeline.md`](examples/worldgen-pipeline.md).

Vault design memos: [`docs/vault-note-plan-layout.md`](docs/vault-note-plan-layout.md).

Roblox trend summaries: [`docs/roblox-trend-prototype.md`](docs/roblox-trend-prototype.md).

## Package contents

| Path | Purpose |
|---|---|
| `extensions/` | Pi TypeScript extension entrypoints |
| `lib/` | Shared TypeScript helpers (MCP client, gen tools) |
| `skills/` | Agent Skills (`localgpt-gen`) |
| `scripts/` | CI helpers (version bump check and Pi SDK smoke) |
| `docs/` | Supporting docs (release, manual checklist, SDK verification evidence) |

## Tools

### Status

| Tool | Purpose |
|---|---|
| `localgpt_gen_status` | Binary + relay check; an unreachable relay prints the captured cause and the recovery steps |
| `localgpt_gen_call` | Generic tool wrapper |

### Memory & Design Log

| Tool | Purpose |
|---|---|
| `localgpt_design_log_search` / `_get` / `_save` / `_log` | Design log search, read, durable save, daily append |
| `localgpt_memory_search` / `_get` / `_save` / `_log` | **Deprecated** legacy aliases for the design-log tools above — planned removal in **`v0.12.0`** |
| `localgpt_remember_worldgen` | Save design rationale linked to plan/evaluate/export/world artifacts |

### Scene

| Tool | Purpose |
|---|---|
| `localgpt_gen_screenshot` | Viewport screenshot |
| `localgpt_gen_scene` | Scene hierarchy |
| `localgpt_gen_entity` | Entity details |
| `localgpt_gen_spawn` / `_batch` | Spawn primitives |
| `localgpt_gen_modify` / `_delete` | Modify or delete an entity |
| `localgpt_gen_camera` / `_light` / `_environment` | Camera & lighting |
| `localgpt_gen_undo` / `_redo` / `_clear` | Undo/redo edits; clear the scene |

### Player & NPC

| Tool | Purpose |
|---|---|
| `localgpt_gen_spawn_player` | Spawn player character |
| `localgpt_gen_add_npc` | Create NPC |
| `localgpt_gen_npc_dialogue` | Conversation tree |

### Interactions

| Tool | Purpose |
|---|---|
| `localgpt_gen_add_trigger` | Proximity/click/area trigger |
| `localgpt_gen_add_teleporter` | Teleporter portal |
| `localgpt_gen_add_collectible` | Collectible pickup |
| `localgpt_gen_add_door` | Interactive door |

### Physics

| Tool | Purpose |
|---|---|
| `localgpt_gen_set_physics` | Physics body |
| `localgpt_gen_add_collider` | Collision shape |
| `localgpt_gen_add_force` | Force / impulse |
| `localgpt_gen_set_gravity` | Gravity preset |

### Terrain & Sky

| Tool | Purpose |
|---|---|
| `localgpt_gen_add_terrain` | Procedural terrain |
| `localgpt_gen_add_water` | Water plane |
| `localgpt_gen_add_foliage` | Vegetation scatter |
| `localgpt_gen_set_sky` | Sky & atmosphere |

### Audio

| Tool | Purpose |
|---|---|
| `localgpt_gen_set_ambience` | Ambient soundscape |
| `localgpt_gen_audio_emitter` | Positional audio |

### WorldGen Pipeline

| Tool | Purpose |
|---|---|
| `localgpt_gen_plan` | Text → layout plan |
| `localgpt_gen_plan_from_note` | Vault markdown note → layout plan |
| `localgpt_gen_plan_from_roblox_trend` | Roblox trend summary → layout plan |
| `localgpt_gen_blockout` | Apply blockout |
| `localgpt_gen_modify_blockout` | Edit blockout |
| `localgpt_gen_populate` | Fill region |
| `localgpt_gen_set_tier` / `_role` | Entity placement tier / semantic role |
| `localgpt_gen_evaluate` | Scene evaluation |
| `localgpt_gen_refine` | Auto-improvement loop |
| `localgpt_gen_navmesh` | Walkability grid |
| `localgpt_gen_regenerate` | Refresh regions |

### Export & World Skills

| Tool | Purpose |
|---|---|
| `localgpt_gen_export_screenshot` | Screenshot to file |
| `localgpt_gen_export_gltf` | Export glTF |
| `localgpt_gen_export_html` | Export HTML |
| `localgpt_export_prompt_pack` | Save reusable prompt-pack (description + style + tags) to vault project `prompt-packs/` (local write; no binary needed) |
| `localgpt_gen_save` / `_load` | Save/load world skills |
| `localgpt_gen_template` | Load a named world template by id (fantasy-village, horror-house, sci-fi-station, …) |
| `localgpt_gen_list_templates` | List world templates with metadata, optional tag filter (no binary needed) |

### Commands

| Command | Purpose |
|---|---|
| `/localgpt:status` | Show design-log workspace readiness (direct filesystem; no binary spawn) |
| `/localgpt:gen-status` | Check `localgpt-gen` binary and relay availability (unreachable relay: cause + recovery steps) |
| `/localgpt:search` | Search workspace memory via upstream `memory_search` (1-shot MCP) |
| `/localgpt:get <path> [start] [end]` | Read a line slice from workspace memory via upstream `memory_get` (1-shot MCP) |
| `/localgpt:remember` | Save durable design-log context via upstream `memory_save` (1-shot MCP) |
| `/localgpt:plan-from-note <path>` | Plan layout from vault markdown file |
| `/localgpt:plan-from-roblox-trend <path>` | Plan layout from Roblox trend JSON file |
| `/localgpt:remember-worldgen` | Save WorldGen design rationale (rationale only; use the tool to attach references) |

`/localgpt:search`, `/localgpt:remember`, and `/localgpt:remember-worldgen` accept inline text. Without inline text, they prompt if Pi has a UI and skip the LocalGPT request otherwise.

`/localgpt:status` is the first release-gate check in [`docs/manual-test-checklist.md`](docs/manual-test-checklist.md).

### Timeouts

A 1-shot MCP call waits on two responses — the `initialize` handshake and the tool request — and each wait gets its own timer, so a timeout below bounds each wait rather than the whole call (a call that stalls on both can take up to about twice the value before it fails). The value is resolved in this order:

1. An explicit per-call `timeoutMs` in milliseconds — accepted by `localgpt_gen_call`, `localgpt_gen_blockout`, `localgpt_gen_refine`, and `localgpt_gen_regenerate`
2. The `LOCALGPT_GEN_TIMEOUT_MS` environment variable
3. The built-in default: 30000 ms (30 s)

Invalid env values (`0`, leading zeros such as `030000`, or non-integers) fall back to the 30000 ms default. `timeoutMs` applies to a single call only; the env var applies to every call in the session. If the Bevy relay is slow, raise the value, e.g. `LOCALGPT_GEN_TIMEOUT_MS=120000`.

## Development

```bash
npm install
npm run ci
```

`npm run ci` runs typecheck, tests, the isolated Pi SDK host smoke (the verified SDK versions are read from the `package.json` devDependency pins), and `npm pack --dry-run` (via `pack:check`) so the published tarball matches `package.json` `files`.

Before release, run the manual smoke checks in [`docs/manual-test-checklist.md`](docs/manual-test-checklist.md) (status, design-log search/save, platform notes).

Run the pack check alone:

```bash
npm run pack:check
```

## Release

This package uses npm Trusted Publishing — no `NPM_TOKEN` required.

Version bumps merged to `main` do not trigger a release or npm publication. An authorized human must start the release workflow; see [`docs/release.md`](docs/release.md) for details.

## Security

Pi packages can execute code with your local permissions. Gen tools drive the Bevy 3D window via the `--connect` relay.

For vulnerability reporting, see [`SECURITY.md`](SECURITY.md).

## Links

- npm: https://www.npmjs.com/package/pi-localgpt
- GitHub: https://github.com/eiei114/pi-localgpt
- Issues: https://github.com/eiei114/pi-localgpt/issues

## License

MIT
