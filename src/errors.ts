/** What memory refuses: a message, line or page it does not take or hold, a log it will not open, a lock it cannot have.
 * A write that failed, a wait that was cancelled and a bug are none. */
export class MemoryError extends Error { override name = 'MemoryError'; }
/** The log grew by someone else's hand since this memory read it, and nothing was written. */
export class OtherWriterError extends MemoryError {
  override name = 'OtherWriterError';
  constructor(file: string) { super(`Another process wrote ${file}: one process writes a memory. Nothing was written.`); }
}
