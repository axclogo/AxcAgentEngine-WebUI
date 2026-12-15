import type { ComponentType, ReactNode } from 'react';
import { Typography } from '@douyinfe/semi-ui';
import { ChatMarkdown } from '@axclogo/uikit/chat/markdown';
import { safeHref } from '@axclogo/uikit/chat/core';
import '@axclogo/uikit/chat/styles.css';
import '@axclogo/uikit/list/styles.css';
import '@axclogo/uikit/feedback/styles.css';
import '@axclogo/uikit/drawer/styles.css';
import '@axclogo/uikit/code-editor/styles.css';
import './markdown.css';

export interface LinkProps {
  href: string;
  children: ReactNode;
}
/**
 * Custom-protocol link components keyed by lowercase protocol without the colon, e.g. `raven-ref`. `Link` only
 * receives `safeHref` URLs; these receive the raw href, must validate it and return children to reject. Keep stable.
 * 自定义协议链接组件，键为不含冒号的小写协议名；收到原始 href，须自行校验，拒绝时返回 children。请保持引用稳定。
 */
export type ProtocolLinks = Readonly<Record<string, ComponentType<LinkProps>>>;
export interface MarkdownProps {
  text: string;
  streaming?: boolean;
  Link?: ComponentType<LinkProps>;
  protocolLinks?: ProtocolLinks;
}
export function SafeLink({ href, children }: LinkProps) {
  return safeHref(href) !== undefined ? (
    <a href={href} target="_blank" rel="noopener noreferrer">
      {children}
    </a>
  ) : (
    <span>{children}</span>
  );
}
/**
 * Markdown on UIKit ChatMarkdown (Semi MarkdownRender + CodeBlock, lazy Mermaid).
 * 基于 UIKit ChatMarkdown 的 Markdown 渲染。
 */
export function Markdown({ text, streaming = false, Link = SafeLink, protocolLinks }: MarkdownProps) {
  const code = /(```|~~~)/.test(text);
  return (
    <div className="axc-md">
      <ChatMarkdown text={text} streaming={streaming} Link={Link} protocolLinks={protocolLinks} />
      {code && (
        <details className="axc-md-source">
          <summary>
            <Typography.Text type="tertiary" size="small">
              查看 Markdown 源码
            </Typography.Text>
          </summary>
          <pre>{text}</pre>
        </details>
      )}
    </div>
  );
}
