# OpenJarvis LiteRT-LM and MCP UI Handoff

**Audience:** Claude Code and other coding agents. This is the tracked source of truth for the current fork work. The root `CLAUDE.md` and `.claude/` are ignored; no repo-local Claude instruction file was added.

## Current State Summary

- Personal fork only, branch `feat/litert-lm`, current commit `e519e02`.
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

Do not push, open a PR, or change upstream. Do not run Ollama and LiteRT concurrently for this work.

## Important Context: behavior and boundaries

- LiteRT-LM is an external local OpenAI-compatible server, normally `http://127.0.0.1:9379`; OpenJarvis selects/connects to it but does not manage its model-server lifecycle. The verified smoke path had LiteRT already running. A full cold-start path that starts LiteRT itself was not tested.
- `/v1/models` discovery and explicit engine/model selection depend on the server being reachable. When the selected LiteRT server is unavailable, fail with an actionable error; never silently fall back to Ollama.
- Desktop cold setup/save-connect was not fully verified end-to-end. A signed isolated desktop build and native tests were verified, but this is distinct from the later successful web chat checks.
- For MCP least privilege, apply both filters: the MCP server entry's `include_tools` and OpenJarvis `tools.enabled`. In the isolated Pendientes test both named only `pendientes_listar`; MCP discovery and the agent build each exposed exactly that one tool.
- Temporary MCP GUI testing used an isolated OpenJarvis HOME/config and the local Pendientes stdio binary with read-only list access. It did not write app preferences. Keep all task titles, IDs, and contents out of docs, logs, and screenshots.
- A later web smoke test reported successful natural-language and paginated list queries. Repeated calls showed a mismatch between trace inputs and tool metadata; investigate that observability discrepancy before relying on traces as proof of exact arguments.
- Synthetic filesystem tests used temporary fixture files and direct tool execution. They verified allowed reads and denied out-of-scope read/write, not model reasoning. Unit/regression tests often use mocks; they are not live model tests.

## Verification evidence

- Backend engine/config suite: `PYTHONPATH=src python -m pytest -q -m 'not live' tests/engine tests/core/test_config.py tests/core/test_config_key_validation.py` — 739 passed, 26 skipped, 4 excluded. Live Gemma.cpp coverage was excluded because weights were unavailable.
- Desktop frontend: `npm test` — 167 tests passed; `npm run build` passed for D1/D2.
- Native Tauri: offline Rust suite passed (51 tests for D3 build; 53 after the keyless spawn guard). Run the current suite below rather than relying on historical counts.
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

1. Define the Pending-task UI scope before implementation: read-only listing, filters/pagination, and how the user selects which pending items to show. Keep this separate from task creation/completion.
2. Reproduce the trace-input/metadata discrepancy with redacted synthetic query values and determine whether UI state or trace instrumentation is responsible.
3. If adding behavior, use strict RED/GREEN/refactor and extend the `include_tools` plus `tools.enabled` allow-list tests. Re-run relevant checks and `git diff --check`.

## Relevant code

- `src/openjarvis/engine/openai_compat_engines.py` — native LiteRT-LM engine registration.
- `src/openjarvis/core/config.py` — LiteRT-LM host and engine configuration.
- `frontend/src-tauri/src/` — desktop engine/model selection, backend startup, and keyless guard.
- `src/openjarvis/cli/serve.py` and `src/openjarvis/mcp/loader.py` — serve tool selection and MCP allow-list filtering.
- `odd/tasks/` is local/untracked work tracking; do not modify it as part of this documentation handoff.
