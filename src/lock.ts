import { chmodSync, lstatSync, mkdirSync, statSync, unlinkSync } from 'node:fs';
import { createConnection, createServer } from 'node:net';
import { join } from 'node:path';
import { MemoryError } from './errors.ts';

/** What macOS holds; Linux holds 107, and binds a longer path cut short instead of failing. */
const LONGEST = 103;

/** Holds the memory in `directory` for this process, or throws naming who holds it.
 * `holder` is what a refused process is told.
 * The lock is a socket this process listens on, `lock.sock` as pi-optchat names it, so it ends with the process, however that ends.
 * Resolves to the release. */
export async function lock(directory: string, holder: string): Promise<() => Promise<void>> {
  const path = join(directory, 'lock.sock');
  if (Buffer.byteLength(path) > LONGEST) throw new MemoryError(`The path of the lock is over ${LONGEST} bytes, too long for a socket: ${path}`);
  mkdirSync(directory, { recursive: true, mode: 0o700 });
  const server = createServer(socket => { socket.on('error', () => socket.destroy()); socket.end(holder); });
  const listen = () => new Promise<void>((resolve, reject) => {
    server.once('error', reject);
    server.listen(path, () => { server.off('error', reject); resolve(); });
  });
  try { await listen(); }
  catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'EADDRINUSE') throw error;
    const before = lstatSync(path);
    if (!before.isSocket()) throw new MemoryError(`${path} is not a lock. Move it away and try again.`);
    const owner = await askHolder(path);
    if (owner !== undefined) throw new MemoryError(`The memory in ${directory} is held by ${owner}`);
    // Nothing answered, so the socket outlived its process, unless another process just replaced it.
    // A new file can be given the number of one just removed, so its time tells them apart.
    const now = statSync(path);
    if (now.ino !== before.ino || now.ctimeMs !== before.ctimeMs) throw new MemoryError(`The lock ${path} changed hands. Try again.`);
    unlinkSync(path);
    await listen();
  }
  chmodSync(path, 0o600);
  return () => new Promise<void>(resolve => server.close(() => resolve()));
}

/** What the holder says, or undefined when nothing listens. */
function askHolder(path: string) {
  return new Promise<string | undefined>((resolve, reject) => {
    const socket = createConnection(path);
    let said = '';
    const deadline = setTimeout(() => { socket.destroy(); reject(new MemoryError(`The holder of ${path} did not answer, so its lock is not taken.`)); }, 1500);
    socket.on('close', () => clearTimeout(deadline));
    socket.on('data', data => { said += data.toString(); });
    socket.on('end', () => resolve(said || 'another process'));
    socket.on('error', (error: NodeJS.ErrnoException) => error.code === 'ECONNREFUSED' ? resolve(undefined) : reject(error));
  });
}
