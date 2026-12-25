// From pi-optchat 0.8.0 (3615e74), its types stripped, with `aside` and `wake` among its kinds: what Jarvis' and skilltree's memory was made from. MIT License, Copyright (c) 2026 Jonas Silva: see LICENSE-pi-optchat.
import { closeSync, existsSync, fstatSync, fsyncSync, mkdirSync, openSync, readFileSync, readSync, readdirSync, renameSync, statSync, writeFileSync, writeSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { EventEmitter } from 'node:events';
export const NODE = 512;
export const VIEW = 128_000;
export const CAP = 30_000;
export const PAGE = 25_000;
export const KINDS = [
    'user',
    'talk',
    'tool',
    'echo',
    'note',
    'work',
    'aside',
    'wake'
];
const key = ({ l, i })=>l * 2 ** 40 + i;
const UNBUILT = '(not summarized yet: zoom it)';
const AHEAD = 8;
export const start = ({ l, i })=>i * 2 ** l;
export const end = (part)=>start(part) + 2 ** part.l;
export const bytes = (s)=>Buffer.byteLength(s, 'utf8');
const UNBUILT_BYTES = bytes(UNBUILT);
export const flat = (s)=>s.replace(/[\r\n]+/g, ' ');
const lineBytes = (s)=>bytes(flat(s));
const notice = (omitted)=>`\n[${omitted} characters omitted; head and tail retained]\n`;
const VIEW_OPEN = '<chat>\n';
export const isView = (text)=>text.startsWith(VIEW_OPEN);
export function cap(text, limit = CAP) {
    if (text.length <= limit) return text;
    const half = Math.floor((limit - notice(text.length).length) / 2);
    const head = text.slice(0, /[\ud800-\udbff]/.test(text[half - 1]) ? half - 1 : half);
    const tail = text.slice(/[\udc00-\udfff]/.test(text[text.length - half]) ? text.length - half + 1 : text.length - half);
    return head + notice(text.length - head.length - tail.length) + tail;
}
export function localDay(date = new Date()) {
    return `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, '0')}-${String(date.getDate()).padStart(2, '0')}`;
}
export function atomicWrite(file, text) {
    mkdirSync(resolve(file, '..'), {
        recursive: true,
        mode: 0o700
    });
    const temporary = `${file}.${process.pid}.tmp`;
    const fd = openSync(temporary, 'w+', 0o600);
    try {
        writeFileSync(fd, text);
        fsyncSync(fd);
    } finally{
        closeSync(fd);
    }
    renameSync(temporary, file);
    if (process.platform === 'win32') return;
    const parent = openSync(resolve(file, '..'), 'r');
    try {
        fsyncSync(parent);
    } finally{
        closeSync(parent);
    }
}
export function mostDue(view, total, built) {
    let best = -1, due = -Infinity;
    for(let j = 0; j + 1 < view.length; j++){
        const a = view[j], b = view[j + 1];
        if (a.l !== b.l || a.i % 2 || b.i !== a.i + 1) continue;
        const age = (total - (end(b) - 1)) / 2 ** a.l;
        if (age > due && built({
            l: a.l + 1,
            i: a.i / 2
        })) {
            best = j;
            due = age;
        }
    }
    return best;
}
class Sawtooth {
    high;
    low;
    node;
    parts = [];
    measured = 0;
    merging = false;
    constructor(high, low, node){
        this.high = high;
        this.low = low;
        this.node = node;
    }
    lineSize(part) {
        return this.node(part)?.size ?? UNBUILT_BYTES;
    }
    get size() {
        return this.measured;
    }
    push(part) {
        this.parts.push(part);
        this.measured += this.lineSize(part);
    }
    covering(at) {
        for(let lo = 0, hi = this.parts.length - 1; lo <= hi;){
            const mid = lo + hi >> 1, p = this.parts[mid];
            if (end(p) <= at) lo = mid + 1;
            else if (start(p) > at) hi = mid - 1;
            else return p;
        }
    }
    built(i) {
        if (this.covering(i)?.l === 0) this.measured += this.lineSize({
            l: 0,
            i
        }) - UNBUILT_BYTES;
    }
    fit(total, force = false) {
        const lines = this.parts.length;
        if (force || this.measured > this.high) this.merging = true;
        for(let best; this.merging && this.measured > this.low && (best = mostDue(this.parts, total, (part)=>!!this.node(part))) >= 0;){
            const a = this.parts[best], b = this.parts[best + 1], parent = {
                l: a.l + 1,
                i: a.i / 2
            };
            this.measured += this.lineSize(parent) - this.lineSize(a) - this.lineSize(b);
            this.parts.splice(best, 2, parent);
        }
        if (this.measured <= this.low) this.merging = false;
        return this.parts.length < lines;
    }
}
const otherWriter = (file)=>new Error(`Another process wrote ${file}. Close every other Pi on this profile and restart Pi; nothing was written.`);
export function appendJson(file, value, size) {
    const fd = openSync(file, 'a+', 0o600);
    try {
        const length = fstatSync(fd).size, last = Buffer.alloc(1);
        if (size !== undefined && length !== size) throw otherWriter(file);
        const torn = length > 0 && readSync(fd, last, 0, 1, length - 1) === 1 && last[0] !== 0x0a;
        const data = Buffer.from((torn ? '\n' : '') + JSON.stringify(value) + '\n');
        if (writeSync(fd, data) !== data.length) throw new Error(`Incomplete write: ${file}`);
        fsyncSync(fd);
        return fstatSync(fd).size;
    } finally{
        closeSync(fd);
    }
}
function records(dir, warn) {
    if (!existsSync(dir)) return [];
    const result = [];
    for (const name of readdirSync(dir).filter((n)=>n.endsWith('.jsonl')).sort()){
        const file = join(dir, name);
        for (const [index, line] of readFileSync(file, 'utf8').split('\n').entries()){
            if (!line.trim()) continue;
            try {
                result.push(JSON.parse(line));
            } catch  {
                warn(`Skipped damaged JSON at ${file}:${index + 1}`);
            }
        }
    }
    return result;
}
function object(value) {
    return typeof value === 'object' && value !== null;
}
export function isEntry(value) {
    return object(value) && Number.isSafeInteger(value.i) && typeof value.kind === 'string' && KINDS.some((kind)=>kind === value.kind) && typeof value.text === 'string' && typeof value.date === 'string';
}
function isSummary(value) {
    return object(value) && Number.isSafeInteger(value.l) && Number.isSafeInteger(value.i) && typeof value.text === 'string';
}
export class Memory {
    directory;
    compress;
    warn;
    budget;
    jobs;
    retryMs;
    root = [];
    tree = new Map();
    events = new EventEmitter();
    controller = new AbortController();
    busy = new Map();
    retryAt = new Map();
    reported = new Set();
    lastSeenBytes = new Map();
    unbuilt = new Set();
    merges = new Map();
    retryTimer;
    peak = 0;
    scheduled = false;
    stopped = false;
    chat;
    compaction;
    lastError;
    constructor(directory, compress, warn = console.error, budget = VIEW, jobs = 8, retryMs = 10_000){
        this.directory = directory;
        this.compress = compress;
        this.warn = warn;
        this.budget = budget;
        this.jobs = jobs;
        this.retryMs = retryMs;
        this.chat = new Sawtooth(budget, budget / 2, (part)=>this.node(part));
        this.compaction = new Sawtooth(budget / 4, budget / 8, (part)=>this.node(part));
        for (const sub of [
            'main',
            'tree'
        ])mkdirSync(join(directory, sub), {
            recursive: true,
            mode: 0o700
        });
        const main = join(directory, 'main'), log = records(main, warn);
        for (const name of readdirSync(main).filter((n)=>n.endsWith('.jsonl')))this.lastSeenBytes.set(join(main, name), statSync(join(main, name)).size);
        const entries = log.every(isEntry) ? log.sort((a, b)=>a.i - b.i) : undefined;
        if (!entries || entries.some((entry, i)=>entry.i !== i)) throw new Error('Invalid/noncontiguous OptChat log; refusing to change it.');
        for (const value of entries)this.root.push({
            ...value,
            size: bytes(`${value.kind}: ${value.text}`)
        });
        for (const value of records(join(directory, 'tree'), warn)){
            if (!isSummary(value) || value.l < 0 || value.i < 0 || end(value) > this.root.length) throw new Error('Invalid OptChat summary record.');
            this.tree.set(key(value), {
                ...value,
                size: lineBytes(value.text)
            });
        }
        for (const node of this.tree.values())this.queueParent(node);
        for(let i = 0; i < this.root.length; i++)if (!this.node({
            l: 0,
            i
        })) this.unbuilt.add(i);
        const loaded = this.load();
        for (const part of this.view)this.compaction.push(part);
        this.compaction.fit(loaded, true);
        for(let i = loaded; i < this.root.length; i++){
            this.push(i);
            this.fit(i + 1);
        }
        this.fit();
        this.save();
        this.schedule();
    }
    checkLog(next) {
        const main = dirname(next), names = readdirSync(main).filter((n)=>n.endsWith('.jsonl'));
        if (names.length !== this.lastSeenBytes.size || names.some((n)=>statSync(join(main, n)).size !== this.lastSeenBytes.get(join(main, n)))) throw otherWriter(next);
    }
    append(kind, text, date = new Date().toISOString(), receipt, origin) {
        if (this.stopped) throw new Error('Memory is closed.');
        const entry = {
            i: this.root.length,
            kind,
            text,
            date,
            size: bytes(`${kind}: ${text}`),
            ...receipt ? {
                receipt
            } : {},
            ...origin ? {
                origin
            } : {}
        };
        const file = join(this.directory, 'main', `${localDay()}.jsonl`);
        if (!this.lastSeenBytes.has(file)) this.checkLog(file);
        this.lastSeenBytes.set(file, appendJson(file, entry, this.lastSeenBytes.get(file) ?? 0));
        this.root.push(entry);
        this.push(entry.i);
        if (this.fit()) this.save();
        this.schedule();
        return entry;
    }
    node(part) {
        return this.tree.get(key(part));
    }
    text(part) {
        return this.node(part)?.text ?? UNBUILT;
    }
    load() {
        const file = join(this.directory, 'view.json');
        if (!existsSync(file)) return 0;
        const rebuild = ()=>{
            this.warn(`Rebuilt the memory view: ${file} does not match the log.`);
            return 0;
        };
        let saved;
        try {
            saved = JSON.parse(readFileSync(file, 'utf8'));
        } catch  {
            return rebuild();
        }
        if (!Array.isArray(saved)) return rebuild();
        const parts = [];
        let covered = 0;
        for (const value of saved){
            const [l, i] = Array.isArray(value) ? value : [];
            const part = {
                l,
                i
            };
            if (!Number.isSafeInteger(l) || !Number.isSafeInteger(i) || l < 0 || start(part) !== covered || end(part) > this.root.length || l > 0 && !this.node(part)) return rebuild();
            parts.push(part);
            covered = end(part);
        }
        for (const part of parts)this.chat.push(part);
        return covered;
    }
    save() {
        try {
            atomicWrite(join(this.directory, 'view.json'), JSON.stringify(this.view.map((p)=>[
                    p.l,
                    p.i
                ])));
        } catch (error) {
            this.warn(`Could not save the memory view: ${error instanceof Error ? error.message : String(error)}`);
        }
    }
    push(i) {
        const part = {
            l: 0,
            i
        };
        this.chat.push(part);
        this.compaction.push(part);
        if (!this.node(part)) this.unbuilt.add(i);
    }
    get view() {
        return this.chat.parts;
    }
    render() {
        return `${VIEW_OPEN}${this.view.map((p)=>`${start(p)}+${2 ** p.l}|${flat(this.text(p))}`).join('\n')}\n</chat>`;
    }
    get ready() {
        return this.view.every((p)=>this.node(p));
    }
    get pending() {
        return this.unbuilt.size;
    }
    get active() {
        return this.busy.size;
    }
    get size() {
        return this.chat.size;
    }
    progress(now = Date.now()) {
        const due = Math.min(...[
            ...this.retryAt.values()
        ].filter((t)=>t > now));
        return {
            done: this.peak - this.owed(),
            total: this.peak,
            retryIn: Number.isFinite(due) ? due - now : undefined
        };
    }
    owed() {
        return this.expectedNodes() - this.tree.size;
    }
    onChange(listener) {
        this.events.on('change', listener);
        return ()=>{
            this.events.off('change', listener);
        };
    }
    covering(at) {
        return this.chat.covering(at);
    }
    fit(total = this.root.length) {
        const merged = this.chat.fit(total);
        this.compaction.fit(total, merged);
        const owed = this.owed();
        this.peak = owed > 0 ? Math.max(this.peak, owed) : 0;
        this.events.emit('change');
        return merged;
    }
    schedule() {
        if (this.scheduled || this.stopped) return;
        this.scheduled = true;
        queueMicrotask(()=>{
            this.scheduled = false;
            this.pump();
        });
    }
    pump() {
        if (this.stopped) return;
        const now = Date.now();
        const run = (part)=>{
            const id = key(part);
            if (this.busy.has(id) || (this.retryAt.get(id) ?? 0) > now) return;
            const promise = this.build(part).catch((error)=>{
                if (this.stopped) return;
                this.lastError = error instanceof Error ? error.message : String(error);
                if (!this.reported.has(id)) {
                    this.reported.add(id);
                    this.warn(`Compactor ${start(part)}+${2 ** part.l}: ${this.lastError}`);
                }
                this.retryAt.set(id, Date.now() + this.retryMs);
                if (!this.retryTimer) this.retryTimer = setTimeout(()=>{
                    this.retryTimer = undefined;
                    this.schedule();
                }, this.retryMs);
            }).finally(()=>{
                this.busy.delete(id);
                this.schedule();
                this.events.emit('change');
            });
            this.busy.set(id, promise);
        };
        let ahead = 0;
        for (const i of this.unbuilt){
            if (ahead++ === AHEAD) break;
            if (this.busy.size >= this.jobs) return;
            run({
                l: 0,
                i
            });
        }
        for (const part of this.merges.values()){
            if (this.busy.size >= this.jobs) return;
            run(part);
        }
        const deadlines = [
            ...this.retryAt.values()
        ].filter((t)=>t > now);
        if (deadlines.length && !this.retryTimer) this.retryTimer = setTimeout(()=>{
            this.retryTimer = undefined;
            this.schedule();
        }, Math.max(1, Math.min(...deadlines) - now));
        if (this.stalled) this.events.emit('change');
    }
    get stalled() {
        return this.busy.size === 0 && !this.scheduled && this.retryAt.size > 0;
    }
    async build(part) {
        const source = part.l === 0 ? `${this.root[part.i].kind}: ${this.root[part.i].text}` : [
            0,
            1
        ].map((offset)=>this.text({
                l: part.l - 1,
                i: 2 * part.i + offset
            })).join('\n');
        const mergeSource = part.l > 0 ? [
            0,
            1
        ].map((offset)=>flat(this.text({
                l: part.l - 1,
                i: 2 * part.i + offset
            }))).join('\n') : source;
        const text = bytes(source) <= NODE ? source : (await this.compress({
            context: this.compactionView(part),
            source: mergeSource,
            part,
            historical: this.root.slice(start(part), end(part)).some((entry)=>!!entry.origin)
        }, this.controller.signal)).trim();
        if (this.stopped) return;
        if (!text) throw new Error('Compactor returned an empty summary.');
        const node = {
            ...part,
            text,
            size: lineBytes(text)
        };
        appendJson(join(this.directory, 'tree', `${localDay()}.jsonl`), node);
        this.tree.set(key(part), node);
        this.retryAt.delete(key(part));
        this.merges.delete(key(part));
        this.queueParent(part);
        if (!part.l) {
            this.unbuilt.delete(part.i);
            this.chat.built(part.i);
            this.compaction.built(part.i);
        }
        if (!this.retryAt.size) this.lastError = undefined;
        if (this.fit()) this.save();
    }
    compactionView(part) {
        const boundary = part.l === 0 ? start(part) : end(part), lines = [];
        for (const p of this.compaction.parts){
            if (end(p) > boundary) break;
            lines.push(`${start(p)}+${2 ** p.l}|${flat(this.text(p))}`);
        }
        return `${VIEW_OPEN}${lines.join('\n')}\n</chat>`;
    }
    queueParent({ l, i }) {
        const parent = {
            l: l + 1,
            i: Math.floor(i / 2)
        };
        if (!this.node(parent) && this.node({
            l,
            i: i % 2 ? i - 1 : i + 1
        })) this.merges.set(key(parent), parent);
    }
    async settle(signal, until = 'turn') {
        const done = ()=>until === 'tree' ? this.ready && this.busy.size === 0 && this.tree.size === this.expectedNodes() : until === 'ahead' ? this.unbuilt.size + this.merges.size < AHEAD : this.ready || this.stalled;
        if (done()) return;
        if (this.stopped || signal?.aborted) throw new Error('Memory wait cancelled.');
        await new Promise((resolve, reject)=>{
            const cleanup = ()=>{
                this.events.off('change', check);
                signal?.removeEventListener('abort', abort);
            };
            const abort = ()=>{
                cleanup();
                reject(new Error('Memory wait cancelled.'));
            };
            const check = ()=>{
                if (this.stopped) abort();
                else if (done()) {
                    cleanup();
                    resolve();
                }
            };
            this.events.on('change', check);
            signal?.addEventListener('abort', abort, {
                once: true
            });
            check();
        });
    }
    expectedNodes() {
        let count = 0;
        for(let n = this.root.length; n > 0; n = Math.floor(n / 2))count += n;
        return count;
    }
    zoom(id, n, offset, limit) {
        if (!Number.isSafeInteger(id) || id < 0 || !Number.isSafeInteger(n) || n < 1 || !Number.isInteger(Math.log2(n)) || id % n || id + n > this.root.length) throw new Error(`No line ${id}+${n}.`);
        if (n === 1) {
            const { kind, text } = this.root[id], page = Math.min(limit ?? PAGE, PAGE);
            if (!Number.isSafeInteger(page) || page < 1) throw new Error('limit must be a positive integer.');
            if (offset === undefined && text.length <= page) return `${id}+0|${kind}: ${text}`;
            if (offset !== undefined && (!Number.isSafeInteger(offset) || offset < 0 || offset >= Math.max(1, text.length))) throw new Error(`Message ${id} has ${text.length} characters; offset must be 0 to ${Math.max(0, text.length - 1)}.`);
            const from = /[\udc00-\udfff]/.test(text[offset ?? 0] ?? '') ? (offset ?? 0) - 1 : offset ?? 0;
            let to = Math.min(text.length, from + page);
            if (to < text.length && /[\ud800-\udbff]/.test(text[to - 1])) to += to - 1 === from ? 1 : -1;
            const hint = text.length <= PAGE ? `\n[note: this message is only ${text.length.toLocaleString('en-US')} characters and fits in one zoom; offset/limit are for messages over ${PAGE.toLocaleString('en-US')}]` : '';
            return `${id}+0|${kind}: ${text.slice(from, to)}\n[showing characters ${from}-${to} of ${text.length}${to < text.length ? `; next page: offset ${to}` : ''}]${hint}`;
        }
        if (offset !== undefined) throw new Error('offset and limit page one message: use them with n = 1.');
        const l = Math.log2(n) - 1, i = 2 * id / n;
        return [
            0,
            1
        ].map((offset)=>{
            const part = {
                l,
                i: i + offset
            }, node = this.node(part);
            if (!node) throw new Error('This range is not summarized yet.');
            return `${start(part)}+${2 ** l}|${flat(node.text)}`;
        }).join('\n');
    }
    search(text, before = this.root.length) {
        const needle = text.toLowerCase(), hits = [];
        for(let i = Math.min(before, this.root.length) - 1; i >= 0; i--){
            const entry = this.root[i];
            if ((entry.kind === 'tool' || entry.kind === 'echo') && /^(zoom|search)[ :]/.test(entry.text)) continue;
            if (entry.text.toLowerCase().includes(needle)) hits.push(entry);
        }
        return hits;
    }
    date(id) {
        if (!Number.isSafeInteger(id) || !this.root[id]) throw new Error(`No message ${id}.`);
        return new Date(this.root[id].date).toString();
    }
    async close() {
        this.stopped = true;
        this.controller.abort();
        clearTimeout(this.retryTimer);
        this.events.emit('change');
        await Promise.allSettled(this.busy.values());
    }
}
