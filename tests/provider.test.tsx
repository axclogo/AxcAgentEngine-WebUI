import { afterEach, expect, it } from 'vitest';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { LocaleConsumer, Select } from '@douyinfe/semi-ui';
import zh_CN from '@douyinfe/semi-ui/lib/es/locale/source/zh_CN';
import { StudioProvider } from '../src/provider';
import { fixtureHost } from './fixtures';

afterEach(() => document.body.removeAttribute('theme-mode'));

it('keeps Semi theme ownership with the host and never mutates document.body', () => {
  document.body.setAttribute('theme-mode', 'dark');
  const { host } = fixtureHost();
  const view = render(
    <StudioProvider client={host} theme="light">
      <span>embedded surface</span>
    </StudioProvider>,
  );
  const root = view.container.querySelector('.axc-root')!;
  expect(root.getAttribute('data-theme')).toBe('light');
  expect(root.classList.contains('semi-always-dark')).toBe(false);
  expect(document.body.getAttribute('theme-mode')).toBe('dark');

  view.rerender(
    <StudioProvider client={host} theme="dark">
      <span>embedded surface</span>
    </StudioProvider>,
  );
  expect(root.getAttribute('data-theme')).toBe('dark');
  expect(root.classList.contains('semi-always-dark')).toBe(true);
  expect(document.body.getAttribute('theme-mode')).toBe('dark');

  view.unmount();
  expect(document.body.getAttribute('theme-mode')).toBe('dark');
  expect(screen.queryByText('embedded surface')).toBeNull();
});

it('renders Semi popups in the viewport layer inside the root, beside fixed drawers and dialogs', async () => {
  const { host } = fixtureHost();
  const view = render(
    <StudioProvider client={host} theme="dark">
      <Select optionList={[{ value: 'pass', label: '通过' }]} />
    </StudioProvider>,
  );
  fireEvent.click(screen.getByRole('combobox'));
  // jsdom never positions the popup, so Semi keeps it hidden from role queries. / jsdom 不定位浮层，按选择器查找。
  const option = await waitFor(() => document.querySelector('[role="option"]')!);
  const layer = option.closest('.axc-popup-layer')!;
  expect(layer).toBeTruthy();
  // Inside the root, so local dark mode and SDK styles still reach popups. / 位于根节点内，局部暗色与 SDK 样式仍作用于浮层。
  expect(layer.parentElement).toBe(view.container.querySelector('.axc-root.semi-always-dark'));
});
it('injects the host Semi locale without installing a global locale', () => {
  const { host } = fixtureHost();
  const locale = { ...zh_CN, code: 'en-US' };
  render(
    <StudioProvider client={host} locale={locale}>
      <LocaleConsumer>
        {(_componentLocale, code) => <span data-testid="locale-code">{code}</span>}
      </LocaleConsumer>
    </StudioProvider>,
  );
  expect(screen.getByTestId('locale-code').textContent).toBe('en-US');
});
