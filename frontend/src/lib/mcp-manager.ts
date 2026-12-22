export interface ManagedMcpServer {
  id: string;
  name: string;
  command: string;
  args: string[];
  url: string;
  managed: boolean;
  enabled: boolean;
  granted_tools: string[];
  discovered_tools: string[];
}

async function invokeManager<T>(command: string, args?: Record<string, unknown>): Promise<T> {
  const { invoke } = await import('@tauri-apps/api/core');
  try {
    return await invoke<T>(command, args);
  } catch (error) {
    throw new Error(error instanceof Error ? error.message : String(error || 'Managed MCP request failed'));
  }
}

export const listManagedMcpServers = () => invokeManager<ManagedMcpServer[]>('mcp_registry_list');
export const saveManagedMcpServer = (server: ManagedMcpServer) =>
  invokeManager<void>('mcp_registry_save', { server });
export const removeManagedMcpServer = (id: string) =>
  invokeManager<void>('mcp_registry_remove', { id });
export const setManagedMcpGrants = (id: string, enabled: boolean, grantedTools: string[]) =>
  invokeManager<void>('mcp_registry_set_grants', { id, enabled, grantedTools });
export const discoverManagedMcpTools = (id: string) =>
  invokeManager<string[]>('mcp_discover_tools', { id });
