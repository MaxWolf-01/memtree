import { splitView } from './cache.ts';
import { lineWriter } from './compactor.ts';
import { MemoryError } from './errors.ts';
import { keepImage, namedImages, ref, type Image } from './images.ts';
import type { Saved, Store } from './store.ts';

// ---- what a host hands in ----

export interface Host<K extends string = string> {
  /** Whose memory this is, as the model writing a line reads it. */
  name: string;
  /** Where the memory lives: `files(directory)`, or the host's own. */
  store: Store;
  /** The kinds of message this host logs, each with the words that explain it to the model writing a line.
   * `tool` and `echo`, where a host has them, are a tool's call, `<name> <arguments>`, and its result, `<name>: <text>`. */
  kinds: Record<K, string>;
  /** One model call. The host owns the provider, the sign-in, the effort, the cache's lifetime and the usage ledger. */
  model: Model;
  /** The turns' system prompt, which summaries send too so that both read one cache, and the host's own rules for writing a line.
   * Asked per summary. */
  prompt: () => { system: string; rules?: string };
  /** How a message is headed where the model reads it: its kind, unless the host says more. */
  head?: (entry: Logged<K>) => string;
  /** How the first and last time of a line's messages read, in a few words without a line break, such as `12-25 14:25-16:35`; one
   * message gives the same time twice.
   * Each line a turn or a tool reads then carries them behind its id, `id+n 12-25 14:25-16:35|text`; the model writing a line reads none.
   * Two times must always read the same: a view that changes is paid for again. */
  when?: (first: Date, last: Date) => string;
  /** The view's budget in bytes: it grows to this and merges down to half of it. */
  budget?: number;
  /** When two lines are merged: once a view is over its budget and needs the merge, or as soon as both are written. */
  merges?: 'when needed' | 'at once';
  /** The wait after a failed summary, doubling from the first to the longest. */
  retryMs?: [first: number, longest: number];
  /** Makes an image small enough to keep; without an answer it is kept as it is. */
  shrink?: (image: Image) => Promise<Image | undefined>;
  /** Told each line once it is saved. */
  onLine?: (part: Part, text: string) => void;
  /** Told whenever `status` or the view may have changed. */
  onChange?: () => void;
  /** Told what went wrong that memory goes on without; `console.error` unless the host says. */
  warn?: (problem: string) => void;
}

/** A request for the line `part`: `system` and `messages` are what to send, with the turns' tools, so that it reads what the turns cached. */
export interface Ask { part: Part; system: string; messages: { role: 'user' | 'assistant'; content: Block[] }[] }
export type Block = { type: 'text'; text: string } | Image;
/** What the model answered, and why that is no whole line, if it is none: `unfinished` where it ran out of tokens or called a tool,
 * `refused` where the model or the provider's filter did, in which case asking again would give the same. */
export interface Reply { text: string; stop?: 'unfinished' | 'refused' }
/** Throws where no answer came, and memory asks again later.
 * `started`, if the host calls it once the answer begins, lets summaries that share this one's cache go ahead sooner. */
export type Model = (ask: Ask, signal: AbortSignal, started: () => void) => Promise<Reply>;

/** Whatever else a host puts on a message (a window, a receipt, an origin) is stored and handed back untouched. */
export type Message<K extends string = string> = { kind: K; text: string; date?: string; [field: string]: unknown };
export interface Logged<K extends string = string> { readonly i: number; readonly kind: K; readonly text: string; readonly date: string; readonly [field: string]: unknown }
/** A logged message as the log keeps it: `size` is the bytes of its head and text. */
export interface Entry<K extends string = string> extends Logged<K> { readonly size: number }
/** The line `i` of level `l`: it stands for the 2^l messages from i * 2^l on. */
export interface Part { l: number; i: number }
/** A line that is written. `size` is its bytes in a view. */
export interface Node { text: string; size: number }

// ---- what it gets back ----

/** `view` is in the blocks `cachePayload` puts its marks between; joined they are the view.
 * `missing` counts the lines that show as placeholders. */
export interface Turn { view: string[]; missing: number }
export interface Status {
  messages: number; lines: number; viewBytes: number;
  /** Lines written, of all that were owed since none last were. */
  done: number; total: number;
  /** Lines that failed and wait to be tried again, the last error among them, and when the next is due. */
  failing: number; error?: string; retryAt?: Date;
}

/** The bytes the model is asked to keep a line to. */
export const NODE = 512;
/** The longest line kept without asking again, and the longest message, or pair of lines, that is its own line. */
export const ACCEPTED = 640;
const VIEW = 128_000;
/** The most characters of a tool's result a host logs, by `cap`. */
export const CAP = 30_000;
/** The most characters of one message a summary is sent, so a huge paste can't overflow it; zoom still pages through all of it. */
export const SOURCE = 100_000;
/** The most characters one zoom into a message returns, so a page stays under CAP instead of losing its middle. */
export const PAGE = 25_000;
/** The most search hits on one page, and the characters shown of each. */
const HITS = 20, SNIPPET = 200;
/** The most summaries written at once, and how many unwritten lines a new message's line waits behind. */
const JOBS = 8;
/** How often a line that keeps failing is reported. */
const REPORT_MS = 3_600_000;
/** How many times a message with images fails before its line is also asked for without them. */
const IMAGE_FAILURES = 2;

