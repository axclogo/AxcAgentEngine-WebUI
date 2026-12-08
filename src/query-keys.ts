/** All SDK caches live under one namespace so a shared QueryClient cannot collide with host or other SDK data. */
export const queryNamespace = 'axc-studio' as const;

const root = [queryNamespace] as const;

export const keys = {
  root,
  catalogRoot: [...root, 'catalog'] as const,
  catalog: (scope: string) => [...root, 'catalog', scope] as const,
  providers: [...root, 'providers'] as const,
  plugins: [...root, 'plugins'] as const,
  agents: [...root, 'agents'] as const,
  skills: [...root, 'skills'] as const,
  knowledge: [...root, 'knowledge'] as const,
  documents: (id: string) => [...root, 'knowledge', id, 'documents'] as const,
  graphs: [...root, 'graphs'] as const,
  graphData: (id: string) => [...root, 'graphs', id, 'data'] as const,
  mcp: [...root, 'mcp'] as const,
  memoriesRoot: [...root, 'memories'] as const,
  memories: (agentId: string) => [...root, 'memories', agentId] as const,
  analytics: (kind: string, agentId: string, days: number) =>
    [...root, 'analytics', kind, agentId, days] as const,
  evals: [...root, 'evals'] as const,
  evalCases: (id: string) => [...root, 'evals', id, 'cases'] as const,
  evalResults: (id: string) => [...root, 'evals', id, 'results'] as const,
  conversations: (scope: string) => [...root, 'conversations', scope] as const,
  simulations: (scope: string) => [...root, 'simulations', scope] as const,
  archivePreview: (scope: string, id: string) => [...root, 'archive-preview', scope, id] as const,
};
