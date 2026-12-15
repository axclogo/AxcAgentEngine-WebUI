import { it, expect } from 'vitest';
import { render, screen } from '@testing-library/react';
import { Markdown, SafeLink, type LinkProps } from '../src/markdown';
it('supports Chinese, tables, inline links and authorized business links', async () => {
  render(
    <Markdown
      text={
        '中文\n\n|标题|值|\n|---|---|\n|甲|乙|\n\n[引用](https://example.com)\n\n[业务](https://example.com/entities/2)'
      }
      Link={({ href, children }) => <button data-href={href}>{children}</button>}
    />,
  );
  expect(await screen.findByText('中文')).toBeTruthy();
  expect(screen.getByRole('grid')).toBeTruthy();
  expect((await screen.findByText('引用')).getAttribute('data-href')).toMatch(/^https:\/\/example\.com\/?$/);
  expect(screen.getByText('业务').getAttribute('data-href')).toContain('https://example.com/entities/');
});
it('custom protocol links reach protocolLinks with the raw href and never the URL Link', async () => {
  const urls: string[] = [];
  const Link = ({ href, children }: LinkProps) => (urls.push(href), (<a href={href}>{children}</a>));
  const protocolLinks = {
    'raven-ref': ({ href, children }: LinkProps) => <button data-href={href}>{children}</button>,
  };
  const view = render(
    <Markdown
      text={'[实体](raven-ref:entity/42) [网页](https://example.com)'}
      Link={Link}
      protocolLinks={protocolLinks}
    />,
  );
  expect((await screen.findByRole('button', { name: '实体' })).getAttribute('data-href')).toBe(
    'raven-ref:entity/42',
  );
  expect(urls.every((href) => href.startsWith('https://'))).toBe(true);
  view.unmount();
  // Without a registered component the protocol stays plain text. / 未注册时协议链接只显示文字。
  render(<Markdown text={'[实体](raven-ref:entity/42)'} Link={Link} />);
  expect((await screen.findByText('实体')).closest('a, button')).toBeNull();
});
it('unsafe links retain text and unopened fences retain source', () => {
  const view = render(
    <>
      <SafeLink href="javascript:alert(1)">禁止</SafeLink>
      <SafeLink href="https://example.com">正常</SafeLink>
      <Markdown text={'```ts\nconst 中文 = 1;'} streaming />
    </>,
  );
  expect(screen.getByText('禁止').tagName).toBe('SPAN');
  expect(screen.getByText('正常').tagName).toBe('A');
  expect(screen.getByText('查看 Markdown 源码')).toBeTruthy();
  view.unmount();
});
it('lazy Mermaid renderer exposes parse failure with original source', async () => {
  const view = render(<Markdown text={'```mermaid\nnot-a-diagram\n```'} />);
  await screen.findByRole('button', { name: /重试/ }, { timeout: 15000 });
  expect(screen.getAllByText(/not-a-diagram/).length).toBeGreaterThan(0);
  view.unmount();
});
it('resolves reference definitions across blocks and retains unsafe-link filtering', async () => {
  render(
    <Markdown
      text={
        '[正常][safe]\n\n[危险][unsafe]\n\n[safe]: https://example.com/report\n[unsafe]: javascript:alert(1)'
      }
    />,
  );
  expect((await screen.findByRole('link', { name: '正常' })).getAttribute('href')).toBe(
    'https://example.com/report',
  );
  expect(screen.queryByRole('link', { name: '危险' })).toBeNull();
  expect(screen.getByText('危险')).toBeTruthy();
});