/** What a line is written from. `call` is the tool call a tool's result answers, raw, since its own line is often not written yet.
 * `images` are the kept images the source names, in order: a message with any is summarized even when short, since its line is all
 * that merges will ever know of them. */
export interface Compression { context: string; source: string; part: Part; call?: { i: number; text: string }; images: { name: string; image: Image }[] }
/** The model gives no line for this source however often it is asked, so its start is kept instead. */
export class Refused extends Error {}

const key = ({ l, i }: Part) => l * 2 ** 40 + i;
const UNWRITTEN = '(not summarized yet: zoom it)';
const CLIPPED = '(not summarized: zoom it)';
/** The first message a line stands for, and the one after its last. */
export const start = ({ l, i }: Part) => i * 2 ** l;
export const end = (part: Part) => start(part) + 2 ** part.l;
const parentOf = ({ l, i }: Part): Part => ({ l: l + 1, i: Math.floor(i / 2) });
export const bytes = (s: string) => Buffer.byteLength(s);
const UNWRITTEN_BYTES = bytes(UNWRITTEN);
const flat = (s: string) => s.replace(/[\r\n]+/g, ' ');
/** The first `limit` bytes, without a split character at the end. */
export const cut = (s: string, limit: number) => Buffer.from(s).subarray(0, limit).toString('utf8').replace(/\uFFFD+$/, '');
const messageOf = (error: unknown) => error instanceof Error ? error.message : String(error);
export const label = (part: Part) => `${start(part)}+${2 ** part.l}`;
export const VIEW_OPEN = '<chat>\n', VIEW_CLOSE = '\n</chat>';
const VIEW_FRAME_BYTES = bytes(`${VIEW_OPEN}</chat>`);
const frame = (lines: string[]) => `${VIEW_OPEN}${lines.join('\n')}${VIEW_CLOSE}`;
const HIGH = /[\ud800-\udbff]/, LOW = /[\udc00-\udfff]/;
const notice = (omitted: number) => `\n[${omitted} characters omitted; head and tail retained]\n`;
/** A text over `limit` characters keeps its head and tail. */
export function cap(text: string, limit = CAP) {
  if (text.length <= limit) return text;
  const half = Math.max(0, Math.floor((limit - notice(text.length).length) / 2));
  const head = text.slice(0, HIGH.test(text[half - 1]) ? half - 1 : half);
  const tail = text.slice(LOW.test(text[text.length - half]) ? text.length - half + 1 : text.length - half);
  return head + notice(text.length - head.length - tail.length) + tail;
}
/** Up to `limit` characters of `text` from `offset`, at most PAGE, and a line saying which they are and where the next page starts.
 * Without an `offset`, a text that fits is given as it is.
 * `what` names the text in a refusal.
 * Never splits a character: a page starts on a pair's first half and ends after its second. */
export function pageOf(text: string, what: string, offset?: number, limit = PAGE): string {
  const page = Math.min(limit, PAGE);
  if (!count(page) || page < 1) throw new MemoryError('limit must be a positive integer.');
  if (offset === undefined && text.length <= page) return text;
  if (offset !== undefined && (!count(offset) || offset >= Math.max(1, text.length)))
    throw new MemoryError(`${what} has ${text.length} characters; offset must be 0 to ${Math.max(0, text.length - 1)}.`);
  const from = (offset ?? 0) - (LOW.test(text[offset ?? 0] ?? '') ? 1 : 0);
  let to = Math.min(text.length, from + page);
  // A page of one half takes the whole pair, so the next offset always moves forward.
  if (to < text.length && HIGH.test(text[to - 1])) to += to - 1 === from ? 1 : -1;
  return `${text.slice(from, to)}\n[showing characters ${from}-${to} of ${text.length}${to < text.length ? `; next page: offset ${to}` : ''}]`;
}

/** The index of the view's most due pair of sibling lines whose parent is written, or -1.
 * A pair is as due as long ago it ended, in its own line size; equal pairs go oldest first.
 * This is the order of Taelin's rollback push (his recipe, §3.2). */
function mostDue(view: readonly Part[], total: number, written: (part: Part) => boolean) {
  let best = -1, due = -Infinity;
  for (let j = 0; j + 1 < view.length; j++) {
    const a = view[j], b = view[j + 1];
    if (a.l !== b.l || a.i % 2 || b.i !== a.i + 1) continue;
    const age = (total - (end(b) - 1)) / 2 ** a.l;
    if (age > due && written({ l: a.l + 1, i: a.i / 2 })) { best = j; due = age; }
  }
  return best;
}

