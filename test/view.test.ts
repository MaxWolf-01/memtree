import assert from 'node:assert/strict';
import { mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { mock, test } from 'node:test';
import { end, readMemory, start, type Memory, type Part } from '../src/index.ts';
import { hostOf, long, open, parts, scratch, settled, type Asked } from './support.ts';

const HOW = ['when needed', 'at once'] as const;
const tiles = (view: readonly Part[], total: number) => {
  assert.deepEqual([0, ...view.map(end)], [...view.map(start), total], 'the lines tile the log');
};
const measured = (memory: Memory<never> | Memory<'user' | 'talk' | 'tool' | 'echo'>) => Buffer.byteLength(memory.render());

for (const merges of HOW) test(`merges ${merges}: the view merges in batches from its budget down to half, and between them only grows at its end`, async t => {
  const memory = open(t, hostOf(scratch(t), () => 'x'.repeat(300), { budget: 6000, merges }));
  assert.equal(memory.status.viewBytes, measured(memory), 'of an empty view too');
  let batches = 0, before: number[][] = [];
  for (let i = 0; i < 120; i++) {
    memory.append({ kind: 'user', text: long(i) }); await memory.idle();
    const now = parts(memory), size = measured(memory);
    tiles(memory.view, i + 1);
    assert.equal(memory.status.viewBytes, size);
    assert.ok(size <= 6000, `${size} bytes`);
    if (JSON.stringify(now.slice(0, before.length)) !== JSON.stringify(before)) { batches++; assert.ok(size <= 3000 + 320, `a batch ends near half, not at ${size}`); }
    else assert.equal(now.length, before.length + 1);
    before = now;
  }
  assert.ok(batches >= 5 && batches <= 15, `${batches} batches`);
});

test('merged when needed, a chat within its budget pays for no merge; at once, every pair is merged', async t => {
  const written = async (merges: typeof HOW[number]) => {
    let calls = 0;
    const memory = open(t, hostOf(scratch(t), ({ part }) => { calls += part.l ? 1 : 0; return 'x'.repeat(400); }, { merges }));
    for (let i = 0; i < 16; i++) memory.append({ kind: 'user', text: long(i) });
    await memory.idle();
    assert.deepEqual([memory.status.done, memory.status.total], [0, 0], 'nothing is owed');
    return calls;
  };
  assert.equal(await written('when needed'), 0);
  assert.equal(await written('at once'), 15);
});

test("merged when needed, a new message's line is written ahead of a batch of merges", async t => {
  const directory = scratch(t), first = open(t, hostOf(directory, () => 'x'.repeat(400), { budget: 1_000_000 }));
  for (let i = 0; i < 40; i++) first.append({ kind: 'user', text: long(i) });
  await first.idle(); await first.close();
  const started: number[] = [];
  const memory = open(t, hostOf(directory, ({ part }) => { started.push(part.l); return 'x'.repeat(400); }, { budget: 10_000 }));
  memory.append({ kind: 'user', text: long(40) });
  await memory.idle();
  assert.equal(started[0], 0);
  assert.ok(started.length > 8 && measured(memory) <= 10_000);
});

test('a memory that lost its whole tree writes it again, and its view comes back within the budget', async t => {
  const directory = scratch(t), host = () => hostOf(directory, () => 'x'.repeat(200), { budget: 1500 });
  mkdirSync(join(directory, 'main'));
  writeFileSync(join(directory, 'main', '2026-01-01.jsonl'), Array.from({ length: 40 }, (_, i) => `${JSON.stringify({ i, kind: 'user', text: long(i), date: '2026-01-01T00:00:00Z' })}\n`).join(''));
  const memory = open(t, host()); await memory.idle();
  assert.ok(measured(memory) <= 1500, `${measured(memory)} bytes`); tiles(memory.view, 40);
  assert.equal(memory.status.done, memory.status.total);
});

for (const [budget, line, merge] of [[1500, 400, 100], [1500, 400, 400], [3000, 400, 400]])
  test(`a batch takes in the messages that came while it was written: a budget of ${budget}, lines of ${line} bytes and merges of ${merge}`, async t => {
    const answers: (() => void)[] = [];
    const memory = open(t, hostOf(scratch(t), ({ part }) => new Promise<string>(resolve => { answers.push(() => resolve('x'.repeat(part.l ? merge : line))); }), { budget }));
    const answer = async (count: number) => { for (let k = 0; k < count; k++) { await settled(); if (!answers.length) return; answers.shift()!(); } };
    for (let i = 0; i < 12; i++) memory.append({ kind: 'user', text: long(i) });
    await answer(12);
    for (let i = 12; i < 32; i++) memory.append({ kind: 'user', text: long(i) });
    await answer(Infinity); await memory.idle(); tiles(memory.view, 32);
    assert.ok(measured(memory) <= budget / 2, `${measured(memory)} bytes`);
  });

test("merged at once, up to 8 lines are written at a time, in the order their contexts end", async t => {
  const started: string[] = [], release: (() => void)[] = [];
  const memory = open(t, hostOf(scratch(t), ({ part }) => new Promise<string>(resolve => { started.push(`${part.l}:${part.i}`); release.push(() => resolve('x'.repeat(400))); }), { merges: 'at once' }));
  // The first line warms the cache the others wait for.
  memory.append({ kind: 'user', text: long(0) }); await settled(); release[0](); await memory.idle();
  for (let i = 1; i <= 12; i++) memory.append({ kind: 'user', text: long(i) });
  await settled(); assert.equal(started.length, 1 + 8);
  for (let k = 1; k < release.length; k++) { release[k](); await settled(); }
  assert.equal(started.join(' '), '0:0 0:1 0:2 0:3 0:4 0:5 0:6 0:7 0:8 1:0 0:9 1:1 0:10 1:2 0:11 1:3 0:12 1:4 2:0 1:5 2:1 2:2 3:0');

  // Two lines answered together leave room for the message after them and for their merge, which ends where its context does.
  started.length = release.length = 0;
  const tied = open(t, hostOf(scratch(t), ({ part }) => new Promise<string>(resolve => { started.push(`${part.l}:${part.i}`); release.push(() => resolve('x'.repeat(400))); }), { merges: 'at once' }));
  tied.append({ kind: 'user', text: long(0) }); await settled(); release[0](); await tied.idle();
  tied.append({ kind: 'user', text: long(1) }); await settled(); release[1](); await settled(); release[2](); await tied.idle();
  for (let i = 2; i <= 12; i++) tied.append({ kind: 'user', text: long(i) });
  await settled(); started.length = 0; release.at(-1)!(); release.at(-2)!(); await settled();
  assert.deepEqual(started, ['1:4', '0:10']);
});

test('a saved view is taken as it is, and worked out again only where it does not tile the log', async t => {
  const directory = scratch(t), warnings: string[] = [], host = () => hostOf(directory, () => 'x'.repeat(300), { budget: 3000, merges: 'at once', warn: text => warnings.push(text) });
  const first = open(t, host());
  for (let i = 0; i < 16; i++) { first.append({ kind: 'user', text: long(i) }); await first.idle(); }
  const live = parts(first); await first.close();
  const second = open(t, host()); assert.deepEqual(parts(second), live); await second.close();
  const saved = [[3, 0], [2, 2], [0, 12], [0, 13], [0, 14], [0, 15]], view = join(directory, 'view.json');
  for (const shape of [saved, { parts: saved, merging: false, compaction: { parts: saved, merging: false } }]) {
    writeFileSync(view, JSON.stringify(shape));
    const memory = open(t, host());
    assert.deepEqual(parts(memory), saved, 'not one it would work out itself');
    await memory.idle(); await memory.close();
    assert.deepEqual(JSON.parse(readFileSync(view, 'utf8')), saved, 'saved as the bare list');
  }
  assert.deepEqual(warnings, []);
  for (const broken of ['[[0,0],[0,2]]', '{"version":9}', '[[0,0]', '[[5,0]]', '[[0.5,0]]', '[7]']) {
    writeFileSync(view, broken); warnings.length = 0;
    const memory = open(t, host());
    assert.match(warnings.join(), /Worked the view out again/, broken);
    tiles(memory.view, 16); await memory.close();
  }
});

for (const merges of HOW) test(`merges ${merges}: a memory reopened at any time shows summaries the same views as one that never closed`, async t => {
  const run = async (reopen: boolean) => {
    const directory = scratch(t), views: string[] = [], host = () => hostOf(directory, ({ view }) => { views.push(view); return 'x'.repeat(300); }, { budget: 16_000, merges });
    let memory = open(t, host());
    for (let i = 0; i < 70; i++) {
      if (reopen && i % 9 === 4) { await memory.close(); memory = open(t, host()); }
      memory.append({ kind: 'user', text: long(i) }); await memory.idle();
    }
    assert.ok(memory.view.some(p => p.l > 0));
    // Which of the merges written together goes first depends on what the process knows to be cached.
    return views.sort();
  };
  assert.deepEqual(await run(true), await run(false));
});

test("summaries read a view of their own, a quarter of the budget at most, that ends before their message", async t => {
  const views: Asked[] = [], memory = open(t, hostOf(scratch(t), asked => { views.push(asked); return 'x'.repeat(400); }, { budget: 32_000 }));
  for (let i = 0; i < 200; i++) { memory.append({ kind: 'user', text: long(i) }); await memory.idle(); }
  const rows = (view: string) => view.split('\n').slice(1, -1).filter(Boolean).map(line => /^(\d+)\+(\d+)\|x+$/.exec(line)!.slice(1).map(Number));
  for (const { view, part } of views.filter(({ part }) => !part.l)) {
    assert.ok(Buffer.byteLength(view) <= 8000 + 420, `${Buffer.byteLength(view)} bytes`);
    assert.equal(rows(view).reduce((at, [id, n]) => { assert.equal(id, at); return id + n; }, 0), part.i);
  }
  const merge = views.find(({ part }) => part.l)!;
  assert.ok(rows(merge.view).every(([id, n]) => id + n <= end(merge.part)));
  assert.ok(measured(memory) > 8000);
});

test('a turn waits for the lines of what was logged before it, and for nothing after', async t => {
  const release = new Map<number, () => void>();
  const memory = open(t, hostOf(scratch(t), ({ part }) => new Promise<string>(resolve => { release.set(part.i, () => resolve(`line ${part.i}`)); })));
  memory.append({ kind: 'user', text: long(0) });
  let view: string | undefined;
  const turn = memory.turn().then(({ view: blocks, missing }) => { view = blocks.join(''); return missing; });
  memory.append({ kind: 'talk', text: long(1) });
  await settled(); assert.equal(view, undefined);
  release.get(0)!();
  assert.equal(await turn, 1);
  assert.equal(view, '<chat>\n0+1|line 0\n1+1|(not summarized yet: zoom it)\n</chat>');
});

test('no turn waits for another: with one still running, a second reads what the first has logged so far', async t => {
  const answer = Promise.withResolvers<string>(), memory = open(t, hostOf(scratch(t), ({ part }) => part.i ? `line ${part.i}` : answer.promise));
  const question = memory.append({ kind: 'user', text: long('algebra') });
  const first = await memory.turn({ carries: [question] });
  assert.deepEqual(first.view, ['<chat>\n\n</chat>'], 'it waits for no line of what it carries');
  answer.resolve('line 0');
  memory.append({ kind: 'tool', text: long('read') });
  // The first turn never ends.
  const other = memory.append({ kind: 'user', text: 'biology' });
  const second = await memory.turn({ carries: [other] });
  assert.deepEqual([second.view.join(''), second.missing], ['<chat>\n0+1|line 0\n1+1|line 1\n</chat>', 0], "the first turn's messages, not its own");
  assert.match((await memory.turn()).view.join(''), /^2\+1\|user: biology$/m, 'a later turn has it in its view');
});

test('a turn goes on without a line that failed, and the line comes once the model is back', async t => {
  mock.timers.enable({ apis: ['Date', 'setTimeout'], now: 0 }); t.after(() => mock.timers.reset());
  let down = true;
  const memory = open(t, hostOf(scratch(t), () => { if (down) throw new Error('overloaded'); return 'a line'; }));
  for (let i = 0; i < 12; i++) memory.append({ kind: 'user', text: long(i) });
  const { view, missing } = await memory.turn();
  assert.equal(missing, 12); assert.match(view.join(''), /^11\+1\|\(not summarized yet: zoom it\)$/m);
  assert.deepEqual([memory.status.failing, memory.status.error, memory.status.retryAt], [12, 'overloaded', new Date(10_000)]);
  down = false; mock.timers.tick(10_000);
  await memory.idle();
  assert.deepEqual([(await memory.turn()).missing, memory.status.failing, memory.status.error, memory.status.retryAt], [0, 0, undefined, undefined]);
});

test('a wait ends when its signal aborts or the memory closes', async t => {
  const memory = open(t, hostOf(scratch(t), () => new Promise<never>(() => {}))), cancel = new AbortController();
  memory.append({ kind: 'user', text: long(0) });
  const turns = [memory.turn({ signal: cancel.signal }), memory.turn()].map(turn => turn.catch((error: Error) => error.message));
  cancel.abort();
  assert.match(String(await turns[0]), /cancelled/);
  await Promise.race([memory.close(), settled()]);
  assert.match(String(await turns[1]), /cancelled/);
});

test('progress counts against the largest backlog since it was last empty, and the host hears of lines and changes', async t => {
  const lines: string[] = [], release: (() => void)[] = [];
  let changes = 0;
  const memory = open(t, hostOf(scratch(t), ({ part }) => new Promise<string>(resolve => { release.push(() => resolve(`line ${part.i}`)); }), {
    onLine: ({ l, i }, text) => { lines.push(`${l}:${i} ${text}`); if (i === 1) throw new Error("the host's own fault"); }, onChange: () => { changes++; } }));
  for (let i = 0; i < 3; i++) memory.append({ kind: 'user', text: long(i) });
  await settled();
  const { done, total } = memory.status; assert.deepEqual([done, total], [0, 3]);
  release[1](); await settled();
  assert.deepEqual([memory.status.done, memory.status.total, memory.status.failing], [1, 3, 0]);
  const before = changes; release[0](); release[2](); await memory.idle();
  assert.ok(changes > before);
  assert.deepEqual([memory.status.done, memory.status.total], [0, 0]);
  assert.deepEqual(lines, ['0:1 line 1', '0:0 line 0', '0:2 line 2']);
});

test('a host that fails at the news of a change loses no message and logs none twice', async t => {
  const warnings: string[] = [], memory = open(t, hostOf(scratch(t), undefined, { onChange: () => { throw new Error('the page is gone'); }, warn: text => warnings.push(text) }));
  assert.equal(memory.append({ kind: 'user', text: long(0) }), 0); await memory.idle();
  assert.equal(memory.line({ l: 0, i: 0 }), 'a line'); assert.match(warnings[0], /the page is gone/);
});

test('a view that cannot be saved only warns', async t => {
  const directory = scratch(t), said = t.mock.method(console, 'error', () => {}); mkdirSync(join(directory, 'view.json', 'in the way'), { recursive: true });
  const memory = open(t, hostOf(directory, () => 'x'.repeat(300), { budget: 3000, warn: undefined }));
  for (let i = 0; i < 16; i++) memory.append({ kind: 'user', text: long(i) });
  await memory.idle();
  assert.equal(memory.entries.length, 16); assert.match(said.mock.calls.map(call => String(call.arguments[0])).join('\n'), /Could not save the view/, 'on stderr, where the host names no other place');
});

test('a reader shows the view of the memory that is held, writes nothing, and folds it to any size', async t => {
  const directory = scratch(t), host = hostOf(directory, ({ part }) => part.l || part.i < 40 ? `${part.l}:${part.i} ${'x'.repeat(200)}` : new Promise<never>(() => {}), { budget: 6000, merges: 'at once' });
  const memory = open(t, host);
  for (let i = 0; i < 40; i++) memory.append({ kind: 'user', text: long(i) });
  await memory.idle();
  let release = () => {};
  const held = open(t, { ...hostOf(scratch(t), () => new Promise<string>(resolve => { release = () => resolve('late'); })) });
  held.append({ kind: 'user', text: 'short' }); held.append({ kind: 'user', text: long(1) }); await settled();
  assert.equal(held.fold(1000), '0+1|user: short', 'a line not written yet is left out'); release();

  // The view has grown since it was saved, and a line is still owed.
  memory.append({ kind: 'user', text: long(40) }); await settled();
  const files = () => readdirSync(directory, { recursive: true, withFileTypes: true }).filter(file => file.isFile()).map(file => [file.name, readFileSync(join(file.parentPath, file.name), 'utf8')]), before = files();
  assert.notDeepEqual(JSON.parse(readFileSync(join(directory, 'view.json'), 'utf8')), parts(memory));
  let asked = 0;
  const reader = readMemory({ ...host, model: async () => { asked++; return { text: 'x' }; } } as typeof host);
  assert.equal(reader.render(), memory.render());
  assert.equal((await reader.turn()).missing, 1);
  // @ts-expect-error: a reader has none.
  assert.throws(() => reader.append({ kind: 'user', text: 'x' }), /opened for reading/);
  // @ts-expect-error: nor this.
  await assert.rejects(reader.keep({ type: 'image', data: 'eA==', mimeType: 'image/png' }), /opened for reading/);
  await reader.idle(); await settled(); assert.deepEqual(files(), before); assert.equal(asked, 0);
  const empty = scratch(t); await readMemory(hostOf(empty)).close(); assert.deepEqual(readdirSync(empty), []);
  for (const budget of [3000, 1000, 300, 0, -1]) {
    const lines = reader.fold(budget).split('\n').filter(Boolean);
    assert.ok(lines.reduce((sum, line) => sum + Buffer.byteLength(line) + 1, 0) <= Math.max(0, budget));
    if (budget >= 1000) assert.match(lines[0], /^0\+/, 'merged further');
    if (lines.length) { const [id, n] = lines.at(-1)!.split(/[+|]/).map(Number); assert.equal(id + n, 40, 'the newest stays'); }
  }
  assert.equal(reader.fold(300).split('\n').length, 1);
  await reader.close();
});

test('a reader that meets a line of a message logged since it read the log leaves the line out', t => {
  const entry = { i: 0, kind: 'user', text: 'one', date: '2026-01-01T00:00:00Z' }, tree = [{ l: 0, i: 0, text: 'user: one' }, { l: 0, i: 1, text: 'user: two' }];
  const reader = readMemory({ ...hostOf(scratch(t)), store: { load: () => ({ entries: [entry], tree }), append() {}, appendNode() {}, saveView() {} } });
  assert.equal(reader.render(), '<chat>\n0+1|user: one\n</chat>');
});

test('a line lost from a damaged tree under a saved merge is written again, and the view keeps its size', async t => {
  const directory = scratch(t), warnings: string[] = [];
  for (const sub of ['main', 'tree']) mkdirSync(join(directory, sub));
  const row = (value: unknown) => `${JSON.stringify(value)}\n`;
  writeFileSync(join(directory, 'main', '2026-01-01.jsonl'), [0, 1].map(i => row({ i, kind: 'user', text: `m${i}`, date: '2026-01-01T00:00:00Z' })).join(''));
  writeFileSync(join(directory, 'tree', '2026-01-01.jsonl'), `{damaged\n${row({ l: 0, i: 1, text: 'user: m1' })}${row({ l: 1, i: 0, text: 'both' })}`);
  writeFileSync(join(directory, 'view.json'), '[[1,0]]');
  const memory = open(t, hostOf(directory, undefined, { warn: text => warnings.push(text) }));
  await memory.idle();
  assert.equal(memory.line({ l: 0, i: 0 }), 'user: m0');
  assert.equal(memory.render(), '<chat>\n0+2|both\n</chat>'); assert.equal(memory.status.viewBytes, measured(memory));
  assert.equal(warnings.length, 1);
});
