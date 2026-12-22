import { useCallback, useEffect, useState } from 'react';
import {
  discoverManagedMcpTools,
  listManagedMcpServers,
  removeManagedMcpServer,
  saveManagedMcpServer,
  setManagedMcpGrants,
  type ManagedMcpServer,
} from '../lib/mcp-manager';

export type McpDraft = {
  name: string;
  transport: 'stdio' | 'http';
  command: string;
  argsText: string;
  url: string;
};

const EMPTY_DRAFT: McpDraft = { name: '', transport: 'stdio', command: '', argsText: '', url: '' };

export function validateMcpDraft(draft: McpDraft): string | null {
  if (!draft.name.trim()) return 'Enter a server name.';
  if (draft.transport === 'stdio') {
    if (!draft.command.trim()) return 'Enter the executable path for this stdio server.';
    if (draft.argsText.split(/\r?\n/).some((arg) => /password|passwd|token|secret|api[_-]?key|credential/i.test(arg))) {
      return 'Secret-like command arguments are not allowed.';
    }
    return null;
  }
  try {
    const url = new URL(draft.url.trim());
    if (!['http:', 'https:'].includes(url.protocol) || !url.hostname || url.username || url.password || url.search || url.hash) {
      return 'Use a credential-free HTTP(S) URL without query parameters or fragments.';
    }
  } catch {
    return 'Enter a valid HTTP(S) MCP URL.';
  }
  return null;
}

export function buildManagedServer(draft: McpDraft, existing: ManagedMcpServer | null): ManagedMcpServer {
  const command = draft.transport === 'stdio' ? draft.command.trim() : '';
  const args = draft.transport === 'stdio'
    ? draft.argsText.split(/\r?\n/).map((arg) => arg.trim()).filter(Boolean)
    : [];
  const url = draft.transport === 'http' ? draft.url.trim() : '';
  const changed = !!existing && (existing.command !== command || JSON.stringify(existing.args) !== JSON.stringify(args) || existing.url !== url);
  return {
    id: existing?.id || (globalThis.crypto?.randomUUID?.() ?? `mcp-${Date.now()}`),
    name: draft.name.trim(), command, args, url, managed: true,
    enabled: !!existing?.enabled && !changed,
    granted_tools: changed ? [] : (existing?.granted_tools ?? []),
    discovered_tools: changed ? [] : (existing?.discovered_tools ?? []),
  };
}

export function setManagedServerGrantState(server: ManagedMcpServer, enabled: boolean, selected: string[]): ManagedMcpServer {
  const grants = [...new Set(selected.filter((name) => server.discovered_tools.includes(name)))];
  if (enabled && grants.length === 0) throw new Error('Select at least one discovered tool before enabling this server.');
  return { ...server, enabled, granted_tools: enabled ? grants : [] };
}

export function permissionActionLabel(enabled: boolean): string {
  return enabled ? 'Update permissions' : 'Enable selected tools';
}

function panelStyle(): React.CSSProperties {
  return { background: 'var(--color-surface)', border: '1px solid var(--color-border)', color: 'var(--color-text)' };
}

function inputStyle(): React.CSSProperties {
  return { background: 'var(--color-bg-secondary)', border: '1px solid var(--color-border)', color: 'var(--color-text)' };
}

