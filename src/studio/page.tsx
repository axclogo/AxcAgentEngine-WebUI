import * as React from 'react';
import { useMutation, useQueryClient, type QueryKey } from '@tanstack/react-query';
import { Button, Input, Spin, Typography } from '@douyinfe/semi-ui';
import { IconSearch } from '@douyinfe/semi-icons';
import { notify } from '@axclogo/uikit/feedback';
import '@axclogo/uikit/feedback/styles.css';
import './page.css';
import { errorText } from '../state';

export const keys = {
  providers: ['providers'] as const,
  plugins: ['plugins'] as const,
  agents: ['agents'] as const,
  skills: ['skills'] as const,
  knowledge: ['knowledge'] as const,
  documents: (id: string) => ['knowledge', id, 'documents'] as const,
  graphs: ['graphs'] as const,
  graphData: (id: string) => ['graphs', id, 'data'] as const,
  mcp: ['mcp'] as const,
  memories: (agentId: string) => ['memories', agentId] as const,
  analytics: (kind: string, agentId: string, days: number) => ['analytics', kind, agentId, days] as const,
  evals: ['evals'] as const,
  evalCases: (id: string) => ['evals', id, 'cases'] as const,
  evalResults: (id: string) => ['evals', id, 'results'] as const,
  catalog: (scope: string) => ['catalog', scope] as const,
};

/** Mutation that toasts errors/success and invalidates the given keys. / 统一的变更：错误提示与缓存失效。 */
export function useAction<V, R>(
  fn: (v: V) => Promise<R>,
  { invalidate = [], success }: { invalidate?: QueryKey[]; success?: string | ((r: R) => string) } = {},
) {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: fn,
    onSuccess: (r) => {
      for (const key of invalidate) void qc.invalidateQueries({ queryKey: key });
      void qc.invalidateQueries({ queryKey: ['catalog'] });
      if (success) notify.success(typeof success === 'function' ? success(r) : success);
    },
    onError: (e) => notify.error(errorText(e)),
  });
}

const cx = (...c: (string | false | undefined)[]) => c.filter(Boolean).join(' ');
export function PageHeader({
  title,
  description,
  actions,
  children,
}: {
  title: React.ReactNode;
  description?: React.ReactNode;
  actions?: React.ReactNode;
  children?: React.ReactNode;
}) {
  return (
    <header className="axc-page-header">
      <div className="axc-page-header-main">
        <div className="axc-page-header-title">
          <Typography.Title heading={4} style={{ margin: 0 }}>
            {title}
          </Typography.Title>
          {description && (
            <Typography.Paragraph type="secondary" style={{ margin: 0, maxWidth: '72ch' }}>
              {description}
            </Typography.Paragraph>
          )}
        </div>
        {actions && <div className="axc-page-toolbar">{actions}</div>}
      </div>
      {children && <div className="axc-page-toolbar">{children}</div>}
    </header>
  );
}
export function SearchBox({
  value,
  onChange,
  placeholder = '搜索名称或描述',
  className,
}: {
  value: string;
  onChange: (v: string) => void;
  placeholder?: string;
  className?: string;
}) {
  return (
    <Input
      type="search"
      aria-label={placeholder}
      placeholder={placeholder}
      prefix={<IconSearch />}
      showClear
      value={value}
      onChange={(v) => onChange(v)}
      className={className}
      style={{ width: 256, maxWidth: '100%' }}
    />
  );
}
export function Page({ children, className }: { children: React.ReactNode; className?: string }) {
  return <section className={cx('axc-page', className)}>{children}</section>;
}
export function PageBody({ children, className }: { children: React.ReactNode; className?: string }) {
  return <div className={cx('axc-page-body', className)}>{children}</div>;
}
export function LoadState({
  loading,
  error,
  onRetry,
}: {
  loading: boolean;
  error: unknown;
  onRetry?: () => void;
}) {
  if (error)
    return (
      <div role="alert" className="axc-page-state">
        <Typography.Text type="danger">{errorText(error)}</Typography.Text>
        {onRetry && <Button onClick={onRetry}>重试</Button>}
      </div>
    );
  if (loading)
    return (
      // Semi Spin's tip is sized to the spinner and wraps per character, so the text sits beside it.
      // Semi Spin 的 tip 宽度等于图标，会逐字换行，所以文字放在旁边。
      <div className="axc-page-state" role="status" aria-label="正在加载">
        <Spin size="small" />
        <Typography.Text type="tertiary">正在加载…</Typography.Text>
      </div>
    );
  return null;
}
export const formatTime = (iso?: string) => {
  if (!iso) return '—';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return iso;
  const pad = (n: number) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}`;
};
export const formatBytes = (n: number) =>
  n < 1024 ? `${n} B` : n < 1024 ** 2 ? `${(n / 1024).toFixed(1)} KB` : `${(n / 1024 ** 2).toFixed(1)} MB`;

/** 1234 → 1.2k, 1234567 → 1.23M */
export const formatTokens = (n: number) =>
  n < 1000 ? String(n) : n < 1_000_000 ? `${(n / 1000).toFixed(1)}k` : `${(n / 1_000_000).toFixed(2)}M`;

export function matches(keyword: string, ...fields: (string | undefined)[]) {
  const k = keyword.trim().toLowerCase();
  return !k || fields.some((f) => f?.toLowerCase().includes(k));
}
