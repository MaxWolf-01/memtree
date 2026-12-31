import assert from 'node:assert/strict';
import { cpSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';
import { cachePayload, end, readMemory, start } from '../src/index.ts';
import { hostOf, linesIn, long, open, parts, scratch } from './support.ts';

const when = (first: Date, last: Date) => `${first.toISOString()}..${last.toISOString()}`;
/** The id, the size and the two times of each line of a view. */
const heads = (text: string) => text.split('\n').filter(line => /^\d/.test(line)).map(line => /^(\d+)\+(\d+) (\S+)\.\.(\S+)\|/.exec(line)!.slice(1));
const day = (n: number) => new Date(Date.UTC(2026, 0, 1 + n)).toISOString();

test("a line carries the first and last time of its messages as the host words them, in the view, in a fold and where zoom opens it", async t => {
  // Message 2 was sent before the two logged ahead of it.
  const dates = [day(3), day(4), day(1), day(5)], memory = open(t, hostOf(scratch(t), () => 'a line', { when, merges: 'at once' }));
  for (const date of dates) memory.append({ kind: 'user', text: long(date), date });
  await memory.idle();
  assert.equal(memory.render(), `<chat>\n${dates.map((date, i) => `${i}+1 ${date}..${date}|a line`).join('\n')}\n</chat>`);
  assert.equal((await memory.turn({ carries: [3] })).view.join(''), memory.render().replace(/\n3\+1.*/, ''));
  assert.equal(memory.zoom(0, 4), `0+2 ${day(3)}..${day(4)}|a line a line\n2+2 ${day(1)}..${day(5)}|a line a line`);
  assert.equal(memory.zoom(2), `2+1 ${day(1)}..${day(1)}|user: ${long(day(1))}`);
  assert.equal(memory.fold(100), `0+4 ${day(1)}..${day(5)}|a line a line a line a line`);
});

test('a line whose messages have no readable time shows none, and one bad time hides no other', async t => {
  const memory = open(t, hostOf(scratch(t), () => 'a line', { when, merges: 'at once' }));
  for (const date of ['yesterday', day(1), 'yesterday', 'later']) memory.append({ kind: 'user', text: 'x', date });
  await memory.idle();
  assert.equal(memory.zoom(0, 4), `0+2 ${day(1)}..${day(1)}|user: x user: x\n2+2|user: x user: x`);
});

test('with times too, a view keeps to its budget, and between batches only grows at its end, so the cached start stays', async t => {
  const memory = open(t, hostOf(scratch(t), () => 'x'.repeat(300), { budget: 6000, when }));
  let before: string[] = [], batches = 0;
  for (let i = 0; i < 80; i++) {
    memory.append({ kind: 'user', text: long(i), date: day(i) }); await memory.idle();
    const lines = memory.render().split('\n').slice(1, -1), size = Buffer.byteLength(memory.render());
    assert.equal(memory.status.viewBytes, size);
    assert.ok(size <= 6000, `${size} bytes`);
    assert.deepEqual(heads(lines.join('\n')), memory.view.map(part => [`${start(part)}`, `${2 ** part.l}`, day(start(part)), day(end(part) - 1)]));
    if (lines.length > before.length) assert.deepEqual(lines.slice(0, -1), before); else batches++;
    before = lines;
  }
  assert.ok(batches > 2);

  const { view } = await memory.turn();
  const request = { system: 's', messages: [{ role: 'user', content: view.map(text => ({ type: 'text', text })) }] };
  cachePayload(request);
  assert.ok(request.messages[0].content.some(block => 'cache_control' in block), 'the marks find a view with times');
});

test('a memory written without times opens with them, reads the same each time it opens, and without them again byte for byte', async t => {
  const directory = scratch(t), read: string[] = [];
  cpSync(new URL('written/memtree-0.1.0', import.meta.url), directory, { recursive: true });
  const plain = readFileSync(join(directory, 'view.txt'), 'utf8'), logged = linesIn(join(directory, 'main')).trim().split('\n').map(line => (JSON.parse(line) as { date: string }).date);
  const host = hostOf(directory, ({ view }) => { read.push(view); return 'a line'; }, { budget: 6000, when });
  const memory = open(t, host), view = memory.render();
  assert.deepEqual(heads(view), memory.view.map(part => [`${start(part)}`, `${2 ** part.l}`, logged[start(part)], logged[end(part) - 1]]));
  assert.equal(view.replace(/^(\d+\+\d+) [^|]*/gm, '$1'), plain);
  assert.equal(readMemory(host).render(), view);
  assert.equal(readMemory({ ...host, when: undefined }).render(), plain);

  memory.append({ kind: 'user', text: long('new') }); await memory.idle();
  assert.doesNotMatch(read[0], /^\d+\+\d+ /m, 'the model writing a line reads no times');
  const shape = parts(memory), grown = memory.render(); await memory.close();
  const again = open(t, host);
  assert.deepEqual(parts(again), shape); assert.equal(again.render(), grown);
});
