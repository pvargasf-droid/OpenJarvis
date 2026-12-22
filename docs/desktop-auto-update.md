# Desktop updates in the LiteRT personal fork

The personal desktop fork is versioned independently as `1.0.5-litert.1` and
uses manual local builds only. It does not check for, download, or install
upstream OpenJarvis desktop releases. Settings displays the version embedded at
frontend build time from `frontend/package.json`.

The Tauri updater configuration, native updater/process plugin registration,
frontend update checker, and updater/process capabilities are disabled or
removed. The upstream release workflow has a guard that rejects `-litert.*`
versions before its signing/release jobs. Do not remove that guard or publish
this fork through the upstream release workflow.

To change the desktop version, run `./scripts/bump-desktop-version.sh <version>`
from the repository root. The script updates the frontend manifest and lockfile
plus Tauri/Cargo manifest and lockfile metadata without resolving dependencies.
Review the resulting diff and run the checks in `docs/handoff.md` before making
a local desktop build. With frontend and Cargo dependencies already available,
build locally using:

```sh
cd frontend
npm test
npm run build
npm run tauri -- build
```

This procedure does not create a tag or push anything.

Python package versions are separate and are not changed by this desktop-only
versioning procedure.
