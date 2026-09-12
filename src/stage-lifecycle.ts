import { randomUUID } from "node:crypto";
import type { GenerationState, StageState, StageSnapshot } from "./stage-state.js";

export type StageLifetime = { instance: string; activeOperations: number };
type RetainedStage = StageLifetime & { id: string; dirty: boolean; committing: boolean; clients: { size: number } };

/** Reusing a session name creates a new artifact epoch, even within one server. */
export function createStageLifetime(): StageLifetime {
  return { instance: randomUUID(), activeOperations: 0 };
}

export function stageIsBusy(stage: Pick<RetainedStage, "activeOperations" | "committing" | "clients">): boolean {
  return stage.activeOperations > 0 || stage.committing || stage.clients.size > 0;
}

export function stageCanEvict(stage: RetainedStage): boolean {
  return stage.id !== "default" && !stage.dirty && !stageIsBusy(stage);
}

/** Acquire synchronously, before browser launch/readback can yield to another request. */
export async function retainStageOperation<T>(stage: StageLifetime, work: () => T | Promise<T>): Promise<T> {
  const release = acquireStageOperation(stage);
  try { return await work(); }
  finally { release(); }
}

/** Used by HTTP handlers that select their session before awaiting a request body. */
export function acquireStageOperation(stage: StageLifetime): () => void {
  stage.activeOperations++;
  let released = false;
  return () => {
    if (!released) { released = true; stage.activeOperations--; }
  };
}

function effectiveArtifact(snapshot: StageSnapshot): string {
  return JSON.stringify({
    ops: snapshot.ops,
    generators: snapshot.generations.filter(g => g.enabled)
      .map(g => ({ name: g.name, error: g.error ?? null })).sort((a, b) => a.name.localeCompare(b.name)),
  });
}

/** Refresh all library metadata, but invalidate evidence only for enabled contributions. */
export function refreshStageGenerations(state: StageState, generations: GenerationState[]): boolean {
  const before = effectiveArtifact(state.snapshot());
  state.setGenerations(generations);
  return before !== effectiveArtifact(state.snapshot());
}

export function advanceStageRevision(stage: { revision: number; dirty: boolean }, artifactChanged: boolean, ready: boolean): boolean {
  if (!artifactChanged) return false;
  stage.revision++;
  if (ready) stage.dirty = true;
  return true;
}
