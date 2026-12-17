import * as React from 'react';
import { useQuery } from '@tanstack/react-query';
import {
  Button,
  Empty,
  Form,
  Space,
  Switch,
  TabPane,
  Tabs,
  Tag,
  Typography,
  Upload,
} from '@douyinfe/semi-ui';
import type { FormApi } from '@douyinfe/semi-ui/lib/es/form/interface';
import { IconDelete, IconEdit, IconPlus, IconStar, IconUpload } from '@douyinfe/semi-icons';
import { DataCrudTable, type TableColumn, type TableAction } from '@axclogo/uikit/table';
import { EditorModal } from './form';
import { Dialog, notify } from '@axclogo/uikit/feedback';
import '@axclogo/uikit/list/styles.css';
import '@axclogo/uikit/table/styles.css';
import '@axclogo/uikit/condition/styles.css';
import '@axclogo/uikit/feedback/styles.css';
import { useStudio } from '../provider';
import type { SkillClient } from '../client';
import { skillInputSchema, type Skill, type SkillInput } from './schema';
import { Page, PageBody, PageHeader, LoadState, useAction, formatTime, matches } from './page';
import { keys } from '../query-keys';
import { Markdown } from '../markdown';
import { errorText } from '../state';
import './skills.css';

const blank: SkillInput = {
  name: '',
  description: '',
  whenToUse: '',
  triggerKeywords: [],
  instructions: '',
  enabled: true,
};
const toInput = ({ id: _i, createdAt: _c, updatedAt: _u, ...rest }: Skill): SkillInput => rest;

/** Mutation that refreshes skill data and reports through UIKit toasts. / 刷新技能数据并以 UIKit 提示反馈。 */
export function SkillManager() {
  const { client } = useStudio<SkillClient>();
  const q = useQuery({ queryKey: keys.skills, queryFn: ({ signal }) => client.skills.list(signal) });
  const [keyword, setKeyword] = React.useState('');
  const [editor, setEditor] = React.useState<{ open: boolean; skill: Skill | null; key: number }>({
    open: false,
    skill: null,
    key: 0,
  });
  const [deleting, setDeleting] = React.useState<Skill>();
  const edit = (skill: Skill | null) => setEditor((e) => ({ open: true, skill, key: e.key + 1 }));
  const importer = useAction((f: File) => client.skills.import(f), {
    invalidate: [keys.skills],
    success: (s) => `已导入技能「${s.name}」`,
  });
  const toggle = useAction((s: Skill) => client.skills.update(s.id, { ...toInput(s), enabled: !s.enabled }), {
    invalidate: [keys.skills, keys.agents],
  });
  const remove = useAction((s: Skill) => client.skills.remove(s.id), {
    invalidate: [keys.skills, keys.agents],
    success: '已删除',
  });
  const rows = (q.data ?? []).filter((s) => matches(keyword, s.name, s.description, ...s.triggerKeywords));
  const columns: TableColumn<Skill>[] = [
    {
      key: 'name',
      title: '名称',
      render: ({ row }) => (
        <button type="button" className="axc-skills-link" onClick={() => edit(row)}>
          <Typography.Text strong>{row.name}</Typography.Text>
          <Typography.Text type="tertiary" size="small" ellipsis className="axc-skills-sub">
            {row.description || '—'}
          </Typography.Text>
        </button>
      ),
    },
    {
      key: 'whenToUse',
      title: '适用场景',
      ellipsis: true,
      render: ({ row }) => (
        <Typography.Text type="tertiary" size="small">
          {row.whenToUse || '—'}
        </Typography.Text>
      ),
    },
    {
      key: 'triggerKeywords',
      title: '触发词',
      render: ({ row }) => (
        <Space wrap spacing={4}>
          {row.triggerKeywords.slice(0, 5).map((k) => (
            <Tag key={k}>{k}</Tag>
          ))}
        </Space>
      ),
    },
    {
      key: 'enabled',
      title: '启用',
      width: 80,
      render: ({ row }) => (
        <Switch
          size="small"
          checked={row.enabled}
          aria-label={`启用 ${row.name}`}
          onChange={() => toggle.mutate(row)}
        />
      ),
    },
    {
      key: 'updatedAt',
      title: '更新时间',
      width: 150,
      render: ({ row }) => (
        <Typography.Text type="tertiary" size="small">
          {formatTime(row.updatedAt)}
        </Typography.Text>
      ),
    },
  ];
  const actions: TableAction<Skill>[] = [
    { key: 'edit', label: '编辑', icon: <IconEdit aria-hidden />, onClick: (s) => edit(s) },
    {
      key: 'delete',
      label: '删除',
      icon: <IconDelete aria-hidden />,
      type: 'danger',
      onClick: (s) => setDeleting(s),
    },
  ];
  return (
    <Page>
      <PageHeader
        title="Skills"
        description="可复用的技能说明（SKILL.md）。绑定到 Agent 后，模型按需加载并遵循其中的指令。"
      />
      <PageBody>
        <LoadState loading={q.isLoading} error={q.error} onRetry={() => void q.refetch()} />
        {q.data && (
          <DataCrudTable<Skill>
            rows={rows}
            rowKey="id"
            columns={columns}
            actions={actions}
            actionOverflow={1}
            actionColumnFixed={false}
            onActionError={(e) => notify.error(errorText(e))}
            keyword={keyword}
            onKeywordChange={setKeyword}
            searchPlaceholder="搜索名称、描述或触发词"
            toolbarStart={
              <Space>
                {/* Files are handed to the API ourselves; Semi never uploads. / 文件交给接口处理，Semi 不直接上传。 */}
                <Upload
                  action=""
                  accept=".md,.zip,text/markdown,application/zip"
                  showUploadList={false}
                  limit={1}
                  aria-label="导入技能文件"
                  beforeUpload={({ file }) => {
                    if (file.fileInstance) importer.mutate(file.fileInstance);
                    return false;
                  }}
                >
                  <Button icon={<IconUpload aria-hidden />} loading={importer.isPending}>
                    导入 SKILL.md / zip
                  </Button>
                </Upload>
                <Button theme="solid" icon={<IconPlus aria-hidden />} onClick={() => edit(null)}>
                  新建技能
                </Button>
              </Space>
            }
            empty={
              <Empty
                image={<IconStar aria-hidden size="extra-large" />}
                title={q.data.length ? '没有匹配的技能' : '还没有技能'}
                description={
                  q.data.length ? undefined : '新建技能，或导入一个 SKILL.md（YAML frontmatter + 指令正文）。'
                }
              />
            }
          />
        )}
      </PageBody>
      <SkillEditor
        formKey={editor.key}
        open={editor.open}
        skill={editor.skill}
        onClose={() => setEditor((e) => ({ ...e, open: false }))}
      />
      <Dialog
        open={!!deleting}
        title={`删除技能「${deleting?.name}」？`}
        okType="danger"
        onOk={() => remove.mutateAsync(deleting!).catch(() => false)}
        onClose={() => setDeleting(undefined)}
      >
        已绑定该技能的 Agent 会自动解除绑定。
      </Dialog>
    </Page>
  );
}

