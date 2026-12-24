import assert from 'node:assert/strict';
import { mock, test, type TestContext } from 'node:test';
import type { Ask, Model, Reply } from '../src/index.ts';
import { asked, hostOf, long, open, over, scratch, settled } from './support.ts';

/** The line one message gets from a model that gives `replies` in turn, and the requests it took. */
async function lineFor(t: TestContext, text: string, replies: (string | Reply)[]) {
  const asks: Ask[] = [], warnings: string[] = [];
  const memory = open(t, hostOf(scratch(t), (_, ask) => { asks.push(ask); return replies[asks.length - 1] ?? 'spare'; }, { warn: text => warnings.push(text) }));
  memory.append({ kind: 'user', text });
  await memory.idle();
  return { line: memory.line({ l: 0, i: 0 }), asks, warnings, status: memory.status };
}
const last = ({ messages }: Ask) => { const block = messages.at(-1)!.content[0]; return block.type === 'text' ? block.text : ''; };

test('a message, or two lines, of up to 640 bytes is its own line; a longer one goes to the model', async t => {
  const sources: string[] = [], memory = open(t, hostOf(scratch(t), ({ source }) => { sources.push(source); return 'a line'; }, { merges: 'at once' }));
  const kept = 'é'.repeat(317); // 634 bytes and "user: "
  memory.append({ kind: 'user', text: kept }); memory.append({ kind: 'user', text: `${kept}x` });
  await memory.idle();
  assert.equal(memory.line({ l: 0, i: 0 }), `user: ${kept}`);
  assert.equal(memory.line({ l: 0, i: 1 }), 'a line');
  assert.deepEqual(sources, [`user: ${kept}x`, `user: ${kept}\na line`]);
});

