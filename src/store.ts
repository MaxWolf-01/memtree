import type { Entry, Node, Part } from './memory.ts';

/** The image types memory keeps, and the file extension each is saved under. */
export const EXTENSIONS = { 'image/png': 'png', 'image/jpeg': 'jpg', 'image/gif': 'gif', 'image/webp': 'webp' } as const;
export type Mime = keyof typeof EXTENSIONS;
export const isMime = (mime: string): mime is Mime => Object.hasOwn(EXTENSIONS, mime);

/** What a store gives back when a memory opens, unchecked: memory validates every record itself.
 * `view` and `batch` are the texts `saveView` was last given. */
export interface Saved { entries: unknown[]; tree: unknown[]; view?: string; batch?: string }

/** Where one memory keeps its log, its lines, its view and its images.
 * Every write is done when it returns, and throws if it was not made. */
export interface Store {
  load(): Saved;
  /** Refuses, writing nothing, if someone else appended since this store loaded. */
  append(entry: Entry): void;
  appendNode(node: Part & Node): void;
  /** `view` is the list of lines that pi-optchat and the hosts' earlier code read too; `batch` is what only this library reads. */
  saveView(view: string, batch: string): void;
  /** For a host that logs images. */
  images?: ImageStore;
}
export interface ImageStore {
  put(name: string, mimeType: Mime, data: Uint8Array): void;
  get(name: string): { mimeType: Mime; data: Uint8Array } | undefined;
}
