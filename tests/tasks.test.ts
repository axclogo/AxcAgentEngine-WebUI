import { describe, expect, it, vi } from 'vitest';
import {
  createTaskClient,
  mergeTasks,
  mergeTaskEvents,
  taskLabel,
  taskTree,
  TaskRequestError,
  type ProjectTask,
  type ProjectEvent,
} from '../src/tasks';
const task = (status: ProjectTask['status'], version = 1, current = true) =>
  ({
    contract: {
      task_id: 'a',
      agent_name: 'worker',
      objective: 'test',
      parent_task_id: null,
      requirements: [],
      output_schema: {},
      constraints: [],
      checks: [],
      policy: { required_input_bytes: 64000 },
    },
    purpose: 'engineering',
    reason: '',
    requirements: [],
    attempts: [],
    status,
    state_version: version,
    current,
    latest_requirements: [],
  }) as ProjectTask;
const event = (id: string, seq: number) => ({ task_id: id, sequence: seq }) as ProjectEvent;
describe('authoritative task projection', () => {
  it('never equates a candidate, stream end or blocked state with acceptance', () => {
    expect(taskLabel(task('submitted'))).toContain('待验收');
    expect(taskLabel(task('verifying'))).toContain('验收中');
    expect(taskLabel(task('blocked'))).toBe('需要核对');
    expect(taskLabel(task('cancel_requested'))).toContain('等待结算');
    expect(taskLabel(task('accepted', 1, false))).toContain('不代表当前交付');
    expect(taskLabel(task('accepted'))).toBe('已配置验收通过');
  });
  it('prevents stale task snapshots from rolling back state', () => {
    expect(mergeTasks([task('accepted', 5)], [task('running', 2)])[0].status).toBe('accepted');
    expect(mergeTasks([task('accepted', 5)], [task('accepted', 5, false)])[0].current).toBe(false);
    expect(mergeTasks([task('accepted', 5, false)], [task('accepted', 5, true)])[0].current).toBe(false);
  });
  it('orders all descendants from structured ancestry', () => {
    const root = task('running');
    const child = { ...task('ready'), contract: { ...root.contract, task_id: 'child', parent_task_id: 'a' } };
    const leaf = {
      ...task('ready'),
      contract: { ...root.contract, task_id: 'leaf', parent_task_id: 'child' },
    };
    expect(taskTree([leaf, root, child]).map((row) => [row.task.contract.task_id, row.depth])).toEqual([
      ['a', 0],
      ['child', 1],
      ['leaf', 2],
    ]);
  });
  it('isolates cursors by task and deduplicates replayed events', () => {
    expect(
      mergeTaskEvents([event('a', 2)], [event('a', 1), event('a', 2), event('b', 99)], 'a').map(
        (e) => e.sequence,
      ),
    ).toEqual([1, 2]);
  });
  it('preserves TaskError codes and never retries mutations', async () => {
    const fetcher = vi.fn().mockResolvedValue(
      new Response(JSON.stringify({ code: 'revision_conflict', error: 'stale', retryable: false }), {
        status: 409,
      }),
    );
    const client = createTaskClient({ fetch: fetcher });
    await expect(client.cancel('a', 17)).rejects.toMatchObject({ status: 409, code: 'revision_conflict' });
    expect(fetcher).toHaveBeenCalledTimes(1);
    expect(JSON.parse(fetcher.mock.calls[0][1].body).expected_version).toBe(17);
  });
  it('sends the same logical key on an explicit retry', async () => {
    const fetcher = vi.fn().mockRejectedValue(new TypeError('network disconnected'));
    const client = createTaskClient({ fetch: fetcher });
    const payload = { idempotency_key: 'once', source_text: '原文' };
    await expect(client.create(payload)).rejects.toThrow('network');
    await expect(client.create(payload)).rejects.toThrow('network');
    expect(fetcher.mock.calls.map((c) => c[1].body)).toEqual([
      JSON.stringify(payload),
      JSON.stringify(payload),
    ]);
    expect(TaskRequestError.prototype).toBeInstanceOf(Error);
  });
});

it('preserves requirement accountability and artifact provenance at the HTTP DTO boundary', async () => {
  const { taskSchema } = await import('../src/tasks');
  const wire = {
    ...task('failed'),
    contract: { ...task('failed').contract, dependencies: ['child'], inputs: [], parent_attempt_id: null },
    attempts: [
      {
        attempt_id: 'a',
        run_id: 'r',
        session_id: 's',
        settlement: 'known',
        error: '',
        result: {
          task_id: 'a',
          attempt_id: 'a',
          contract_hash: 'contract-hash',
          output: 42,
          completed_requirements: ['R01'],
          unfulfilled_requirements: ['R02'],
          artifacts: [
            {
              artifact_id: 'id',
              media_type: 'text/plain',
              size: 3,
              content_hash: 'sha256',
              producer_task_id: 'child',
              producer_attempt_id: 'child-attempt',
              scope_id: 'local-project',
            },
          ],
        },
        verifications: [
          {
            check_id: 'business',
            verifier_id: 'check',
            passed: false,
            detail: 'R02 unmet',
            contract_hash: 'contract-hash',
            result_hash: 'result-hash',
            evidence: [],
          },
        ],
      },
    ],
  };
  expect(taskSchema.parse(wire)).toEqual(wire);
});

it('retains every public field from a real host trace, including protocol and dependency metadata', async () => {
  const { readFileSync } = await import('node:fs');
  const { taskSchema } = await import('../src/tasks');
  const records = JSON.parse(readFileSync('tests/fixtures/a2a_loss/public-records.json', 'utf8'));
  for (const record of records) expect(taskSchema.parse(record)).toEqual(record);
});
