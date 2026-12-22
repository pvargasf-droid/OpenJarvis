# OpenJarvis LiteRT-LM and MCP UI Handoff

**Audience:** Claude Code and other coding agents. This is the tracked source of truth for the current fork work. The root `CLAUDE.md` and `.claude/` are ignored; root `AGENTS.md` points here rather than duplicating this handoff.

## Current State Summary

- Personal fork only. MCP UI work remains on `feat/mcp-05-inline-confirmation`; the separate dependent desktop identity/update slice is on `feat/fork-desktop-version` at `97a05a8` (implementation `ca76f24`). No remote delivery is authorized.
- LiteRT-LM is registered as a native engine. Desktop Setup and Settings expose LiteRT-LM, discover chat models from its local OpenAI-compatible `/v1/models`, and preserve explicit engine/model selection. Explicit LiteRT startup does not substitute Ollama.
- Keyless LiteRT desktop setup/connect avoids reading or migrating cloud credentials and omits `LITERT_LM_API_KEY` from the spawned backend environment. Other providers retain their credential flow.
- The active follow-up is a scoped MCP UI for read-only Pending tasks. The only tested Pendientes tool was `pendientes_listar`; no create/complete tool should be enabled or surfaced without separate authorization.

## Work-unit commits

| Commit | Change |
| --- | --- |
| `a010038` | Register native LiteRT-LM engine and config; backend tests/docs. |
| `1716caa` | Add LiteRT-LM to desktop Setup and Settings with model discovery. |
| `4c307d7` | Reject stale model selections when switching engines. |
| `db72634` | Reject reuse of an unverified stale API backend for explicit LiteRT. |
| `3b24ff8` | Keep keyless LiteRT setup/connect credential-free. |
| `e519e02` | Omit LiteRT credential reads and key environment values during backend spawn. |
| `a518119` | Add the tracked agent handoff. |
| `7f0199c` | Add a default-deny loader for explicitly granted managed MCP records. |
| `bd4db43` | Wire managed grants into `jarvis serve` and `SystemBuilder`; M1 runtime slice. |
| `3d638c9` | Add Tauri-only managed MCP registry CRUD with atomic JSON writes; new entries are disabled and ungranted, and transport edits revoke prior grants. |
| `b323323` | Add explicit, one-shot MCP tool discovery over stdio and Streamable HTTP; results remain ungranted metadata. |
| `f13afbd` | Add desktop Settings controls for managed MCP create/edit/remove, one-shot discovery, confirmed per-tool grants, and backend restart notices. |
| `cc9bf4e` | Harden M3: native grant changes accept only previously discovered names; ordinary save cannot forge discovery or grant updates; Settings now has confirmed permission updates and revoke-all. |
| `49c838a` | Verify the isolated read-only Pendientes chat against local LiteRT-LM; see M4 evidence below for the corrected actual-store test. |
| `feat/mcp-05-inline-confirmation` | Replace native confirms with inline MCP confirmation steps after desktop UAT showed native dialogs were not visible. |
| `ca76f24` | Set desktop fork identity to `1.0.5-litert.1`, remove upstream updater behavior, and guard the original release workflow. |
| `97a05a8` | Document manual fork desktop updates and local build verification. |

Do not push, open a PR, or change upstream. Do not run Ollama and LiteRT concurrently for this work.

## Important Context: behavior and boundaries

- LiteRT-LM is an external local OpenAI-compatible server, normally `http://127.0.0.1:9379`; OpenJarvis selects/connects to it but does not manage its model-server lifecycle. The verified smoke path had LiteRT already running. A full cold-start path that starts LiteRT itself was not tested.
- `/v1/models` discovery and explicit engine/model selection depend on the server being reachable. When the selected LiteRT server is unavailable, fail with an actionable error; never silently fall back to Ollama.
- Desktop cold setup/save-connect was not fully verified end-to-end. A signed isolated desktop build and native tests were verified, but this is distinct from the later successful web chat checks.
- For MCP least privilege, apply both filters: the MCP server entry's `include_tools` and OpenJarvis `tools.enabled`. In the isolated Pendientes test both named only `pendientes_listar`; MCP discovery and the agent build each exposed exactly that one tool.
- M1's managed registry is `mcp-managed.json` under the effective OpenJarvis config root. With no override, the root is the historical `~/.openjarvis`; `OPENJARVIS_HOME` or `XDG_DATA_HOME` can select another isolated root. The file is a top-level array whose records carry `id`, `name`, `managed`, `enabled`, `granted_tools`, and exactly one stdio (`command` plus string `args`) or Streamable HTTP (`url`) transport. Python loads a managed record only for literal `managed: true`, literal `enabled: true`, and a non-empty valid grant list. Invalid entries are skipped before transport construction. `discovered_tools` is metadata only and never grants access.
- Managed records are separate from legacy `config.tools.mcp.servers`: missing `managed` in the new registry fails closed; the legacy loader's historical empty `include_tools` behavior remains unchanged. Built-in names, duplicate server identities, and duplicate managed tool grants are rejected before connections. An explicit outer tool allow-list only narrows grants; it cannot expand them.
- Temporary MCP GUI testing used an isolated OpenJarvis HOME/config and the local Pendientes stdio binary with read-only list access. It did not write app preferences. Keep all task titles, IDs, and contents out of docs, logs, and screenshots.
- A later web smoke test reported successful natural-language and paginated list queries. Repeated calls showed a mismatch between trace inputs and tool metadata; investigate that observability discrepancy before relying on traces as proof of exact arguments.
- Synthetic filesystem tests used temporary fixture files and direct tool execution. They verified allowed reads and denied out-of-scope read/write, not model reasoning. Unit/regression tests often use mocks; they are not live model tests.

