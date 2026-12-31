import { splitView } from './cache.ts';
import { ref } from './images.ts';
import { ACCEPTED, bytes, cut, label, NODE, Refused, type Ask, type Block, type Compression, type Host, type Reply } from './memory.ts';
import { compaction, guide, tooLong } from './prompts.ts';

const WARM_MS = 4 * 60_000; // Anthropic's short cache lives 5 minutes from its last use.
const TRIES = 5;

/** Parallel calls can't read a cache entry that isn't written yet, so one call primes a cold prefix and the rest wait until it answers.
 * Parallel summaries end their views at different messages, so a call also waits for a primer of a shorter prefix of its own view. */
function primeFirst() {
  const warm = new Map<string, number | Promise<void>>();
  return async (prefix: string, signal: AbortSignal) => {
    signal.throwIfAborted();
    const priming = () => { for (const [k, state] of warm) if (typeof state !== 'number' && prefix.startsWith(k)) return state; };
    for (let state = warm.get(prefix) ?? priming(); state !== undefined; state = warm.get(prefix) ?? priming()) {
      if (typeof state === 'number') { if (Date.now() - state < WARM_MS) break; warm.delete(prefix); continue; }
      // A cancelled waiter leaves at once instead of waiting for someone else's primer.
      const { promise: aborted, resolve: wake } = Promise.withResolvers<void>(), abort = () => wake();
      signal.addEventListener('abort', abort, { once: true });
      await Promise.race([state, aborted]);
      signal.removeEventListener('abort', abort);
      signal.throwIfAborted();
    }
    const { promise, resolve: release } = Promise.withResolvers<void>();
    const pending = warm.has(prefix) ? undefined : promise;
    if (pending) warm.set(prefix, pending);
    return (ok: boolean) => {
      if (ok) { for (const [k, at] of warm) if (typeof at === 'number' && Date.now() - at >= WARM_MS) warm.delete(k); warm.set(prefix, Date.now()); }
      else if (warm.get(prefix) === pending) warm.delete(prefix);
      release();
    };
  };
}

/** Writes a line with the host's model: the turns' system prompt, then in one message the guide, the view and the task.
 * A line over the limit is sent back with its cut, and after 5 answers the shortest is kept. */
export function lineWriter({ name, kinds, prompt, model }: Pick<Host, 'name' | 'kinds' | 'prompt' | 'model'>) {
  const gate = primeFirst();
  return async (input: Compression, signal: AbortSignal): Promise<string> => {
    const { system, rules } = prompt(), text = (text: string): Block => ({ type: 'text', text });
    const shared = [guide({ name, kinds, rules }), ...splitView(input.context)];
    const messages: Ask['messages'] = [{ role: 'user', content: [
      ...shared.map(text),
      // OpenAI joins text blocks with nothing between them, so the task starts its own paragraph after the view.
      text(`\n\n${compaction(input)}`),
      ...input.images.flatMap(({ name, image }) => [text(`\n${ref(name)}`), image]),
    ] }];
    const prefix = [system, ...shared.slice(0, -1)].join('\n');
    // A merge of two short lines can come back nearly as big as both, so a line must also shrink what it replaces.
    // A message's line need not: one that says what images show may be longer than the names it replaces.
    const limit = input.part.l ? Math.min(NODE, bytes(input.source) - 1) : NODE;
    const tries: string[] = [];
    for (let attempt = 0; attempt < TRIES; attempt++) {
      const warmed = await gate(prefix, signal);
      let reply: Reply;
      try {
        reply = await model({ part: input.part, system, messages: [...messages] }, signal, () => warmed(true));
        warmed(true);
      } finally { warmed(false); }
      if (reply.stop === 'refused') throw new Refused(reply.text || 'The model refused.');
      // The view shows each line under its id+n| head, which a line can copy, with a time in it where the host's prompt speaks of one.
      const line = reply.text.trim().replace(/^(\d+\+\d+)( [^|\n]*)?\|\s*/, (head, id: string, time?: string) => time && id !== label(input.part) ? head : '');
      if (reply.stop || !line) continue;
      tries.push(line);
      if (bytes(line) <= (limit < NODE ? limit : ACCEPTED)) break;
      messages.push({ role: 'assistant', content: [text(line)] }, { role: 'user', content: [text(tooLong(bytes(line), limit, cut(line, limit)))] });
    }
    if (!tries.length) throw new Refused(`The model gave no whole line in ${TRIES} tries.`);
    return tries.reduce((a, b) => bytes(a) <= bytes(b) ? a : b);
  };
}
