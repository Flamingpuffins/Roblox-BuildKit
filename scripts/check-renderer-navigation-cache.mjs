// Live read-only navigation check. Build/reload BuildKit first; Studio must be connected.
import assert from 'node:assert/strict';
import {readFile,mkdir,writeFile} from 'node:fs/promises';
import puppeteer from 'puppeteer';

const base=process.env.BUILDKIT_VIEWER_URL||'http://127.0.0.1:8642/';
const snapshot=JSON.parse(await readFile('viewer/scene.json','utf8'));
const browser=await puppeteer.launch({headless:true,protocolTimeout:180_000,args:['--enable-unsafe-swiftshader']});
try {
  const page=await browser.newPage();await page.setViewport({width:1100,height:760});
  const results=[];
  for(const pass of ['first','return']) {
    await page.goto(new URL('stage.html?mirror=1&capture=1',base).href,{waitUntil:'domcontentloaded'});
    await page.waitForFunction(()=>Boolean(window.__buildkitSetMirrorSnapshot));
    const result=await page.evaluate(async snapshot=>{
      const {requestTerrain}=await import('./terrain-stream.js');
      const info=await requestTerrain({action:'info'});
      const start=performance.now();
      window.__buildkitSetMirrorSnapshot({...snapshot,terrain:undefined,terrainStream:info});
      const view=document.getElementById('stage-viewport').buildkitViewport;
      await view.ready();
      return {milliseconds:performance.now()-start,...view.terrainStats()[0]};
    },snapshot);
    assert.equal(result.complete,true);assert.equal(result.error,null);
    results.push({pass,...result});
    // Destroy the page/module/GPU lifetime, just like navigating to another renderer.
    await page.goto('about:blank');
  }
  assert.equal(results[1].cells,results[0].cells);
  assert.equal(results[1].meshes,results[0].meshes);
  assert.equal(results[1].requests,0,'return should not read tiles from Studio');
  assert.equal(results[1].cachedTiles,results[1].total);
  await mkdir('output/renderer-navigation-cache',{recursive:true});
  await writeFile('output/renderer-navigation-cache/checks.json',JSON.stringify(results,null,2));
  console.log(JSON.stringify({passed:true,results},null,2));
} finally {await browser.close();}
