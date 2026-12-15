# Changelog

## [0.10.29] - 2026-12-16

### Added

- Document the eight previously undocumented `genToolMeta` tools in the README `## Tools` tables: new rows for `localgpt_export_prompt_pack`, `localgpt_gen_template` and `localgpt_gen_list_templates`, and suffix-row purposes that name what `_load`, `_clear`, `_redo`, `_delete` and `_role` do. `tests/package-metadata.test.mjs` now asserts every `genToolMeta` name has a README row or `/ _suffix` mention, so a newly registered tool cannot ship undocumented (DOT-4784).
- Document all eight registered slash commands in the README `### Commands` table (including `/localgpt:status` and `/localgpt:get`) and add a `### Timeouts` section stating the 1-shot timeout contract: per-call `timeoutMs` → `LOCALGPT_GEN_TIMEOUT_MS` env → 30000 ms (30 s) default, with invalid env values falling back to the default. `tests/package-metadata.test.mjs` now guards the `### Commands` table rows and the `### Timeouts` claims against `extensions/index.ts` and `lib/gen-mcp-client.ts`, reading every name and number from the source at test time (DOT-4785).

### Fixed

- Fail fast when `localgpt-gen` exits before the MCP response: `genMcpOneShot` in `lib/gen-mcp-client.ts` now listens for the child's `exit`/`close` and for `error` on `proc.stdin`, and rejects the pending waiter immediately with the exit code or signal plus the same sanitized stderr excerpt, instead of letting the call run out its 30 s timeout (and turning a closed pipe into an unhandled stream error). `writeRequest`/`writeNotification` refuse to write to a stdin that is no longer writable, so an `EPIPE` surfaces as a normal bridge error. The timeout stays the outer bound, `ABORT_ERROR_MESSAGE` and the abort path are unchanged, and the child is still killed after the single request. `tests/gen-mcp-client.test.mjs` covers early exit, signal exit, close, stdin `EPIPE`, an already closed stdin and a child that answers before exiting (DOT-5390).
- Refresh the README install pin to the currently published npm version (`pi install npm:pi-localgpt@0.10.23`) and state that the pin must be a published version, not the version merged to `main` (DOT-5183).
- Keep the bridge stderr excerpt on code-point boundaries: `trimStderrTail` in `lib/gen-mcp-client.ts` now cuts the last `STDERR_MAX_CHARS` (2,000) UTF-16 units at a surrogate-pair boundary through `safeStart`, the new tail-side mirror of `safeEnd` exported from `lib/truncate-text.ts`, and drops a leading lone low surrogate if one survives sanitization. A `localgpt-gen` stderr whose 2,000th character from the end lands inside an emoji (a path with an emoji, a tool's own log line) therefore no longer starts the diagnostic with a lone surrogate that serializes as `U+FFFD` in the Pi transcript or a copied bug report. A tail with no surrogate pair at the cut keeps the exact `slice(-2000)` result, short tails stay byte-identical, and `sanitizeStderrText`/`formatStderrExcerpt`/`errorWithStderr` are otherwise unchanged: ANSI removal, control-character replacement, `\r\n` normalization, the 20-line cap, the ` | ` join, `trim()`, and no `; stderr:` suffix when nothing sanitizable remains. `tests/gen-mcp-client.test.mjs` sweeps the emoji across the cut and covers the no-surrogate, short and unsanitizable tails (DOT-5184).
- Advertise the real package version in the `localgpt-gen` MCP handshake: `lib/gen-mcp-client.ts` now resolves `clientInfo.version` once per process from the package's own `package.json` (`new URL("../package.json", import.meta.url)`, so a published tarball and a local checkout both work) instead of the stale hard-coded `0.1.0`. An unreadable or unparsable manifest yields `version: "unknown"` without throwing, so a bridge call never fails over its client-info string; `clientInfo.name` (`pi-localgpt`) and `protocolVersion` (`2024-11-05`) are unchanged, and each tool call stays one spawn. `tests/gen-mcp-client.test.mjs` asserts the advertised version for the real package and for injected read/parse failures (DOT-5182).
- Keep the `localgpt-gen` relay recovery steps in `localgpt_gen_status` when a failure cause was captured: `buildHints` in `lib/gen-status.ts` now pushes the three numbered recovery steps whenever the binary was found and the relay is unreachable, instead of only when `relayError` is empty. The common failure (binary found, `tools/list` rejects, so `relayError` is set) therefore prints the one-line `cause:` from `formatGenStatus` followed by the actionable steps, while the cause-absent, binary-missing, reachable and connected-but-no-tools output is unchanged. `summary.hints` stays a `string[]` in the same order, the cause stays capped at `RELAY_ERROR_MAX_CHARS` (200 UTF-16 code units), and no new step, tool, option, timeout or relay probe was added (DOT-5126).
- Stop running the `localgpt-gen` binary check through a shell: `checkGenBinary` now takes an `execFile`-style `execFn(command, args)` seam and invokes `localgpt-gen --version` directly instead of building a command string for `node:child_process.exec`, so a configured path with spaces (for example `C:\Program Files\localgpt-gen\localgpt-gen.exe`) or shell metacharacters (`&`, `;`, `(`, `)`, `'`) is passed as one literal argv entry and reported as `found: true`, matching the shell-free `spawn` the 1-shot call path already used. The `--version` parse also picks the first version-shaped token (`\d+\.\d+\.\d+` with an optional `-`/`+` suffix that keeps its own `.`/`-`/`+` qualifiers, so `0.10.18-rc.1+build.7` stays whole), so `localgpt-gen 0.10.18 (5f2a1c7)` reports `0.10.18` instead of the commit hash, and still falls back to the last whitespace token when nothing matches. `GenBinaryStatus` fields and the `not found. Install: cargo install localgpt-gen (<message>)` hint wording are unchanged, and `genMcpOneShot`, the timeout contract and the abort contract are untouched (DOT-4905).
- Show why the `localgpt-gen` relay check failed in `localgpt_gen_status`: `inspectGenStatus` now keeps the caught probe error as `relayError` on `GenStatusSummary`, collapsed to a single line and capped at 200 UTF-16 code units (surrogate-safe `…` cutoff shared with `truncate-text.ts`), and `formatGenStatus` prints it as an indented `cause:` line under `relay:`. The four generic numbered recovery steps are dropped when a concrete cause is available; the reachable, binary-missing and connected-but-no-tools output is unchanged, and an error with an empty message still falls back to the generic recovery steps (DOT-4904).
- Make the `gen_plan_layout` planning-description cutoff code-point safe: `truncateGenPlanDescription` in `lib/truncate-description.ts` now shares `truncate-text.ts`'s `safeEnd` boundary check on both the suffix branch and the `max_chars <= 33` fallback, so a vault-note or Roblox-trend description ending on an emoji no longer sends a lone surrogate over MCP, while the `[truncated for gen_plan_layout]` suffix, `trimEnd()`, `maxChars` bound and `truncated` flag stay unchanged (DOT-4612).
- Make the WorldGen memory excerpt cutoff code-point safe: `truncateExcerpt` in `lib/memory-worldgen-save.ts` now shares `truncate-text.ts`'s `safeEnd` boundary check, so a plan/scene/rationale excerpt ending on an emoji no longer keeps a lone high surrogate that serializes as U+FFFD, while the `…` marker, `maxChars` bound and `truncated` flag stay unchanged (DOT-4536).
- Skip input prompts for LocalGPT search, remember, and remember-worldgen commands when Pi has no UI. Inline arguments still work (DOT-4155).

## [0.10.28] - 2026-12-15

### Changed

- Pin the development and verification Pi SDK (`@earendil-works/pi-agent-core`, `pi-ai`, `pi-coding-agent`, `pi-tui`) to 1.10.0 and validate compatibility in the isolated Pi host; `docs/verification/pi-sdk-smoke.json` was regenerated by `node scripts/pi-sdk-smoke.mjs --update-curated-report` against 1.10.0. Published `peerDependencies` ranges are unchanged (#109).
- Dependabot: chore(deps-dev): bump the npm-dependencies group across 1 directory with 2 updates (#127).

## [0.10.19] - 2026-11-16

### Fixed

- Honour `AbortSignal` in the one-shot `localgpt-gen` MCP client: a pre-aborted signal no longer spawns the child, a mid-call abort rejects with `localgpt-gen MCP call aborted` instead of the internal `MCP client cleanup` error and kills the child, and the abort listener is removed when the call settles (DOT-3716).
- Keep a caller-supplied abort reason even when it is an `Error` named `AbortError` (only the platform's default `DOMException` reason stays silent), reject a call aborted synchronously inside `spawnFn`, and check cancellation after serialising params so an abort raised from `toJSON` no longer writes the request or waits for the response timeout (DOT-3716).

## [0.10.18] - 2026-11-05

### Changed

- Pin the development and verification Pi SDK to 1.5.0 and validate compatibility in the isolated Pi host.

### Fixed

- Read the expected Pi SDK version from the `package.json` devDependency pins instead of a hard-coded `1.2.0` literal, so an SDK bump fails only on real host behavior instead of on a stale version string (DOT-3268).

## [0.10.17] - 2026-11-02

### Changed

- Share `gen_plan_layout` description truncation between vault-note and Roblox trend workflows (DOT-2902).

## [0.10.16] - 2026-10-22

### Changed

- Share memory output truncation across search and get formatters (DOT-2665).

### Fixed

- Guard memory output truncation against `NaN` character limits (DOT-2677).

## [0.10.15] - 2026-10-16

### Changed

- Pin the development and verification Pi SDK to 1.2.0 and validate compatibility in the isolated Pi host.

## [0.10.14] - 2026-10-16

### Changed

- Centralize vault path handling shared by screenshot and prompt-pack exports (DOT-2409).

## [0.10.13] - 2026-10-12

### Changed

- Pin Pi SDK development and verification dependencies to 1.1.0 and verify the extension in an isolated Pi host.

## [0.10.12] - 2026-09-30

### Changed

- Update `@earendil-works/pi-*` dependencies to `0.99.1`.

## [0.10.11] - 2026-09-28

- Improve unreachable `localgpt-gen` relay status with actionable Bevy window, `127.0.0.1:9878`, and same-session `PATH` recovery hints.

## [0.10.10] - 2026-09-27

- chore: periodic patch bump after 7+ days without npm publish

## 0.10.9 - 2026-09-27

- chore: periodic patch bump after 7+ days without npm publish

## 0.10.8 - 2026-09-27

- chore: periodic patch bump after 7+ days without npm publish

## 0.10.7 - 2026-09-27

- chore: periodic patch bump after 7+ days without npm publish

## 0.10.6 - 2026-09-27

- chore: periodic patch bump after 7+ days without npm publish

## Unreleased

## [0.10.5] - 2026-08-22

### Changed

- Merge the 2026-08-22 managed OSS dependency and maintenance PR batch.

### Changed

- Document a deprecation timeline for legacy `localgpt_memory_*` tool aliases (DOT-1554). Planned removal in **`v0.12.0`**; migrate to `localgpt_design_log_*`. Tool descriptions note the timeline; the extension emits a one-time `console.warn` on first legacy alias use per process.

- Remove unused `lib/design-log-{read,search,write}.ts` modules (DOT-1240). All design-log tools remain on the unified 1-shot MCP bridge; workspace helpers (`localgpt-config.ts`, `localgpt-workspace.ts`) are unchanged.

- Include short, sanitized `localgpt-gen` stderr excerpts in failed MCP bridge calls so relay, protocol, binary, or missing-window errors are easier to diagnose (DOT-1245).
- Bump package version to `0.10.3` for the next patch release.

- Add Buy Me a Coffee sponsor button to README and native GitHub funding link via `.github/FUNDING.yml`.
- Document raw `.mcp.json` alternative, release smoke-test gate, and platform notes for manual verification (DOT-278).

All notable changes to this project will be documented in this file.

## [0.10.4] - 2026-08-04

### Changed

- Bump package version for the Discord release webhook verification.

## [0.10.0] - 2026-06-30

### Added

- Vault prompt-pack export via `localgpt_export_prompt_pack` (DOT-397): saves a reusable worldgen prompt-pack (description + style + tags) as a deterministic markdown file under a vault project `prompt-packs/` folder.
- `lib/vault-prompt-pack-export.ts` path/content shaping module with vault-safe resolution, deterministic `<timestamp>__<name>__<session>.md` filenames, explicit overwrite rules (refuse by default; `overwrite=true` to replace), and frontmatter + sectioned markdown output.
- `docs/vault-prompt-pack-export.md` with folder shape, overwrite rules, and a worldgen/prototype end-to-end example.
- Tests covering success, missing project inference, explicit vault override, missing description, and overwrite refuse/replace behavior.

## [0.9.0] - 2026-06-29

### Added

- WorldGen design rationale memory workflow via `localgpt_remember_worldgen` and `/localgpt:remember-worldgen` (DOT-361).
- `lib/memory-worldgen-save.ts` shaping module that excerpts plan/evaluate/export/world artifacts into compact pointers and never embeds raw scene JSON.
- Missing-reference fallback: partial worldgen iterations still produce a recallable entry with a `[no worldgen artifacts referenced for: ...]` note.
- `docs/memory-worldgen-save.md` with the recommended post-iteration save pattern and when to prefer it over generic `localgpt_design_log_save`.
- Tests for payload shaping, artifact excerpting, compactness caps, and missing-reference fallback behavior.

## [0.8.0] - 2026-06-28

### Added

- Roblox trend → prototype workflow via `localgpt_gen_plan_from_roblox_trend` and `/localgpt:plan-from-roblox-trend`.
- Stable prompt shaping that separates research facts from `speculative_ideas` with explicit guardrails.
- `docs/roblox-trend-prototype.md` with a trend-summary-to-prototype example.

## [0.7.0] - 2026-06-28

### Added

- Shareable world template metadata layer with five built-in starter templates.
- `localgpt_gen_list_templates` for discovering templates by id, tags, and style hints.
- `localgpt_gen_template` for loading named templates through the existing saved-world load flow.
- `docs/world-templates.md` with discovery, load, and custom-template examples.

## [0.6.0] - 2026-06-28

### Added

- Vault note → plan workflow via `localgpt_gen_plan_from_note` and `/localgpt:plan-from-note`.
- Markdown cleanup for frontmatter, headings, wiki links, and blockquotes before `gen_plan_layout`.
- Lightweight `[Source: ...]` trace header in shaped planning prompts.
- `docs/vault-note-plan-layout.md` with note-shape guidance and when to prefer `localgpt_gen_plan`.

## [0.5.0] - 2026-06-28

### Added

- Vault screenshot export plumbing for `localgpt_gen_export_screenshot` and `localgpt_gen_screenshot`.
- Resolve `4_Project/<project>/screenshots/` (or a custom `screenshots_dir`) from design-log workspace context or explicit `vault_root` / `vault_project`.
- Contextual filenames with `world` and `session` markers plus automatic screenshots folder creation.
- `docs/vault-screenshot-export.md` with an end-to-end export example.

## [0.4.3] - 2026-06-27

### Changed

- Aligned README install guidance with the Pi OSS template: GitHub install, project-local (`-l`), version pinning, and `pi -e npm:pi-localgpt` try-before-install paths.
- Documented `npm run ci` and `npm pack --dry-run` (`pack:check`) in the Development section.

## [0.4.2] - 2026-06-17

### Changed

- Renamed LocalGPT "memory" user-facing wording to "design log" across docs and tool descriptions.
- Added backward-compatible `localgpt_memory_*` legacy aliases so existing workflows continue to work while newer docs point to `localgpt_design_log_*` tools.
- Added LocalGPT workspace helper libraries and tests for design-log path/config handling.

## [0.4.0] - 2026-06-06

### Added

- Phase 2d — Game mechanics curated wrappers:
  - Player & NPC: `localgpt_gen_spawn_player`, `localgpt_gen_add_npc`, `localgpt_gen_npc_dialogue`
  - Interactions: `localgpt_gen_add_trigger`, `localgpt_gen_add_teleporter`, `localgpt_gen_add_collectible`, `localgpt_gen_add_door`
  - Physics: `localgpt_gen_set_physics`, `localgpt_gen_add_collider`, `localgpt_gen_add_force`, `localgpt_gen_set_gravity`
  - Terrain & Sky: `localgpt_gen_add_terrain`, `localgpt_gen_add_water`, `localgpt_gen_add_foliage`, `localgpt_gen_set_sky`
  - Audio: `localgpt_gen_set_ambience`, `localgpt_gen_audio_emitter`
- Phase 2e — `localgpt_gen_export_screenshot` export to file.
- 42 total tests (18 new wrapper tests).

## [0.3.0] - 2026-06-06

### Changed

- **BREAKING**: Removed v1 filesystem direct access (memory tools now use MCP bridge).
- Removed: `lib/memory-search.ts`, `lib/memory-read.ts`, `lib/memory-write.ts`, `lib/localgpt-config.ts`, `lib/localgpt-workspace.ts`, `lib/localgpt-init.ts`, `lib/formatters.ts`, `lib/status.ts`, `lib/localgpt-memory.ts`.
- Removed: `skills/localgpt-memory/` (merged into `localgpt-gen` skill).
- Removed: v1 commands (`/localgpt:status`, `/localgpt:init`, `/localgpt:search`, `/localgpt:remember`).
- Unified architecture: all tools (memory + gen) use `localgpt-gen mcp-server --connect` 1-shot CLI.

### Added

- Memory MCP wrappers: `localgpt_memory_search`, `localgpt_memory_get`, `localgpt_memory_save`, `localgpt_memory_log` via `genCallTool`.
- Memory tools in `lib/gen-tools.ts` with TypeBox schemas.

## [0.2.0] - 2026-06-06

### Added

- Gen MCP 1-shot bridge via `localgpt-gen mcp-server --connect` (no persistent process).
- Tools: `localgpt_gen_status`, `localgpt_gen_call`.
- Curated gen tools (27): scene query, spawn/modify/delete, camera/light/environment, WorldGen pipeline, export, world skills, undo/redo.
- WorldGen pipeline: `localgpt_gen_plan`, `localgpt_gen_blockout`, `localgpt_gen_modify_blockout`, `localgpt_gen_populate`, `localgpt_gen_set_tier`, `localgpt_gen_set_role`, `localgpt_gen_evaluate`, `localgpt_gen_refine`, `localgpt_gen_navmesh`, `localgpt_gen_regenerate`.
- Command: `/localgpt:gen-status`.
- Skill: `localgpt-gen`.

### Notes

- Gen tools require `localgpt-gen` running interactively for `--connect` relay.
- Unwrapped gen tools (NPC, physics, terrain, etc.) available via `localgpt_gen_call`.

## [0.1.0] - 2026-06-06

### Added

- Direct LocalGPT workspace memory access (no `localgpt` binary spawn).
- Tools: `localgpt_status`, `localgpt_memory_search`, `localgpt_memory_get`, `localgpt_memory_save`, `localgpt_memory_log`.
- Commands: `/localgpt:status`, `/localgpt:search`, `/localgpt:remember`, `/localgpt:init`.
- Skill: `localgpt-memory`.
- Keyword search over `MEMORY.md` and `memory/*.md`.

### Notes

- Search is keyword-based; upstream hybrid semantic/sqlite-vec ranking is not replicated.
- **Removed in 0.3.0** — replaced by MCP bridge unified architecture.
