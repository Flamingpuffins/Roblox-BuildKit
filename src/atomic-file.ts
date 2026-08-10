import { open, rename, unlink } from "node:fs/promises";
import path from "node:path";

let writeSequence = 0;
const writeQueues = new Map<string, Promise<void>>();

/**
 * Replace a file only after the complete new payload has reached a sibling temp file.
 * Readers therefore observe either the old document or the new one, never truncated JSON.
 */
export async function atomicWriteFile(file: string, data: string | Uint8Array): Promise<void> {
  const previous = writeQueues.get(file) ?? Promise.resolve();
  const current = previous.catch(() => undefined).then(() => atomicWriteOnce(file, data));
  writeQueues.set(file, current);
  try {
    await current;
  } finally {
    if (writeQueues.get(file) === current) writeQueues.delete(file);
  }
}

async function atomicWriteOnce(file: string, data: string | Uint8Array): Promise<void> {
  const temp = path.join(
    path.dirname(file),
    `.${path.basename(file)}.${process.pid}.${Date.now()}.${writeSequence++}.tmp`,
  );
  try {
    const handle = await open(temp, "wx");
    try {
      await handle.writeFile(data);
      await handle.sync();
    } finally {
      await handle.close();
    }
    await rename(temp, file);
    // Persist the directory entry where the platform supports directory handles.
    // Windows commonly rejects directory fsync even though the file sync succeeded.
    try {
      const directory = await open(path.dirname(file), "r");
      try {
        await directory.sync();
      } finally {
        await directory.close();
      }
    } catch (error) {
      const code = (error as NodeJS.ErrnoException).code;
      if (!code || !["EINVAL", "ENOTSUP", "EISDIR", "EPERM", "EBADF"].includes(code)) throw error;
    }
  } catch (error) {
    try {
      await unlink(temp);
    } catch {
      // The temp may already have been renamed or may never have been created.
    }
    throw error;
  }
}
