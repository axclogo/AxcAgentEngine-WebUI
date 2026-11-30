// Validate host output against the frontend protocol schemas (used by tests/test_contract.py).
// 用前端协议 schema 校验宿主输出（供 tests/test_contract.py 使用）。
import { readFileSync } from 'node:fs';
import { eventSchema, snapshotSchema } from '../src/core';

const { snapshots, events } = JSON.parse(readFileSync(process.argv[2], 'utf8')) as {
  snapshots: unknown[];
  events: unknown[];
};
const failures: string[] = [];
snapshots.forEach((s, i) => {
  const r = snapshotSchema.safeParse(s);
  if (!r.success) failures.push(`snapshot ${i}: ${JSON.stringify(r.error.issues)}`);
});
events.forEach((e, i) => {
  const r = eventSchema.safeParse(e);
  if (!r.success) failures.push(`event ${i}: ${JSON.stringify(r.error.issues)}`);
});
if (failures.length) {
  console.error(failures.join('\n'));
  process.exit(1);
}
console.log(`ok ${snapshots.length} snapshots, ${events.length} events`);
