# pi-optchat's core

`src/` began as `src/core` of [pi-optchat](https://github.com/jonaslsaa/pi-optchat), and its history is upstream's own, as `git subtree split --prefix=src/core` gives it.

**Baseline**: `7705398050eda254f6a8291908df803473bf93a0` (pi-optchat `2403ea3`, 0.16.1), the last upstream commit reviewed.

## Taking a fix

1. `make upstream` lists what upstream's core changed since the baseline, and leaves its history at `refs/upstream/core`.
2. `git subtree merge --prefix=src refs/upstream/core` merges all of it.
   A file this library took out comes up as a conflict and is removed again; the rest is settled by reading upstream's commit messages.
   `git cherry-pick -x -Xsubtree=src <commit>` takes one commit alone.
3. `make check test`.
4. Move the baseline to the new `refs/upstream/core`, and say in that commit's message what was left out and why.

## Left out

- `import.ts`: no message has an `origin` and no line an `[IMP]` head.
- `messages.ts` and `tools.ts`: what a host logs of a turn, and the tools its model calls, are the host's.
- The words a turn reads about its memory, for the same reason.
- A store that is asked for one text at a time or answers later: the log is in memory, and every write is done when it returns.
- Retries within one model call: the host makes the call, and memory tries a line again.
- Windows.

## Different on purpose

- A message, or a pair of lines, of up to 640 bytes is its own line; upstream asks for one from 513 on.
- Merges can wait until a view needs them, and a view then takes a whole batch at once.
  Closed in the middle of one, a memory opens in pi-optchat with the merges written so far already in the view.
- The summaries' own view and how far each batch is stand in `batch.json`, and `view.json` is a bare list, which upstream's versions before 0.13 read too.
- A line that keeps failing waits longer each time.
- A line can carry its messages' times, where the host says how they read (`when`); in the view a summary reads it does not.
