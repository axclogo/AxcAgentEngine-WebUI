import * as React from 'react';
import { Empty, Tooltip, Typography } from '@douyinfe/semi-ui';
import {
  IconArchive,
  IconBookOpenStroked,
  IconCheckList,
  IconComment,
  IconCommentStroked,
  IconDoubleChevronLeft,
  IconDoubleChevronRight,
  IconHistogram,
  IconMoon,
  IconPuzzle,
  IconServer,
  IconSetting,
  IconShareStroked,
  IconStar,
  IconSun,
  IconUser,
  IconBulb,
  IconCode,
  IconPlayCircle,
  IconVideo,
} from '@douyinfe/semi-icons';
import { StudioProvider, type StudioProviderProps, type Theme } from './provider';
import { NavContext, type NavTarget, type SectionId } from './studio/nav';
import { Workbench } from './workbench';
import { AgentManager } from './studio/agents';
import { ProviderManager } from './studio/providers';
import { SkillManager } from './studio/skills';
import { KnowledgeManager } from './studio/knowledge';
import { GraphManager } from './studio/graphs';
import { ToolCatalog } from './studio/tools';
import { EvalManager } from './studio/evals';
import { ArchiveManager } from './studio/archive';
import { AnalyticsManager } from './studio/analytics';
import { McpManager } from './studio/mcp';
import { MemoryManager } from './studio/memory';
import { SimulationManager } from './simulation-view';
import type { Scope } from './core';
import './studio.css';

export type { SectionId } from './studio/nav';
const SECTIONS: {
  id: SectionId;
  label: string;
  icon: typeof IconComment;
  group: string;
}[] = [
  { id: 'chat', label: '对话', icon: IconComment, group: '工作' },
  { id: 'video', label: '视频', icon: IconVideo, group: '工作' },
  { id: 'code', label: '代码', icon: IconCode, group: '工作' },
  { id: 'game', label: '游戏', icon: IconPlayCircle, group: '工作' },
  { id: 'simulation', label: '推演', icon: IconCommentStroked, group: '工作' },
  { id: 'archive', label: '归档', icon: IconArchive, group: '工作' },
  { id: 'evals', label: '评估', icon: IconCheckList, group: '工作' },
  { id: 'analytics', label: '分析', icon: IconHistogram, group: '工作' },
  { id: 'agents', label: 'Agent', icon: IconUser, group: '配置' },
  { id: 'models', label: '模型', icon: IconSetting, group: '配置' },
  { id: 'skills', label: 'Skills', icon: IconStar, group: '资源' },
  { id: 'knowledge', label: '知识库', icon: IconBookOpenStroked, group: '资源' },
  { id: 'graphs', label: '图谱', icon: IconShareStroked, group: '资源' },
  { id: 'mcp', label: 'MCP 服务', icon: IconServer, group: '资源' },
  { id: 'memory', label: '记忆', icon: IconBulb, group: '资源' },
  { id: 'tools', label: '工具目录', icon: IconPuzzle, group: '资源' },
];

export interface AgentStudioProps extends Omit<StudioProviderProps, 'children'> {
  /** Sections to show, in this order. Default: all. / 要展示的分区，默认全部。 */
  sections?: SectionId[];
  /** Controlled section; omit for internal state. */
  section?: SectionId;
  onSectionChange?: (s: SectionId) => void;
  /** Business scope for conversations and simulations. Default `{ key: 'local' }`. */
  scope?: Scope;
  /** Brand shown at the top of the navigation. */
  brand?: React.ReactNode;
  /** Shows a theme toggle when provided. */
  onThemeChange?: (t: Theme) => void;
}

/**
 * Complete Agent workshop: chat, simulation, evaluation, agents, models and resources.
 * Each section is also exported as a standalone component for hosts that compose their own pages.
 * 完整的 Agent 工坊；每个分区也单独导出，宿主可自行组合。
 */
