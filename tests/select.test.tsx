import { it, expect, vi } from 'vitest';
import { render, screen, fireEvent } from '@testing-library/react';
import { Combobox, MultiCombobox } from '../src/select';

it('single select refreshes options inside an existing source after async data changes', async () => {
  const onChange = vi.fn();
  const old = { value: 'old', label: '已有 Agent' };
  const view = (options: { value: string; label: string }[]) => (
    <Combobox aria-label="Agent" value="old" onChange={onChange} groups={[{ label: 'Agent', options }]} />
  );
  const { rerender } = render(view([old]));
  fireEvent.click(screen.getByRole('combobox', { name: 'Agent' }));
  expect(await screen.findByRole('option', { name: /已有 Agent/ })).toBeTruthy();
  rerender(
    view([
      { ...old, label: '已改名 Agent' },
      { value: 'new', label: '新建 Agent' },
    ]),
  );
  expect(await screen.findByRole('option', { name: /已改名 Agent/ })).toBeTruthy();
  fireEvent.click(await screen.findByRole('option', { name: /新建 Agent/ }));
  expect(onChange).toHaveBeenCalledWith('new');
});

it('the search input inside a filterable select is named after the select', () => {
  render(<MultiCombobox aria-label="知识库" value={[]} onChange={vi.fn()} options={[{ value: 'kb', label: '库' }]} />);
  expect(screen.getByRole('textbox', { name: '知识库' })).toBeTruthy();
});
it('multi select refreshes labels when option ids stay the same', async () => {
  const view = (label: string) => (
    <MultiCombobox aria-label="知识库" value={[]} onChange={vi.fn()} options={[{ value: 'kb', label }]} />
  );
  const { rerender } = render(view('旧知识库'));
  fireEvent.click(screen.getByRole('combobox', { name: '知识库' }));
  expect(await screen.findByRole('option', { name: /旧知识库/ })).toBeTruthy();
  rerender(view('新知识库'));
  expect(await screen.findByRole('option', { name: /新知识库/ })).toBeTruthy();
  expect(screen.queryByRole('option', { name: /旧知识库/ })).toBeNull();
});
