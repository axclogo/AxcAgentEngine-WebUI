// Searchable data-driven selects with source labels and an explicit "unavailable" state.
// 基于数据的可搜索选择器：显示选项来源，已失效的值标为不可用。
import * as React from 'react';
import { Select } from '@douyinfe/semi-ui';
import type { OptionProps } from '@douyinfe/semi-ui/lib/es/select';
import './select.css';
export interface ComboGroup {
  label: string;
  options: { value: string; label: string; hint?: string; keywords?: string[] }[];
}
/**
 * Semi Select ignores aria-label and only forwards aria-labelledby; its search input is a separate control and is named
 * through `inputProps`. / Semi Select 只透传 aria-labelledby；搜索输入框是独立控件，经 inputProps 命名。
 */
function useSelectLabel(label?: string) {
  const id = React.useId();
  return label
    ? {
        props: { 'aria-labelledby': id, inputProps: { 'aria-labelledby': id } },
        node: (
          <span id={id} hidden>
            {label}
          </span>
        ),
      }
    : { props: {}, node: null };
}
const matches = (input: string, text: string) => text.toLowerCase().includes(input.trim().toLowerCase());
export function Combobox({
  value,
  onChange,
  groups,
  placeholder = '请选择',
  empty = '没有匹配项',
  clearable = true,
  id,
  'aria-label': ariaLabel,
  className,
}: {
  value: string | null;
  onChange: (v: string | null) => void;
  groups: ComboGroup[];
  placeholder?: string;
  empty?: React.ReactNode;
  clearable?: boolean;
  id?: string;
  'aria-label'?: string;
  className?: string;
}) {
  const selected = groups
    .flatMap((g) => g.options.map((o) => ({ ...o, group: g.label })))
    .find((o) => o.value === value);
  const label = useSelectLabel(ariaLabel);
  return (
    <>
      {label.node}
      <Select
        id={id}
        {...label.props}
        className={className ? `axc-select ${className}` : 'axc-select'}
        value={value ?? undefined}
        placeholder={placeholder}
        emptyContent={empty}
        showClear={clearable}
        filter={(input: string, option: OptionProps) => matches(input, String(option.searchText ?? ''))}
        // An id that no longer exists is shown as unavailable, never silently cleared. / 已失效的值标为不可用，不静默清除。
        renderSelectedItem={() =>
          selected ? (
            groups.length > 1 ? (
              `${selected.group} / ${selected.label}`
            ) : (
              selected.label
            )
          ) : (
            <span className="axc-select-missing">{value}（不可用）</span>
          )
        }
        // Controlled single Select reports onChange only after its close animation; onSelect fires at once.
        // 受控单选的 onChange 要等收起动画结束，onSelect 立即触发。
        onSelect={(v) => onChange(v as string)}
        onClear={() => onChange(null)}
        optionList={groups.flatMap((g) =>
          g.options.map((o) => ({
            value: o.value,
            searchText: [g.label, o.label, o.value, ...(o.keywords ?? [])].join(' '),
            label: (
              <>
                <span className="axc-select-label">{o.label}</span>
                {groups.length > 1 && <span className="axc-select-hint">{g.label}</span>}
                {o.hint && <span className="axc-select-hint">{o.hint}</span>}
              </>
            ),
          })),
        )}
      />
    </>
  );
}
/** Multi-select with search. / 可搜索的多选。 */
export function MultiCombobox({
  value,
  onChange,
  options,
  placeholder = '请选择',
  'aria-label': ariaLabel,
  id,
}: {
  value: string[];
  onChange: (v: string[]) => void;
  options: { value: string; label: string; hint?: string }[];
  placeholder?: string;
  'aria-label'?: string;
  id?: string;
}) {
  const label = useSelectLabel(ariaLabel);
  return (
    <>
      {label.node}
      <Select
        id={id}
        {...label.props}
        className="axc-select"
        multiple
        value={value}
        // Options render their hint, so tags look the label up. / 选项含提示，标签按值取名称。
        renderSelectedItem={(option: { value?: unknown }) => ({
          isRenderInTag: true,
          content: options.find((o) => o.value === option.value)?.label ?? String(option.value),
        })}
        placeholder={placeholder}
        emptyContent="暂无可选项"
        filter={(input: string, option: OptionProps) => matches(input, String(option.searchText ?? ''))}
        onChange={(v) => onChange(v as string[])}
        optionList={options.map((o) => ({
          value: o.value,
          searchText: `${o.label} ${o.value}`,
          label: (
            <>
              <span className="axc-select-label">{o.label}</span>
              {o.hint && <span className="axc-select-hint">{o.hint}</span>}
            </>
          ),
        }))}
      />
    </>
  );
}
