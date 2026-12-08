import { defineConfig } from 'tsup';
// Dependencies and peer dependencies stay external; consumers install them once.
// Each public surface is a real entrypoint; per-page imports never evaluate the full manager graph.
// 依赖与 peer 依赖保持外置；每个公开界面都是独立入口，单页导入不会求值完整分区依赖图。
export default defineConfig({
  entry: {
    index: 'src/index.ts',
    core: 'src/core.ts',
    client: 'src/client.ts',
    provider: 'src/provider.tsx',
    workbench: 'src/workbench.tsx',
    simulation: 'src/simulation-view.tsx',
    agents: 'src/studio/agents.tsx',
    providers: 'src/studio/providers.tsx',
    skills: 'src/studio/skills.tsx',
    knowledge: 'src/studio/knowledge.tsx',
    graphs: 'src/studio/graphs.tsx',
    tools: 'src/studio/tools.tsx',
    evals: 'src/studio/evals.tsx',
    archive: 'src/studio/archive.tsx',
    analytics: 'src/studio/analytics.tsx',
    mcp: 'src/studio/mcp.tsx',
    memory: 'src/studio/memory.tsx',
    markdown: 'src/markdown.tsx',
    schema: 'src/studio/schema.ts',
    nav: 'src/studio/nav.tsx',
  },
  format: ['esm'],
  dts: true,
  splitting: true,
  clean: true,
});
