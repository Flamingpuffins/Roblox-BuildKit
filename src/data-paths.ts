import path from "node:path";
import { fileURLToPath } from "node:url";

export const BUILDKIT_ROOT = fileURLToPath(new URL("../", import.meta.url));
// Generated work belongs to this installation, never to the private config directory.
export const DATA_DIR = path.resolve(process.env.BUILDKIT_DATA_DIR || path.join(BUILDKIT_ROOT, ".buildkit"));
