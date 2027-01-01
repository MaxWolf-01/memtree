# memtree

The memory of a chat that never ends.
Every message is logged and stays as it was said.
A model writes each one down as a line of about 512 bytes, then merges neighbouring lines in pairs, again and again, into a binary tree.
A turn starts on the **view**: the whole chat in up to 128,000 bytes, recent messages a line each and older ones many to a line.
The model opens any line again with `zoom`, down to the message itself.

The design is Victor Taelin's [OptChat recipe](https://gist.github.com/VictorTaelin/91837951a5ce5b38f341ec1ba1df6449), and the code grew out of the core of Jonas Silva's [pi-optchat](https://github.com/jonaslsaa/pi-optchat).
memtree is that core as a library with no dependencies: the host brings the model, the prompt and the tools.

## Install

```sh
pnpm add https://github.com/MaxWolf-01/memtree/releases/download/v0.2.0/memtree-0.2.0.tgz
```

Node 22.19 or newer, on Linux or macOS.
The tarball holds compiled JavaScript with its types and runs no install script.

To take a new version, run the same command with the address of a newer [release](https://github.com/MaxWolf-01/memtree/releases); the lockfile pins the tarball's hash.

## Use

```ts
import { cachePayload, files, lock, Memory } from 'memtree';

const release = await lock('memory', `my-chat, process ${process.pid}`);
const memory = new Memory({
  name: 'Ada',
  store: files('memory'),
  kinds: { user: "the user's words", talk: "Ada's replies", tool: 'tool calls', echo: 'tool results' },
  prompt: () => ({ system: SYSTEM, rules: 'Keep every ticket number.' }),
  // The request is a system prompt and messages, for the line `ask.part`. Send it with the turns' tools, so that it reads what the turns cached.
  model: async (ask, signal, started) => {
    const answer = await callMyModel(ask, { tools, signal, onFirstToken: started, onPayload: payload => cachePayload(payload, { end: false }) });
    return { text: answer.text, stop: answer.refused ? 'refused' : answer.outOfTokens || answer.calledTool ? 'unfinished' : undefined };
  },
});

// A turn: log what starts it, then send the view and, whole, the messages the view leaves out.
const asked = memory.append({ kind: 'user', text: question });
const { view } = await memory.turn({ carries: [asked] });
const content = [...view, question].map(text => ({ type: 'text', text }));
const reply = await callMyModel({ system: SYSTEM, messages: [{ role: 'user', content }] }, { tools, onPayload: payload => cachePayload(payload) });
memory.append({ kind: 'talk', text: reply.text });

// What the model's own tools return.
memory.zoom(128, 64);
memory.zoom(131);
memory.date(131);
memory.search('heron');

await memory.close();
await release();
```

`callMyModel` stands for the host's own call to its provider.
The types in [`src/memory.ts`](src/memory.ts) say what else a host can hand in: how a message is headed, the budget, when merges are written, how images are shrunk, how long to wait after a failure.

- `when` puts on each line of the view, and of what `zoom` opens, the first and last time of the messages it covers, in the host's own words and time zone; without it a line carries no time.
- `readMemory` opens a memory another process holds, for reading alone.
- Any field a host puts on a message is stored and handed back as it was.
- [`files`](src/files.ts) names every file of a memory's directory, and takes the two functions that write them from a host that guards its writes.
- `cachePayload` puts Anthropic's cache marks on a request that holds a view, in blocks or as one text, and keeps the lifetime found on the request.
  `changing` counts the messages at the end that differ every time, such as a status line, and keeps the mark ahead of them.
- What memory refuses is a `MemoryError`; a message refused because another process wrote the log is an `OtherWriterError`, which is one too.
- `pageOf` pages a text of the host's own as `zoom` pages a message.

## Upstream

`src/` carries the history of pi-optchat's core, so git can merge what changes there.
`make upstream` lists it, and [UPSTREAM.md](UPSTREAM.md) says how a fix is taken, what was reviewed last, and where this library differs on purpose.

## Working on it

`make install`, then `make check test`; the [Makefile](Makefile) has the rest.
The toolchain comes from the flake.

## Licence

[MITNC-1.1](LICENSE), and for the code that comes from pi-optchat [its MIT licence](LICENSE-pi-optchat).
Neither covers the prompt text adapted from Victor Taelin's recipe: see [the notices](THIRD_PARTY_NOTICES.md).
