import { expect, it, vi } from 'vitest';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { TaskWorkspace } from '../src/studio/tasks';
import { TaskRequestError, type TaskClient, type ProjectTask } from '../src/tasks';
import { fixtureHost, studio } from './fixtures';

it('renders model output, verifier errors and artifact previews as untrusted text', async () => {
  sessionStorage.clear();
  const payload = '<img src=x onerror="window.taskXss=1">';
  const requirement = { requirement_id: 'R', revision: 1, source_text: payload, constraints: [] };
  const record: ProjectTask = {
    contract: {
      task_id: 'root',
      agent_name: 'worker',
      objective: 'malicious task',
      parent_task_id: null,
      requirements: [{ requirement_id: 'R', revision: 1 }],
      output_schema: { type: 'string' },
      constraints: [],
      checks: [{ verifier_id: 'expected_result', rule: { expected: 'safe' } }],
      policy: { required_input_bytes: 64000 },
    },
    purpose: 'engineering',
    status: 'failed',
    state_version: 6,
    current: true,
    reason: payload,
    requirements: [requirement],
    latest_requirements: [requirement],
    attempts: [
      {
        attempt_id: 'a',
        run_id: 'r',
        session_id: 's',
        settlement: 'known',
        error: payload,
        result: {
          output: payload,
          artifacts: [
            {
              artifact_id: 'artifact',
              media_type: 'text/html',
              size: 40,
              content_hash: 'hash',
              producer_task_id: 'child',
              producer_attempt_id: 'child-attempt',
            },
          ],
          completed_requirements: [],
          unfulfilled_requirements: ['R'],
        },
        verifications: [{ check_id: 'business', passed: false, detail: payload }],
      },
    ],
  };
  const api: TaskClient = {
    session: vi.fn(async () => {}),
    health: vi.fn(async () => ({ running: true, error: '' })),
    list: vi.fn(async () => [record]),
    events: vi.fn(async () => []),
    create: vi.fn(),
    cancel: vi.fn(),
    revise: vi.fn(),
    artifact: vi.fn(async () => '<script>window.taskXss=1</script>'),
  };
  const host = { ...fixtureHost().host, agents: { list: vi.fn(async () => []) } };
  const view = render(<TaskWorkspace api={api} />, { wrapper: studio(host) });
  fireEvent.click(await screen.findByRole('button', { name: /malicious task/ }));
  expect(screen.getByLabelText('候选需求交代').textContent).toContain('Agent 报告未完成：R');
  expect(screen.getByText(/完整候选、产物来源与验收证据/)).toBeTruthy();
  fireEvent.click(screen.getByRole('button', { name: /查看产物/ }));
  const preview = await screen.findByLabelText('产物预览');
  expect(preview.textContent).toBe('<script>window.taskXss=1</script>');
  expect(view.container.querySelector('img, script')).toBeNull();
  expect((window as unknown as Record<string, unknown>).taskXss).toBeUndefined();
  await waitFor(() =>
    expect(screen.getByRole('button', { name: /查看产物/ }).hasAttribute('disabled')).toBe(false),
  );
  vi.mocked(api.artifact).mockRejectedValue(new TaskRequestError(403, 'forbidden', payload));
  fireEvent.click(screen.getByRole('button', { name: /查看产物/ }));
  const alert = await screen.findByRole('alert');
  expect(alert.textContent).toContain('forbidden');
  expect(alert.querySelector('img, script')).toBeNull();
  view.unmount();
  expect(api.cancel).not.toHaveBeenCalled();
  expect(api.create).not.toHaveBeenCalled();
});
it('shows engine reason codes in Chinese and shortens long ids with copy', async () => {
  sessionStorage.clear();
  const long = 'e7f101553b06db0009f81acb0081dd2249f77d24bb98f05efdf2d7bba6c197e4';
  const requirement = { requirement_id: 'R', revision: 1, source_text: 'add', constraints: [] };
  const base = {
    agent_name: 'worker',
    requirements: [{ requirement_id: 'R', revision: 1 }],
    output_schema: { type: 'string' },
    constraints: [],
    checks: [],
    policy: { required_input_bytes: 64000 },
  };
  const task = (id: string, parent: string | null, objective: string, reason: string): ProjectTask => ({
    contract: { ...base, task_id: id, parent_task_id: parent, objective },
    purpose: 'engineering',
    status: 'accepted',
    state_version: 2,
    current: true,
    reason,
    requirements: [requirement],
    latest_requirements: [requirement],
    attempts: [
      {
        attempt_id: long,
        run_id: 'run',
        session_id: 'session',
        settlement: 'known',
        error: '',
        result: null,
        verifications: [],
      },
    ],
  });
  const writeText = vi.fn(async () => {});
  Object.assign(navigator, { clipboard: { writeText } });
  const api: TaskClient = {
    session: vi.fn(async () => {}),
    health: vi.fn(async () => ({ running: true, error: '' })),
    list: vi.fn(async () => [
      task(long, null, 'root task', 'verified'),
      task('child', long, 'child task', '自由原因'),
    ]),
    events: vi.fn(async () => []),
    create: vi.fn(),
    cancel: vi.fn(),
    revise: vi.fn(),
    artifact: vi.fn(),
  };
  const host = { ...fixtureHost().host, agents: { list: vi.fn(async () => []) } };
  render(<TaskWorkspace api={api} />, { wrapper: studio(host) });
  const child = await screen.findByRole('button', { name: /child task/ });
  expect(child.textContent).toContain('父任务 e7f101553b06…');
  expect(child.textContent).not.toContain(long);
  fireEvent.click(child);
  expect(screen.getByText('自由原因')).toBeTruthy();
  fireEvent.click(screen.getByRole('button', { name: /root task/ }));
  expect(screen.getByText('验收检查全部通过')).toBeTruthy();
  expect(screen.queryByText('verified')).toBeNull();
  expect(screen.getAllByTitle(long).length).toBeGreaterThan(0);
  fireEvent.click(screen.getByRole('button', { name: '复制任务 ID' }));
  await waitFor(() => expect(writeText).toHaveBeenCalledWith(long));
  expect(screen.getByText('run')).toBeTruthy();
  expect(screen.getByText(/效果结算：效果已确定/)).toBeTruthy();
});
