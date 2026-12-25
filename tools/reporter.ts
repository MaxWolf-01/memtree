import type { TestEvent } from 'node:test/reporters';

/** One `ERROR` line per failed test, naming it and the reason, and one line of counts. */
export default async function* (events: AsyncIterable<TestEvent>) {
  let passed = 0, failed = 0;
  for await (const { type, data } of events) {
    if (type === 'test:pass') passed++;
    if (type !== 'test:fail') continue;
    failed++;
    const { cause, message } = data.details.error as Error & { cause?: unknown };
    const reason = cause instanceof Error ? cause.message : String(cause ?? message);
    yield `ERROR ${data.name}: ${reason.split('\n', 1)[0]}\n`;
  }
  yield `${passed} passed, ${failed} failed; every line of the run is in .test.log\n`;
}
