import { readFileSync } from 'node:fs';
import { runInNewContext } from 'node:vm';
import { expect, it } from 'vitest';

const source = readFileSync(new URL('../viewer/ui.js', import.meta.url), 'utf8');
const functions = source.slice(source.indexOf('async function refreshLibrary()'), source.indexOf('async function refreshReusableImages()'))
  + source.slice(source.indexOf('async function interact('), source.indexOf('function documentRelations('));

it('recovers library and Try interaction failures without corrupting Try state', async () => {
  for (const started of [false, true]) {
    const context: any = {
      documentDirty: false, stateDirty: false, previewMode: 'try', tryRuntimeStarted: started,
      serverDocument: {connections:[{triggerNodeId:'open',toPanelId:'panel'}]},
      interactionFor: () => ({}), ui: {listButton:{}},
      runAction: async () => { throw Error('offline'); },
    };
    runInNewContext(functions, context);
    await expect(context.refreshLibrary()).resolves.toBeUndefined();
    expect(context.tryRuntimeStarted).toBe(started);
    await expect(context.interact('open','click')).resolves.toBeUndefined();
    expect(context.tryRuntimeStarted).toBe(started);
  }
});
