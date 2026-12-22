import { FORK_DESKTOP_VERSION } from '../../lib/fork-desktop-version';

export function ForkVersionNotice() {
  return (
    <div className="mt-3 rounded-lg p-3 text-xs" style={{ border: '1px solid var(--color-border)', background: 'var(--color-bg-secondary)' }}>
      <p><strong>Version</strong> {FORK_DESKTOP_VERSION} · LiteRT personal fork</p>
      <p className="mt-2" style={{ color: 'var(--color-text-secondary)' }}>
        <strong>Manual updates only.</strong> This fork does not check for or install official desktop updates. Use the documented local fork build procedure.
      </p>
    </div>
  );
}
