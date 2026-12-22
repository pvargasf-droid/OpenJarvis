import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import {
  McpSettings,
  buildManagedServer,
  setManagedServerGrantState,
  permissionActionLabel,
  validateMcpDraft,
  type McpDraft,
} from './McpSettings';

const stdioDraft: McpDraft = {
  name: 'Pending tasks',
  transport: 'stdio',
  command: '/Applications/Pendientes.app/Contents/MacOS/pendientes-mcp',
  argsText: '',
  url: '',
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
});