/** The bytes a line takes in a view beside its text. */
const headBytes = (head: string) => bytes(`${head}|\n`);
/** A view: lines that tile the log, oldest first.
 * It grows a line per message and, once over `high` bytes or when forced, merges its most due pairs in one batch down to `low`,
 * merging what it can at each change until then. */
class Sawtooth {
  readonly parts: Part[] = [];
  private measured = 0;
  merging = false;
  readonly high: number;
  readonly low: number;
  /** A line's bytes, its text taken as `unwritten` bytes where it has none yet. */
  readonly sizeOf: (part: Part, unwritten?: number) => number;
  private readonly written: (part: Part) => boolean;
  constructor(high: number, low: number, sizeOf: (part: Part, unwritten?: number) => number, written: (part: Part) => boolean) {
    this.high = high; this.low = low; this.sizeOf = sizeOf; this.written = written;
  }
  get size() { return this.measured; }
  push(part: Part) { this.parts.push(part); this.measured += this.sizeOf(part); }
  /** The line covering message `at`. The lines tile the log in order, so a binary search finds it. */
  covering(at: number): Part {
    let lo = 0;
    for (let hi = this.parts.length - 1; lo < hi;) {
      const mid = (lo + hi + 1) >> 1;
      if (start(this.parts[mid]) > at) hi = mid - 1; else lo = mid;
    }
    return this.parts[lo];
  }
  /** A message's line grew by `more` bytes. After a damaged tree file a saved parent can already hide it. */
  grew(i: number, more: number) { if (this.covering(i).l === 0) this.measured += more; }
  /** Returns whether any lines merged. */
  fit(total: number, force = false) {
    const lines = this.parts.length;
    if (force || this.size > this.high) this.merging = true;
    while (this.merging && this.size > this.low) {
      const best = mostDue(this.parts, total, this.written);
      if (best < 0) break;
      const a = this.parts[best], b = this.parts[best + 1], parent = { l: a.l + 1, i: a.i / 2 };
      this.measured += this.sizeOf(parent) - this.sizeOf(a) - this.sizeOf(b);
      this.parts.splice(best, 2, parent);
    }
    if (this.size <= this.low) this.merging = false;
    return this.parts.length < lines;
  }
}

const object = (value: unknown): value is Record<string, unknown> => typeof value === 'object' && value !== null;
const count = (value: unknown): value is number => Number.isSafeInteger(value) && (value as number) >= 0;

interface Failure { at: number; tries: number; reported: number }

/** The log is authoritative.
 * The view grows a line per message and, once it passes its budget, merges its most due pairs in one batch down to half of it, so
 * between batches it only grows at its end and stays cached.
 * Summaries read a view of their own, merged further, to between an eighth and a quarter of the budget, so that parallel ones share
 * a cache. */
export class Memory<K extends string = string> {
  private readonly log: Entry<K>[] = [];
  private readonly tree = new Map<number, Node>();
  /** Lines' heads with their times, which never change: the messages a line stands for are all logged. */
  private readonly heads = new Map<number, string>();
  private readonly chat: Sawtooth;
  private readonly summaries: Sawtooth;
  /** Messages without their line, and merges whose halves are written, oldest first, so nothing scans the tree for work. */
  private readonly unwritten = new Set<number>();
  private readonly mergeable = new Map<number, Part>();
  /** For each view, the merges its next batch needs, written before the view swaps them in at once. */
  private readonly plans = new Map<Sawtooth, Set<number>>();
  private readonly busy = new Map<number, Promise<void>>();
  private readonly failures = new Map<number, Failure>();
  private error?: string;
  private retry?: ReturnType<typeof setTimeout>;
  /** The most lines owed at once since none last were. */
  private peak = 0;
  private scheduled = false;
  private readonly waiters = new Set<() => void>();
  private readonly closed = new AbortController();
  private readonly host: Host<K>;
  private readonly writes: boolean;
  private readonly warn: (problem: string) => void;
  private readonly write: ReturnType<typeof lineWriter>;

  /** Without `writes`, memory reads the store and changes nothing: no model call, no save.
   * Keeping it to one writer is the host's to do (`lock`): the store refuses a second one's messages, not its lines. */
  constructor(host: Host<K>, writes = true) {
    this.host = host; this.writes = writes; this.warn = host.warn ?? console.error; this.write = lineWriter(host);
    const budget = host.budget ?? VIEW, written = (p: Part) => !!this.node(p);
    // The frame counts from the start, and an empty view keeps a blank line, which the first line then takes.
    const view = (high: number, head: (part: Part) => string) => new Sawtooth(high - VIEW_FRAME_BYTES, high / 2 - VIEW_FRAME_BYTES, (p, unwritten = UNWRITTEN_BYTES) => headBytes(head(p)) + (this.node(p)?.size ?? unwritten), written);
    this.chat = view(budget, p => this.timed(p)); this.summaries = view(budget / 4, label);
    const saved = host.store.load();
    for (const entry of this.entriesOf(saved)) this.log.push(entry);
    this.loadTree(saved);
    for (let i = this.loadViews(saved); i < this.log.length; i++) { this.push(i); this.fit(i + 1); }
    this.fit();
    if (writes) { this.save(); this.schedule(); }
  }

