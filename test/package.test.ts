import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { builtinModules } from 'node:module';
import { join } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { scratch } from './support.ts';

const root = fileURLToPath(new URL('..', import.meta.url)), read = (file: string) => readFileSync(join(root, file), 'utf8');
const manifest = JSON.parse(read('package.json')) as Record<string, unknown> & { version: string };

test('the library imports only itself and node, and holds no prompt, path or setting of a host', () => {
  assert.deepEqual([manifest.dependencies, manifest.peerDependencies, manifest.optionalDependencies], [undefined, undefined, undefined]);
  for (const name of readdirSync(join(root, 'src'))) {
    const source = read(`src/${name}`);
    for (const [, from] of source.matchAll(/(?:\bfrom|\bimport\(?|\brequire\()\s*['"]([^'"]+)['"]/g))
      assert.ok(from.startsWith('./') || builtinModules.includes(from.replace(/^node:/, '')), `${name} imports ${from}`);
    assert.doesNotMatch(source, /hypervisor|jarvis|skilltree|process\.env|homedir|\.pi\b/i, name);
    // The name is allowed where a comment credits it, never in what a model reads.
    for (const line of source.split('\n')) if (/optchat/i.test(line)) assert.match(line, /^\s*(\/\/|\/?\*)/, `${name}: ${line}`);
  }
});

test('the packed library carries both licences, installs with no script run, and runs a turn', { timeout: 60_000 }, t => {
  const directory = scratch(t), project = join(directory, 'project'), env = { PATH: process.env.PATH, HOME: directory, npm_config_offline: 'true', npm_config_update_notifier: 'false' };
  const run = (cwd: string, command: string, ...args: string[]) => execFileSync(command, args, { cwd, env, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] });
  run(root, 'npm', 'pack', '--pack-destination', directory);
  mkdirSync(project); writeFileSync(join(project, 'package.json'), '{ "type": "module", "private": true }');
  run(project, 'npm', 'install', '--ignore-scripts', join(directory, `memtree-${manifest.version}.tgz`));
  const installed = join(project, 'node_modules/memtree');
  assert.deepEqual(readdirSync(installed).sort(), ['LICENSE', 'LICENSE-pi-optchat', 'README.md', 'THIRD_PARTY_NOTICES.md', 'dist', 'package.json']);
  for (const file of ['LICENSE', 'LICENSE-pi-optchat', 'THIRD_PARTY_NOTICES.md']) assert.equal(readFileSync(join(installed, file), 'utf8'), read(file));
  assert.match(read('LICENSE-pi-optchat'), /MIT License\n\nCopyright \(c\) 2026 Jonas Silva\n\nPermission is hereby granted[\s\S]*THE SOFTWARE IS PROVIDED "AS IS"/);

  writeFileSync(join(project, 'turn.ts'), `
import { files, lock, Memory, type Host } from 'memtree';
const host: Host<'user' | 'talk'> = {
  name: 'Ada', store: files('memory'), kinds: { user: 'the words of the user', talk: 'replies' },
  prompt: () => ({ system: 'You are Ada.' }), model: async () => ({ text: 'user: a long story' }),
};
const release = await lock('memory', 'turn.ts'), memory = new Memory(host);
memory.append({ kind: 'user', text: 'story '.repeat(200) });
const now = memory.append({ kind: 'user', text: 'and then?' });
console.log(JSON.stringify(await memory.turn({ carries: [now] })));
await memory.close(); await release();
`);
  assert.deepEqual(JSON.parse(run(project, process.execPath, 'turn.ts')), { view: ['<chat>\n0+1|user: a long story\n</chat>'], missing: 0 });
  run(project, process.execPath, join(root, 'node_modules/typescript/bin/tsc'), '--noEmit', '--strict', '--module', 'nodenext', '--target', 'es2024', '--types', 'node', '--typeRoots', join(root, 'node_modules/@types'), 'turn.ts');
});
