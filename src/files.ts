import { closeSync, existsSync, fstatSync, fsyncSync, mkdirSync, openSync, readdirSync, readFileSync, readSync, renameSync, statSync, truncateSync, writeFileSync, writeSync } from 'node:fs';
import { dirname, join } from 'node:path';
import type { Entry, Node, Part } from './memory.ts';
import { EXTENSIONS, type Mime, type Saved, type Store } from './store.ts';

/** The two ways memory's files change, for a host whose writes go through a guard of its own.
 * Each makes the directories on the way and is on disk when it returns. */
export interface Writes {
  /** Adds `line` and its newline, and returns the file's new size.
   * With `size`, throws and writes nothing unless the file has that size, 0 for one that is not there.
   * A last line left without its newline is ended first. */
  append(file: string, line: string, size?: number): number;
  /** Puts `data` in place of what was there, whole or not at all. */
  replace(file: string, data: string | Uint8Array): void;
}

function atomicWrite(file: string, data: string | Uint8Array) {
  mkdirSync(dirname(file), { recursive: true, mode: 0o700 });
  const temporary = `${file}.${process.pid}.tmp`, fd = openSync(temporary, 'w', 0o600);
  try { writeFileSync(fd, data); fsyncSync(fd); } finally { closeSync(fd); }
  renameSync(temporary, file);
  const parent = openSync(dirname(file), 'r');
  try { fsyncSync(parent); } finally { closeSync(parent); }
}
const otherWriter = (file: string) => new Error(`Another process wrote ${file}: one process writes a memory. Nothing was written.`);
function appendLine(file: string, line: string, size?: number) {
  mkdirSync(dirname(file), { recursive: true, mode: 0o700 });
  const fd = openSync(file, 'a+', 0o600);
  try {
    const length = fstatSync(fd).size, last = Buffer.alloc(1);
    if (size !== undefined && length !== size) throw otherWriter(file);
    const torn = length > 0 && readSync(fd, last, 0, 1, length - 1) === 1 && last[0] !== 0x0a;
    const data = Buffer.from(`${torn ? '\n' : ''}${line}\n`);
    // A write cut short is undone, so the file keeps the size the next append expects.
    // If the undo fails too, the write's own error is still the one thrown.
    try { if (writeSync(fd, data) !== data.length) throw new Error(`Incomplete write: ${file}`); }
    catch (error) { try { truncateSync(file, length); } catch {} throw error; }
    fsyncSync(fd);
    return length + data.length;
  } finally { closeSync(fd); }
}
const disk: Writes = { append: appendLine, replace: atomicWrite };

const MIMES = new Map<string, Mime>((Object.keys(EXTENSIONS) as Mime[]).map(mime => [EXTENSIONS[mime], mime]));
const pad = (n: number) => String(n).padStart(2, '0');
/** The file of the local day, which splits a log only to keep its files small. */
const today = (date = new Date()) => `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}.jsonl`;
const logs = (dir: string) => existsSync(dir) ? readdirSync(dir).filter(name => name.endsWith('.jsonl')).sort().map(name => join(dir, name)) : [];

/** Memory as files in one directory:
 * - `main/<day>.jsonl`: the messages, one a line, `{i, kind, text, date, size}` and the host's own fields
 * - `tree/<day>.jsonl`: the lines written, `{l, i, text, size}`
 * - `view.json`: the view as `[l, i]` pairs, oldest first, as of its last merge
 * - `batch.json`: the summaries' own view, and how far each view's merging is
 * - `images/<name>.<ext>`: the images messages name */
export function files(directory: string, { writes = disk, warn = console.error }: { writes?: Writes; warn?: (problem: string) => void } = {}): Store {
  /** Each log file's size as this store last left it, so a write by another process is refused instead of interleaved. */
  const sizes = new Map<string, number>();
  const main = join(directory, 'main'), images = join(directory, 'images');
  const read = (name: string) => {
    const file = join(directory, name);
    // An unreadable view is worked out again, as a damaged one is.
    try { return existsSync(file) ? readFileSync(file, 'utf8') : undefined; } catch { return ''; }
  };
  const records = (sub: string) => logs(join(directory, sub)).flatMap(file => {
    const data = readFileSync(file);
    if (sub === 'main') sizes.set(file, data.length);
    return data.toString('utf8').split('\n').flatMap((line, k) => {
      if (!line.trim()) return [];
      try { return [JSON.parse(line) as unknown]; } catch { warn(`Skipped a damaged line, ${file}:${k + 1}`); return []; }
    });
  });
  const unseen = () => {
    const now = logs(main);
    return now.length !== sizes.size || now.some(file => statSync(file).size !== sizes.get(file));
  };
  return {
    /** A process may be writing meanwhile: the view refers only to lines written before it, and a line only to messages logged
     * before it, so in this order nothing read refers to a record not read yet. */
    load(): Saved {
      sizes.clear();
      const batch = read('batch.json'), view = read('view.json'), tree = records('tree');
      return { view, batch, tree, entries: records('main') };
    },
    append(entry: Entry) {
      const file = join(main, today());
      if (!sizes.has(file) && unseen()) throw otherWriter(file);
      sizes.set(file, writes.append(file, JSON.stringify(entry), sizes.get(file) ?? 0));
    },
    appendNode(node: Part & Node) { writes.append(join(directory, 'tree', today()), JSON.stringify(node)); },
    saveView(view, batch) {
      writes.replace(join(directory, 'view.json'), view);
      writes.replace(join(directory, 'batch.json'), batch);
    },
    images: {
      put(name, mimeType, data) { writes.replace(join(images, `${name}.${EXTENSIONS[mimeType]}`), data); },
      get(name) {
        for (const [extension, mimeType] of MIMES) {
          const file = join(images, `${name}.${extension}`);
          if (existsSync(file)) return { mimeType, data: readFileSync(file) };
        }
        return undefined;
      },
    },
  };
}