  /** Every message, by its id. */
  get entries(): readonly Entry<K>[] { return this.log; }
  /** The view's lines, oldest first. */
  get view(): readonly Part[] { return this.chat.parts; }
  /** A line's text, once it is written. */
  line(part: Part) { return this.node(part)?.text; }
  /** The view whole, as it stands. */
  render() { return frame(this.view.map(p => this.show(p))); }

  /** Logs a message, on disk when it returns, and gives its id. */
  append(message: Message<K>): number {
    this.writable();
    if (!Object.hasOwn(this.host.kinds, message.kind)) throw new MemoryError(`No kind of message is called ${message.kind}.`);
    const entry = this.measured({ ...message, i: this.log.length, date: message.date ?? new Date().toISOString() } as Logged<K>);
    this.host.store.append(entry);
    this.log.push(entry); this.push(entry.i);
    if (this.fit()) this.save();
    this.schedule(); this.changed();
    return entry.i;
  }
  /** Keeps an image, and gives the ref to put in the text of the message that holds it. */
  async keep(image: Image): Promise<string> {
    this.writable();
    const { store: { images }, shrink } = this.host;
    if (!images) throw new MemoryError('This store keeps no images.');
    return ref(await keepImage(images, image, async image => {
      const small = await shrink?.(image);
      this.writable();
      return small;
    }));
  }
  /** The kept images a text names, such as a page of `zoom`. */
  images(text: string): Image[] { return namedImages(this.host.store.images, text).map(({ image }) => image); }

  /** The view a turn starts on.
   * It waits for the lines of the messages logged until now, but not for one that has failed: the turn goes on without it.
   * `carries` are the messages the turn sends whole after the view, whose lines it leaves out. */
  async turn({ carries = [], signal }: { carries?: readonly number[]; signal?: AbortSignal } = {}): Promise<Turn> {
    const whole = new Set(carries), logged = this.log.length;
    const shown = () => this.view.filter(p => p.l || !whole.has(p.i));
    await this.until(() => !this.writes || shown().every(p => start(p) >= logged || this.node(p) || this.failures.has(key(p))), signal);
    const parts = shown();
    return { view: splitView(frame(parts.map(p => this.show(p)))), missing: parts.filter(p => !this.node(p)).length };
  }
  /** Waits until no line is being written and none can start before a retry is due. */
  idle(signal?: AbortSignal) { return this.until(() => !this.scheduled && !this.busy.size, signal); }

  /** The two lines a line was merged from, or, with n = 1, message `id` whole.
   * A message longer than `limit`, or any with an `offset`, comes as the page of up to `limit` characters from there. */
  zoom(id: number, n = 1, offset?: number, limit?: number): string {
    if (!count(id) || !count(n) || !Number.isInteger(Math.log2(n)) || id % n || id + n > this.log.length)
      throw new MemoryError(`No line ${id}+${n}: n is a power of 2, id a multiple of n. The tree's roots: ${this.roots() || 'none, the chat is empty'}.`);
    if (n === 1) return this.page(id, offset, limit);
    if (offset !== undefined || limit !== undefined) throw new MemoryError('offset and limit page one message: use them with n = 1.');
    const l = Math.log2(n) - 1, i = 2 * id / n;
    return [i, i + 1].map(i => this.show({ l, i })).join('\n');
  }
  /** The date and time of a message. */
  date(id: number): string {
    if (!Object.hasOwn(this.log, id)) throw new MemoryError(`No message ${id}.`);
    return new Date(this.log[id].date).toString();
  }
  /** A page of the messages that contain `text`, ignoring case, newest first, older than message `before`.
   * Each comes with the view line that holds it, its date and the words around the match.
   * Logged `zoom` and `search` calls and their results are passed over: they only copy memory. */
  search(text: string, before?: number): string {
    const needle = text.toLowerCase(), older = before === undefined ? '' : 'older ';
    const hits = this.log.slice(0, before).filter(entry => !this.copiesMemory(entry) && entry.text.toLowerCase().includes(needle)).reverse();
    if (!hits.length) return `No ${older}messages contain "${text}".`;
    const page = hits.slice(0, HITS), more = hits.length > HITS ? `\nOlder matches: search again with before: ${page[HITS - 1].i}.` : '';
    return `${hits.length} ${older}${hits.length === 1 ? 'message contains' : 'messages contain'} "${text}", newest first:\n${page.map(entry => this.hit(entry, needle)).join('\n')}${more}`;
  }
  /** The view merged further, to at most `budget` bytes, a line and its newline each, for a reader that is no turn.
   * Lines not written yet are left out, and where merging is not enough the oldest go. */
  fold(budget: number): string {
    const view = new Sawtooth(budget, budget, p => this.node(p) ? this.chat.sizeOf(p) : 0, p => !!this.node(p));
    for (const part of this.view) view.push(part);
    view.fit(this.log.length);
    const lines = view.parts.filter(p => this.node(p)).map(p => this.show(p));
    for (let size = view.size; size > budget && lines.length;) size -= bytes(lines.shift()!) + 1;
    return lines.join('\n');
  }

