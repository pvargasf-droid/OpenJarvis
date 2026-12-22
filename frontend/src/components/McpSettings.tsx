import { useCallback, useEffect, useRef, useState } from 'react';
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

export type McpConfirmationRequest =
  | { type: 'discover'; server: ManagedMcpServer }
  | { type: 'grant'; server: ManagedMcpServer; enabled: boolean; grantedTools: string[] }
  | { type: 'remove'; server: ManagedMcpServer };

export type McpConfirmationDetails = {
  title: string;
  description: string;
  confirmLabel: string;
  connection: string;
  currentGrants: string;
  proposedGrants: string[] | null;
};

function describeConnection(server: ManagedMcpServer): string {
  if (server.url) return `Streamable HTTP · ${server.url}`;
  return `Local stdio · ${[server.command, ...server.args].filter(Boolean).join(' ')}`;
}

export function buildMcpConfirmationDetails(request: McpConfirmationRequest): McpConfirmationDetails {
  const { server } = request;
  const currentGrants = server.enabled && server.granted_tools.length
    ? server.granted_tools.join(', ')
    : 'None';
  if (request.type === 'discover') {
    return {
      title: `Confirm discovery for ${server.name}`,
      description: 'Run one explicit tool discovery. This starts the configured command or contacts the endpoint. Discovery does not grant tools or enable this server.',
      confirmLabel: 'Confirm discovery', connection: describeConnection(server), currentGrants, proposedGrants: null,
    };
  }
  if (request.type === 'remove') {
    return {
      title: `Confirm removal of ${server.name}`,
      description: `Remove ${server.name} and revoke all of its managed tool grants.`,
      confirmLabel: 'Confirm remove server', connection: describeConnection(server), currentGrants, proposedGrants: null,
    };
  }
  if (!request.enabled) {
    return {
      title: `Confirm revoke for ${server.name}`,
      description: `Disable ${server.name} and revoke all managed tool grants.`,
      confirmLabel: 'Confirm revoke all', connection: describeConnection(server), currentGrants, proposedGrants: [],
    };
  }
  const proposedGrants = [...new Set(request.grantedTools.filter((name) => server.discovered_tools.includes(name)))];
  return {
    title: `Confirm permissions for ${server.name}`,
    description: `${server.enabled ? 'Update' : 'Enable'} this server for future backend starts with only the selected discovered tools.`,
    confirmLabel: server.enabled ? 'Confirm permission update' : 'Confirm enable tools',
    connection: describeConnection(server), currentGrants, proposedGrants,
  };
}

export function isCurrentMcpServerSnapshot(snapshot: ManagedMcpServer, current: ManagedMcpServer | null): boolean {
  if (!current) return false;
  const comparable = (server: ManagedMcpServer) => JSON.stringify([
    server.id, server.name, server.command, server.args, server.url, server.managed,
    server.enabled, server.granted_tools, server.discovered_tools,
  ]);
  return comparable(snapshot) === comparable(current);
}