test("a request sends the turns' system prompt, then the guide with the host's kinds and rules, the view, and the task", async t => {
  const asks: Ask[] = [];
  let rules = 'Open a merge of 8 messages or more with their gist.';
  const memory = open(t, hostOf(scratch(t), (_, ask) => { asks.push(ask); return 'x'.repeat(400); }, { prompt: () => ({ system: `You are Ada, on ${asks.length}.`, rules }), merges: 'at once' }));
  memory.append({ kind: 'talk', text: long('answer') }); await memory.idle();
  rules = 'Keep every path.';
  memory.append({ kind: 'user', text: long('question') }); await memory.idle();
  const [first, second, merge] = asks, texts = second.messages[0].content.map(block => block.type === 'text' ? block.text : '');
  assert.equal(first.system, 'You are Ada, on 0.');
  assert.match(texts[0], /- user: the user's words\n- talk: replies\n- tool: tool calls\n- echo: tool results\n/);
  assert.match(texts[0], /You write Ada's memory/); assert.ok(texts[0].endsWith('\nKeep every path.\n'));
  assert.deepEqual(texts.slice(1), [`<chat>\n0+1|${'x'.repeat(400)}\n</chat>`, `\n\n${asked(second).task.trimStart()}`]);
  const ruler = '-'.repeat(512);
  assert.ok(texts[2].startsWith(`\n\nCompaction: compress message 1 into one line of at most 512 bytes\n(about 70 words), the length of this ruler:\n${ruler}\n`));
  assert.ok(texts[2].endsWith(`<input>\nuser: ${long('question')}\n</input>`));
  assert.ok(asked(merge).task.startsWith(`\n\nCompaction: merge lines 0+1 and 1+1, adjacent, into one line of at most\n512 bytes (about 70 words), the length of this ruler:\n${ruler}\n<chat> may hold their messages, 0 to 1, in more detail`));
  assert.doesNotMatch(JSON.stringify(asks), /OptChat/);
});

test('a line over 640 bytes is sent back with its cut; after five the shortest is kept', async t => {
  const once = await lineFor(t, long(0), ['é'.repeat(321), 'b'.repeat(640)]);
  assert.deepEqual([once.line, once.asks.length], ['b'.repeat(640), 2]);
  assert.deepEqual(once.asks[1].messages.slice(0, 1), once.asks[0].messages, 'the same request, so it is read from the cache');
  assert.deepEqual(once.asks[1].messages[1], { role: 'assistant', content: [{ type: 'text', text: 'é'.repeat(321) }] });
  assert.equal(last(once.asks[1]), `Too long: your line is 642 bytes, over the 512-byte limit. Write\nthe whole line again for the same <input>, cutting just enough of the\nleast valuable items to fit before this cut:\n${'é'.repeat(256)}| ← LIMIT`);
  const never = await lineFor(t, long(0), [900, 800, 700, 750, 850].map(n => 'x'.repeat(n)));
  assert.deepEqual([never.line?.length, never.asks.length], [700, 5]);
});

test('a line no shorter than what it stands for is asked for again', async t => {
  const memory = open(t, hostOf(scratch(t), ({ part }, { messages }) => part.l && messages.length === 1 ? 'm'.repeat(640) : 'x'.repeat(part.l ? 99 : 318), { merges: 'at once' }));
  memory.append({ kind: 'user', text: long(0) }); memory.append({ kind: 'user', text: long(1) });
  await memory.idle();
  assert.equal(memory.line({ l: 1, i: 0 })?.length, 637, 'two short lines are joined, with no call');
  const tight = open(t, hostOf(scratch(t), ({ part }, { messages }) => part.l ? 'm'.repeat(messages.length === 1 ? 640 : 99) : 'x'.repeat(part.i ? 320 : 319), { merges: 'at once' }));
  tight.append({ kind: 'user', text: long(0) }); tight.append({ kind: 'user', text: long(1) });
  await tight.idle();
  assert.equal(tight.line({ l: 1, i: 0 })?.length, 640, '319 and 320 bytes and the break are 640');
  const longer = open(t, hostOf(scratch(t), ({ part }, { messages }) => part.l ? 'm'.repeat(messages.length === 1 ? 640 : 99) : 'x'.repeat(320), { merges: 'at once' }));
  longer.append({ kind: 'user', text: `${'y'.repeat(634)}z` });
  await longer.idle();
  assert.equal(longer.line({ l: 0, i: 0 })?.length, 320);
});

test('a reply cut off, one that calls a tool and one with no words are no line, and a copied id+n| head is cut from one', async t => {
  const { line, asks } = await lineFor(t, long(0), [{ text: 'half a li', stop: 'cut off' }, { text: 'let me look', stop: 'tool call' }, ' \n', '12+4|user: kept']);
  assert.equal(line, 'user: kept');
  assert.ok(asks.every(ask => ask.messages.length === 1), 'asked the same again');
});

test('a message the model refuses, or gives no line for in five tries, keeps its own start', async t => {
  const refused = await lineFor(t, `é\n${long('')}`, [{ text: 'Not this one.', stop: 'refused' }]);
  assert.match(refused.line!, /^\(not summarized: zoom it\) user: é +\.+/); assert.ok(Buffer.byteLength(refused.line!) <= 512);
  assert.deepEqual([refused.asks.length, refused.status.failing], [1, 0]);
  assert.match(refused.warnings.join(), /Line 0\+1 keeps the start of what it stands for: Not this one\./);
  const silent = await lineFor(t, long(0), ['', '', '', '', '']);
  assert.match(silent.line!, /^\(not summarized: zoom it\) user: 0 /); assert.equal(silent.asks.length, 5);
});

test('a huge message is sent by its head and tail', async t => {
  const { asks } = await lineFor(t, 'x'.repeat(300_000), ['a line']);
  assert.ok(asked(asks[0]).source.length <= 100_000); assert.match(asked(asks[0]).source, /characters omitted; head and tail retained/);
});

test("a tool result's request holds the call it answers, and shows the lines around one still being written", async t => {
  const tasks: ReturnType<typeof asked>[] = [];
  const memory = open(t, hostOf(scratch(t), one => { tasks.push(one); return one.part.i ? 'a line' : new Promise<never>(() => {}); }));
  memory.append({ kind: 'talk', text: long('reply') });
  memory.append({ kind: 'tool', text: 'read a.ts' }); memory.append({ kind: 'tool', text: 'grep b' });
  await settled();
  memory.append({ kind: 'echo', text: `read: ${long('')}` }); memory.append({ kind: 'echo', text: `other: ${long('')}` });
  await memory.append({ kind: 'user', text: 'x' }); await settled(); await settled();
  const [, read, other] = tasks;
  assert.match(read.task, /<call> is the tool call that message 3 answers \(message 1, .*\n<call>\ntool: read a\.ts\n<\/call>/);
  assert.doesNotMatch(other.task, /<call>/, "a result that does not start with the call's name");
  assert.match(read.view, /^0\+1\|\(not summarized yet: zoom it\)\n1\+1\|tool: read a\.ts$/m);
});

/** A model whose calls the test starts and ends by hand. */
function byHand() {
  const calls: { i: number; start: () => void; answer: (reply?: string) => void; fail: () => void }[] = [];
  const model: Model = (ask, signal, started) => Promise.race([over(signal), new Promise<Reply>((resolve, reject) => {
    calls.push({ i: asked(ask).part.i, start: started, answer: (text = 'a line') => resolve({ text }), fail: () => reject(new Error('down')) });
  })]);
  return { calls, model, ids: () => calls.map(call => call.i) };
}
test('the first of several summaries fills the cache, and the rest start once it answers', async t => {
  const { calls, model, ids } = byHand(), memory = open(t, hostOf(scratch(t), undefined, { model }));
  for (let i = 0; i < 12; i++) memory.append({ kind: 'user', text: long(i) });
  await settled(); assert.deepEqual(ids(), [0]);
  // Lines whose view goes on past the first's block wait for one that fills theirs.
  for (let k = 0; k < 6; k++) { for (const call of calls) call.start(); await settled(); }
  assert.deepEqual(ids().toSorted((a, b) => a - b), [0, 1, 2, 3, 4, 5, 6, 7], '8 at once, the oldest');
  calls[0].answer(); await settled(); for (const call of calls) call.start(); await settled();
  assert.ok(ids().includes(8));
});
test('a first summary that fails lets the next one fill the cache, and an answer without a start counts as one', async t => {
  const { calls, model, ids } = byHand(), memory = open(t, hostOf(scratch(t), undefined, { model }));
  for (let i = 0; i < 3; i++) memory.append({ kind: 'user', text: long(i) });
  await settled(); calls[0].fail(); await settled();
  assert.deepEqual(ids(), [0, 1]);
  calls[1].answer(); await settled();
  assert.deepEqual(ids(), [0, 1, 2]);
});
for (const changed of [false, true]) test(`a cached view gone cold is filled by one summary again${changed ? ', and so is one under a new system prompt' : ''}`, async t => {
  let system = 'You are Ada.';
  mock.timers.enable({ apis: ['Date'], now: 0 }); t.after(() => mock.timers.reset());
  const { calls, model, ids } = byHand(), memory = open(t, hostOf(scratch(t), undefined, { model, prompt: () => ({ system }) }));
  memory.append({ kind: 'user', text: long(0) }); await settled(); calls[0].answer(); await memory.idle();
  mock.timers.tick(5 * 60_000);
  if (changed) system = 'You are Bo.';
  memory.append({ kind: 'user', text: long(1) }); memory.append({ kind: 'user', text: long(2) });
  await settled(); assert.deepEqual(ids(), [0, 1]);
  calls[1].answer(); await settled(); assert.deepEqual(ids(), [0, 1, 2]);
});

test('a failed line is tried again, each wait twice the last up to the longest, and reported at first and then hourly', async t => {
  mock.timers.enable({ apis: ['Date', 'setTimeout'], now: 0 }); t.after(() => mock.timers.reset());
  const tries: number[] = [], warnings: number[] = [];
  const memory = open(t, hostOf(scratch(t), () => { tries.push(Date.now() / 60_000); throw new Error('down'); }, { retryMs: [60_000, 1_200_000], warn: () => warnings.push(Date.now() / 60_000) }));
  memory.append({ kind: 'user', text: long(0) }); await memory.idle();
  for (let minute = 0; minute < 150; minute++) { mock.timers.tick(60_000); await settled(); }
  assert.deepEqual(tries, [0, 1, 3, 7, 15, 31, 51, 71, 91, 111, 131]);
  assert.deepEqual(warnings, [0, 71, 131]);
});
test('a failure that is no Error is reported in its own words', async t => {
  const memory = open(t, hostOf(scratch(t), () => { throw 'no credit'; }));
  memory.append({ kind: 'user', text: long(0) }); await memory.idle();
  assert.equal(memory.status.error, 'no credit');
});
test('an answer that comes after the memory closed is no line', async t => {
  const answer = Promise.withResolvers<Reply>(), memory = open(t, hostOf(scratch(t), undefined, { model: () => answer.promise }));
  memory.append({ kind: 'user', text: long(0) }); await settled();
  const closed = memory.close(); answer.resolve({ text: 'late' }); await closed;
  assert.equal(memory.line({ l: 0, i: 0 }), undefined);
});
test('closing ends the summaries that wait for the first, with no call made', async t => {
  const { model, ids } = byHand(), memory = open(t, hostOf(scratch(t), undefined, { model }));
  for (let i = 0; i < 3; i++) memory.append({ kind: 'user', text: long(i) });
  await settled(); await memory.close();
  assert.deepEqual(ids(), [0]);
});