  /** How far summarizing is, and what fails. */
  get status(): Status {
    const waiting = [...this.failures.values()].filter(f => f.at > Date.now()), owed = this.owed();
    return {
      messages: this.log.length, lines: this.view.length, viewBytes: this.chat.size + VIEW_FRAME_BYTES + (this.view.length ? 0 : 1), done: this.peak - owed, total: this.peak,
      failing: this.failures.size, error: this.error, retryAt: waiting.length ? new Date(Math.min(...waiting.map(f => f.at))) : undefined,
    };
  }
  /** Stops every summary and ends every wait. */
  async close() {
    this.closed.abort(); clearTimeout(this.retry); this.changed();
    await Promise.allSettled(this.busy.values());
  }

  private writable() {
    if (!this.writes) throw new MemoryError('This memory was opened for reading.');
    if (this.closed.signal.aborted) throw new MemoryError('Memory is closed.');
  }

  // ---- loading and saving ----

  private entriesOf({ entries }: Saved) {
    const log = entries.map(value => {
      if (!object(value) || !count(value.i) || typeof value.kind !== 'string' || typeof value.text !== 'string' || typeof value.date !== 'string')
        throw new MemoryError('The log holds a line that is no message; refusing to change it.');
      if (!Object.hasOwn(this.host.kinds, value.kind)) throw new MemoryError(`Message ${value.i} is of a kind this host does not know, ${value.kind}; refusing to change the log.`);
      return this.measured(value as unknown as Entry<K>);
    }).sort((a, b) => a.i - b.i);
    const gap = log.findIndex((entry, i) => entry.i !== i);
    if (gap >= 0) throw new MemoryError(`The log is noncontiguous at message ${gap}; refusing to change it.`);
    return log;
  }
  private measured(entry: Logged<K>) {
    return { ...entry, size: bytes(this.leaf(entry)) } as Entry<K>;
  }
  private loadTree({ tree }: Saved) {
    for (const value of tree) {
      if (!object(value) || !count(value.l) || !count(value.i) || typeof value.text !== 'string') throw new MemoryError('The tree holds a line that is no summary; refusing to change it.');
      const part = { l: value.l, i: value.i };
      // Another process logged the message and wrote its line since the log was read.
      if (!this.writes && end(part) > this.log.length) continue;
      if (end(part) > this.log.length) throw new MemoryError(`The tree holds line ${label(part)}, past the log's ${this.log.length} messages; refusing to change it.`);
      this.tree.set(key(part), { text: value.text, size: bytes(flat(value.text)) });
    }
    for (const id of this.tree.keys()) this.queueParent({ l: Math.floor(id / 2 ** 40), i: id % 2 ** 40 });
    for (let i = 0; i < this.log.length; i++) if (!this.node({ l: 0, i })) this.unwritten.add(i);
  }
  /** Takes the saved views where they still tile the log from its start, and returns how many messages they cover.
   * Working them out again gives others than the live ones, and every cached view would be missed. */
  private loadViews({ view, batch }: Saved) {
    if (view === undefined) return 0;
    const parse = (text: string | undefined): unknown => { try { return JSON.parse(text ?? ''); } catch { return undefined; } };
    const saved = parse(view);
    // pi-optchat saves an object since its 0.13, the list under `parts`.
    const chat = this.tiling(object(saved) && !Array.isArray(saved) ? saved.parts : saved);
    if (!chat) { this.warn('Worked the view out again: the saved one does not match the log.'); return 0; }
    for (const part of chat) this.chat.push(part);
    const covered = chat.length ? end(chat.at(-1)!) : 0;
    // Code that knows no batch.json, such as pi-optchat, may have moved the view on without it.
    const own = parse(batch), current = object(own) && own.of === view ? own : undefined, summaries = this.tiling(current?.summaries);
    if (current && summaries && (summaries.length ? end(summaries.at(-1)!) : 0) === covered) {
      for (const part of summaries) this.summaries.push(part);
      this.chat.merging = current.merging === true; this.summaries.merging = current.summariesMerging === true;
    } else {
      for (const part of chat) this.summaries.push(part);
      this.summaries.fit(covered, true);
    }
    return covered;
  }
  /** A saved list of lines, if it tiles the log from its start with lines that can be shown. */
  private tiling(saved: unknown): Part[] | undefined {
    if (!Array.isArray(saved)) return undefined;
    const parts: Part[] = [];
    let covered = 0;
    for (const value of saved) {
      const [l, i] = Array.isArray(value) ? value : [], part = { l, i };
      if (!count(l) || !count(i) || start(part) !== covered || end(part) > this.log.length || (l > 0 && !this.node(part))) return undefined;
      parts.push(part); covered = end(part);
    }
    return parts;
  }
  /** Made when either view merges or changes its batch: a view that only grew is the saved one plus the later messages, as loading
   * replays it. The log stays authoritative, so a failed save only warns. */
  private save() {
    const list = ({ parts }: Sawtooth) => parts.map(p => [p.l, p.i]), view = JSON.stringify(list(this.chat));
    const batch = { of: view, merging: this.chat.merging, summaries: list(this.summaries), summariesMerging: this.summaries.merging };
    try { this.host.store.saveView(view, JSON.stringify(batch)); }
    catch (error) { this.warn(`Could not save the view: ${messageOf(error)}`); }
  }