export function McpConfirmationPanel({
  details, disabled, onConfirm, onCancel,
}: {
  details: McpConfirmationDetails;
  disabled: boolean;
  onConfirm: () => void;
  onCancel: () => void;
}) {
  return (
    <div role="group" aria-label="Review MCP action" className="mt-3 rounded-lg p-3" style={{ border: '1px solid var(--color-accent)', background: 'var(--color-bg-secondary)' }}>
      <h4 className="text-xs font-semibold">{details.title}</h4>
      <p className="mt-1 text-xs" style={{ color: 'var(--color-text-secondary)' }}>{details.description}</p>
      <dl className="mt-2 grid gap-2 text-xs">
        <div><dt className="font-medium">Configured connection</dt><dd className="break-all" style={{ color: 'var(--color-text-secondary)' }}>{details.connection}</dd></div>
        <div><dt className="font-medium">Current grants</dt><dd className="break-all" style={{ color: 'var(--color-text-secondary)' }}>{details.currentGrants}</dd></div>
        {details.proposedGrants !== null && <div><dt className="font-medium">Proposed grants</dt><dd style={{ color: 'var(--color-text-secondary)' }}>{details.proposedGrants.length ? details.proposedGrants.join(', ') : 'None — revoke all'}</dd></div>}
      </dl>
      <div className="mt-3 flex gap-2">
        <button type="button" onClick={onConfirm} disabled={disabled} className="text-xs px-3 py-1.5 rounded cursor-pointer disabled:opacity-50" style={inputStyle()}>{details.confirmLabel}</button>
        <button type="button" onClick={onCancel} disabled={disabled} className="text-xs px-3 py-1.5 rounded cursor-pointer disabled:opacity-50" style={inputStyle()}>Cancel</button>
      </div>
    </div>
  );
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
  const busyRef = useRef(false);
  const refreshSequence = useRef(0);
  const [loading, setLoading] = useState(true);
  const [pendingConfirmation, setPendingConfirmation] = useState<McpConfirmationRequest | null>(null);
  const [error, setError] = useState('');
  const [restartNotice, setRestartNotice] = useState(false);

  const refresh = useCallback(async () => {
    const sequence = ++refreshSequence.current;
    try {
      const next = await listManagedMcpServers();
      if (sequence === refreshSequence.current) {
        setServers(next);
        setSelectedTools(Object.fromEntries(next.map((server) => [server.id, server.granted_tools])));
        setError('');
      }
    } catch (cause) {
      if (sequence === refreshSequence.current) setError(cause instanceof Error ? cause.message : String(cause));
    } finally {
      if (sequence === refreshSequence.current) setLoading(false);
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
    if (busyRef.current) return;
    const problem = validateMcpDraft(draft);
    if (problem) { setError(problem); return; }
    const old = servers.find((server) => server.id === editingId) ?? null;
    const record = buildManagedServer(draft, old);
    busyRef.current = true;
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
    } finally { busyRef.current = false; setBusy(false); }
  };

  const discover = async (server: ManagedMcpServer) => {
    if (busyRef.current || pendingConfirmation) return;
    setPendingConfirmation({ type: 'discover', server: { ...server, args: [...server.args], granted_tools: [...server.granted_tools], discovered_tools: [...server.discovered_tools] } });
    setError('');
  };

  const setEnabled = (server: ManagedMcpServer, enable: boolean) => {
    if (busyRef.current || pendingConfirmation) return;
    try {
      const grants = enable ? selectedToolsFor(server) : [];
      if (enable && !grants.length && !server.enabled) { setError('Select at least one discovered tool before enabling this server.'); return; }
      const nextEnabled = enable && grants.length > 0;
      setPendingConfirmation({ type: 'grant', server: { ...server, args: [...server.args], granted_tools: [...server.granted_tools], discovered_tools: [...server.discovered_tools] }, enabled: nextEnabled, grantedTools: nextEnabled ? grants : [] });
      setError('');
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : String(cause));
    }
  };

  const selectedToolsFor = (server: ManagedMcpServer) => selectedTools[server.id] !== undefined
    ? selectedTools[server.id].filter((name) => server.discovered_tools.includes(name))
    : server.granted_tools.filter((name) => server.discovered_tools.includes(name));

  const remove = async (server: ManagedMcpServer) => {
    if (busyRef.current || pendingConfirmation) return;
    setPendingConfirmation({ type: 'remove', server: { ...server, args: [...server.args], granted_tools: [...server.granted_tools], discovered_tools: [...server.discovered_tools] } });
    setError('');
  };

  const confirmPending = async () => {
    if (!pendingConfirmation || busyRef.current) return;
    const action = pendingConfirmation;
    busyRef.current = true;
    setBusy(true);
    setError('');
    try {
      const latest = await listManagedMcpServers();
      setServers(latest);
      setSelectedTools(Object.fromEntries(latest.map((server) => [server.id, server.granted_tools])));
      const current = latest.find((server) => server.id === action.server.id) ?? null;
      if (!isCurrentMcpServerSnapshot(action.server, current)) {
        setPendingConfirmation(null);
        setError('This server changed since the confirmation opened. Review the current connection and permissions, then try again.');
        return;
      }
      setPendingConfirmation(null);
      if (action.type === 'discover') {
        await discoverManagedMcpTools(action.server.id);
      } else if (action.type === 'remove') {
        await removeManagedMcpServer(action.server.id);
      } else {
        const next = setManagedServerGrantState(action.server, action.enabled, action.grantedTools);
        await setManagedMcpGrants(action.server.id, next.enabled, next.granted_tools);
      }
      setRestartNotice(true);
      await refresh();
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : String(cause));
    } finally { busyRef.current = false; setBusy(false); }
  };

  const cancelPending = () => { if (!busyRef.current) setPendingConfirmation(null); };

  const locked = busy || pendingConfirmation !== null || editingId !== null;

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
                <p className="text-[11px] mt-1 break-all" style={{ color: 'var(--color-text-tertiary)' }}>{describeConnection(server)}</p>
                <p className="text-xs mt-1" style={{ color: server.enabled ? 'var(--color-success)' : 'var(--color-text-secondary)' }}>
                  {server.enabled ? `Enabled for future starts. Current grants: ${server.granted_tools.join(', ') || 'None'}` : 'Disabled — current grants: None'}
                </p>
              </div>
              <div className="flex flex-wrap justify-end gap-2">
                <button type="button" onClick={() => void discover(server)} disabled={locked} className="text-xs px-2 py-1 rounded cursor-pointer disabled:opacity-50" style={inputStyle()}>
                  Discover tools
                </button>
                <button type="button" onClick={() => edit(server)} disabled={locked} className="text-xs px-2 py-1 rounded cursor-pointer disabled:opacity-50" style={inputStyle()}>Edit</button>
                <button type="button" onClick={() => void remove(server)} disabled={locked} className="text-xs px-2 py-1 rounded cursor-pointer disabled:opacity-50" style={{ ...inputStyle(), color: 'var(--color-error)' }}>Remove</button>
              </div>
            </div>
            {pendingConfirmation?.server.id === server.id && <McpConfirmationPanel
              details={buildMcpConfirmationDetails(pendingConfirmation)}
              disabled={busy}
              onConfirm={() => void confirmPending()}
              onCancel={cancelPending}
            />}
            {server.discovered_tools.length > 0 && <fieldset className="mt-3">
              <legend className="text-xs mb-1">Discovered tools (select explicit grants)</legend>
              <div className="flex flex-wrap gap-x-4 gap-y-1">
                {server.discovered_tools.map((tool) => {
                  const checked = selectedToolsFor(server).includes(tool);
                  return <label key={tool} className="flex items-center gap-1 text-xs">
                    <input type="checkbox" checked={checked} disabled={locked} onChange={() => setSelectedTools((current) => {
                      const start = current[server.id] ?? server.granted_tools;
                      const next = start.includes(tool) ? start.filter((name) => name !== tool) : [...start, tool];
                      return { ...current, [server.id]: next };
                    })} /> {tool}
                  </label>;
                })}
              </div>
              <button type="button" onClick={() => setEnabled(server, true)} disabled={locked} className="mt-2 text-xs px-2 py-1 rounded cursor-pointer disabled:opacity-50" style={inputStyle()}>{permissionActionLabel(server.enabled)}</button>
            </fieldset>}
            {server.enabled && <button type="button" onClick={() => setEnabled(server, false)} disabled={locked} className="mt-3 text-xs px-2 py-1 rounded cursor-pointer disabled:opacity-50" style={inputStyle()}>Disable and revoke grants</button>}
          </article>
        ))}
      </div>

      <div className="mt-4 flex gap-2">
        <button type="button" disabled={locked || loading} onClick={() => { setDraft(EMPTY_DRAFT); setEditingId('new'); }} className="text-xs px-3 py-1.5 rounded cursor-pointer disabled:opacity-50" style={inputStyle()}>Add server</button>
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
