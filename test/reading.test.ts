import assert from 'node:assert/strict';
import { test, type TestContext } from 'node:test';
import { CAP, cap, MemoryError, PAGE, pageOf } from '../src/index.ts';
import { hostOf, long, open, scratch, settled } from './support.ts';

const EMOJI = '\u{1f680}';
/** A memory of `texts`, all the user's, whose lines are all written. */
async function holding(t: TestContext, texts: string[], more: Parameters<typeof hostOf>[2] = {}) {
  const memory = open(t, hostOf(scratch(t), ({ part }) => `line ${part.l}:${part.i} ${'x'.repeat(400)}`, { merges: 'at once', ...more }));
  for (const text of texts) memory.append({ kind: 'user', text });
  await memory.idle();
  return memory;
}

test('zoom opens a line into the two it was merged from, and a message whole', async t => {
  const memory = await holding(t, [0, 1, 2, 3].map(long));
  assert.equal(memory.zoom(0, 4), `0+2|line 1:0 ${'x'.repeat(400)}\n2+2|line 1:1 ${'x'.repeat(400)}`);
  assert.equal(memory.zoom(2, 2), `2+1|line 0:2 ${'x'.repeat(400)}\n3+1|line 0:3 ${'x'.repeat(400)}`);
  assert.equal(memory.zoom(3), `3+1|user: ${long(3)}`);
});
test('zoom shows a placeholder for a half not written yet', async t => {
  const memory = open(t, hostOf(scratch(t), () => new Promise<never>(() => {})));
  memory.append({ kind: 'user', text: 'short' }); memory.append({ kind: 'user', text: long(1) });
  await settled();
  assert.equal(memory.zoom(0, 2), '0+1|user: short\n1+1|(not summarized yet: zoom it)');
});
test('zoom on what is no line names the lines that cover the chat', async t => {
  const memory = await holding(t, Array.from({ length: 7 }, (_, i) => `m${i}`));
  for (const [id, n] of [[1, 2], [0, 3], [0, 8], [7, 1], [-1, 1], [0, 0], [0.5, 1]]) assert.throws(() => memory.zoom(id, n), /The tree's roots: 0\+4, 4\+2, 6\+1\./);
  assert.throws(() => memory.zoom(0, 2, 5), /use them with n = 1/);
  assert.throws(() => open(t, hostOf(scratch(t))).zoom(0), /none, the chat is empty/);
});

test('the pages of a message join up to it, and never cut a character in two', async t => {
  const text = `a${EMOJI.repeat(30_000)}`, memory = await holding(t, [text]);
  for (const limit of [undefined, 1, 2, 7001]) {
    let joined = '', offset: number | undefined = limit === 1 || limit === 2 ? 59_990 : 0, from = offset;
    while (offset !== undefined) {
      const page = memory.zoom(0, 1, offset, limit);
      const [, body, next] = /^0\+1\|user: ([\s\S]*)\n\[showing characters \d+-\d+ of 60001(?:; next page: offset (\d+))?\]$/.exec(page)!;
      assert.ok(body.isWellFormed() && body.length <= PAGE); joined += body;
      offset = next === undefined ? undefined : Number(next);
    }
    if (/[\udc00-\udfff]/.test(text[from])) from--;
    assert.equal(joined, text.slice(from), `pages of ${limit}`);
  }
  assert.match(memory.zoom(0), /\[showing characters 0-24999 of 60001; next page: offset 24999\]$/, 'a long message comes as its first page');
});
test('a page of a message that fits in one zoom says so, and a wrong page is refused', async t => {
  const memory = await holding(t, ['hello world', '']);
  assert.equal(memory.zoom(0, 1, 6), '0+1|user: world\n[showing characters 6-11 of 11]\n[note: this message is only 11 characters and fits in one zoom; offset/limit are for messages over 25,000]');
  assert.match(memory.zoom(0, 1, undefined, 5), /^0\+1\|user: hello\n\[showing characters 0-5 of 11; next page: offset 5\]\n\[note: /);
  assert.equal(memory.zoom(0, 1, undefined, 20), '0+1|user: hello world');
  assert.throws(() => memory.zoom(0, 1, 11), /Message 0 has 11 characters; offset must be 0 to 10/);
  assert.throws(() => memory.zoom(0, 1, 0, 0), /limit must be a positive integer/);
  assert.match(memory.zoom(1, 1, 0), /^1\+1\|user: \n\[showing characters 0-0 of 0\]/);
});

test("a host's own text is given whole where it fits, else a page at a time, and a refusal names it", () => {
  const log = `task${'.'.repeat(PAGE - 6)}${EMOJI}the end`;
  assert.equal(pageOf('a short log', "Bo's log"), 'a short log');
  const first = pageOf(log, "Bo's log");
  assert.equal(first, `task${'.'.repeat(PAGE - 6)}${EMOJI}\n[showing characters 0-25000 of 25007; next page: offset 25000]`);
  assert.equal(pageOf(log, "Bo's log", 25_000), 'the end\n[showing characters 25000-25007 of 25007]');
  assert.throws(() => pageOf(log, "Bo's log", 25_007), error => error instanceof MemoryError && error.message === "Bo's log has 25007 characters; offset must be 0 to 25006.");
  assert.throws(() => pageOf(log, "Bo's log", 0, 0), MemoryError);
});

test('date gives when a message was logged', async t => {
  const memory = open(t, hostOf(scratch(t)));
  memory.append({ kind: 'user', text: 'x', date: '2026-03-01T10:00:00.000Z' });
  assert.equal(new Date(memory.date(0)).getTime(), Date.UTC(2026, 2, 1, 10));
  assert.throws(() => memory.date(1), /No message 1/);
});

test('search gives the messages that hold the words, newest first, a page at a time, and passes over copies of memory', async t => {
  const memory = open(t, hostOf(scratch(t), undefined, { merges: 'at once', budget: 1000 })), date = '2026-03-01T12:00:00.000Z';
  for (let i = 0; i < 25; i++) memory.append({ kind: i % 2 ? 'talk' : 'user', text: `the Heron\nnumber ${i}`, date });
  memory.append({ kind: 'tool', text: 'search heron' }); memory.append({ kind: 'echo', text: 'search: heron' });
  memory.append({ kind: 'user', text: `${'.'.repeat(300)}heron${'.'.repeat(300)}`, date });
  await memory.idle();
  const [title, first, second, ...rest] = memory.search('HERON').split('\n'), day = new Date(date).toString().slice(0, 21);
  assert.equal(title, '26 messages contain "HERON", newest first:');
  assert.equal(first.replace(/ \(in 24\+4\)/, ''), `27 · ${day} · user: …${'.'.repeat(50)}heron${'.'.repeat(145)}…`);
  assert.match(second, new RegExp(`^24.* · ${day} · user: the Heron number 24$`));
  assert.equal(rest.at(-1), 'Older matches: search again with before: 6.');
  const older = memory.search('heron', 6).split('\n');
  assert.equal(older[0], '6 older messages contain "heron", newest first:'); assert.equal(older.length, 7);
  assert.match(older.at(-1)!, /^0 \(in 0\+\d+\) · /);
  assert.equal(memory.search('heron\nnumber 24').split('\n')[0], '1 message contains "heron', 'a match may span lines');
  assert.equal(memory.search('stork'), 'No messages contain "stork".');
});
test('a cut in search never splits a character', async t => {
  const memory = await holding(t, [`${EMOJI.repeat(100)}xheron${EMOJI.repeat(100)}`, `${EMOJI.repeat(100)}heron${EMOJI.repeat(100)}`]);
  assert.ok(memory.search('heron').isWellFormed());
});

test("a tool's result over the cap keeps its head and tail", () => {
  assert.equal(cap('x'.repeat(CAP)), 'x'.repeat(CAP));
  const capped = cap(`${'h'.repeat(20_000)}${'t'.repeat(20_001)}`);
  assert.match(capped, /^h+\n\[\d+ characters omitted; head and tail retained\]\nt+$/);
  assert.ok(capped.length <= CAP && capped.length > CAP - 10);
  const [, omitted] = /\[(\d+) char/.exec(capped)!;
  assert.equal(Number(omitted), 40_001 - capped.replace(/\n\[.*\]\n/, '').length);
  for (const pad of ['', 'x']) for (const text of [pad + EMOJI.repeat(20_000), EMOJI.repeat(20_000) + pad]) assert.ok(cap(text).isWellFormed());
});
