import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { TestContext } from 'node:test';
import { files, Memory, type Ask, type Host, type Reply } from '../src/index.ts';

// Every line is flushed to disk, which costs nothing in memory.
const root = existsSync('/dev/shm') ? '/dev/shm' : tmpdir();
export function scratch(t: TestContext) {
  const directory = mkdtempSync(join(root, 'memtree-'));
  t.after(() => rmSync(directory, { recursive: true, force: true }));
  return directory;
}
export const KINDS = { user: "the user's words", talk: 'replies', tool: 'tool calls', echo: 'tool results' };
type Kind = keyof typeof KINDS;

/** What a request asks a line for: its task, the view it carries, and the line's place in the tree. */
export function asked({ messages: [{ content }] }: Ask) {
  const texts = content.flatMap(block => block.type === 'text' ? [block.text] : []);
  const task = texts.find(text => text.startsWith('\n\nCompaction:'))!, view = texts.slice(1, texts.indexOf(task)).join('');
  const [, message] = /compress message (\d+)/.exec(task) ?? [], [, first, half] = /merge lines (\d+)\+(\d+)/.exec(task) ?? [];
  const part = message ? { l: 0, i: Number(message) } : { l: Math.log2(Number(half)) + 1, i: Number(first) / Number(half) / 2 };
  return { task, view, part, source: /<input>\n([\s\S]*)\n<\/input>/.exec(task)![1] };
}
/** Fails once `signal` aborts, as a model call does. */
export const over = (signal: AbortSignal) => new Promise<never>((_, stop) => signal.addEventListener('abort', () => stop(signal.reason), { once: true }));
export type Asked = ReturnType<typeof asked>;
/** The host most tests need: a log in a scratch directory, and a stand-in for the model that writes every line with `line`, its answer begun at once. */
export function hostOf(directory: string, line: (asked: Asked, ask: Ask) => string | Reply | Promise<string | Reply> = () => 'a line', more: Partial<Host<Kind>> = {}): Host<Kind> {
  return {
    name: 'Ada', kinds: KINDS, prompt: () => ({ system: 'You are Ada.' }), warn: () => {},
    store: files(directory, { warn: more.warn ?? (() => {}) }),
    model: async (ask, signal, started) => { started(); const reply = await Promise.race([line(asked(ask), ask), over(signal)]); return typeof reply === 'string' ? { text: reply } : reply; },
    ...more,
  };
}
/** A memory over `host`, closed when the test ends. */
export function open<K extends string>(t: TestContext, host: Host<K>) {
  const memory = new Memory<K>(host);
  t.after(() => memory.close());
  return memory;
}
/** A message long enough to need the model. */
export const long = (what: unknown) => `${what} ${'.'.repeat(700)}`;
export const parts = (memory: { view: readonly { l: number; i: number }[] }) => memory.view.map(p => [p.l, p.i]);
/** Every line of the day files in `directory`. */
export const linesIn = (directory: string) => readdirSync(directory).sort().map(file => readFileSync(join(directory, file), 'utf8')).join('');
/** Resolves once everything already due has run. */
export const settled = () => new Promise(resolve => setImmediate(resolve));
