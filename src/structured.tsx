import type { ComponentType } from 'react';
import { Descriptions, Typography } from '@douyinfe/semi-ui';
import { Markdown, type LinkProps } from './markdown';
import './markdown.css';
// Only used for payloads the host marks as tool/artifact/activity output; plain speech is never parsed.
// 仅用于宿主标记为工具、产物或进度的载荷；普通发言不做解析。
export function parseStructured(text: string): Record<string, unknown> | unknown[] | undefined {
  const t = text.trim();
  if (!/^[[{]/.test(t)) return undefined;
  try {
    const v = JSON.parse(t);
    return v && typeof v === 'object' ? v : undefined;
  } catch {
    return undefined;
  }
}
const brief = (v: unknown): string => {
  if (v === null || v === undefined || v === '') return '—';
  if (typeof v === 'string') return v.length > 120 ? v.slice(0, 120) + '…' : v;
  if (typeof v === 'number' || typeof v === 'boolean') return String(v);
  if (Array.isArray(v)) return `${v.length} 项`;
  return `${Object.keys(v).length} 个字段`;
};
export function StructuredResult({
  text,
  streaming,
  Link,
}: {
  text: string;
  streaming?: boolean;
  Link?: ComponentType<LinkProps>;
}) {
  const data = streaming ? undefined : parseStructured(text);
  if (!data) return <Markdown text={text} streaming={streaming} Link={Link} />;
  const entries = Array.isArray(data)
    ? data.slice(0, 8).map((v, i) => [String(i + 1), v] as const)
    : Object.entries(data)
        .filter(([, v]) => v !== null && v !== undefined && v !== '' && !(Array.isArray(v) && !v.length))
        .slice(0, 8);
  return (
    <div className="axc-structured">
      {entries.length > 0 ? (
        <Descriptions size="small" data={entries.map(([k, v]) => ({ key: k, value: brief(v) }))} />
      ) : (
        <Typography.Text type="tertiary">空结果</Typography.Text>
      )}
      <details className="axc-structured-raw">
        <summary>
          <Typography.Text type="tertiary" size="small">
            原始结果
          </Typography.Text>
        </summary>
        <pre>{JSON.stringify(data, null, 2)}</pre>
      </details>
    </div>
  );
}