## Verification evidence

- Pre-M1 backend engine/config suite: `PYTHONPATH=src python -m pytest -q -m 'not live' tests/engine tests/core/test_config.py tests/core/test_config_key_validation.py` — 739 passed, 26 skipped, 4 excluded. Live Gemma.cpp coverage was excluded because weights were unavailable.
- M1 backend: `PYTHONPATH=src ../.venv-regression/bin/python -m pytest -q tests/mcp tests/engine -m 'not live'` — 860 passed, 26 skipped, 4 deselected. `tests/cli/test_serve_tools.py` — 11 passed, 1 skipped.
- Desktop frontend: `npm test` — 167 tests passed; `npm run build` passed for D1/D2.
- Native Tauri: offline Rust suite passed (51 tests for D3 build; 53 after the keyless spawn guard). Run the current suite below rather than relying on historical counts.
- M1 managed-loader unit tests use mocked MCP clients/transports and synthetic registry files; they verify denied states do not construct a transport. No live MCP server was used for M1.
- M2 registry tests use temporary JSON files and synthetic records. CRUD does not launch stdio commands or contact HTTP endpoints. UI consent is still pending.
- M2 discovery tests use JSON/SSE fixtures and a synthetic stdio command. Discovery runs only through its explicit Tauri command, returns tool names only, and never grants or enables tools. No real MCP server or HTTP endpoint was contacted.
- M3 Settings tests cover disabled-by-default records, URL/argument credential rejection, transport-edit grant revocation, and allow-list-only activation. The Settings surface is Tauri-only; changes require explicit discovery and an activation confirmation, and the UI warns that the backend must restart. No live server was used.
- M3 frontend checks: `npm test` — 172 passed; `npm run build` passed. Vite emitted its existing large-chunk and ineffective-dynamic-import advisories.
- Fork desktop identity checks: strict RED was observed before source edits (the fork version module and notice were missing). `npm test` passed with 179 tests and `npm run build` passed. The native suite passed with 63 tests using the existing offline Cargo cache; the existing loopback-binding test requires a local execution context that permits loopback.
- Fork desktop version is `1.0.5-litert.1`, shared from `frontend/package.json` into the frontend build and analytics. Tauri/Cargo manifests and locks match it. Settings shows the embedded version and manual-only policy; no updater check/download path remains in the frontend or native startup/capabilities/config. `.github/workflows/desktop.yml` rejects fork versions before release/signing jobs.
- `scripts/bump-desktop-version.sh <version>` updates package.json/package-lock and Tauri/Cargo manifests/lock metadata without dependency resolution, tagging, or pushing. Desktop versioning is independent of Python package versions. See [desktop update policy](desktop-auto-update.md).
- I1 rebuilt exact commit `97a05a8` from a clean archive with existing local frontend/Cargo dependencies. `npm run build:tauri` and `cargo build --locked --offline --jobs 2 --features custom-protocol` passed. Only the fixed test app bundle was replaced; its `com.openjarvis.litertfixed` identity, isolated HOME/config/data, and icon were retained, with version `1.0.5-litert.1`. A rollback copy was saved outside the repository. Strict `codesign --verify --deep --strict` passed for the resulting ad-hoc signature.
- Parent CUA validated the rebuilt app: About displayed `1.0.5-litert.1` and “Manual updates only”; MCP Settings showed only `pendientes_listar` enabled. A real desktop chat using LiteRT-LM `gemma4-12b-gpu` completed in 17.2 seconds; the trace showed a completed read-only Pendientes tool call with `limit=1`, and aggregate result verification succeeded. No task titles, IDs, contents, or aggregate values are recorded here. No Ollama was used.
- During isolated verification, the backend's prior `tools.enabled` setting was temporarily narrowed from unset/default to only `pendientes_listar`. After GUI validation, the effective config was restored to its exact prior state with `tools.enabled` unset, so the prior non-MCP defaults (`think`, `calculator`, `web_search`) are active again. The separate managed registry still has exactly one enabled/granted tool, `pendientes_listar`, and legacy MCP server entries remain absent. No file tools were added because they were not part of the observed prior defaults. Existing analytics settings and all isolated app data were preserved. The Pendientes child process gets the actual store HOME through its stdio wrapper; OpenJarvis itself keeps the private test HOME. No app settings or normal user configuration were rewritten.
- For the CUA run, the dedicated backend process was checked against its exact explicit LiteRT command and restarted only after confirming no active clients; existing isolated databases were left in place. LiteRT-LM was started loopback-only from the already-installed local Gemma model through a temporary model directory link, with no copy, import, download, or inference by the build agent. Both local services remain available for the parent GUI check; no Ollama process was used.
- M3 permission hardening tests prove ordinary save cannot replace stored discovery/grants, grant updates reject undiscovered names, and disable revokes all grants. Settings keeps selection changes as a draft until explicit confirmation; changing transport clears draft grants. Full native tests passed: 63 tests, including the pre-existing loopback test under escalation.
- M4 verified the embedded-frontend Tauri binary with `cargo build --locked --offline --jobs 2 --features custom-protocol` and `npm run build:tauri`. An isolated backend used LiteRT-LM `gemma4-12b-gpu`, the fork source tree, private temporary HOME/config, and only `pendientes_listar` in both `tools.enabled` and the managed grant. A real LiteRT chat returned HTTP 200; sanitized trace fields recorded a completed read-only tool call with `limit=1`, and an independent direct MCP check agreed on the aggregate result. No task titles, IDs, contents, or aggregate values were recorded. The Pendientes child receives the actual-store HOME through its stdio wrapper; OpenJarvis itself retains the private test HOME. Trace files contain private task data and are not documented or shared.
- The MCP test desktop was a temporary copied Tauri build with a distinct bundle ID, embedded frontend, updater disabled, ad-hoc signature, private HOME/config, fork root, and offline flags. Its source port was changed only in the temporary copy; it was used for GUI retest, not a normal installation. I1 separately rebuilt the fixed test app from the current fork branch.
- Desktop UAT found that Settings exposed the configured Pendientes grant and chat returned a result, but clicking Discover tools immediately ran discovery because `window.confirm` was invisible/unreliable in Tauri. The inline confirmation follow-up now presents confirm/cancel for discovery, enable/update, revoke-all, and removal. It shows the exact configured connection plus current and proposed grants where applicable; before acting, confirmation reloads the saved registry and rejects a changed or deleted server. Strict TDD RED was observed before source edits, then GREEN. Frontend tests/build and the isolated native build passed; Vite emitted existing chunk/dynamic-import advisories. No live MCP tool calls were made during this UI fix.
- Local LiteRT synthetic tool round-trip and local Pendientes read-only web checks used real loopback services. No upstream service or remote model was used.

