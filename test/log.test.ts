import assert from 'node:assert/strict';
import fs, { appendFileSync, mkdirSync, readdirSync, writeFileSync } from 'node:fs';
import { syncBuiltinESMExports } from 'node:module';
import { join } from 'node:path';
import { mock, test } from 'node:test';
import { files, lock, MemoryError, OtherWriterError, type Memory } from '../src/index.ts';
import { hostOf, type KINDS, linesIn, long, open, scratch } from './support.ts';

const texts = (memory: Memory<never> | { entries: readonly { text: string }[] }) => memory.entries.map(entry => entry.text);

test('a logged message is never changed or removed: the log only grows, through lines, merges and reopening', async t => {
  const directory = scratch(t), host = () => hostOf(directory, ({ part }) => `line ${part.l}:${part.i} ${'x'.repeat(200)}`, { budget: 2000 });
  let memory = open(t, host()), before = '';
  for (let i = 0; i < 60; i++) {
    if (i === 30) { await memory.close(); memory = open(t, host()); }
    memory.append({ kind: i % 2 ? 'talk' : 'user', text: i % 3 ? long(i) : `short\n${i}` });
    await memory.idle();
    const now = linesIn(join(directory, 'main'));
    assert.ok(now.startsWith(before) && now.length > before.length, `message ${i}`);
    before = now;
  }
  assert.ok(memory.view.some(part => part.l > 0), 'the view merged');
  assert.deepEqual(texts(memory), Array.from({ length: 60 }, (_, i) => i % 3 ? long(i) : `short\n${i}`));
});

test("a message keeps the host's own fields, its date and its head", async t => {
  const directory = scratch(t), host = hostOf(directory, undefined, { head: entry => `[${entry.window}] ${entry.kind}` });
  const memory = open(t, host), date = '2026-03-01T10:00:00.000Z';
  assert.equal(memory.append({ kind: 'user', text: 'hello', date, window: 'algebra', receipt: { from: 7 } }), 0);
  await memory.idle(); await memory.close();
  const [entry] = open(t, host).entries;
  assert.deepEqual(entry, { i: 0, kind: 'user', text: 'hello', date, window: 'algebra', receipt: { from: 7 }, size: Buffer.byteLength('[algebra] user: hello') });
  assert.match(memory.render(), /^0\+1\|\[algebra\] user: hello$/m);
});

test('a kind the host does not name is refused, in a new message and in a log', t => {
  const directory = scratch(t), memory = open(t, hostOf(directory));
  assert.throws(() => memory.append({ kind: 'wake' as 'user', text: 'x' }), /No kind of message is called wake/);
  assert.throws(() => memory.append({ kind: 'toString' as 'user', text: 'x' }), /No kind/);
  memory.append({ kind: 'user', text: 'x' });
  assert.throws(() => open(t, { ...hostOf(directory), kinds: { talk: 'replies' } as unknown as typeof KINDS }), /Message 0 is of a kind this host does not know, user/);
});

test('a line cut short is skipped with a warning, and ended before the next message', async t => {
  const directory = scratch(t), warnings: string[] = [], host = () => hostOf(directory, undefined, { warn: text => warnings.push(text) });
  const first = open(t, host()); first.append({ kind: 'user', text: 'first' }); await first.close();
  const file = join(directory, 'main', readdirSync(join(directory, 'main'))[0]);
  appendFileSync(file, '{"i":1,"kind":"user","te');
  const second = open(t, host()); second.append({ kind: 'user', text: 'second' }); second.append({ kind: 'user', text: 'third' }); await second.close();
  assert.equal(warnings.filter(text => /Skipped a damaged line, .*:2$/.test(text)).length, 1);
  assert.deepEqual(texts(open(t, host())), ['first', 'second', 'third']);
});

