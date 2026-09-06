// A tiny, standalone, non-secret preference: which export format the browser/MCP
// should preselect by default. Deliberately NOT part of Bridge's CONFIG_KEYS --
// that config is synced live with the Roblox Studio plugin's own Settings panel
// (see bridge.ts), and is otherwise credential/upload-specific (openCloudKey,
// creatorId/Type, autoUploadImages). A browser-only export-format preference has
// no business leaking into that channel. Instead this lives as one file next to
// the UI workbench's own document store, the same way UiLibraryStore derives its
// directory from `workbenchDirectory` -- one more instance of an existing
// pattern, not a new settings subsystem.
import { mkdir, readFile } from "node:fs/promises";
import path from "node:path";
import { writeAtomicFile } from "./atomic-file.js";

export type UiExportFormat = "json" | "react";
export type UiExportSettings = { defaultExportFormat: UiExportFormat };

const FILE_NAME = "ui-export-settings.json";
const DEFAULT_SETTINGS: UiExportSettings = { defaultExportFormat: "json" };

function settingsPath(workbenchDirectory: string): string {
  return path.join(workbenchDirectory, FILE_NAME);
}

function isExportFormat(value: unknown): value is UiExportFormat {
  return value === "json" || value === "react";
}

export async function readUiExportSettings(workbenchDirectory: string): Promise<UiExportSettings> {
  try {
    const text = await readFile(settingsPath(workbenchDirectory), "utf8");
    const parsed = JSON.parse(text);
    if (parsed && typeof parsed === "object" && isExportFormat((parsed as Record<string, unknown>).defaultExportFormat)) {
      return { defaultExportFormat: (parsed as Record<string, unknown>).defaultExportFormat as UiExportFormat };
    }
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
  }
  return { ...DEFAULT_SETTINGS };
}

export async function updateUiExportSettings(input: unknown, workbenchDirectory: string): Promise<UiExportSettings> {
  if (!input || typeof input !== "object" || Array.isArray(input)) throw new Error("UI export settings must be an object");
  const candidate = input as Record<string, unknown>;
  if (Object.keys(candidate).some((key) => key !== "defaultExportFormat")) throw new Error("unknown UI export settings field");
  if (!isExportFormat(candidate.defaultExportFormat)) throw new Error("defaultExportFormat must be 'json' or 'react'");
  const next: UiExportSettings = { defaultExportFormat: candidate.defaultExportFormat };
  await mkdir(workbenchDirectory, { recursive: true });
  await writeAtomicFile(settingsPath(workbenchDirectory), `${JSON.stringify(next, null, 2)}\n`, { mode: 0o600 });
  return next;
}
