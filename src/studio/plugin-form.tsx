// Renders an engine PluginConfigSchema with the UIKit parameter editor. Values not set stay out of agent.yaml
// (engine defaults apply). / 用 UIKit 参数编辑器渲染引擎插件 config_schema；未设置的值不写入 agent.yaml，沿用引擎默认。
import * as React from 'react';
import { Collapse, Typography } from '@douyinfe/semi-ui';
import {
  ParamObjectEditor,
  type JsonField,
  type JsonFieldDefinition,
  type JsonObject,
  type JsonValue,
} from '@axclogo/uikit/json-editor';
import '@axclogo/uikit/json-editor/styles.css';
import type { PluginField } from './schema';
import './plugin-form.css';
type Config = Record<string, unknown>;
/** Engine field → UIKit field metadata. integer uses the number control; the engine validates integrality. */
function toDefinition(f: PluginField): JsonFieldDefinition {
  return {
    label: f.label ? `${f.label}（${f.key}）` : f.key,
    description: f.description || undefined,
    type: f.type === 'integer' ? 'number' : f.type,
    required: f.required,
    default: f.default === undefined ? undefined : (f.default as JsonValue),
    options: f.enum.length ? f.enum.map((value) => ({ value: value as JsonValue })) : undefined,
    fields: f.type === 'object' && f.children.length ? f.children.map(toField) : undefined,
    items: f.itemSchema ? toDefinition(f.itemSchema) : undefined,
  };
}
const toField = (f: PluginField): JsonField => ({ name: f.key, ...toDefinition(f) });
function Group({
  fields,
  value,
  onChange,
}: {
  fields: PluginField[];
  value: Config;
  onChange: (v: Config) => void;
}) {
  const names = fields.map((f) => f.key);
  const meta = React.useMemo(() => fields.map(toField), [fields]);
  const own = Object.fromEntries(Object.entries(value).filter(([k]) => names.includes(k))) as JsonObject;
  return (
    <ParamObjectEditor
      value={own}
      fields={meta}
      allowExtraParams={false}
      onChange={(next) => {
        const rest = Object.fromEntries(Object.entries(value).filter(([k]) => !names.includes(k)));
        onChange({ ...rest, ...(next as JsonObject) });
      }}
    />
  );
}
export function PluginConfigForm({
  fields,
  value,
  onChange,
}: {
  fields: PluginField[];
  value: Config;
  onChange: (v: Config) => void;
}) {
  const basic = fields.filter((f) => !f.advanced && f.key !== 'enabled');
  const advanced = fields.filter((f) => f.advanced && f.key !== 'enabled');
  if (!basic.length && !advanced.length)
    return <Typography.Text type="tertiary">该插件没有可配置项。</Typography.Text>;
  return (
    <div className="axc-plugin-form">
      {basic.length > 0 && <Group fields={basic} value={value} onChange={onChange} />}
      {advanced.length > 0 && (
        <Collapse>
          <Collapse.Panel itemKey="advanced" header={`高级配置（${advanced.length}）`}>
            <Group fields={advanced} value={value} onChange={onChange} />
          </Collapse.Panel>
        </Collapse>
      )}
    </div>
  );
}
