import { expect, it } from 'vitest';
import { createDirectorHistory } from '../viewer/director-history.js';

it('restores independent snapshots, drops redo after an edit, and bounds history', () => {
  const original = { camera: { fov:45 } };
  const history = createDirectorHistory(original, { limit:3 });
  original.camera.fov = 60;
  expect(history.current().camera.fov).toBe(45);
  expect(history.record(original, 'Camera')).toBe(true);
  expect(history.record(original, 'Camera')).toBe(false);
  history.record({ camera:{fov:75} }, 'Camera');
  expect(history.select(1)).toEqual(original);
  expect(history.state().canRedo).toBe(true);
  history.record({ camera:{fov:80} }, 'Branch');
  expect(history.state().canRedo).toBe(false);
  expect(history.select(99)).toBeNull();
  history.record({ camera:{fov:90} });
  expect(history.state().entries).toHaveLength(3);
  expect(history.select(0)).toEqual(original);
  const current = history.current(); current.camera.fov = 1;
  expect(history.current()).toEqual(original);
  history.reset(original); expect(history.state().canUndo).toBe(false);
});