## TDD and verification commands

Strict TDD is required: capture a behavioral RED before changing production code, then GREEN, refactor, and rerun. Preserve this order for every new behavior.

```sh
# Frontend
cd frontend
npm test
npm run build

# Native desktop
cd src-tauri
cargo test --locked --offline --jobs 2

# Python backend, from repository root with compatible local dependencies
PYTHONPATH=src python -m pytest -q -m 'not live' \
  tests/engine tests/core/test_config.py tests/core/test_config_key_validation.py

# Final whitespace check
git diff --check
```

Do not install dependencies or models as part of a verification run unless separately authorized. Use a temporary `OPENJARVIS_CONFIG` and HOME for isolated app/backend tests; do not alter the installed app or user's config.

## Immediate Next Steps

1. I1's parent CUA validation is complete. Keep the MCP UI and fork-version branches separate; do not publish upstream or run Ollama alongside LiteRT-LM.
2. If adding future behavior, use strict RED/GREEN/refactor and extend the `include_tools` plus `tools.enabled` allow-list tests. Re-run relevant checks and `git diff --check`.
3. Keep the managed registry separate from legacy `config.toml`; never connect during save or persist credentials.

## Relevant code

- `src/openjarvis/engine/openai_compat_engines.py` — native LiteRT-LM engine registration.
- `src/openjarvis/core/config.py` — LiteRT-LM host and engine configuration.
- `frontend/src-tauri/src/` — desktop engine/model selection, backend startup, and keyless guard.
- `src/openjarvis/cli/serve.py` and `src/openjarvis/mcp/loader.py` — serve tool selection and MCP allow-list filtering.
- `odd/tasks/` is local/untracked work tracking; do not modify it as part of this documentation handoff.
