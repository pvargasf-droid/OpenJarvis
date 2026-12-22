import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import {
  McpSettings,
  buildManagedServer,
  buildMcpConfirmationDetails,
  isCurrentMcpServerSnapshot,
  McpConfirmationPanel,
  setManagedServerGrantState,
  permissionActionLabel,
  validateMcpDraft,
  type McpDraft,
} from './McpSettings';
import type { ManagedMcpServer } from '../lib/mcp-manager';

const stdioDraft: McpDraft = {
  name: 'Pending tasks',
  transport: 'stdio',
  command: '/Applications/Pendientes.app/Contents/MacOS/pendientes-mcp',
  argsText: '',
  url: '',
};

const discoveredServer: ManagedMcpServer = {
  ...buildManagedServer(stdioDraft, null),
  args: ['--scope', 'read-only'],
  enabled: true,
  granted_tools: ['pendientes_listar'],
  discovered_tools: ['pendientes_listar', 'pendientes_crear', 'pendientes_completar'],
};

describe('managed MCP settings', () => {
  it('explains that discovery and permissions are separate explicit actions', () => {
    const markup = renderToStaticMarkup(<McpSettings />);
    expect(markup).toContain('Managed MCP servers');
    expect(markup).toContain('Discovery does not grant tools');
    expect(markup).toContain('grants apply after restarting the backend');
  });

  it('creates a disabled, ungranted managed record from a stdio draft', () => {
    const record = buildManagedServer(stdioDraft, null);
    expect(record.managed).toBe(true);
    expect(record.enabled).toBe(false);
    expect(record.granted_tools).toEqual([]);
    expect(record.command).toContain('pendientes-mcp');
  });

  it('rejects credential-bearing HTTP URLs and secret-like command args', () => {
    expect(validateMcpDraft({ ...stdioDraft, argsText: '--api-key=secret' })).toMatch(/secret/i);
    expect(validateMcpDraft({ ...stdioDraft, transport: 'http', command: '', url: 'https://user:pass@localhost/mcp' })).toMatch(/credential/i);
    expect(validateMcpDraft({ ...stdioDraft, transport: 'http', command: '', url: 'http://localhost/mcp?token=secret' })).toMatch(/credential/i);
  });

  it('revokes grants when a saved transport changes', () => {
    const old = { ...buildManagedServer(stdioDraft, null), enabled: true, granted_tools: ['pendientes_listar'], discovered_tools: ['pendientes_listar'] };
    const edited = buildManagedServer({ ...stdioDraft, command: '/app/other-mcp' }, old);
    expect(edited.enabled).toBe(false);
    expect(edited.granted_tools).toEqual([]);
    expect(edited.discovered_tools).toEqual([]);
  });

  it('enables only confirmed discovered tools and clears grants when disabled', () => {
    const server = { ...buildManagedServer(stdioDraft, null), discovered_tools: ['pendientes_listar', 'pendientes_crear'] };
    expect(setManagedServerGrantState(server, true, ['pendientes_listar', 'not-discovered']).granted_tools).toEqual(['pendientes_listar']);
    expect(setManagedServerGrantState(server, false, ['pendientes_listar']).granted_tools).toEqual([]);
    expect(permissionActionLabel(true)).toBe('Update permissions');
    expect(permissionActionLabel(false)).toBe('Enable selected tools');
  });

  it('shows a reviewable discovery confirmation with the exact configured connection and grants', () => {
    const details = buildMcpConfirmationDetails({ type: 'discover', server: discoveredServer });
    const markup = renderToStaticMarkup(<McpConfirmationPanel details={details} disabled={false} onConfirm={() => undefined} onCancel={() => undefined} />);
    expect(details.connection).toContain(discoveredServer.command);
    expect(details.connection).toContain('--scope read-only');
    expect(details.connection).toContain('Local stdio');
    expect(details.currentGrants).toContain('pendientes_listar');
    expect(details.description).toMatch(/starts|contacts/i);
    expect(markup).toContain('Confirm discovery');
    expect(markup).toContain('Cancel');
    expect(markup).toContain('Current grants');
    expect(markup).toContain('pendientes_listar');
  });

  it('summarizes only selected discovered grants and makes revoke and remove consequences explicit', () => {
    const update = buildMcpConfirmationDetails({ type: 'grant', server: discoveredServer, enabled: true, grantedTools: ['pendientes_listar', 'not-discovered'] });
    expect(update.proposedGrants).toEqual(['pendientes_listar']);
    expect(update.confirmLabel).toBe('Confirm permission update');
    const revoke = buildMcpConfirmationDetails({ type: 'grant', server: discoveredServer, enabled: false, grantedTools: [] });
    expect(revoke.description).toMatch(/revoke all/i);
    expect(revoke.confirmLabel).toBe('Confirm revoke all');
    const remove = buildMcpConfirmationDetails({ type: 'remove', server: discoveredServer });
    expect(remove.description).toMatch(/remove.*revoke/i);
    expect(remove.confirmLabel).toBe('Confirm remove server');
  });

  it('rejects stale confirmations when the saved server changes or disappears', () => {
    expect(isCurrentMcpServerSnapshot(discoveredServer, { ...discoveredServer })).toBe(true);
    expect(isCurrentMcpServerSnapshot(discoveredServer, { ...discoveredServer, command: '/different/mcp' })).toBe(false);
    expect(isCurrentMcpServerSnapshot(discoveredServer, { ...discoveredServer, granted_tools: [] })).toBe(false);
    expect(isCurrentMcpServerSnapshot(discoveredServer, null)).toBe(false);
  });
});
