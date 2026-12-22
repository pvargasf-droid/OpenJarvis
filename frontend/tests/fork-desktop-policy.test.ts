import { readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { FORK_DESKTOP_VERSION } from '../src/lib/fork-desktop-version';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '../..');
const read = (path: string) => readFileSync(resolve(root, path), 'utf8');

describe('fork desktop release policy', () => {
  it('aligns desktop manifests and both lockfiles to the fork version', () => {
    const pkg = JSON.parse(read('frontend/package.json'));
    const npmLock = JSON.parse(read('frontend/package-lock.json'));
    const tauri = JSON.parse(read('frontend/src-tauri/tauri.conf.json'));
    const cargo = read('frontend/src-tauri/Cargo.toml');
    const cargoLock = read('frontend/src-tauri/Cargo.lock');
    expect(FORK_DESKTOP_VERSION).toBe('1.0.5-litert.1');
    expect([pkg.version, npmLock.version, npmLock.packages[''].version, tauri.version]).toEqual(Array(4).fill(FORK_DESKTOP_VERSION));
    expect(cargo).toMatch(new RegExp(`version = "${FORK_DESKTOP_VERSION.replaceAll('.', '\\.')}"`));
    expect(cargoLock).toContain(`name = "openjarvis-desktop"\nversion = "${FORK_DESKTOP_VERSION}"`);
  });

  it('removes active official updater wiring and guards release workflow overrides', () => {
    const tauri = JSON.parse(read('frontend/src-tauri/tauri.conf.json'));
    const capabilities = JSON.parse(read('frontend/src-tauri/capabilities/default.json'));
    expect(tauri.plugins?.updater?.active).not.toBe(true);
    expect(tauri.plugins?.updater?.endpoints).toBeUndefined();
    expect(capabilities.permissions).not.toContain('updater:default');
    expect(read('frontend/src/App.tsx')).not.toContain('UpdateChecker');
    expect(read('frontend/src/pages/SettingsPage.tsx')).not.toContain('plugin-updater');
    expect(read('frontend/src-tauri/src/lib.rs')).not.toContain('tauri_plugin_updater::Builder');
    expect(read('.github/workflows/desktop.yml')).toContain('guard-fork-release-version');
  });

  it('keeps the desktop version bump script aligned across manifests and locks', () => {
    const script = read('scripts/bump-desktop-version.sh');
    expect(script).toContain('package-lock.json');
    expect(script).toContain('Cargo.lock');
  });
});
