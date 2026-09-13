import { expect, it, vi } from 'vitest';
import { PerspectiveCamera, Vector3 } from 'three';
// @ts-ignore browser module
import { forgeCamera } from '../viewer/forge-camera.js';

it('moves camera and target together only while focused, with boost and blur cleanup', () => {
  const doc = Object.assign(new EventTarget(), {activeElement: null as any, hidden: false});
  const win = new EventTarget();
  const canvas = Object.assign(new EventTarget(), {setAttribute() {}, focus() {doc.activeElement=canvas;}});
  vi.stubGlobal('document', doc); vi.stubGlobal('window', win);
  let frame: any;
  const stop = vi.fn();
  const view = {renderer:{domElement:canvas}, camera:new PerspectiveCamera(),
    controls:{target:new Vector3(),update:vi.fn()}, invalidate:vi.fn(),
    onFrame(callback:any) {frame=callback;return stop;}};
  const key = (value:string) => doc.dispatchEvent(Object.assign(new Event('keydown'), {key:value}));
  let centered = false;
  const dispose = forgeCamera(view, () => centered);
  try {
    key('w'); frame(0,.1); expect(view.camera.position.length()).toBe(0);
    canvas.focus(); key('w'); frame(0,.1);
    expect(view.camera.position.z).toBeCloseTo(-1.8);
    expect(view.controls.target.equals(view.camera.position)).toBe(true);
    key('Shift'); frame(0,.1); expect(view.camera.position.z).toBeCloseTo(-9);
    win.dispatchEvent(new Event('blur')); frame(0,.1);
    expect(view.camera.position.z).toBeCloseTo(-9);
    centered = true; key('w'); frame(0,.1);
    expect(view.camera.position.z).toBeCloseTo(-9);
    centered = false; frame(0,.1);
    expect(view.camera.position.z).toBeCloseTo(-9);
  } finally {dispose(); vi.unstubAllGlobals();}
  expect(stop).toHaveBeenCalledOnce();
});
