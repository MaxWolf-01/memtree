// From MaxWolf-01/pi-optchat's branch fork-summaries (2187681), its types stripped. MIT License, Copyright (c) 2026 Jonas Silva: see LICENSE-pi-optchat.
import { closeSync, existsSync, fstatSync, fsyncSync, mkdirSync, openSync, readFileSync, readSync, readdirSync, renameSync, statSync, truncateSync, writeFileSync, writeSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { isEntry, isSummary } from './memory.js';
import { EXTENSIONS } from './store.js';
const MIMES = new Map(Object.keys(EXTENSIONS).map((mime)=>[
        EXTENSIONS[mime],
        mime
    ]));
export const storeFor = (directory, warn = console.error)=>new FileStore(directory, warn);
export const LEGACY_HEADER = /^\[Historical [a-z]+ · \d{4}-\d{2}-\d{2}(?:T[\d:.]+Z · conversation \S+| \d{2}:\d{2}Z · \S+) · [\s\S]*?\]\n/;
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
    publishFile(temporary, file);
}
export function syncDirectory(directory) {
    if (process.platform === 'win32') return;
    const parent = openSync(directory, 'r');
    try {
        fsyncSync(parent);
    } finally{
        closeSync(parent);
    }
}
export function publishFile(temporary, file) {
    replaceFile(temporary, file);
    syncDirectory(resolve(file, '..'));
}
export function replaceFile(from, to) {
    for(let wait = 10;; wait *= 2){
        try {
            return renameSync(from, to);
        } catch (error) {
            const code = error.code;
            if (process.platform !== 'win32' || wait > 640 || !(code === 'EPERM' || code === 'EACCES' || code === 'EBUSY')) throw error;
            Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, wait);
        }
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
        try {
            if (writeSync(fd, data) !== data.length) throw new Error(`Incomplete write: ${file}`);
        } catch (error) {
            try {
                truncateSync(file, length);
            } catch  {}
            throw error;
        }
        fsyncSync(fd);
        return fstatSync(fd).size;
    } finally{
        closeSync(fd);
    }
}
const logs = (dir)=>existsSync(dir) ? readdirSync(dir).filter((n)=>n.endsWith('.jsonl')).sort() : [];
function readRecordsFrom(file, offset, size, warn) {
    const length = size - offset;
    if (length <= 0) return {
        items: [],
        nextOffset: offset,
        readSize: size
    };
    let slice;
    if (offset === 0) {
        slice = readFileSync(file);
    } else {
        const buf = Buffer.allocUnsafe(length), fd = openSync(file, 'r');
        let got = 0;
        try {
            while(got < length){
                const n = readSync(fd, buf, got, length - got, offset + got);
                if (n <= 0) break;
                got += n;
            }
        } finally{
            closeSync(fd);
        }
        slice = got === length ? buf : buf.subarray(0, got);
    }
    const items = [];
    let pos = 0, nextOffset = offset;
    while(pos < slice.length){
        const nl = slice.indexOf(10, pos);
        const end = nl === -1 ? slice.length : nl;
        const line = slice.toString('utf8', pos, end);
        if (!line.trim()) {
            if (nl !== -1) nextOffset = offset + nl + 1;
        } else {
            try {
                items.push(JSON.parse(line));
                nextOffset = offset + (nl === -1 ? slice.length : nl + 1);
            } catch  {
                if (nl !== -1) {
                    warn(`Skipped damaged JSON at ${file}`);
                    nextOffset = offset + nl + 1;
                }
            }
        }
        pos = nl === -1 ? slice.length : nl + 1;
    }
    return {
        items,
        nextOffset,
        readSize: offset + slice.length
    };
}
function records(dir, warn) {
    const result = [];
    for (const name of logs(dir)){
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
function lastLineEntryIndex(file, size) {
    for (const cap of [
        4096,
        65_536
    ]){
        const length = Math.min(size, cap), offset = size - length;
        const buf = Buffer.allocUnsafe(length), fd = openSync(file, 'r');
        let got = 0;
        try {
            while(got < length){
                const n = readSync(fd, buf, got, length - got, offset + got);
                if (n <= 0) break;
                got += n;
            }
        } finally{
            closeSync(fd);
        }
        const slice = buf.subarray(0, got);
        let end = slice.length;
        while(end > 0 && (slice[end - 1] === 10 || slice[end - 1] === 13 || slice[end - 1] === 32 || slice[end - 1] === 9))end--;
        if (end === 0) {
            if (offset === 0) return -1;
            continue;
        }
        const prevNl = slice.lastIndexOf(10, end - 1);
        if (prevNl === -1 && offset > 0) continue;
        try {
            const parsed = JSON.parse(slice.toString('utf8', prevNl + 1, end));
            return isEntry(parsed) ? parsed.i : undefined;
        } catch  {
            return undefined;
        }
    }
    return undefined;
}
export function logTailCount(directory) {
    const main = join(directory, 'main');
    const files = logs(main);
    if (!files.length) return 0;
    let maxIndex = -1;
    for (const name of files){
        const file = join(main, name);
        const stat = statSync(file, {
            throwIfNoEntry: false
        });
        if (!stat || stat.size === 0) continue;
        const last = lastLineEntryIndex(file, stat.size);
        if (last === undefined) return undefined;
        if (last > maxIndex) maxIndex = last;
    }
    return maxIndex + 1;
}
export class FileStore {
    directory;
    warn;
    lastSeenBytes = new Map();
    texts = [];
    summaries = new Map();
    constructor(directory, warn = console.error){
        this.directory = directory;
        this.warn = warn;
    }
    load() {
        for (const sub of [
            'main',
            'tree'
        ])mkdirSync(join(this.directory, sub), {
            recursive: true,
            mode: 0o700
        });
        return this.read();
    }
    read() {
        const view = join(this.directory, 'view.json');
        let saved;
        if (existsSync(view)) try {
            saved = readFileSync(view, 'utf8');
        } catch  {
            saved = '';
        }
        const tree = records(join(this.directory, 'tree'), this.warn);
        const main = join(this.directory, 'main'), entries = records(main, this.warn);
        for (const name of logs(main))this.lastSeenBytes.set(join(main, name), statSync(join(main, name)).size);
        if (!entries.every(isEntry)) throw new Error('Invalid/noncontiguous OptChat log; refusing to change it.');
        if (!tree.every(isSummary)) throw new Error('Invalid OptChat summary record.');
        for (const { i, text, origin } of entries)this.texts[i] = origin ? text.replace(LEGACY_HEADER, '') : text;
        for (const { l, i, text } of tree)this.summaries.set(`${l}:${i}`, text);
        return {
            entries,
            tree,
            view: saved
        };
    }
    text(i) {
        return this.texts[i];
    }
    summary({ l, i }) {
        return this.summaries.get(`${l}:${i}`);
    }
    append(entry) {
        const file = join(this.directory, 'main', `${localDay()}.jsonl`);
        if (!this.lastSeenBytes.has(file)) this.checkLog(file);
        this.lastSeenBytes.set(file, appendJson(file, entry, this.lastSeenBytes.get(file) ?? 0));
        this.texts[entry.i] = entry.text;
    }
    checkLog(next) {
        const main = dirname(next), names = logs(main);
        if (names.length !== this.lastSeenBytes.size || names.some((n)=>statSync(join(main, n)).size !== this.lastSeenBytes.get(join(main, n)))) throw otherWriter(next);
    }
    appendNode(node) {
        appendJson(join(this.directory, 'tree', `${localDay()}.jsonl`), node);
        this.summaries.set(`${node.l}:${node.i}`, node.text);
    }
    saveView(view) {
        atomicWrite(join(this.directory, 'view.json'), view);
    }
    putImage(name, mimeType, data) {
        atomicWrite(join(this.directory, 'images', `${name}.${EXTENSIONS[mimeType]}`), data);
    }
    image(name) {
        let file;
        try {
            file = readdirSync(join(this.directory, 'images')).find((f)=>f.startsWith(`${name}.`) && MIMES.has(f.slice(name.length + 1)));
        } catch  {
            return undefined;
        }
        const mimeType = file && MIMES.get(file.slice(name.length + 1));
        return file && mimeType ? {
            mimeType,
            data: readFileSync(join(this.directory, 'images', file))
        } : undefined;
    }
}
export class FileReader extends FileStore {
    cursors = {
        main: new Map(),
        tree: new Map()
    };
    viewCursor;
    load() {
        this.cursors.main.clear();
        this.cursors.tree.clear();
        const viewPath = join(this.directory, 'view.json');
        const viewStat = statSync(viewPath, {
            bigint: true,
            throwIfNoEntry: false
        });
        let saved;
        if (viewStat) {
            try {
                saved = readFileSync(viewPath, 'utf8');
            } catch  {
                saved = '';
            }
            this.viewCursor = {
                ino: viewStat.ino,
                mtimeNs: viewStat.mtimeNs,
                ctimeNs: viewStat.ctimeNs,
                size: Number(viewStat.size),
                text: saved
            };
        } else {
            this.viewCursor = undefined;
        }
        const tree = this.scanInitial('tree');
        const entries = this.scanInitial('main');
        if (!entries.every(isEntry)) throw new Error('Invalid/noncontiguous OptChat log; refusing to change it.');
        if (!tree.every(isSummary)) throw new Error('Invalid OptChat summary record.');
        for (const { i, text, origin } of entries)this.texts[i] = origin ? text.replace(LEGACY_HEADER, '') : text;
        for (const { l, i, text } of tree)this.summaries.set(`${l}:${i}`, text);
        return {
            entries,
            tree,
            view: saved
        };
    }
    scanInitial(sub) {
        const dir = join(this.directory, sub), result = [];
        for (const name of logs(dir)){
            const file = join(dir, name), stat = statSync(file, {
                bigint: true
            });
            const { items, nextOffset, readSize } = readRecordsFrom(file, 0, Number(stat.size), this.warn);
            this.cursors[sub].set(name, {
                ino: stat.ino,
                mtimeNs: stat.mtimeNs,
                ctimeNs: stat.ctimeNs,
                size: readSize,
                offset: nextOffset
            });
            for (const item of items)result.push(item);
        }
        return result;
    }
    tail() {
        const viewPath = join(this.directory, 'view.json');
        const viewStat = statSync(viewPath, {
            bigint: true,
            throwIfNoEntry: false
        });
        let nextViewCursor = this.viewCursor, viewChanged = false;
        if (!viewStat && this.viewCursor) {
            viewChanged = true;
            nextViewCursor = undefined;
        } else if (viewStat && (!this.viewCursor || viewStat.ino !== this.viewCursor.ino || viewStat.mtimeNs !== this.viewCursor.mtimeNs || viewStat.ctimeNs !== this.viewCursor.ctimeNs || Number(viewStat.size) !== this.viewCursor.size)) {
            viewChanged = true;
            let text;
            try {
                text = readFileSync(viewPath, 'utf8');
            } catch  {
                text = '';
            }
            nextViewCursor = {
                ino: viewStat.ino,
                mtimeNs: viewStat.mtimeNs,
                ctimeNs: viewStat.ctimeNs,
                size: Number(viewStat.size),
                text
            };
        }
        const treeUpdates = this.scanTail('tree');
        if (treeUpdates === 'reload') return 'reload';
        const mainUpdates = this.scanTail('main');
        if (mainUpdates === 'reload') return 'reload';
        if (!viewChanged && treeUpdates.next.size === 0 && mainUpdates.next.size === 0) return 'unchanged';
        if (!mainUpdates.items.every(isEntry)) throw new Error('Invalid/noncontiguous OptChat log; refusing to change it.');
        if (!treeUpdates.items.every(isSummary)) throw new Error('Invalid OptChat summary record.');
        const entries = mainUpdates.items, tree = treeUpdates.items;
        return {
            entries,
            tree,
            view: nextViewCursor?.text,
            viewChanged,
            commit: ()=>{
                this.viewCursor = nextViewCursor;
                for (const [name, cursor] of treeUpdates.next)this.cursors.tree.set(name, cursor);
                for (const [name, cursor] of mainUpdates.next)this.cursors.main.set(name, cursor);
                for (const { i, text, origin } of entries)this.texts[i] = origin ? text.replace(LEGACY_HEADER, '') : text;
                for (const { l, i, text } of tree)this.summaries.set(`${l}:${i}`, text);
            }
        };
    }
    scanTail(sub) {
        const dir = join(this.directory, sub), tracked = this.cursors[sub];
        const current = new Set(logs(dir));
        for (const name of tracked.keys())if (!current.has(name)) return 'reload';
        const items = [], next = new Map();
        for (const name of current){
            const file = join(dir, name), stat = statSync(file, {
                bigint: true
            }), size = Number(stat.size), prev = tracked.get(name);
            if (prev) {
                if (stat.ino !== prev.ino || size < prev.size) return 'reload';
                if (size === prev.size && prev.offset === prev.size) {
                    if (stat.mtimeNs !== prev.mtimeNs || stat.ctimeNs !== prev.ctimeNs) return 'reload';
                    continue;
                }
                const { items: added, nextOffset, readSize } = readRecordsFrom(file, prev.offset, size, this.warn);
                next.set(name, {
                    ino: stat.ino,
                    mtimeNs: stat.mtimeNs,
                    ctimeNs: stat.ctimeNs,
                    size: readSize,
                    offset: nextOffset
                });
                for (const item of added)items.push(item);
            } else {
                const { items: added, nextOffset, readSize } = readRecordsFrom(file, 0, size, this.warn);
                next.set(name, {
                    ino: stat.ino,
                    mtimeNs: stat.mtimeNs,
                    ctimeNs: stat.ctimeNs,
                    size: readSize,
                    offset: nextOffset
                });
                for (const item of added)items.push(item);
            }
        }
        return {
            items,
            next
        };
    }
    append() {}
    appendNode() {}
    saveView() {}
    putImage() {}
}
export const readImage = (directory, name)=>new FileReader(directory, ()=>{}).image(name);
export function fingerprint(directory) {
    const sizes = [
        'main',
        'tree'
    ].flatMap((sub)=>logs(join(directory, sub)).map((name)=>`${sub}/${name}:${statSync(join(directory, sub, name)).size}`));
    const view = statSync(join(directory, 'view.json'), {
        throwIfNoEntry: false
    });
    return [
        ...sizes,
        `view:${view?.ino}:${view?.mtimeMs}`
    ].join('|');
}
