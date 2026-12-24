import { VIEW_OPEN } from './memory.ts';

function record(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/** The view in blocks of 4 lines counted from its start, byte for byte.
 * While the view only grows at its end, every block but the last is the same in the next call. */
export function splitView(text: string) {
  const pieces: string[] = [];
  let offset = 0;
  for (let count = 0, at = text.indexOf('\n'); at >= 0; at = text.indexOf('\n', at + 1))
    if (++count % 4 === 0) { pieces.push(text.slice(offset, at + 1)); offset = at + 1; }
  pieces.push(text.slice(offset));
  return pieces;
}

/** How many blocks before the view's last whole one each mark sits.
 * Anthropic looks back only 20 blocks from a mark for an earlier entry, so the marks 20 and 40 blocks back still find the last
 * call's entry after a turn adds many lines.
 * It takes 4 marks (LIMIT): the system prompt and the request's end each take one, and the view gets the rest. */
const MARKS = [0, 20, 40], LIMIT = 4;

/** The mark a request already carries, which holds the cache lifetime its sender chose, or a 5-minute one when it carries none. */
function markOf(payload: Record<string, unknown>, messages: unknown[]): Record<string, unknown> {
  const blocks = [payload.system, payload.tools, ...messages.map(m => record(m) ? m.content : undefined)].flatMap(b => Array.isArray(b) ? b : []);
  const found = blocks.find(b => record(b) && record(b.cache_control));
  return record(found) && record(found.cache_control) ? { ...found.cache_control } : { type: 'ephemeral' };
}
const text = (block: unknown) => record(block) && block.type === 'text' && typeof block.text === 'string' ? block.text : undefined;

/** The blocks of the view in a message: the one that opens it, and on to the first that does not end its last line. */
function viewBlocks(content: unknown[]) {
  const first = content.findIndex(block => text(block)?.startsWith(VIEW_OPEN));
  if (first < 0) return [];
  const last = content.findIndex((block, j) => j >= first && !text(block)?.endsWith('\n'));
  return content.slice(first, last + 1).filter(record);
}

export interface CacheOptions {
  /** `false` leaves the end of the request unmarked, for a summary: its task is never sent again, so marking it would only pay the
   * write. */
  end?: boolean;
}
/** Marks an Anthropic request that holds a view for the cache, in place: the end of the system prompt, which turns and summaries
 * share with the tools before it; the view (see MARKS); and the end of the request, so the next call pays only for what is after it.
 * These replace the marks already there and keep their lifetime.
 * A request without a view is left as it is. */
export function cachePayload(payload: unknown, { end: markEnd = true }: CacheOptions = {}): unknown {
  if (!record(payload) || !Array.isArray(payload.messages)) return payload;
  const messages: unknown[] = payload.messages;
  const view = messages.map(m => record(m) && m.role === 'user' && Array.isArray(m.content) ? viewBlocks(m.content) : []).find(blocks => blocks.length);
  if (!view) return payload;
  const mark = markOf(payload, messages);
  if (typeof payload.system === 'string' && payload.system) payload.system = [{ type: 'text', text: payload.system }];
  for (const section of [payload.system, payload.tools, messages, ...messages.map(m => record(m) ? m.content : undefined)])
    if (Array.isArray(section)) for (const item of section) if (record(item)) delete item.cache_control;
  const system: unknown = Array.isArray(payload.system) ? payload.system.at(-1) : undefined;
  const ends = [text(system) ? system : undefined, markEnd ? endBlock(messages) : undefined].filter(record);
  // The end can be the view's last block, which none of MARKS reaches.
  const marked = [...ends, ...MARKS.slice(0, LIMIT - ends.length).map(back => view[view.length - 2 - back])];
  for (const block of marked) if (block) block.cache_control = { ...mark };
  return payload;
}

/** The last block of the last non-system message that can carry a mark (thinking blocks can't).
 * The mark sits on the block, not at the top level: a top-level mark defaults to 5 minutes, and Anthropic refuses one whose lifetime
 * differs from that of a mark on the same block.
 * Pi may end the request with an empty system message carrying settings; it holds nothing to cache. */
function endBlock(messages: unknown[]) {
  const message = messages.filter(m => !record(m) || m.role !== 'system').at(-1);
  if (!record(message)) return undefined;
  if (typeof message.content === 'string') message.content = [{ type: 'text', text: message.content }];
  if (!Array.isArray(message.content)) return undefined;
  return message.content.findLast((b: unknown) => record(b) && b.type !== 'thinking' && b.type !== 'redacted_thinking');
}