  // ---- the views ----

  private node(part: Part) { return this.tree.get(key(part)); }
  private show(part: Part, head = this.timed(part)) { return `${head}|${flat(this.line(part) ?? UNWRITTEN)}`; }
  /** A line's head where a turn reads it.
   * A message can be older than the one logged before it, and a host's `date` is any text, so times that are none are passed over. */
  private timed(part: Part) {
    const { when } = this.host, id = key(part);
    if (!when) return label(part);
    let head = this.heads.get(id);
    if (head === undefined) {
      const times = this.log.slice(start(part), end(part)).map(({ date }) => Date.parse(date)).filter(time => !Number.isNaN(time)).sort((a, b) => a - b);
      head = times.length ? `${label(part)} ${when(new Date(times[0]), new Date(times.at(-1)!))}` : label(part);
      this.heads.set(id, head);
    }
    return head;
  }
  private push(i: number) {
    const part = { l: 0, i };
    this.chat.push(part); this.summaries.push(part);
    if (!this.node(part)) this.unwritten.add(i);
  }
  /** Returns whether either view, or its batch, changed. */
  private fit(total = this.log.length) {
    const before = [this.chat.merging, this.summaries.merging];
    const eager = this.host.merges === 'at once';
    const merged = eager ? this.chat.fit(total) : this.batch(this.chat, total);
    // Written as needed, each view runs its own batches: the summaries' passes its budget sooner, so it needs merges the chat's does not.
    const mergedToo = eager ? this.summaries.fit(total, merged) : this.batch(this.summaries, total);
    const owed = this.owed();
    this.peak = owed > 0 ? Math.max(this.peak, owed) : 0;
    return merged || mergedToo || before[0] !== this.chat.merging || before[1] !== this.summaries.merging;
  }
  /** With merges as needed, one view's batch: planned once the view is over its budget, swapped in once every merge it needs is
   * written. A written plan is worked out again, since messages came meanwhile and a merge can be larger than it was guessed.
   * Returns whether the view merged. */
  private batch(view: Sawtooth, total: number) {
    let plan = this.plans.get(view);
    if (!plan && view.size <= view.high) return false;
    if (!plan || [...plan].every(id => this.tree.has(id))) plan = this.plan(view, total);
    if (plan.size) { this.plans.set(view, plan); return false; }
    this.plans.delete(view);
    return view.fit(total, true);
  }
  /** The merges a view's next batch needs, found by running it as if every merge were written, down to its low mark.
   * A line not written is guessed at the mean size of the merged lines so far, else of all lines, else NODE bytes: a guess too large
   * plans merges the swap then leaves unused. */
  private plan(view: Sawtooth, total: number) {
    const sizes = (from: number) => [...this.tree].flatMap(([id, node]) => id >= from ? [node.size] : []);
    const merged = sizes(2 ** 40), sample = merged.length ? merged : sizes(0);
    const guess = sample.length ? sample.reduce((sum, size) => sum + size, 0) / sample.length : NODE;
    const planned = new Set<number>(), trial = new Sawtooth(view.high, view.low, p => view.sizeOf(p, guess), () => true);
    for (const part of view.parts) trial.push(part);
    trial.fit(total, true);
    for (const part of view.parts)
      for (let up = part; up.l < trial.covering(start(part)).l;) {
        up = parentOf(up);
        if (!this.node(up)) planned.add(key(up));
      }
    return planned;
  }
  /** Lines still to be written: all of the tree, or with merges as needed the messages' and the planned ones. */
  private owed() {
    if (this.host.merges !== 'at once') return this.unwritten.size + [...this.planned()].filter(id => !this.tree.has(id)).length;
    let all = 0;
    for (let n = this.log.length; n > 0; n = Math.floor(n / 2)) all += n;
    return all - this.tree.size;
  }
  private planned() { return new Set([...this.plans.values()].flatMap(plan => [...plan])); }
  private queueParent(part: Part) {
    const parent = parentOf(part), { l, i } = part;
    if (!this.node(parent) && this.node({ l, i: i % 2 ? i - 1 : i + 1 })) this.mergeable.set(key(parent), parent);
  }

