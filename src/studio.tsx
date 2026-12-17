import * as React from 'react';
import { useQueryClient } from '@tanstack/react-query';
import { Button, Dropdown, Empty, Nav, Tooltip, Typography } from '@douyinfe/semi-ui';
import {
  IconArchive,
  IconBookOpenStroked,
  IconCheckList,
  IconComment,
  IconCommentStroked,
  IconEdit,
  IconHistogram,
  IconMore,
  IconMoon,
  IconPlus,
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
import { notify } from '@axclogo/uikit/feedback';
import { StudioProvider, useStudio, type StudioProviderProps, type Theme } from './provider';
import { NavContext, type NavTarget, type SectionId } from './studio/nav';
import { Workbench, type WorkbenchAgentActions, type WorkbenchProps } from './workbench';
import { AgentEditor, AgentManager, agentToInput, blankAgent } from './studio/agents';
import type { Agent, AgentInput } from './studio/schema';
import { keys } from './query-keys';
import { errorText } from './state';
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
}[] = [
  { id: 'chat', label: '对话', icon: IconComment },
  { id: 'video', label: '视频', icon: IconVideo },
  { id: 'code', label: '代码', icon: IconCode },
  { id: 'game', label: '游戏', icon: IconPlayCircle },
  { id: 'simulation', label: '推演', icon: IconCommentStroked },
  { id: 'archive', label: '归档', icon: IconArchive },
  { id: 'evals', label: '评估', icon: IconCheckList },
  { id: 'analytics', label: '分析', icon: IconHistogram },
  { id: 'agents', label: 'Agent', icon: IconUser },
  { id: 'models', label: '模型', icon: IconSetting },
  { id: 'skills', label: 'Skills', icon: IconStar },
  { id: 'knowledge', label: '知识库', icon: IconBookOpenStroked },
  { id: 'graphs', label: '图谱', icon: IconShareStroked },
  { id: 'mcp', label: 'MCP 服务', icon: IconServer },
  { id: 'memory', label: '记忆', icon: IconBulb },
  { id: 'tools', label: '工具目录', icon: IconPuzzle },
];

export interface AgentStudioProps extends Omit<StudioProviderProps, 'children'> {
  /** Sections to show, in this order. Defaults to implemented sections. / 按指定顺序显示，默认只展示已接入分区。 */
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
  sections = SECTIONS.filter((s) => !(s.id in PENDING)).map((s) => s.id),
  section,
  onSectionChange,
  scope = { key: 'local' },
  brand = 'Agent Studio',
  onThemeChange,
  ...provider
}: AgentStudioProps) {
  const [inner, setInner] = React.useState<NavTarget>({ section: section ?? sections[0] });
  const current = section ? { ...inner, section } : inner;

  const navigate = React.useCallback(
    (t: NavTarget) => {
      setInner({ ...t, key: Date.now() } as NavTarget);
      onSectionChange?.(t.section);
    },
    [onSectionChange],
  );
  const visible = sections.map((id) => SECTIONS.find((s) => s.id === id)!);
  const navItems = visible.map(({ id, label, icon: Icon }) => ({
    itemKey: id,
    text: label,
    icon: <Icon aria-hidden />,
  }));
  const dark = provider.theme === 'dark';
  const page = (() => {
    const k = (current as NavTarget & { key?: number }).key;
    switch (current.section) {
      case 'chat':
        return (
          <StudioWorkbench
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
    <StudioProvider
      {...provider}
      toolCatalog={provider.toolCatalog ?? ((signal) => provider.client.plugins(signal))}
      modelCatalog={provider.modelCatalog ?? ((signal) => provider.client.providers.list(signal))}
    >
      <NavContext.Provider value={navigate}>
        <div className="axc-shell">
          <nav aria-label="工坊导航" className="axc-shell-nav">
            <Nav
              className="axc-shell-navigation"
              defaultIsCollapsed
              selectedKeys={[current.section]}
              items={navItems}
              onSelect={({ itemKey }) => navigate({ section: itemKey as SectionId })}
              header={{
                logo: (
                  <Typography.Text strong className="axc-shell-brand-mark">
                    AXC
                  </Typography.Text>
                ),
                text: brand,
              }}
            >
              {onThemeChange && (
                <Nav.Footer>
                  <Tooltip content={dark ? '浅色' : '深色'} position="right">
                    <Button
                      aria-label={dark ? '浅色' : '深色'}
                      theme="borderless"
                      type="tertiary"
                      icon={dark ? <IconSun aria-hidden /> : <IconMoon aria-hidden />}
                      onClick={() => onThemeChange(dark ? 'light' : 'dark')}
                    />
                  </Tooltip>
                </Nav.Footer>
              )}
              <Nav.Footer
                collapseButton
                collapseText={(collapsed) => (collapsed ? '展开导航' : '收起导航')}
              />
            </Nav>
          </nav>
          <div className="axc-shell-main">{page}</div>
        </div>
      </NavContext.Provider>
    </StudioProvider>
  );
}

/** Full-studio composition owns Agent management; the standalone Workbench entry stays conversation-only. */
function StudioWorkbench({
  manageAgents,
  ...props
}: Omit<WorkbenchProps, 'renderAgentActions'> & { manageAgents: boolean }) {
  const { client } = useStudio();
  const qc = useQueryClient();
  const [editing, setEditing] = React.useState<{ agent?: Agent; initial: AgentInput }>();
  const edit = async (agentId: string) => {
    try {
      const agents = await qc.fetchQuery({ queryKey: keys.agents, queryFn: () => client.agents.list() });
      const agent = agents.find((item) => item.id === agentId);
      setEditing({ agent, initial: agent ? agentToInput(agent) : blankAgent });
    } catch (error) {
      notify.error(errorText(error));
    }
  };
  const renderAgentActions = manageAgents
    ? ({ agentId, onSaved }: WorkbenchAgentActions) => (
        <>
          <Dropdown
            trigger="click"
            position="bottomRight"
            render={
              <Dropdown.Menu>
                <Dropdown.Item icon={<IconPlus aria-hidden />} onClick={() => setEditing({ initial: blankAgent })}>
                  新建 Agent
                </Dropdown.Item>
                <Dropdown.Item
                  icon={<IconEdit aria-hidden />}
                  disabled={!agentId}
                  onClick={() => void edit(agentId)}
                >
                  编辑当前 Agent
                </Dropdown.Item>
              </Dropdown.Menu>
            }
          >
            <Button theme="borderless" type="tertiary" icon={<IconMore aria-hidden />} aria-label="Agent 管理" />
          </Dropdown>
          <AgentEditor
            open={!!editing}
            agent={editing?.agent}
            initial={editing?.initial ?? blankAgent}
            onDone={(saved) => {
              setEditing(undefined);
              if (saved) onSaved(saved.id);
            }}
          />
        </>
      )
    : undefined;
  return <Workbench {...props} renderAgentActions={renderAgentActions} />;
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
