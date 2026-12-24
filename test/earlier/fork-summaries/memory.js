// From MaxWolf-01/pi-optchat's branch fork-summaries (2187681), its types stripped. MIT License, Copyright (c) 2026 Jonas Silva: see LICENSE-pi-optchat.
import { namedImages } from './images.js';
export const NODE = 512;
export const VIEW = 128_000;
export const CAP = 30_000;
export const SOURCE = 100_000;
export const PAGE = 25_000;
export const KINDS = [
    'user',
    'talk',
    'tool',
    'echo',
    'note',
    'work'
];
const importDay = (date)=>/^\d{4}-\d{2}-\d{2}/.exec(date)?.[0];
const importTag = (days)=>days ? `[IMP ${days}]` : '[IMP]';
export const head = ({ kind, origin, date })=>{
    if (!origin) return kind;
    const assistant = kind === 'talk' ? ` (${origin.source})` : '';
    return `${importTag(importDay(date))} ${kind}${assistant}`;
};
export const withoutImportHeads = (line)=>line.replace(/^(?:\[(?:IMP(?: [^\]\n]*)?|\+ live)\]\s*)+/gm, '').replace(/\[IMP \d[^\]\n]*\]\s*(?:\[\+ live\]\s*)?/g, '').trim();
export class Refused extends Error {
}
const key = ({ l, i })=>l * 2 ** 40 + i;
const UNBUILT = '(not summarized yet: zoom it)';
const CLIPPED = '(not summarized: zoom it)';
export const start = ({ l, i })=>i * 2 ** l;
export const end = (part)=>start(part) + 2 ** part.l;
const encoder = new TextEncoder(), decoder = new TextDecoder('utf-8', {
    ignoreBOM: true
});
export const bytes = (s)=>encoder.encode(s).length;
const UNBUILT_BYTES = bytes(UNBUILT);
export const flat = (s)=>s.replace(/[\r\n]+/g, ' ');
export const cut = (s, limit = NODE)=>decoder.decode(encoder.encode(s).subarray(0, limit)).replace(/\uFFFD+$/, '');
const lineBytes = (s)=>bytes(flat(s));
const notice = (omitted)=>`\n[${omitted} characters omitted; head and tail retained]\n`;
const VIEW_OPEN = '<chat>\n';
const VIEW_FRAME_BYTES = bytes(`${VIEW_OPEN}</chat>`);
export const isView = (text)=>text.startsWith(VIEW_OPEN);
export function cap(text, limit = CAP) {
    if (text.length <= limit) return text;
    const half = Math.floor((limit - notice(text.length).length) / 2);
    const head = text.slice(0, /[\ud800-\udbff]/.test(text[half - 1]) ? half - 1 : half);
    const tail = text.slice(/[\udc00-\udfff]/.test(text[text.length - half]) ? text.length - half + 1 : text.length - half);
    return head + notice(text.length - head.length - tail.length) + tail;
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
const headBytes = (part)=>bytes(`${start(part)}+${2 ** part.l}|\n`);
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
        return headBytes(part) + (this.node(part)?.size ?? UNBUILT_BYTES);
    }
    get size() {
        return VIEW_FRAME_BYTES + this.measured + (this.parts.length ? 0 : 1);
    }
    push(part) {
        this.parts.push(part);
        this.measured += this.lineSize(part);
    }
    reset() {
        this.parts.length = 0;
        this.measured = 0;
        this.merging = false;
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
        if (this.covering(i)?.l === 0) this.measured += this.node({
            l: 0,
            i
        }).size - UNBUILT_BYTES;
    }
    fit(total, force = false) {
        const lines = this.parts.length;
        if (force || this.size > this.high) this.merging = true;
        for(let best; this.merging && this.size > this.low && (best = mostDue(this.parts, total, (part)=>!!this.node(part))) >= 0;){
            const a = this.parts[best], b = this.parts[best + 1], parent = {
                l: a.l + 1,
                i: a.i / 2
            };
            this.measured += this.lineSize(parent) - this.lineSize(a) - this.lineSize(b);
            this.parts.splice(best, 2, parent);
        }
        if (this.size <= this.low) this.merging = false;
        return this.parts.length < lines;
    }
}
function object(value) {
    return typeof value === 'object' && value !== null;
}
export function isEntry(value) {
    return isMessage(value) && typeof value.text === 'string';
}
function isMessage(value) {
    return object(value) && Number.isSafeInteger(value.i) && typeof value.kind === 'string' && KINDS.some((kind)=>kind === value.kind) && typeof value.date === 'string' && (value.text === undefined || typeof value.text === 'string');
}
export function isSummary(value) {
    return object(value) && Number.isSafeInteger(value.l) && Number.isSafeInteger(value.i) && typeof value.text === 'string';
}
function savedNode(value) {
    if (!object(value) || typeof value.l !== 'number' || typeof value.i !== 'number' || !Number.isSafeInteger(value.l) || !Number.isSafeInteger(value.i)) return;
    const size = typeof value.text === 'string' ? lineBytes(value.text) : value.size;
    return typeof size === 'number' && Number.isSafeInteger(size) ? {
        l: value.l,
        i: value.i,
        size
    } : undefined;
}
export class Memory {
    compress;
    warn;
    budget;
    jobs;
    retryMs;
    lazy;
    keep;
    root = [];
    tree = new Map();
    unsaved = {
        texts: new Map(),
        summaries: new Map()
    };
    listeners = new Set();
    controller = new AbortController();
    busy = new Map();
    retryAt = new Map();
    reported = new Set();
    unbuilt = new Set();
    merges = new Map();
    retryTimer;
    peak = 0;
    scheduled = false;
    stopped = false;
    chat;
    compaction;
    plans = new Map();
    mergesHeld = false;
    writing;
    failed;
    store;
    get saveError() {
        return this.failed;
    }
    lastError;
    constructor({ store, saved }, compress, warn = console.error, budget = VIEW, jobs = 8, retryMs = 10_000, lazy = false, keep = NODE, mergesAfter){
        this.compress = compress;
        this.warn = warn;
        this.budget = budget;
        this.jobs = jobs;
        this.retryMs = retryMs;
        this.lazy = lazy;
        this.keep = keep;
        if (mergesAfter) {
            this.mergesHeld = true;
            void mergesAfter.then(()=>{
                this.mergesHeld = false;
                this.schedule();
            });
        }
        this.chat = new Sawtooth(budget, budget / 2, (part)=>this.node(part));
        this.compaction = new Sawtooth(budget / 4, budget / 8, (part)=>this.node(part));
        this.store = store;
        const log = saved.entries;
        const entries = log.every(isMessage) ? log.sort((a, b)=>a.i - b.i) : undefined;
        if (!entries || entries.some((entry, i)=>entry.i !== i)) throw new Error('Invalid/noncontiguous OptChat log; refusing to change it.');
        for (const { i, kind, date, receipt, origin } of entries)this.root.push({
            i,
            kind,
            date,
            ...receipt ? {
                receipt
            } : {},
            ...origin ? {
                origin
            } : {}
        });
        for (const value of saved.tree){
            const node = savedNode(value);
            if (!node || node.l < 0 || node.i < 0 || end(node) > this.root.length) throw new Error('Invalid OptChat summary record.');
            this.tree.set(key(node), node);
        }
        for (const node of this.tree.values())this.queueParent(node);
        for(let i = 0; i < this.root.length; i++)if (!this.node({
            l: 0,
            i
        })) this.unbuilt.add(i);
        const loaded = this.load(saved.view);
        for(let i = loaded; i < this.root.length; i++){
            this.push(i);
            this.fit(i + 1);
        }
        this.fit();
        this.save();
        this.schedule();
    }
    applyDelta(delta) {
        const log = delta.entries;
        const entries = log.every(isMessage) ? [
            ...log
        ].sort((a, b)=>a.i - b.i) : undefined;
        if (!entries || entries.some((entry, idx)=>entry.i !== this.root.length + idx)) throw new Error('Invalid/noncontiguous OptChat log; refusing to change it.');
        const nextLength = this.root.length + entries.length;
        const nodes = [];
        for (const value of delta.tree){
            const node = savedNode(value);
            if (!node || node.l < 0 || node.i < 0 || end(node) > nextLength) throw new Error('Invalid OptChat summary record.');
            nodes.push(node);
        }
        const prevLength = this.root.length;
        for (const { i, kind, date, receipt, origin } of entries)this.root.push({
            i,
            kind,
            date,
            ...receipt ? {
                receipt
            } : {},
            ...origin ? {
                origin
            } : {}
        });
        for (const node of nodes){
            this.tree.set(key(node), node);
            if (node.l === 0) this.unbuilt.delete(node.i);
        }
        for(let i = prevLength; i < this.root.length; i++)if (!this.node({
            l: 0,
            i
        })) this.unbuilt.add(i);
        if (delta.viewChanged || nodes.length > 0) {
            this.chat.reset();
            this.compaction.reset();
            const loaded = this.load(delta.view);
            for(let i = loaded; i < this.root.length; i++){
                this.push(i);
                this.fit(i + 1);
            }
        } else {
            for(let i = prevLength; i < this.root.length; i++){
                this.push(i);
                this.fit(i + 1);
            }
        }
        this.fit();
    }
    append(kind, text, date = new Date().toISOString(), receipt, origin) {
        if (this.stopped) throw new Error('Memory is closed.');
        if (this.failed) throw new Error(`Memory could not be saved: ${this.failed}`);
        const message = {
            i: this.root.length,
            kind,
            date,
            ...receipt ? {
                receipt
            } : {},
            ...origin ? {
                origin
            } : {}
        };
        const entry = {
            ...message,
            text
        };
        void this.enqueue(this.keeping(this.unsaved.texts, entry.i, text, ()=>this.store.append(entry)), (error)=>{
            this.failed ??= error instanceof Error ? error.message : String(error);
            this.warn(`Memory could not be saved: ${this.failed}`);
        });
        this.root.push(message);
        this.push(entry.i);
        if (this.fit()) this.save();
        this.schedule();
        return entry;
    }
    node(part) {
        return this.tree.get(key(part));
    }
    text(i) {
        return this.unsaved.texts.get(i) ?? this.store.text(i);
    }
    entries() {
        return this.root.map((m)=>({
                ...m,
                text: this.text(m.i)
            }));
    }
    summary(part) {
        return this.node(part) ? this.unsaved.summaries.get(key(part)) ?? this.store.summary(part) : undefined;
    }
    line(part) {
        return this.summary(part) ?? UNBUILT;
    }
    keeping(unsaved, id, text, write) {
        unsaved.set(id, text);
        const saved = ()=>{
            unsaved.delete(id);
        };
        return ()=>{
            const done = write();
            if (done) return done.then(saved);
            saved();
            return undefined;
        };
    }
    enqueue(write, failed) {
        const run = ()=>this.failed ? undefined : write();
        const started = this.writing ? this.writing.then(run) : run();
        if (!started) return;
        const settled = started.catch(failed);
        const tail = settled.catch(()=>{}).then(()=>{
            if (this.writing === tail) this.writing = undefined;
        });
        this.writing = tail;
        return settled;
    }
    load(view) {
        if (view === undefined) return 0;
        let saved;
        try {
            saved = JSON.parse(view);
        } catch  {
            saved = undefined;
        }
        const chat = this.tiling(saved);
        if (!chat) {
            this.warn('Rebuilt the memory view: the saved one does not match the log.');
            return 0;
        }
        for (const part of chat.parts)this.chat.push(part);
        this.chat.merging = chat.merging;
        const compaction = object(saved) ? this.tiling(saved.compaction) : undefined;
        if (compaction?.covered === chat.covered) {
            for (const part of compaction.parts)this.compaction.push(part);
            this.compaction.merging = compaction.merging;
        } else {
            for (const part of chat.parts)this.compaction.push(part);
            this.compaction.fit(chat.covered, true);
        }
        return chat.covered;
    }
    tiling(saved) {
        const merging = object(saved) && saved.merging === true;
        if (object(saved) && typeof saved.merging === 'boolean') saved = saved.parts;
        if (!Array.isArray(saved)) return;
        const parts = [];
        let covered = 0;
        for (const value of saved){
            const [l, i] = Array.isArray(value) ? value : [];
            const part = {
                l,
                i
            };
            if (!Number.isSafeInteger(l) || !Number.isSafeInteger(i) || l < 0 || start(part) !== covered || end(part) > this.root.length || l > 0 && !this.node(part)) return;
            parts.push(part);
            covered = end(part);
        }
        return {
            parts,
            merging,
            covered
        };
    }
    save() {
        const failed = (error)=>{
            this.warn(`Could not save the memory view: ${error instanceof Error ? error.message : String(error)}`);
        };
        const saved = ({ parts, merging })=>({
                parts: parts.map((p)=>[
                        p.l,
                        p.i
                    ]),
                merging
            });
        try {
            void this.enqueue(()=>this.store.saveView(JSON.stringify({
                    ...saved(this.chat),
                    compaction: saved(this.compaction)
                })), failed);
        } catch (error) {
            failed(error);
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
        return `${VIEW_OPEN}${this.view.map((p)=>`${start(p)}+${2 ** p.l}|${flat(this.line(p))}`).join('\n')}\n</chat>`;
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
        if (!this.lazy) return this.expectedNodes() - this.tree.size;
        return this.unbuilt.size + [
            ...this.planned()
        ].filter((id)=>!this.tree.has(id)).length;
    }
    planned() {
        return new Set([
            ...this.plans.values()
        ].flatMap((plan)=>[
                ...plan
            ]));
    }
    due() {
        const merges = [
            ...this.merges.values()
        ];
        if (!this.lazy) return merges;
        const planned = this.planned();
        return merges.filter((part)=>planned.has(key(part)));
    }
    onChange(listener) {
        this.listeners.add(listener);
        return ()=>{
            this.listeners.delete(listener);
        };
    }
    emit() {
        for (const listener of [
            ...this.listeners
        ])listener();
    }
    covering(at) {
        return this.chat.covering(at);
    }
    fit(total = this.root.length) {
        const merging = [
            this.chat.merging,
            this.compaction.merging
        ];
        const merged = this.lazy ? this.batch(this.chat, total) : this.chat.fit(total);
        const compacted = this.lazy ? this.batch(this.compaction, total) : this.compaction.fit(total, merged);
        const owed = this.owed();
        this.peak = owed > 0 ? Math.max(this.peak, owed) : 0;
        this.emit();
        return merged || compacted || merging[0] !== this.chat.merging || merging[1] !== this.compaction.merging;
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
                this.emit();
            });
            this.busy.set(id, promise);
        };
        const ready = [];
        for (const i of this.unbuilt){
            if (ready.length === this.jobs) break;
            ready.push({
                l: 0,
                i
            });
        }
        const at = (part)=>part.l ? end(part) : part.i;
        const merges = this.mergesHeld ? [] : this.due();
        for (const part of this.lazy ? [
            ...ready,
            ...merges
        ] : [
            ...ready,
            ...merges
        ].sort((a, b)=>at(a) - at(b) || b.l - a.l)){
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
        if (this.stalled) this.emit();
    }
    get stalled() {
        return this.busy.size === 0 && !this.scheduled && this.retryAt.size > 0;
    }
    importHeader(part) {
        let first = '', last = '', imported = false, live = false;
        for(let i = start(part), stop = end(part); i < stop; i++){
            const entry = this.root[i];
            if (!entry.origin) {
                live = true;
                continue;
            }
            imported = true;
            const day = importDay(entry.date);
            if (!day) continue;
            if (!first || day < first) first = day;
            if (day > last) last = day;
        }
        if (!imported) return '';
        const range = first === last ? first : `${first}..${last}`;
        return `${importTag(range)} ${live ? '[+ live] ' : ''}`;
    }
    async build(part) {
        const source = part.l === 0 ? `${head(this.root[part.i])}: ${this.text(part.i)}` : [
            0,
            1
        ].map((offset)=>this.line({
                l: part.l - 1,
                i: 2 * part.i + offset
            })).join('\n');
        const mergeSource = part.l > 0 ? [
            0,
            1
        ].map((offset)=>flat(this.line({
                l: part.l - 1,
                i: 2 * part.i + offset
            }))).join('\n') : source;
        const call = part.l === 0 ? this.callOf(part.i) : undefined;
        const input = cap(mergeSource, SOURCE);
        const images = part.l === 0 && !this.copiesMemory(part.i) ? await namedImages(this.store, input) : [];
        const short = bytes(source) <= this.keep;
        const summarize = !short || images.length > 0;
        const header = summarize ? this.importHeader(part) : '';
        let text = source;
        if (summarize) try {
            text = await this.compress({
                context: this.compactionView(part),
                source: input,
                part,
                images,
                historical: !!header,
                reservedBytes: bytes(header),
                ...call !== undefined ? {
                    call: {
                        i: call,
                        text: cap(`tool: ${this.text(call)}`, 4000)
                    }
                } : {}
            }, this.controller.signal);
            if (text !== input) {
                text = text.trim();
                if (header) text = header + withoutImportHeads(text);
            }
            if (!text || text === header) throw new Refused('Compactor returned an empty summary.');
        } catch (error) {
            if (!(error instanceof Refused) || this.stopped) throw error;
            text = short ? source : cut(`${header}${CLIPPED} ${flat(header ? withoutImportHeads(mergeSource) : mergeSource)}`);
            this.warn(`Compactor ${start(part)}+${2 ** part.l}: ${error.message} (kept its start instead)`);
        }
        if (this.stopped) return;
        const node = {
            ...part,
            text,
            size: lineBytes(text)
        };
        const written = this.enqueue(this.keeping(this.unsaved.summaries, key(part), text, ()=>this.store.appendNode(node)), (error)=>{
            throw error;
        });
        if (written) await written;
        this.tree.set(key(part), {
            ...part,
            size: node.size
        });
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
    callOf(i) {
        if (this.root[i].kind !== 'echo') return;
        let results = i;
        while(this.root[results - 1]?.kind === 'echo')results--;
        let calls = results;
        while(this.root[calls - 1]?.kind === 'tool')calls--;
        const call = calls + i - results;
        return call < results && this.text(i).startsWith(`${this.text(call).split(' ', 1)[0]}:`) ? call : undefined;
    }
    compactionView(part) {
        const boundary = part.l === 0 ? start(part) : end(part), lines = [];
        for (const p of this.compaction.parts){
            if (end(p) > boundary) break;
            lines.push(`${start(p)}+${2 ** p.l}|${flat(this.line(p))}`);
        }
        return `${VIEW_OPEN}${lines.join('\n')}\n</chat>`;
    }
    batch(view, total) {
        let plan = this.plans.get(view);
        if (!plan && view.size > view.high) this.plans.set(view, plan = this.plan(view, total));
        if (!plan || ![
            ...plan
        ].every((id)=>this.tree.has(id))) return false;
        this.plans.delete(view);
        return view.fit(total, true);
    }
    plan(view, total) {
        const nodes = [
            ...this.tree.values()
        ], merged = nodes.filter((n)=>n.l > 0), sample = merged.length ? merged : nodes;
        const guess = sample.length ? sample.reduce((sum, n)=>sum + n.size, 0) / sample.length : NODE;
        const parts = [
            ...view.parts
        ], planned = new Set(), size = (p)=>headBytes(p) + (this.node(p)?.size ?? guess);
        let measured = VIEW_FRAME_BYTES + parts.reduce((sum, p)=>sum + size(p), 0);
        for(let best; measured > view.low && (best = mostDue(parts, total, ()=>true)) >= 0;){
            const a = parts[best], b = parts[best + 1], parent = {
                l: a.l + 1,
                i: a.i / 2
            };
            measured += size(parent) - size(a) - size(b);
            parts.splice(best, 2, parent);
            if (!this.node(parent)) planned.add(key(parent));
        }
        return planned;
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
        const done = ()=>until === 'tree' ? this.ready && this.busy.size === 0 && this.owed() === 0 : until === 'ahead' ? this.unbuilt.size + this.due().length < this.jobs : this.ready || this.stalled;
        if (done()) return;
        if (this.stopped || signal?.aborted) throw new Error('Memory wait cancelled.');
        await new Promise((resolve, reject)=>{
            const cleanup = ()=>{
                this.listeners.delete(check);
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
            this.listeners.add(check);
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
        if (!Number.isSafeInteger(id) || id < 0 || !Number.isSafeInteger(n) || n < 1 || !Number.isInteger(Math.log2(n)) || id % n || id + n > this.root.length) throw new Error(`No line ${id}+${n}: n is a power of 2, id a multiple of n. The tree's roots: ${this.roots() || 'none, the chat is empty'}.`);
        if (n === 1) {
            const line = head(this.root[id]), text = this.text(id), page = Math.min(limit ?? PAGE, PAGE);
            if (!Number.isSafeInteger(page) || page < 1) throw new Error('limit must be a positive integer.');
            if (offset === undefined && text.length <= page) return `${id}+1|${line}: ${text}`;
            if (offset !== undefined && (!Number.isSafeInteger(offset) || offset < 0 || offset >= Math.max(1, text.length))) throw new Error(`Message ${id} has ${text.length} characters; offset must be 0 to ${Math.max(0, text.length - 1)}.`);
            const from = /[\udc00-\udfff]/.test(text[offset ?? 0] ?? '') ? (offset ?? 0) - 1 : offset ?? 0;
            let to = Math.min(text.length, from + page);
            if (to < text.length && /[\ud800-\udbff]/.test(text[to - 1])) to += to - 1 === from ? 1 : -1;
            const hint = text.length <= PAGE ? `\n[note: this message is only ${text.length.toLocaleString('en-US')} characters and fits in one zoom; offset/limit are for messages over ${PAGE.toLocaleString('en-US')}]` : '';
            return `${id}+1|${line}: ${text.slice(from, to)}\n[showing characters ${from}-${to} of ${text.length}${to < text.length ? `; next page: offset ${to}` : ''}]${hint}`;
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
            };
            return `${start(part)}+${2 ** l}|${flat(this.line(part))}`;
        }).join('\n');
    }
    roots() {
        const lines = [];
        for(let id = 0, n = 2 ** Math.floor(Math.log2(this.root.length || 1)); n >= 1; n /= 2)if (id + n <= this.root.length) {
            lines.push(`${id}+${n}`);
            id += n;
        }
        return lines.join(', ');
    }
    search(text, before = this.root.length) {
        const needle = text.toLowerCase(), hits = [];
        for(let i = Math.min(before, this.root.length) - 1; i >= 0; i--){
            if (this.copiesMemory(i)) continue;
            if (this.text(i).toLowerCase().includes(needle)) hits.push(this.root[i]);
        }
        return hits;
    }
    copiesMemory(i) {
        const { kind } = this.root[i];
        return (kind === 'tool' || kind === 'echo') && /^(zoom|search)[ :]/.test(this.text(i));
    }
    date(id) {
        if (!Number.isSafeInteger(id) || !this.root[id]) throw new Error(`No message ${id}.`);
        return new Date(this.root[id].date).toString();
    }
    async close() {
        this.stopped = true;
        this.controller.abort();
        clearTimeout(this.retryTimer);
        this.emit();
        await Promise.allSettled(this.busy.values());
        await this.writing;
    }
}
export async function openMemory(store, compress, { warn, budget, jobs, retryMs, lazy, keep, mergesAfter } = {}) {
    return new Memory({
        store,
        saved: await store.load()
    }, compress, warn, budget, jobs, retryMs, lazy, keep, mergesAfter);
}
