import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import fs, { chmodSync, existsSync, lstatSync, mkdirSync, statSync, writeFileSync } from 'node:fs';
import { syncBuiltinESMExports } from 'node:module';
import { createConnection, createServer } from 'node:net';
import { join } from 'node:path';
import { test, type TestContext } from 'node:test';
import { lock } from '../src/index.ts';
import { scratch } from './support.ts';

test('one process holds a memory: the next is told by whom, and can hold it once it is let go', async t => {
  const directory = scratch(t), release = await lock(directory, 'Ada, process 7');
  const socket = statSync(join(directory, 'lock.sock'));
  assert.ok(socket.isSocket(), 'the name pi-optchat locks by'); assert.equal(socket.mode & 0o777, 0o600);
  await assert.rejects(lock(directory, 'Bo'), { message: `The memory in ${directory} is held by Ada, process 7` });
  await release();
  await (await lock(directory, 'Bo'))();
});
test('a holder that was killed holds nothing', async t => {
  const directory = scratch(t);
  const child = spawn(process.execPath, ['--input-type=module', '-e', `import { lock } from ${JSON.stringify(import.meta.resolve('../src/index.ts'))}; await lock(${JSON.stringify(directory)}, 'the child'); console.log('held'); setInterval(() => {}, 1e6);`], { stdio: ['ignore', 'pipe', 'inherit'] });
  t.after(() => child.kill('SIGKILL'));
  await once(child.stdout, 'data');
  await assert.rejects(lock(directory, 'Bo'), /held by the child/);
  child.kill('SIGKILL'); await once(child, 'exit');
  assert.ok(existsSync(join(directory, 'lock.sock')), 'its socket is left behind');
  await (await lock(directory, 'Bo'))();
});
test('a holder outlives one who asks and is gone before the answer', async t => {
  const directory = scratch(t), release = await lock(directory, 'Ada');
  const asking = createConnection(join(directory, 'lock.sock')); await once(asking, 'connect'); asking.destroy(); await once(asking, 'close');
  await assert.rejects(lock(directory, 'Bo'), /held by Ada/);
  await release();
});
test('a holder that says nothing is still one, and one that never answers keeps the lock', async t => {
  for (const [answer, message] of [[true, /held by another process/], [false, /did not answer, so its lock is not taken/]] as const) {
    const directory = scratch(t), server = createServer(socket => { if (answer) socket.end(); });
    server.listen(join(directory, 'lock.sock')); await once(server, 'listening');
    await assert.rejects(lock(directory, 'Bo'), message);
    server.close();
  }
});
test('what is no lock is never removed, and a path no socket can have is refused', async t => {
  const directory = scratch(t), file = join(directory, 'lock.sock');
  writeFileSync(file, 'mine');
  await assert.rejects(lock(directory, 'Bo'), /is not a lock\. Move it away/); assert.ok(existsSync(file));
  const deep = join(directory, 'd'.repeat(100)); mkdirSync(deep);
  await assert.rejects(lock(deep, 'Bo'), /too long for a socket/);
  await assert.rejects(lock(join(directory, 'missing'), 'Bo'), { code: /EACCES|ENOENT/ });
});
test('a socket this process may not ask is not taken for one left behind', { skip: process.getuid?.() === 0 && 'root may ask any' }, async t => {
  const directory = scratch(t), release = await lock(directory, 'Ada');
  chmodSync(join(directory, 'lock.sock'), 0);
  await assert.rejects(lock(directory, 'Bo'), { code: 'EACCES' });
  await release();
});
/** Stands in for a function of node:fs until the test ends. */
function standIn<F extends 'statSync' | 'chmodSync'>(t: TestContext, name: F, instead: () => unknown) {
  t.mock.method(fs, name, instead as never); syncBuiltinESMExports();
  t.after(() => { t.mock.restoreAll(); syncBuiltinESMExports(); });
}
test('a lock another process took meanwhile is left alone, and one that cannot be closed to others is let go', async t => {
  const directory = scratch(t), file = join(directory, 'lock.sock');
  const child = spawn(process.execPath, ['-e', `require('node:net').createServer().listen(${JSON.stringify(file)}, () => process.kill(process.pid, 'SIGKILL'))`]);
  await once(child, 'exit');
  const stale = lstatSync(file);
  standIn(t, 'statSync', () => ({ ino: stale.ino + 1 }));
  await assert.rejects(lock(directory, 'Bo'), /changed hands/); assert.equal(lstatSync(file).ino, stale.ino);
  t.mock.restoreAll();
  standIn(t, 'chmodSync', () => { throw new Error('no such right'); });
  await assert.rejects(lock(directory, 'Bo'), /no such right/); assert.ok(!existsSync(file));
});