  // ---- writing lines ----

  private schedule() {
    if (this.scheduled || !this.writes || this.closed.signal.aborted) return;
    this.scheduled = true;
    queueMicrotask(() => { this.scheduled = false; this.pump(); this.changed(); });
  }
  private pump() {
    if (this.closed.signal.aborted) return;
    // One clock reading: skipping a line and arming its retry must agree on what is due.
    const now = Date.now();
    for (const part of this.queue(now)) {
      if (this.busy.size >= JOBS) break;
      if (!this.busy.has(key(part)) && this.due(part, now)) this.begin(part);
    }
    clearTimeout(this.retry);
    const due = Math.min(...[...this.failures.values()].map(f => f.at).filter(at => at > now));
    // Due times can lie further off than a timer reaches.
    if (Number.isFinite(due)) this.retry = setTimeout(() => this.schedule(), Math.min(due - now, 2 ** 31 - 1)).unref();
  }
  /** What can be written now, in order.
   * A message's line starts once fewer than JOBS lines before it are unwritten, those that wait for a retry aside; a merge, once both
   * halves are written.
   * Written at once, they go by where their context ends, a merge first at a tie: messages first would leave the merges waiting
   * through a backlog, the views over budget, and most of what summaries read uncached.
   * Written as needed, messages go first: the next turn waits on their lines and on no merge, and a view changes only once a whole
   * batch is written. */
  private queue(now: number): Part[] {
    const messages = this.unwritten.values().map(i => ({ l: 0, i })).filter(part => this.due(part, now)).take(JOBS).toArray();
    if (this.host.merges === 'at once') {
      const at = (part: Part) => part.l ? end(part) : part.i;
      return [...messages, ...this.mergeable.values()].sort((a, b) => at(a) - at(b) || b.l - a.l);
    }
    const planned = this.planned();
    return [...messages, ...[...this.mergeable.values()].filter(part => planned.has(key(part)))];
  }
  private due(part: Part, now: number) { return (this.failures.get(key(part))?.at ?? 0) <= now; }
  private begin(part: Part) {
    const id = key(part);
    this.busy.set(id, this.build(part).catch(error => { if (!this.closed.signal.aborted) this.fail(part, error); })
      // Scheduled before the waiters are told, so none takes the gap before the next line for a standstill.
      .finally(() => { this.busy.delete(id); this.schedule(); this.changed(); }));
  }
  private fail(part: Part, error: unknown) {
    const [first, longest] = this.host.retryMs ?? [10_000, 600_000], now = Date.now();
    const { tries, reported } = this.failures.get(key(part)) ?? { tries: 0, reported: -Infinity };
    this.error = messageOf(error);
    const report = now - reported >= REPORT_MS;
    this.failures.set(key(part), { tries: tries + 1, at: now + Math.min(longest, first * 2 ** tries), reported: report ? now : reported });
    if (report) this.warn(`Could not write line ${label(part)}, try ${tries + 1}: ${this.error}`);
  }
  private async build(part: Part) {
    const text = await this.compress(part);
    if (this.closed.signal.aborted) return;
    const id = key(part), node = { text, size: bytes(flat(text)) };
    this.host.store.appendNode({ ...part, ...node });
    this.tree.set(id, node); this.failures.delete(id); this.mergeable.delete(id); this.queueParent(part);
    if (!part.l) {
      this.unwritten.delete(part.i);
      for (const view of [this.chat, this.summaries]) view.grew(part.i, node.size - UNWRITTEN_BYTES);
    }
    if (!this.failures.size) this.error = undefined;
    if (this.fit()) this.save();
    this.tell(() => this.host.onLine?.(part, text));
  }
  private async compress(part: Part): Promise<string> {
    const halves = [2 * part.i, 2 * part.i + 1].map(i => this.line({ l: part.l - 1, i }) ?? UNWRITTEN);
    const whole = part.l ? halves.join('\n') : this.leaf(this.log[part.i]), short = bytes(whole) <= ACCEPTED;
    const source = cap(part.l ? halves.map(flat).join('\n') : whole, SOURCE);
    const images = part.l || this.copiesMemory(this.log[part.i]) ? [] : namedImages(this.host.store.images, source);
    if (short && !images.length) return whole;
    const input = { context: this.context(part), source, part, call: part.l ? undefined : this.callOf(part.i), images };
    try {
      return await this.write(input, this.closed.signal).catch(async error => {
        // The provider may be refusing the images, which every try would send again. If this fails too, it is down, and they are sent again later.
        if (!images.length || error instanceof Refused || (this.failures.get(key(part))?.tries ?? 0) < IMAGE_FAILURES) throw error;
        const line = await this.write({ ...input, images: [] }, this.closed.signal);
        return short ? whole : line;
      });
    } catch (error) {
      if (!(error instanceof Refused)) throw error;
      this.warn(`Line ${label(part)} keeps the start of what it stands for: ${error.message}`);
      return short ? whole : cut(`${CLIPPED} ${flat(source)}`, NODE);
    }
  }
  /** The summaries' view up to a line. One still being written shows as a placeholder instead of ending the view: ending it there
   * would also hide the lines after it, such as an echo's own tool call. */
  private context(part: Part) {
    const boundary = part.l ? end(part) : start(part), lines: string[] = [];
    for (const p of this.summaries.parts) { if (end(p) > boundary) break; lines.push(this.show(p, label(p))); }
    return frame(lines);
  }
  /** The tool call a result answers: a run of calls is followed by their results in the same order.
   * A result that does not start with the call's tool name has none. */
  private callOf(i: number) {
    const kind = (at: number): string | undefined => this.log[at]?.kind;
    if (kind(i) !== 'echo') return undefined;
    let results = i;
    while (kind(results - 1) === 'echo') results--;
    let calls = results;
    while (kind(calls - 1) === 'tool') calls--;
    const call = calls + i - results;
    if (call >= results || !this.log[i].text.startsWith(`${this.log[call].text.split(' ', 1)[0]}:`)) return undefined;
    return { i: call, text: cap(this.leaf(this.log[call]), 4000) };
  }