export function McpSettings() {
  const [servers, setServers] = useState<ManagedMcpServer[]>([]);
  const [draft, setDraft] = useState<McpDraft>(EMPTY_DRAFT);
  const [editingId, setEditingId] = useState<string | null>(null);
  const [selectedTools, setSelectedTools] = useState<Record<string, string[]>>({});
  const [busy, setBusy] = useState(false);
  const [loading, setLoading] = useState(true);
  const [discoveringId, setDiscoveringId] = useState<string | null>(null);
  const [error, setError] = useState('');
  const [restartNotice, setRestartNotice] = useState(false);

  const refresh = useCallback(async () => {
    try {
      setServers(await listManagedMcpServers());
      setError('');
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : String(cause));
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => { void refresh(); }, [refresh]);

  const edit = (server: ManagedMcpServer) => {
    setEditingId(server.id);
    setDraft({ name: server.name, transport: server.url ? 'http' : 'stdio', command: server.command, argsText: server.args.join('\n'), url: server.url });
    setSelectedTools((current) => ({ ...current, [server.id]: server.granted_tools }));
    setError('');
  };

  const updateDraft = (next: McpDraft) => {
    if (editingId && editingId !== 'new'
      && (draft.transport !== next.transport || draft.command !== next.command || draft.argsText !== next.argsText || draft.url !== next.url)) {
      setSelectedTools((current) => ({ ...current, [editingId]: [] }));
    }
    setDraft(next);
  };

  const save = async () => {
    const problem = validateMcpDraft(draft);
    if (problem) { setError(problem); return; }
    const old = servers.find((server) => server.id === editingId) ?? null;
    const record = buildManagedServer(draft, old);
    setBusy(true);
    setError('');
    try {
      await saveManagedMcpServer(record);
      setEditingId(null);
      setDraft(EMPTY_DRAFT);
      setSelectedTools((current) => { const next = { ...current }; if (old) delete next[old.id]; return next; });
      setRestartNotice(true);
      await refresh();
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : String(cause));
    } finally { setBusy(false); }
  };

  const discover = async (server: ManagedMcpServer) => {
    if (!window.confirm(`Run one explicit tool discovery for “${server.name}”? This starts the command or contacts the configured endpoint. Discovery does not grant tools or enable this server.`)) return;
    setDiscoveringId(server.id);
    setError('');
    try {
      await discoverManagedMcpTools(server.id);
      setRestartNotice(true);
      await refresh();
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : String(cause));
    } finally { setDiscoveringId(null); }
  };

  const setEnabled = async (server: ManagedMcpServer, enable: boolean) => {
    const grants = enable ? selectedToolsFor(server) : [];
    if (enable && !grants.length && !server.enabled) { setError('Select at least one discovered tool before enabling this server.'); return; }
    if (enable && !grants.length && server.enabled) {
      if (!window.confirm(`No tools are selected. Revoke all grants and disable “${server.name}”?`)) return;
      enable = false;
    } else if (enable) {
      const action = server.enabled ? 'Update permissions' : 'Enable';
      if (!window.confirm(`${action} “${server.name}” for future backend starts with only these tools: ${grants.join(', ')}?`)) return;
    } else if (!window.confirm(`Disable “${server.name}” and revoke all managed tool grants?`)) return;
    setBusy(true);
    setError('');
    try {
      const next = setManagedServerGrantState(server, enable, grants);
      await setManagedMcpGrants(server.id, next.enabled, next.granted_tools);
      setRestartNotice(true);
      await refresh();
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : String(cause));
    } finally { setBusy(false); }
  };

  const selectedToolsFor = (server: ManagedMcpServer) => selectedTools[server.id] !== undefined
    ? selectedTools[server.id].filter((name) => server.discovered_tools.includes(name))
    : server.granted_tools.filter((name) => server.discovered_tools.includes(name));

  const remove = async (server: ManagedMcpServer) => {
    if (!window.confirm(`Remove “${server.name}” and revoke its managed tool grants?`)) return;
    setBusy(true);
    setError('');
    try {
      await removeManagedMcpServer(server.id);
      setRestartNotice(true);
      await refresh();
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : String(cause));
    } finally { setBusy(false); }
  };

  return (
    <section className="rounded-xl p-5" style={panelStyle()} aria-labelledby="managed-mcp-heading">
      <h2 id="managed-mcp-heading" className="text-sm font-semibold">Managed MCP servers</h2>
      <p className="text-xs mt-1" style={{ color: 'var(--color-text-secondary)' }}>
        Managed servers are separate from legacy MCP settings. Discovery does not grant tools; grants apply after restarting the backend.
      </p>
      {restartNotice && <p role="status" className="mt-3 text-xs" style={{ color: 'var(--color-accent)' }}>Changes apply after restarting the backend.</p>}
      {error && <p role="alert" className="mt-3 text-xs" style={{ color: 'var(--color-error)' }}>{error}</p>}

      <div className="mt-4 flex flex-col gap-3">
        {loading && <p className="text-xs" style={{ color: 'var(--color-text-tertiary)' }}>Loading managed servers…</p>}
        {!loading && servers.length === 0 && <p className="text-xs" style={{ color: 'var(--color-text-tertiary)' }}>No managed servers configured.</p>}
        {servers.map((server) => (
          <article key={server.id} className="rounded-lg p-3" style={{ border: '1px solid var(--color-border-subtle)' }}>
            <div className="flex items-start justify-between gap-3">
              <div className="min-w-0">
                <h3 className="text-sm font-medium">{server.name}</h3>
                <p className="text-[11px] mt-1" style={{ color: 'var(--color-text-tertiary)' }}>{server.url ? 'Streamable HTTP endpoint' : 'Local stdio command'}</p>
                <p className="text-xs mt-1" style={{ color: server.enabled ? 'var(--color-success)' : 'var(--color-text-secondary)' }}>
                  {server.enabled ? `Enabled for future starts with ${server.granted_tools.length} granted tool(s)` : 'Disabled — no tools will load'}
                </p>
              </div>
              <div className="flex flex-wrap justify-end gap-2">
                <button type="button" onClick={() => void discover(server)} disabled={discoveringId === server.id || busy} className="text-xs px-2 py-1 rounded cursor-pointer disabled:opacity-50" style={inputStyle()}>
                  {discoveringId === server.id ? 'Discovering…' : 'Discover tools'}
                </button>
                <button type="button" onClick={() => edit(server)} disabled={busy} className="text-xs px-2 py-1 rounded cursor-pointer" style={inputStyle()}>Edit</button>
                <button type="button" onClick={() => void remove(server)} disabled={busy} className="text-xs px-2 py-1 rounded cursor-pointer" style={{ ...inputStyle(), color: 'var(--color-error)' }}>Remove</button>
              </div>
            </div>
            {server.discovered_tools.length > 0 && <fieldset className="mt-3">
              <legend className="text-xs mb-1">Discovered tools (select explicit grants)</legend>
              <div className="flex flex-wrap gap-x-4 gap-y-1">
                {server.discovered_tools.map((tool) => {
                  const checked = selectedToolsFor(server).includes(tool);
                  return <label key={tool} className="flex items-center gap-1 text-xs">
                    <input type="checkbox" checked={checked} disabled={busy} onChange={() => setSelectedTools((current) => {
                      const start = current[server.id] ?? server.granted_tools;
                      const next = start.includes(tool) ? start.filter((name) => name !== tool) : [...start, tool];
                      return { ...current, [server.id]: next };
                    })} /> {tool}
                  </label>;
                })}
              </div>
              <button type="button" onClick={() => void setEnabled(server, true)} disabled={busy} className="mt-2 text-xs px-2 py-1 rounded cursor-pointer" style={inputStyle()}>{permissionActionLabel(server.enabled)}</button>
            </fieldset>}
            {server.enabled && <button type="button" onClick={() => void setEnabled(server, false)} disabled={busy} className="mt-3 text-xs px-2 py-1 rounded cursor-pointer" style={inputStyle()}>Disable and revoke grants</button>}
          </article>
        ))}
      </div>

      <div className="mt-4 flex gap-2">
        <button type="button" disabled={busy || loading || editingId !== null} onClick={() => { setDraft(EMPTY_DRAFT); setEditingId('new'); }} className="text-xs px-3 py-1.5 rounded cursor-pointer" style={inputStyle()}>Add server</button>
      </div>
      {editingId !== null && <form className="mt-4 rounded-lg p-3 flex flex-col gap-3" style={{ border: '1px solid var(--color-border)' }} onSubmit={(event) => { event.preventDefault(); void save(); }}>
        <h3 className="text-sm font-medium">{editingId === 'new' ? 'Add managed server' : 'Edit managed server'}</h3>
        <label className="text-xs flex flex-col gap-1">Name
          <input aria-label="Server name" value={draft.name} onChange={(event) => updateDraft({ ...draft, name: event.target.value })} className="rounded px-2 py-1.5" style={inputStyle()} />
        </label>
        <label className="text-xs flex flex-col gap-1">Transport
          <select aria-label="Transport" value={draft.transport} onChange={(event) => updateDraft({ ...draft, transport: event.target.value as McpDraft['transport'] })} className="rounded px-2 py-1.5" style={inputStyle()}>
            <option value="stdio">Local command (stdio)</option><option value="http">Streamable HTTP</option>
          </select>
        </label>
        {draft.transport === 'stdio' ? <>
          <label className="text-xs flex flex-col gap-1">Executable path
            <input aria-label="Executable path" value={draft.command} onChange={(event) => updateDraft({ ...draft, command: event.target.value })} className="rounded px-2 py-1.5" style={inputStyle()} />
          </label>
          <label className="text-xs flex flex-col gap-1">Arguments (one per line; do not include credentials)
            <textarea aria-label="Arguments" value={draft.argsText} onChange={(event) => updateDraft({ ...draft, argsText: event.target.value })} rows={3} className="rounded px-2 py-1.5" style={inputStyle()} />
          </label>
        </> : <label className="text-xs flex flex-col gap-1">Streamable HTTP URL (no credentials, query, or fragment)
          <input aria-label="Streamable HTTP URL" value={draft.url} onChange={(event) => updateDraft({ ...draft, url: event.target.value })} className="rounded px-2 py-1.5" style={inputStyle()} />
        </label>}
        <p className="text-[11px]" style={{ color: 'var(--color-text-tertiary)' }}>Saving only stores settings. It does not run the command or contact the URL.</p>
        <div className="flex gap-2">
          <button type="submit" disabled={busy} className="text-xs px-3 py-1.5 rounded cursor-pointer" style={inputStyle()}>Save server</button>
          <button type="button" disabled={busy} onClick={() => { setEditingId(null); setDraft(EMPTY_DRAFT); setError(''); }} className="text-xs px-3 py-1.5 rounded cursor-pointer" style={inputStyle()}>Cancel</button>
        </div>
      </form>}
    </section>
  );
}
