import { createHash } from 'node:crypto';
import { isMime, type ImageStore } from './store.ts';

/** An image as a message holds it, its data in base64. */
export interface Image { type: 'image'; data: string; mimeType: string }

/** How a message's image reads in memory: `[image <16 hex digits>]`. */
const REF = /\[image ([0-9a-f]{16})\]/g;
/** The ref that names an image in memory's text. */
export const ref = (name: string) => `[image ${name}]`;
/** Named by the image as the message holds it, before any shrinking, so it always gets the same name. */
export const imageName = (image: Image) => createHash('sha256').update(image.data).digest('hex').slice(0, 16);

/** Keeps an image once, as `shrink` gives it. A type memory does not keep is left out of the store. */
export async function keepImage(images: ImageStore, image: Image, shrink: (image: Image) => Promise<Image | undefined>) {
  const name = imageName(image);
  if (images.get(name)) return name;
  const kept = await shrink(image) ?? image;
  if (isMime(kept.mimeType)) images.put(name, kept.mimeType, Buffer.from(kept.data, 'base64'));
  return name;
}
/** The kept images a text refers to, with their names, in order, each once; ones never kept are skipped. */
export function namedImages(images: ImageStore | undefined, text: string): { name: string; image: Image }[] {
  const names = [...new Set(Array.from(text.matchAll(REF), match => match[1]))];
  return names.flatMap(name => {
    const kept = images?.get(name);
    return kept ? [{ name, image: { type: 'image' as const, data: Buffer.from(kept.data).toString('base64'), mimeType: kept.mimeType } }] : [];
  });
}
