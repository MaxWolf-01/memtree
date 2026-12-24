import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { existsSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { mock, test } from 'node:test';
import type { Ask, Image } from '../src/index.ts';
import { hostOf, long, open, scratch, settled } from './support.ts';

const image = (what: string, mimeType = 'image/png'): Image => ({ type: 'image', data: Buffer.from(what).toString('base64'), mimeType });

test('an image is kept once, as the host shrinks it, under a name that comes from the image as it was sent', async t => {
  const directory = scratch(t), shrunk: string[] = [];
  const shrink = async (image: Image) => { shrunk.push(image.data); return shrunk.length === 1 ? { ...image, data: Buffer.from('small').toString('base64'), mimeType: 'image/jpeg' } : undefined; };
  const memory = open(t, hostOf(directory, undefined, { shrink })), kept = () => readdirSync(join(directory, 'images'));
  const ref = await memory.keep(image('large'));
  assert.equal(ref, `[image ${createHash('sha256').update(image('large').data).digest('hex').slice(0, 16)}]`);
  assert.equal(await memory.keep(image('large')), ref); assert.equal(shrunk.length, 1);
  assert.deepEqual(kept(), [`${ref.slice(7, -1)}.jpg`]);
  const other = await memory.keep(image('left as it is', 'image/webp'));
  memory.append({ kind: 'user', text: `see ${other} and ${ref}, ${ref} again, [image 0000000000000000]` });
  assert.deepEqual(memory.images(memory.zoom(0)), [image('left as it is', 'image/webp'), image('small', 'image/jpeg')]);
});
test('an image of a type memory does not keep is named and left out; a store without images refuses one', async t => {
  const memory = open(t, hostOf(scratch(t)));
  assert.deepEqual(memory.images(await memory.keep(image('x', 'image/tiff'))), []);
  const host = hostOf(scratch(t)), bare = open(t, { ...host, store: { ...host.store, images: undefined } });
  await assert.rejects(bare.keep(image('x')), /keeps no images/);
  assert.deepEqual(bare.images('[image 0000000000000000]'), []);
});

test('a message with an image is summarized from it, however short; a copy of memory is not', async t => {
  const asks: Ask[] = [], memory = open(t, hostOf(scratch(t), (_, ask) => { asks.push(ask); return 'user: sent [image x], a red kite over a field'; }));
  const ref = await memory.keep(image('kite'));
  memory.append({ kind: 'user', text: ref }); memory.append({ kind: 'echo', text: `zoom: 0+1|user: ${ref}` });
  await memory.idle();
  assert.equal(asks.length, 1, 'a line longer than the bare name is no reason to ask again');
  const [task, name, shown] = asks[0].messages[0].content.slice(-3);
  assert.match(task.type === 'text' ? task.text : '', /<\/input>\nAfter <input>, each image it names follows its \[image <name>\]/);
  assert.deepEqual([name, shown], [{ type: 'text', text: `\n${ref}` }, image('kite')]);
  assert.equal(memory.line({ l: 0, i: 1 }), `echo: zoom: 0+1|user: ${ref}`);
});

for (const [what, text, line] of [['long', long(''), 'user: a line without the image'], ['short', '', undefined]] as const)
  test(`the line of a ${what} message whose images keep failing is written without them`, async t => {
    mock.timers.enable({ apis: ['Date', 'setTimeout'], now: 0 }); t.after(() => mock.timers.reset());
    const sent: boolean[] = [];
    const memory = open(t, hostOf(scratch(t), (_, { messages: [{ content }] }) => {
      const images = content.some(block => block.type === 'image'); sent.push(images);
      if (images) throw new Error('cannot read the image');
      return 'user: a line without the image';
    }, { retryMs: [1000, 1000] }));
    const ref = await memory.keep(image('broken'));
    memory.append({ kind: 'user', text: ref + text }); await memory.idle();
    for (let k = 0; k < 2; k++) { assert.equal(memory.line({ l: 0, i: 0 }), undefined); mock.timers.tick(1000); await settled(); await memory.idle(); }
    assert.equal(memory.line({ l: 0, i: 0 }), line ?? `user: ${ref}`);
    assert.deepEqual(sent, [true, true, true, false]);
  });
test('a provider that is down costs no message the line of its images', async t => {
  mock.timers.enable({ apis: ['Date', 'setTimeout'], now: 0 }); t.after(() => mock.timers.reset());
  const memory = open(t, hostOf(scratch(t), () => { if (Date.now() < 60_000) throw new Error('overloaded'); return 'user: a red kite'; }));
  memory.append({ kind: 'user', text: await memory.keep(image('kite')) }); await memory.idle();
  for (let k = 0; k < 9; k++) { mock.timers.tick(10_000); await settled(); await memory.idle(); }
  assert.equal(memory.line({ l: 0, i: 0 }), 'user: a red kite');
});
test('a short message whose images the model refuses is its own line', async t => {
  const memory = open(t, hostOf(scratch(t), () => ({ text: '', stop: 'refused' as const })));
  const ref = await memory.keep(image('refused'));
  memory.append({ kind: 'user', text: ref }); await memory.idle();
  assert.equal(memory.line({ l: 0, i: 0 }), `user: ${ref}`);
});
test('a memory that closes on a third try with images does not try without them', async t => {
  mock.timers.enable({ apis: ['Date', 'setTimeout'], now: 0 }); t.after(() => mock.timers.reset());
  let calls = 0;
  const memory = open(t, hostOf(scratch(t), () => { if (++calls < 3) throw new Error('down'); return calls === 3 ? new Promise<never>(() => {}) : 'late'; }, { retryMs: [1000, 1000] }));
  memory.append({ kind: 'user', text: await memory.keep(image('kite')) }); await memory.idle();
  for (let k = 0; k < 2; k++) { mock.timers.tick(1000); await settled(); }
  assert.equal(calls, 3); await memory.close();
  assert.equal(calls, 3);
});
test('a closed memory keeps no image, nor one it was still shrinking', async t => {
  const directory = scratch(t), shrunk = Promise.withResolvers<undefined>(), memory = open(t, hostOf(directory, undefined, { shrink: () => shrunk.promise }));
  const keeping = memory.keep(image('large')); await memory.close(); shrunk.resolve(undefined);
  await assert.rejects(keeping, /Memory is closed/); await assert.rejects(memory.keep(image('later')), /Memory is closed/);
  assert.ok(!existsSync(join(directory, 'images')));
});