  // ---- reading back ----

  private head(entry: Logged<K>) { return this.host.head?.(entry) ?? entry.kind; }
  private leaf(entry: Logged<K>) { return `${this.head(entry)}: ${entry.text}`; }
  private copiesMemory({ kind, text }: Entry): boolean { return (kind === 'tool' || kind === 'echo') && /^(zoom|search)[ :]/.test(text); }
  private page(id: number, offset?: number, limit = PAGE) {
    const entry = this.log[id], { text } = entry, page = pageOf(text, `Message ${id}`, offset, limit), n = (count: number) => count.toLocaleString('en-US');
    const needless = text.length <= PAGE && (offset !== undefined || text.length > limit);
    return `${this.timed({ l: 0, i: id })}|${this.head(entry)}: ${page}${needless ? `\n[note: this message is only ${n(text.length)} characters and fits in one zoom; offset/limit are for messages over ${n(PAGE)}]` : ''}`;
  }
  /** The largest lines that cover the chat, oldest first: one per power of two in the message count. */
  private roots() {
    const roots: string[] = [];
    for (let id = 0, n = 2 ** Math.floor(Math.log2(this.log.length || 1)); n >= 1; n /= 2)
      if (id + n <= this.log.length) { roots.push(`${id}+${n}`); id += n; }
    return roots.join(', ');
  }
  private hit(entry: Entry<K>, needle: string) {
    // The original is cut, since a match can span lines, and only the cut is flattened.
    const { i, text } = entry, at = Math.max(0, text.toLowerCase().indexOf(needle) - SNIPPET / 4), line = this.chat.covering(i);
    const snippet = flat(text.slice(at, at + SNIPPET).replace(/^[\udc00-\udfff]|[\ud800-\udbff]$/g, ''));
    return `${i}${line.l ? ` (in ${label(line)})` : ''} · ${this.date(i).slice(0, 21)} · ${this.head(entry)}: ${at ? '…' : ''}${snippet}${at + SNIPPET < text.length ? '…' : ''}`;
  }

  // ---- waiting ----

  private changed() { for (const wake of [...this.waiters]) wake(); this.tell(() => this.host.onChange?.()); }
  /** What was logged or written stands, whatever the host makes of it. */
  private tell(host: () => void) { try { host(); } catch (error) { this.warn(`The host failed at the news from its memory: ${messageOf(error)}`); } }
  private until(done: () => boolean, signal?: AbortSignal) {
    const over = AbortSignal.any([this.closed.signal, ...signal ? [signal] : []]);
    return new Promise<void>((resolve, reject) => {
      const settle = (end: () => void) => { this.waiters.delete(check); over.removeEventListener('abort', check); end(); };
      const check = () => {
        if (over.aborted) settle(() => reject(new Error('The wait for memory was cancelled.')));
        else if (done()) settle(resolve);
      };
      this.waiters.add(check); over.addEventListener('abort', check);
      check();
    });
  }
}

/** What a memory opened for reading still does. */
export type Reader<K extends string = string> = Omit<Memory<K>, 'append' | 'keep'>;
/** The memory as it stands, for a command line or another process: it creates nothing, writes nothing and needs no lock, so the
 * process that holds the memory may keep writing. */
export function readMemory<K extends string>(host: Pick<Host<K>, 'store' | 'kinds' | 'head' | 'when' | 'budget' | 'merges' | 'warn'>): Reader<K> {
  // Reading writes no line, so what only a line needs is never asked for.
  return new Memory<K>(host as Host<K>, false) as Reader<K>;
}
