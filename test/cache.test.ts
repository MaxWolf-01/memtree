import assert from 'node:assert/strict';
import { test } from 'node:test';
import { cachePayload } from '../src/index.ts';
import { hostOf, open, scratch } from './support.ts';

const HOUR = { type: 'ephemeral', ttl: '1h' }, SHORT = { type: 'ephemeral' };
type Block = Record<string, unknown> & { type: string; text?: string; cache_control?: unknown };
const text = (text: string, more = {}): Block => ({ type: 'text', text, ...more });
/** The blocks of a view of `lines` lines, as a turn gets them. */
const view = (lines: number) => {
  const all = ['<chat>\n', ...Array.from({ length: lines }, () => '0+1|user: m\n'), '</chat>'], blocks: string[] = [];
  while (all.length > 4) blocks.push(all.splice(0, 4).join(''));
  return [...blocks, all.join('')].map(block => text(block));
};
type Payload = { system?: Block[] | string; tools?: Block[]; messages: { role: string; content: Block[] | string }[] };
/** Where the marks are: `system`, a tool's place, or `message.block`. */
const marks = ({ system, tools = [], messages }: Payload) => [
  ...Array.isArray(system) && system.at(-1)?.cache_control ? ['system'] : [],
  ...tools.flatMap((block, i) => block.cache_control ? [`tool ${i}`] : []),
  ...messages.flatMap(({ content }, m) => Array.isArray(content) ? content.flatMap((block, b) => block.cache_control ? [`${m}.${b}`] : []) : []),
];

test('the view a turn gets is in blocks of four lines that stay the same while it grows', async t => {
  const memory = open(t, hostOf(scratch(t))), views: string[][] = [];
  for (let i = 0; i < 9; i++) { memory.append({ kind: 'user', text: `m${i}` }); views.push((await memory.turn()).view); }
  assert.deepEqual(views.at(-1), ['<chat>\n0+1|user: m0\n1+1|user: m1\n2+1|user: m2\n', '3+1|user: m3\n4+1|user: m4\n5+1|user: m5\n6+1|user: m6\n', '7+1|user: m7\n8+1|user: m8\n</chat>']);
  for (const [k, now] of views.slice(1).entries()) assert.deepEqual(now.slice(0, views[k].length - 1), views[k].slice(0, -1));
  assert.equal(views.at(-1)!.join(''), memory.render());
});

test("a request is marked at the system prompt, in the view and at its end, with the lifetime its sender chose", () => {
  const blocks = view(200); // 50 whole blocks, the frame's opening line among them, and the last
  const payload: Payload = {
    system: [text('You are Ada.', { cache_control: HOUR })], tools: [{ type: 'custom', cache_control: HOUR }],
    messages: [{ role: 'user', content: [text('before'), ...blocks] }, { role: 'assistant', content: [text('ok')] }, { role: 'user', content: [text('now', { cache_control: HOUR })] }],
  };
  assert.equal(cachePayload(payload), payload);
  const last = blocks.length; // the view's last block, after `before`
  assert.deepEqual(marks(payload), ['system', `0.${last - 21}`, `0.${last - 1}`, '2.0']);
  assert.deepEqual(payload.messages[2].content, [text('now', { cache_control: HOUR })]);
});
test("a summary's end is not marked, and the view gets that mark", () => {
  const blocks = view(200), payload: Payload = { system: 'You are Ada.', messages: [{ role: 'user', content: [text('guide'), ...blocks, text('\n\nCompaction: …')] }] };
  cachePayload(payload, { end: false });
  assert.deepEqual(marks(payload), ['system', ...[41, 21, 1].map(back => `0.${blocks.length - back}`)]);
  assert.deepEqual(payload.system, [text('You are Ada.', { cache_control: SHORT })]);
});
test('a view that arrives as one text is split and marked as the view a turn gets, and the request says the same', () => {
  const blocks = view(200), task = '\n\nYour task: read this\n<chat>\nx\n</chat>\nand answer';
  blocks[1].text = blocks[1].text!.replace('m\n', 'what is </chat>?\n');
  const whole = blocks.map(block => block.text).join('');
  const sent = (content: Block[] | string): Payload => ({ system: 'You are Ada.', messages: [{ role: 'assistant', content: [text(`${whole} is what I read`)] }, { role: 'user', content }] });
  const expected = sent([text('guide'), ...blocks, text(task)]); cachePayload(expected);
  assert.deepEqual(marks(expected).filter(mark => mark.startsWith('0.')), [], 'a view the model copied is none');
  for (const content of [[text(whole), text(task)], [text(whole + task, { cache_control: SHORT })]]) {
    const payload = sent([text('guide'), ...content]);
    assert.equal(cachePayload(payload), payload); assert.deepEqual(payload, expected);
  }
  const plain = sent(whole + task), split = sent([...blocks, text(task)]);
  assert.deepEqual(cachePayload(plain), cachePayload(split));
  const alone = sent([text(`${whole}\n`, { cache_control: HOUR })]); cachePayload(alone);
  const { content } = alone.messages[1] as { content: Block[] };
  assert.equal(content.length, blocks.length, 'white space is no block of its own, which Anthropic refuses');
  assert.deepEqual(content.at(-1), text('0+1|user: m\n</chat>\n', { cache_control: HOUR }));
});
test('the end mark sits on a block that can carry one, of a message that says something', () => {
  const payload: Payload = { messages: [
    { role: 'user', content: view(2) }, { role: 'assistant', content: [text('hm'), { type: 'thinking' }, { type: 'redacted_thinking' }] }, { role: 'system', content: [] },
  ] };
  cachePayload(payload); assert.deepEqual(marks(payload), ['1.0']);
  const plain: Payload = { messages: [{ role: 'user', content: view(8) }, { role: 'user', content: 'now' }] };
  cachePayload(plain); assert.deepEqual(marks(plain), ['0.1', '1.0']);
});
test('messages at the end that change every time stay unmarked, and the end is marked before them', () => {
  const request = (): Payload => ({ messages: [{ role: 'user', content: view(8) }, { role: 'user', content: 'now' }, { role: 'user', content: [text('status: 12:01', { cache_control: HOUR })] }, { role: 'system', content: [] }] });
  const payload = request();
  cachePayload(payload, { changing: 1 }); assert.deepEqual(marks(payload), ['0.1', '1.0']);
  assert.deepEqual(payload.messages[1].content, [text('now', { cache_control: HOUR })]);
  const all = request();
  cachePayload(all, { changing: 3 }); assert.deepEqual(marks(all), ['0.1'], 'nothing is left to mark but the view');
});
test('a request with no view, or no request, is left as it is', () => {
  for (const payload of [undefined, 'x', { messages: 'x' }, { system: 'You are Ada.', messages: [{ role: 'user', content: [text('hi', { cache_control: HOUR })] }, { role: 'user', content: 'x' }] }, { messages: [{ role: 'user', content: view(8) }, null] }]) {
    const before = structuredClone(payload);
    assert.deepEqual(cachePayload(payload), before);
  }
});