test('a log with a gap or a repeated id is refused; one whose day files sort against its ids is not', t => {
  const entry = (i: number) => `${JSON.stringify({ i, kind: 'user', text: `m${i}`, date: '2026-01-01T00:00:00Z' })}\n`;
  const log = (...days: number[][]) => {
    const directory = scratch(t); mkdirSync(join(directory, 'main'));
    for (const [day, ids] of days.entries()) writeFileSync(join(directory, 'main', `2026-01-0${day + 1}.jsonl`), ids.map(entry).join(''));
    return hostOf(directory);
  };
  assert.throws(() => open(t, log([0, 2])), /noncontiguous at message 1/);
  assert.throws(() => open(t, log([0, 1, 1])), /noncontiguous at message 2/);
  assert.deepEqual(texts(open(t, log([2], [0, 1]))), ['m0', 'm1', 'm2']);
});

test('records that are no message or no line are refused, and a tree past the log too', t => {
  const store = (entries: unknown[], tree: unknown[] = []) => ({ ...hostOf(scratch(t)), store: { load: () => ({ entries, tree }), append() {}, appendNode() {}, saveView() {} } });
  assert.throws(() => open(t, store([{ i: 0, kind: 'user' }])), /no message/);
  assert.throws(() => open(t, store([], [{ l: 0 }])), /no summary/);
  assert.throws(() => open(t, store([], [{ l: 0, i: 0, text: 'x' }])), /past the log's 0 messages/);
});

test('a second writer is refused before it writes, in the same day file, a new one and an older one', async t => {
  mock.timers.enable({ apis: ['Date'], now: new Date(2026, 0, 1, 12) }); t.after(() => mock.timers.reset());
  const directory = scratch(t), host = () => hostOf(directory), log = () => linesIn(join(directory, 'main'));
  const a = open(t, host()), b = open(t, host());
  a.append({ kind: 'user', text: 'a' });
  let before = log();
  assert.throws(() => b.append({ kind: 'user', text: 'b' }), /Another process wrote .*2026-01-01\.jsonl.*Nothing was written/);
  assert.equal(log(), before); assert.equal(b.entries.length, 0);
  mock.timers.setTime(new Date(2026, 0, 2, 12).getTime());
  assert.throws(() => b.append({ kind: 'user', text: 'b' }), /Another process wrote .*2026-01-02/, 'the other wrote an older day');
  const c = open(t, host());
  c.append({ kind: 'user', text: 'c' }); before = log();
  assert.throws(() => a.append({ kind: 'user', text: 'a again' }), /Another process wrote/);
  assert.equal(log(), before);
  const d = open(t, host());
  d.append({ kind: 'user', text: 'd' }); before = log();
  assert.throws(() => c.append({ kind: 'user', text: 'c again' }), /Another process wrote/, 'the other wrote the same day file');
  assert.equal(log(), before);
  mock.timers.setTime(new Date(2026, 0, 3, 12).getTime());
  d.append({ kind: 'user', text: 'after midnight' });
  assert.deepEqual(texts(open(t, host())), ['a', 'c', 'd', 'after midnight']);
});

test('a write cut short is undone, and the message can be logged again', t => {
  const directory = scratch(t), memory = open(t, hostOf(directory)), write = fs.writeSync;
  memory.append({ kind: 'user', text: 'one' });
  const before = linesIn(join(directory, 'main'));
  t.after(() => { mock.restoreAll(); syncBuiltinESMExports(); });
  mock.method(fs, 'writeSync', (fd: number, data: Buffer) => write(fd, data, 0, 3)); syncBuiltinESMExports();
  assert.throws(() => memory.append({ kind: 'user', text: 'two' }), error => !(error instanceof MemoryError) && /Incomplete write/.test(String(error)));
  mock.restoreAll(); syncBuiltinESMExports();
  assert.equal(linesIn(join(directory, 'main')), before);
  assert.equal(memory.append({ kind: 'user', text: 'two' }), 1);
});

test("every write can go through the host's own", async t => {
  const directory = scratch(t), written: string[] = [], name = (file: string) => file.slice(directory.length + 1).replace(/\d{4}-\d\d-\d\d/, '<day>');
  const kept = new Map<string, number>();
  const store = files(directory, { writes: {
    append: (file, line, size) => { written.push(`${name(file)} at ${size}`); kept.set(file, (kept.get(file) ?? 0) + line.length + 1); return kept.get(file)!; },
    replace: file => { written.push(name(file)); },
  } });
  const memory = open(t, { ...hostOf(directory), store });
  memory.append({ kind: 'user', text: 'one' }); memory.append({ kind: 'user', text: 'two' });
  await memory.idle();
  await memory.keep({ type: 'image', data: 'iVBORw0K', mimeType: 'image/png' });
  const size = memory.entries[0] && JSON.stringify(memory.entries[0]).length + 1;
  assert.deepEqual(written.filter(file => file.startsWith('main')), ['main/<day>.jsonl at 0', `main/<day>.jsonl at ${size}`], 'each at the size it expects');
  assert.deepEqual(new Set(written.map(file => file.replace(/[0-9a-f]{16}|^main.*/g, ''))), new Set(['', 'view.json', 'batch.json', 'tree/<day>.jsonl at undefined', 'images/.png']));
  assert.deepEqual(readdirSync(directory), [], 'nothing past the host');
});

test('what memory refuses is told from what failed, and another writer from every other refusal, by class', async t => {
  const directory = scratch(t), memory = open(t, hostOf(directory)), second = open(t, hostOf(directory));
  const closed = open(t, hostOf(scratch(t))); await closed.close();
  const corrupt = (entries: unknown[], tree: unknown[] = []) => ({ ...hostOf(directory), store: { load: () => ({ entries, tree }), append() {}, appendNode() {}, saveView() {} } });
  memory.append({ kind: 'user', text: 'x' });
  const refusals: (() => unknown)[] = [
    () => memory.append({ kind: 'wake' as 'user', text: 'x' }), () => memory.zoom(7), () => memory.zoom(0, 1, 9), () => memory.date(7),
    () => open(t, { ...hostOf(directory), kinds: { talk: 'replies' } as unknown as typeof KINDS }),
    () => closed.append({ kind: 'user', text: 'x' }), () => open(t, corrupt([{}])), () => open(t, corrupt([{ i: 1, kind: 'user', text: 'x', date: '' }])), () => open(t, corrupt([], [{}])),
  ];
  for (const refused of refusals) assert.throws(refused, error => error instanceof MemoryError && error.name === 'MemoryError' && !(error instanceof OtherWriterError), String(refused));
  assert.throws(() => second.append({ kind: 'user', text: 'y' }), error => error instanceof OtherWriterError && error instanceof MemoryError && error.name === 'OtherWriterError');
  const release = await lock(directory, 'Ada');
  await assert.rejects(lock(directory, 'Bo'), MemoryError); await release();
  const broken = scratch(t); writeFileSync(join(broken, 'main'), 'a file where memory keeps a directory');
  assert.throws(() => open(t, hostOf(broken)), error => !(error instanceof MemoryError));
});

test('a closed memory takes no message', async t => {
  const memory = open(t, hostOf(scratch(t))); await memory.close();
  assert.throws(() => memory.append({ kind: 'user', text: 'late' }), /closed/);
});

test('a message and a line are each one JSON line, a line under the level and place it has in the tree', async t => {
  const directory = scratch(t), memory = open(t, hostOf(directory, undefined, { merges: 'at once' })), date = '2026-01-01T00:00:00Z';
  memory.append({ kind: 'user', text: 'é\nline', date }); memory.append({ kind: 'talk', text: 'ok', date });
  await memory.idle();
  const lines = (name: string) => linesIn(join(directory, name)).split('\n').filter(Boolean).map(line => JSON.parse(line) as unknown);
  assert.deepEqual(lines('main'), [{ i: 0, kind: 'user', text: 'é\nline', date, size: 13 }, { i: 1, kind: 'talk', text: 'ok', date, size: 8 }]);
  assert.deepEqual(lines('tree'), [{ l: 0, i: 0, text: 'user: é\nline', size: 13 }, { l: 0, i: 1, text: 'talk: ok', size: 8 }, { l: 1, i: 0, text: 'user: é\nline\ntalk: ok', size: 22 }]);
});
