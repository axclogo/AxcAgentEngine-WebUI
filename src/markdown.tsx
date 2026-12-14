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
export interface MarkdownProps {
  text: string;
  streaming?: boolean;
  Link?: ComponentType<LinkProps>;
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
export function Markdown({ text, streaming = false, Link = SafeLink }: MarkdownProps) {
  const code = /(```|~~~)/.test(text);
  return (
    <div className="axc-md">
      <ChatMarkdown text={text} streaming={streaming} Link={Link} />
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
