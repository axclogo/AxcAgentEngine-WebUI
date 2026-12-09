import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';

const read = (path) => readFileSync(new URL(`../${path}`, import.meta.url), 'utf8');
const manifest = JSON.parse(read('package.json'));
const lock = JSON.parse(read('package-lock.json'));

test('package version and lockfile stay in sync with dependency ownership', () => {
  assert.equal(manifest.version, lock.version);
  assert.equal(lock.packages[''].version, manifest.version);
  assert.equal(manifest.dependencies['@tanstack/react-query'], undefined);
  assert.equal(manifest.peerDependencies['@tanstack/react-query'], '^5.108.4');
  assert.equal(manifest.devDependencies['@tanstack/react-query'], '^5.108.4');
  assert.equal(manifest.peerDependencies['@axclogo/uikit'], '0.11.3');
  assert.equal(manifest.devDependencies['@axclogo/uikit'], '0.11.3');
  assert.equal(lock.packages['node_modules/@axclogo/uikit'].version, '0.11.3');
});

test('SDK tarball excludes the sample server and its configuration', () => {
  assert.ok(!manifest.files.some((pattern) => pattern.startsWith('server/')));
  assert.ok(!manifest.files.includes('scripts/migrate_knowledge.py'));
});

test('every focused page has a real build entry and package export', () => {
  const entries = [
    'core',
    'client',
    'provider',
    'workbench',
    'simulation',
    'agents',
    'providers',
    'skills',
    'knowledge',
    'graphs',
    'tools',
    'evals',
    'archive',
    'analytics',
    'mcp',
    'memory',
    'markdown',
    'schema',
    'nav',
  ];
  const config = read('tsup.config.ts');
  for (const entry of entries) {
    assert.ok(manifest.exports[`./${entry}`], `missing export: ${entry}`);
    assert.match(config, new RegExp(`\\b${entry}: 'src/`), `missing tsup entry: ${entry}`);
  }
});

test('root and Workbench do not retain manager compatibility exports or imports', () => {
  const index = read('src/index.ts');
  for (const surface of [
    'Workbench',
    'SimulationDetail',
    'SimulationManager',
    'AgentManager',
    'ProviderManager',
    'SkillManager',
    'KnowledgeManager',
    'GraphManager',
    'ToolCatalog',
    'EvalManager',
    'ArchiveManager',
    'AnalyticsManager',
    'McpManager',
    'MemoryManager',
    'Markdown',
  ]) {
    assert.doesNotMatch(index, new RegExp(`export \\{[^}]*\\b${surface}\\b`));
  }
  const workbench = read('src/workbench.tsx');
  assert.doesNotMatch(workbench, /from ['"]\.\/studio\/agents['"]/);
  assert.doesNotMatch(workbench, /client\.plugins\b/);
  assert.doesNotMatch(workbench, /\bmanageAgents\b/);
});

test('management pages depend on focused client contracts instead of the full manager', () => {
  const surfaces = {
    agents: 'AgentManagerClient',
    providers: 'ProviderClient',
    skills: 'SkillClient',
    knowledge: 'KnowledgeManagerClient',
    graphs: 'GraphClient',
    evals: 'EvalManagerClient',
    mcp: 'McpClient',
    memory: 'MemoryManagerClient',
    analytics: 'AnalyticsManagerClient',
    'plugin-debug': 'PluginDebugClient',
  };
  for (const [page, client] of Object.entries(surfaces)) {
    const source = read(`src/studio/${page}.tsx`);
    assert.match(source, new RegExp(`useStudio<${client}>`));
    assert.doesNotMatch(source, /useStudio<ManagementClient>/);
  }
});

test('provider leaves document.body theme state to the host', () => {
  const provider = read('src/provider.tsx');
  assert.doesNotMatch(provider, /document\.body\.(?:setAttribute|removeAttribute)/);
  assert.match(provider, /locale = zh_CN/);
  assert.match(provider, /toolCatalog\?: PluginCatalog/);
  assert.match(provider, /modelCatalog\?:/);
});