export function AgentStudio({
  sections = SECTIONS.map((s) => s.id),
  section,
  onSectionChange,
  scope = { key: 'local' },
  brand = (
    <>
      <Typography.Text strong className="axc-shell-brand-mark">
        AXC
      </Typography.Text>
      <Typography.Text type="tertiary">Agent Studio</Typography.Text>
    </>
  ),
  onThemeChange,
  ...provider
}: AgentStudioProps) {
  const [inner, setInner] = React.useState<NavTarget>({ section: section ?? sections[0] });
  const current = section ? { ...inner, section } : inner;
  const [collapsed, setCollapsed] = React.useState(false);
  const navigate = React.useCallback(
    (t: NavTarget) => {
      setInner({ ...t, key: Date.now() } as NavTarget);
      onSectionChange?.(t.section);
    },
    [onSectionChange],
  );
  const visible = SECTIONS.filter((s) => sections.includes(s.id));
  const groups = [...new Set(visible.map((s) => s.group))];
  const dark = provider.theme === 'dark';
  const page = (() => {
    const k = (current as NavTarget & { key?: number }).key;
    switch (current.section) {
      case 'chat':
        return (
          <Workbench
            key={`${current.id}-${k}`}
            scope={scope}
            initialAgentId={current.id}
            manageAgents={sections.includes('agents')}
          />
        );
      case 'video':
      case 'code':
      case 'game':
        return <PendingMode mode={current.section} />;
      case 'archive':
        return <ArchiveManager key={k} scope={scope} initialAgentId={current.id} />;
      case 'simulation':
        return <SimulationManager scope={scope} />;
      case 'evals':
        return <EvalManager />;
      case 'agents':
        return <AgentManager />;
      case 'models':
        return <ProviderManager />;
      case 'skills':
        return <SkillManager />;
      case 'knowledge':
        return <KnowledgeManager />;
      case 'graphs':
        return <GraphManager key={k} initialId={current.id} />;
      case 'analytics':
        return <AnalyticsManager />;
      case 'mcp':
        return <McpManager />;
      case 'memory':
        return <MemoryManager />;
      case 'tools':
        return <ToolCatalog />;
    }
  })();
  return (
    <StudioProvider {...provider}>
      <NavContext.Provider value={navigate}>
        <div className={collapsed ? 'axc-shell axc-shell-collapsed' : 'axc-shell'}>
          <nav aria-label="工坊导航" className="axc-shell-nav">
            <div className="axc-shell-brand">{brand}</div>
            <ul className="axc-shell-list">
              {groups.map((g, gi) => (
                <React.Fragment key={g}>
                  {gi > 0 && <li aria-hidden className="axc-shell-divider" />}
                  {visible
                    .filter((s) => s.group === g)
                    .map((s) => {
                      const Icon = s.icon;
                      const active = current.section === s.id;
                      const button = (
                        <button
                          type="button"
                          aria-current={active ? 'page' : undefined}
                          onClick={() => navigate({ section: s.id })}
                          className={active ? 'axc-shell-item axc-shell-item-active' : 'axc-shell-item'}
                        >
                          <Icon className="axc-shell-icon" />
                          <span className="axc-shell-label">{s.label}</span>
                        </button>
                      );
                      return (
                        <li key={s.id}>
                          {collapsed ? (
                            <Tooltip content={s.label} position="right">
                              {button}
                            </Tooltip>
                          ) : (
                            button
                          )}
                        </li>
                      );
                    })}
                </React.Fragment>
              ))}
            </ul>
            <div className="axc-shell-footer">
              {onThemeChange && (
                <button
                  type="button"
                  onClick={() => onThemeChange(dark ? 'light' : 'dark')}
                  className="axc-shell-item"
                >
                  {dark ? <IconSun className="axc-shell-icon" /> : <IconMoon className="axc-shell-icon" />}
                  <span className="axc-shell-label">{dark ? '浅色' : '深色'}</span>
                </button>
              )}
              <button
                type="button"
                aria-label={collapsed ? '展开导航' : '收起导航'}
                onClick={() => setCollapsed((v) => !v)}
                className="axc-shell-item axc-shell-toggle"
              >
                {collapsed ? (
                  <IconDoubleChevronRight className="axc-shell-icon" />
                ) : (
                  <IconDoubleChevronLeft className="axc-shell-icon" />
                )}
                {!collapsed && <span>收起</span>}
              </button>
            </div>
          </nav>
          <div className="axc-shell-main">{page}</div>
        </div>
      </NavContext.Provider>
    </StudioProvider>
  );
}

// Work modes whose pages are not built yet; each becomes its own business domain with its own agents.
// 尚未接入的工作模式；每个模式是独立业务域，有自己的 Agent。
const PENDING: Record<'video' | 'code' | 'game', { title: string; description: string }> = {
  video: {
    title: '视频',
    description: '上方视频编辑器、下方 Agent 对话，人和 Agent 编辑同一份项目。正在接入。',
  },
  code: { title: '代码', description: '代码类执行策略（CodeAct、PTC）与应用开发插件。尚未接入。' },
  game: { title: '游戏', description: '引擎游戏工作室插件。尚未接入。' },
};
function PendingMode({ mode }: { mode: keyof typeof PENDING }) {
  const { title, description } = PENDING[mode];
  return (
    <div className="axc-shell-pending">
      <Empty title={`${title}模式尚未接入`} description={description} />
    </div>
  );
}