function SkillEditor({
  open,
  skill,
  onClose,
  formKey,
}: {
  open: boolean;
  skill: Skill | null;
  onClose: () => void;
  formKey: number;
}) {
  const { client } = useStudio<SkillClient>();
  const initial = skill ? toInput(skill) : blank;
  const formApi = React.useRef<FormApi<SkillInput>>();
  const [instructions, setInstructions] = React.useState(initial.instructions);
  React.useEffect(() => {
    if (open) setInstructions(skill ? toInput(skill).instructions : blank.instructions);
  }, [open, skill]);
  const save = useAction(
    (v: SkillInput) => (skill ? client.skills.update(skill.id, v) : client.skills.create(v)),
    { invalidate: [keys.skills, keys.agents], success: skill ? '已保存' : '已创建技能' },
  );
  const submit = () => {
    const parsed = skillInputSchema.safeParse({ ...initial, ...(formApi.current?.getValues() ?? {}) });
    if (!parsed.success) {
      // Show the first issue per field. / 每个字段只显示第一条错误。
      const seen = new Set<string>();
      for (const issue of parsed.error.issues) {
        const field = issue.path[0];
        if (typeof field !== 'string' || seen.has(field)) continue;
        seen.add(field);
        formApi.current?.setError(field as keyof SkillInput, issue.message);
      }
      return;
    }
    void save.mutateAsync(parsed.data).then(onClose, () => undefined);
  };
  return (
    <EditorModal
      visible={open}
      width={720}
      title={skill ? `编辑 ${skill.name}` : '新建技能'}
      onClose={onClose}
      footer={
        <Space>
          <Button onClick={onClose}>取消</Button>
          <Button theme="solid" loading={save.isPending} onClick={submit}>
            保存
          </Button>
        </Space>
      }
    >
      <Typography.Text type="tertiary" size="small">
        保存为 SKILL.md，与引擎技能插件的目录格式一致。
      </Typography.Text>
      <Form<SkillInput>
        key={formKey}
        labelPosition="top"
        initValues={initial}
        getFormApi={(api) => (formApi.current = api)}
        onValueChange={(v) => setInstructions(v.instructions ?? '')}
        onSubmit={submit}
      >
        <div className="axc-skills-head">
          <Form.Input
            field="name"
            label={{ text: '名称', required: true }}
            placeholder="weekly-report"
            extraText="作为目录名，建议英文短横线命名"
          />
          <Form.Switch field="enabled" label="启用" />
        </div>
        <Form.Input field="description" label="描述" extraText="模型据此判断是否加载该技能" />
        <Form.Input field="whenToUse" label="适用场景" placeholder="当用户要求整理周报时" />
        <Form.TagInput
          field="triggerKeywords"
          label="触发词"
          extraText="回车或逗号分隔"
          separator={[',', '，']}
          placeholder="周报、总结"
        />
        <Tabs type="button" size="small" defaultActiveKey="edit">
          <TabPane tab="编辑" itemKey="edit">
            <Form.TextArea
              field="instructions"
              label={{ text: '指令', required: true }}
              aria-label="指令"
              rows={16}
              className="axc-skills-mono"
              placeholder={'# 步骤\n1. …'}
            />
          </TabPane>
          <TabPane tab="预览" itemKey="preview">
            <div className="axc-skills-preview">
              <Markdown text={instructions || '（空）'} />
            </div>
          </TabPane>
        </Tabs>
      </Form>
    </EditorModal>
  );
}
