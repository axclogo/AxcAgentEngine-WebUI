import { skipToken, useQuery } from '@tanstack/react-query';
import { useStudio, type StudioSurfaceClient } from '../provider';
import type { AgentListClient, McpClient, PluginClient } from '../client';
import type { Provider } from './schema';
import { keys } from '../query-keys';

/** Shared management queries kept outside page components so page entrypoints do not import each other. */
export function useAgents() {
  const { client } = useStudio<AgentListClient>();
  return useQuery({ queryKey: keys.agents, queryFn: ({ signal }) => client.agents.list(signal) });
}

export function useProviders() {
  const { client, modelCatalog } = useStudio<StudioSurfaceClient>();
  const list =
    modelCatalog ??
    ('providers' in client ? (signal?: AbortSignal) => client.providers.list(signal) : undefined);
  return useQuery<Provider[]>({
    queryKey: keys.providers,
    queryFn: list ? ({ signal }) => list(signal) : skipToken,
    enabled: !!list,
  });
}

export function usePlugins() {
  const { client } = useStudio<PluginClient>();
  return useQuery({
    queryKey: keys.plugins,
    queryFn: ({ signal }) => client.plugins(signal),
    staleTime: Infinity,
  });
}

export function useMcpServers() {
  const { client } = useStudio<McpClient>();
  return useQuery({ queryKey: keys.mcp, queryFn: ({ signal }) => client.mcp.list(signal) });
}
