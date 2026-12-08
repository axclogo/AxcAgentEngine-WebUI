import { expect, it } from 'vitest';
import { keys, queryNamespace } from '../src/query-keys';

it('namespaces every SDK query and invalidation prefix', () => {
  const candidates = [
    keys.root,
    keys.catalogRoot,
    keys.catalog('topic:1'),
    keys.providers,
    keys.plugins,
    keys.agents,
    keys.skills,
    keys.knowledge,
    keys.documents('kb'),
    keys.graphs,
    keys.graphData('graph'),
    keys.mcp,
    keys.memoriesRoot,
    keys.memories('agent'),
    keys.analytics('cost', 'agent', 7),
    keys.evals,
    keys.evalCases('eval'),
    keys.evalResults('eval'),
    keys.conversations('topic:1'),
    keys.simulations('topic:1'),
    keys.archivePreview('topic:1', 'conversation'),
  ];
  for (const key of candidates) expect(key[0]).toBe(queryNamespace);
});
