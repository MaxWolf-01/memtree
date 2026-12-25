import assert from 'node:assert/strict';
import { cpSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';
import { readMemory, type Logged, type Part } from '../src/index.ts';
// @ts-expect-error: plain JavaScript.
import { FileStore } from './earlier/0.16.1/files.js';
// @ts-expect-error: plain JavaScript.
import { FileStore as ForkStore } from './earlier/fork-summaries/files.js';
// @ts-expect-error: plain JavaScript.
import { Memory as ForkMemory } from './earlier/fork-summaries/memory.js';
// @ts-expect-error: plain JavaScript.
import { openMemory } from './earlier/0.16.1/memory.js';
// @ts-expect-error: plain JavaScript.
import { Memory as Memory8 } from './earlier/0.8.0/memory.js';
import { hostOf, linesIn, long, open, parts, scratch } from './support.ts';

// `written/` holds a small made-up memory of each host, written by its own code of before the switch.
// The hypervisor's code is pi-optchat's branch fork-summaries; Jarvis' and skilltree's loaders grew from pi-optchat 0.8.0's, which stands in for them.
const BUDGET = 3000;
type Compress = (input: { part: Part; context: string; source: string }, signal: AbortSignal) => Promise<string>;
const silent: Compress = (_, signal) => new Promise((_, stop) => signal.addEventListener('abort', () => stop(new Error('closed'))));
interface Opened { entries: Record<string, unknown>[]; line(part: Part): string | undefined; view: Part[]; render: string }
const fork = async (directory: string, warn: (problem: string) => void): Promise<Opened> => {
  const store = new ForkStore(directory, warn), memory = new ForkMemory({ store, saved: store.load() }, silent, warn, BUDGET, 8, 10_000, true, 640);
  const opened = { entries: memory.entries(), line: (part: Part) => memory.node(part) && memory.line(part), view: [...memory.view], render: memory.render() };
  await memory.close();
  return opened;
};
const older = async (directory: string, warn: (problem: string) => void): Promise<Opened> => {
  const memory = new Memory8(directory, silent, warn, BUDGET);
  const opened = { entries: [...memory.root], line: (part: Part) => memory.node(part)?.text, view: [...memory.view], render: memory.render() };
  await memory.close();
  return opened;
};
const HOSTS = {
  hypervisor: { head: undefined, earlier: fork, fields: { receipt: 'receipt-new' }, kinds: ['user', 'tool', 'echo', 'talk', 'work', 'note'] },
  jarvis: { head: undefined, earlier: older, fields: {}, kinds: ['wake', 'user', 'tool', 'echo', 'talk', 'aside', 'note'] },
  skilltree: { earlier: older, fields: { window: 'algebra' }, kinds: ['user', 'tool', 'echo', 'talk', 'work'], head: (entry: Logged) => `[${entry.window}] ${entry.kind}` },
};
const lines = (total: number) => {
  const all: Part[] = [];
  for (let l = 0; 2 ** l <= total; l++) for (let i = 0; (i + 1) * 2 ** l <= total; i++) all.push({ l, i });
  return all;
};
const words = ({ entries }: { entries: readonly Record<string, unknown>[] }) => entries.map(({ size: _, text, ...entry }) => ({ ...entry, text }));
/** The message as the file has it, whatever the code that read it adds. */
const same = (now: Record<string, unknown>[], before: Record<string, unknown>[]) => assert.deepEqual(now.slice(0, before.length), before);

for (const [name, { earlier, fields, kinds, head }] of Object.entries(HOSTS))
  for (const merges of ['when needed', 'at once'] as const) test(`a memory ${name} wrote opens here, grows, and opens again in the earlier code, merges ${merges}`, async t => {
    const directory = scratch(t), warnings: string[] = [], warn = (problem: string) => warnings.push(problem);
    cpSync(new URL(`written/${name}`, import.meta.url), directory, { recursive: true });
    const before = await earlier(directory, warn);
    assert.ok(before.entries.length === 45 && before.view.some(part => part.l >= 4));
    const host = () => ({ ...hostOf(directory, ({ part }) => `a new line ${part.l}:${part.i} ${'x'.repeat(200)}`, { budget: BUDGET, merges, warn }), kinds: Object.fromEntries(kinds.map(kind => [kind, 'words'])), head });

    const memory = open(t, host());
    same(words(memory), words(before));
    // The hypervisor's code writes no size.
    assert.deepEqual(memory.entries, linesIn(join(directory, 'main')).split('\n').filter(Boolean).map((line, i) => ({ size: memory.entries[i].size, ...JSON.parse(line) as object })), 'its size counted as the host counted it');
    assert.deepEqual(parts(memory), parts(before)); assert.equal(memory.render(), before.render);
    for (const part of lines(45)) assert.equal(memory.line(part), before.line(part), `line ${part.l}:${part.i}`);

    for (let i = 0; i < 40; i++) { memory.append({ kind: kinds[i % kinds.length], text: i % 3 ? `new message ${i}` : long(i), ...fields }); await memory.idle(); }
    assert.notDeepEqual(parts(memory).slice(0, before.view.length), parts(before), 'the view merged on');
    assert.equal(memory.line({ l: 0, i: 46 }), `${name === 'skilltree' ? '[algebra] ' : ''}${kinds[1]}: new message 1`);
    const after = { entries: words(memory), view: parts(memory), render: memory.render(), lines: lines(85).map(part => memory.line(part)) };
    await memory.close();

    const back = await earlier(directory, warn);
    assert.deepEqual(words(back), after.entries);
    assert.deepEqual(parts(back), after.view); assert.equal(back.render, after.render);
    assert.deepEqual(lines(85).map(part => back.line(part)), after.lines);
    assert.equal(parts(open(t, host())).join(), after.view.join());
    assert.deepEqual(warnings, []);
  });

test('a memory memtree 0.1.0 wrote opens with every message as it was and its view the same byte for byte, and its next summary reads the view the last one did', async t => {
  const directory = scratch(t), written = new URL('written/memtree-0.1.0', import.meta.url);
  cpSync(written, directory, { recursive: true });
  // 0.1.0 wrote its own view beside the memory.
  const view = readFileSync(join(directory, 'view.txt'), 'utf8'), read: string[] = [];
  const host = hostOf(directory, asked => { read.push(asked.view); return 'a line'; }, { budget: 6000 });
  const { summaries } = JSON.parse(readFileSync(join(directory, 'batch.json'), 'utf8')) as { summaries: [number, number][] }, memory = open(t, host);
  for (const opened of [readMemory(host), memory]) {
    assert.equal(opened.render(), view);
    assert.deepEqual(opened.entries, linesIn(join(directory, 'main')).split('\n').filter(Boolean).map(line => JSON.parse(line) as object));
  }
  memory.append({ kind: 'user', text: long('new') }); await memory.idle();
  assert.deepEqual(read[0].match(/^\d+\+\d+(?=\|)/gm), summaries.map(([l, i]) => `${i * 2 ** l}+${2 ** l}`));
});

test("over a fixed log the view is pi-optchat 0.16.1's byte for byte, and so is what each summary reads", async t => {
  // Every text and line is outside 513 to 640 bytes, where 0.16.1 asks for a line and this library keeps the words.
  const line = ({ l, i }: Part) => `line ${l}:${i} ${'é'.repeat(160 + (7 * l + 13 * i) % 25)}`;
  const text = (i: number) => i % 32 >= 8 && i % 32 < 16 ? `m\n${i}` : `${long(i)}\n${'x'.repeat(i % 7 * 100)}`;
  const kinds = ['user', 'tool', 'echo', 'talk', 'work', 'note'], budget = 8000, read: Record<'here' | 'there', Map<string, string>> = { here: new Map(), there: new Map() };
  const there = await openMemory(new FileStore(scratch(t)), async ({ part, context, source }: Parameters<Compress>[0]) => { read.there.set(`${part.l}:${part.i}`, `${context}\n${source}`); return line(part); }, { budget });
  t.after(() => there.close());
  const here = open(t, { ...hostOf(scratch(t), ({ part, view, source }) => { read.here.set(`${part.l}:${part.i}`, `${view}\n${source}`); return line(part); }, { budget, merges: 'at once' }), kinds: Object.fromEntries(kinds.map(kind => [kind, 'words'])), head: undefined });
  for (let i = 0; i < 300; i++) {
    here.append({ kind: kinds[i % 6], text: text(i) }); there.append(kinds[i % 6], text(i));
    await Promise.all([here.idle(), there.settle(undefined, 'tree')]);
    assert.equal(here.render(), there.render(), `after message ${i}`);
  }
  assert.ok(here.view.some(part => part.l > 4));
  assert.ok(read.here.size > 300); assert.deepEqual(read.here, read.there);
});

