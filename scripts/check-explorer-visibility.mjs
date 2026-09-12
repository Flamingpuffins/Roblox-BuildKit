// Browser-local fixtures: no Studio writes or changes to the active Stage.
import assert from 'node:assert/strict';
import puppeteer from 'puppeteer';

const base = process.env.BUILDKIT_VIEWER_URL || 'http://127.0.0.1:8642/';
const browser = await puppeteer.launch({headless:true,args:['--enable-unsafe-swiftshader']});
try {
  for (const mirror of [false, true]) {
    const page = await browser.newPage(), errors = [], writes = [], assetRequests = [];
    page.on('pageerror', error => errors.push(error.message));
    await page.setRequestInterception(true);
    page.on('request', request => {
      if (new URL(request.url()).pathname === '/avatar/asset') assetRequests.push(request.url());
      if (new URL(request.url()).pathname === '/avatar/local-only') return request.respond({status:404,body:'old server'});
      if (!['GET','HEAD'].includes(request.method())) { writes.push(request.url()); return request.abort(); }
      if (new URL(request.url()).pathname === '/scene.json') return request.respond({status:404,body:''});
      return request.continue();
    });
    await page.evaluateOnNewDocument(() => {
      window.EventSource = class extends EventTarget { constructor(url) { super(); if (url.includes('/stage/events')) window.testEvents = this; } close() {} };
    });
    await page.goto(new URL(`stage.html?capture=1&session=eye-check${mirror ? '&mirror=1' : ''}`, base).href, {waitUntil:'networkidle0'});
    const fixture = {
      ops:[{action:'build',args:{kind:'prop',id:'pair',name:'Pair',parts:[
        {id:'a',name:'Alpha',size:[3,3,3],pos:[0,2,0]}, {id:'b',name:'Beta',size:[3,3,3],pos:[5,2,0]},
      ]}}],
      dump:{parts:['Alpha','Beta'].map((name,i)=>({name,class:'Part',fullPath:`Workspace.Pair.${name}`,size:[3,3,3],pos:[i*5,2,0],color:[150,150,150]})),
        tree:{name:'Pair',class:'Model',fullPath:'Workspace.Pair',children:['Alpha','Beta'].map(name=>({name,kind:'part',class:'Part',fullPath:`Workspace.Pair.${name}`}))}},
    };
    const sync = async revision => page.evaluate(({fixture,mirror,revision}) => {
      if(mirror) window.__buildkitSetMirrorSnapshot({...fixture.dump,parts:fixture.dump.parts.map(p=>({...p,pos:[p.pos[0],revision+2,0]}))});
      else window.testEvents.dispatchEvent(new MessageEvent('stage-sync',{data:JSON.stringify({ops:fixture.ops,revision,instance:'eye-check'})}));
    },{fixture,mirror,revision});
    const states = () => page.evaluate(() => {
      const result=[];
      document.getElementById('stage-viewport').buildkitViewport.scene.traverse(object=>{
        if(!object.userData.selection) return;
        const source=object.userData.instancedSource, id=object.userData.instancedInstanceId;
        result.push({name:object.name,hidden:!!object.userData.rendererHidden,visible:object.visible,
          instanceScale:source ? source.instanceMatrix.array[id*16] : null});
      });
      return result;
    });
    const clickEye = async name => {
      const clicked = await page.evaluate(name => {
        const row=[...document.querySelectorAll('.tree-row')].find(row=>row.querySelector('.name')?.textContent===name);
        const eye=row?.querySelector('.tree-eye'); eye?.click(); return !!eye;
      },name);
      assert.ok(clicked,`missing ${name} eye`);
    };
    await sync(1);
    for (const checked of [true,false]) {
      assert.equal(await page.evaluate(checked=>{
        const input=document.getElementById('renderer-grid');input.checked=checked;input.dispatchEvent(new Event('change'));
        return document.getElementById('stage-viewport').buildkitViewport.grid.visible;
      },checked),checked);
    }
    await page.waitForFunction(()=>document.querySelector('.tree-eye'));
    await clickEye('Alpha');
    let result=await states();
    assert.equal(result.filter(p=>p.hidden).length,1);
    assert.equal(result.filter(p=>p.hidden)[0][mirror?'instanceScale':'visible'],mirror?0:false);
    if(mirror) assert.equal(result.find(p=>!p.hidden).instanceScale,1);
    if(mirror) await page.evaluate(()=>{
      const scene=document.getElementById('stage-viewport').buildkitViewport.scene;
      window.testMirrorObjects=[];scene.traverse(node=>{if(node.userData.selection)window.testMirrorObjects.push(node);});
    });
    // Force a geometry rebuild and part reorder, preserving stable identities.
    fixture.ops[0].args.parts.reverse(); fixture.ops[0].args.parts[1].size=[4,3,3];
    await sync(2);
    if(mirror) assert.equal(await page.evaluate(()=>window.testMirrorObjects.every(node=>node.parent && node.position.y===4)),true,'transform-only sync must retain objects and move them');
    assert.equal((await states()).filter(p=>p.hidden).length,1);
    await clickEye('Alpha');
    assert.ok((await states()).every(p=>!p.hidden));
    await clickEye('Pair');
    assert.ok((await states()).every(p=>p.hidden));
    await clickEye('Pair');
    assert.ok((await states()).every(p=>!p.hidden));
    assert.deepEqual(writes,[]); assert.deepEqual(errors,[]);
    console.log(`${mirror?'Mirror instanced':'Stage'}: part/group hide-show, sync/reorder, zero writes PASS`);
    if (mirror) {
      const hud = await page.$eval('#hudtext',element=>({text:element.textContent,title:element.title}));
      assert.equal(hud.text,'2/2 parts');
      assert.ok(hud.title.includes('lighting/sky preview'));
      await page.evaluate(()=>{
        document.documentElement.classList.remove('capture-mode'); document.body.classList.remove('capture-mode');
      });
      for (const width of [1100,390]) {
        await page.setViewport({width,height:420});
        assert.ok(await page.$eval('#force-sync',button=>button.getBoundingClientRect().width<120),'Force sync must remain a compact button');
        assert.equal(await page.evaluate(()=>{
          const options=document.getElementById('options-menu');
          return options.nextElementSibling.id==='panels-menu' && options.nextElementSibling.nextElementSibling.id==='force-sync'
            && !options.contains(document.getElementById('panel-menu-list'));
        }),true);
        await page.click('#panels-menu > summary');
        assert.equal(await page.$eval('#panels-menu',el=>el.open),true);
        await page.click('#panels-menu > summary');
        await page.click('#options-button');
        await page.waitForFunction(()=>{
          const panel=document.getElementById('options-popout');
          return !panel.hidden && panel.getBoundingClientRect().bottom<=innerHeight;
        });
        const bounds=await page.evaluate(()=>{
          const panel=document.getElementById('options-popout');
          panel.scrollTop=panel.scrollHeight;
          const rect=panel.getBoundingClientRect();
          return {scrollable:panel.scrollHeight>panel.clientHeight,scrolled:panel.scrollTop>0,bottom:rect.bottom,contained:rect.left>=0 && rect.right<=innerWidth};
        });
        assert.ok(bounds.scrollable && bounds.scrolled && bounds.contained,JSON.stringify(bounds));
        await page.screenshot({path:`output/explorer-options-${width}.png`});
        await page.click('#options-button');
      }
      console.log('Mirror Options: desktop/narrow short-height scrolling PASS');
      await page.evaluate(fixture=>window.__buildkitSetMirrorSnapshot({...fixture.dump,avatars:[{
        complete:true,outfit:{rigType:'R6',assets:[]},partPaths:fixture.dump.parts.map(p=>p.fullPath),
        rootCFrame:[0,0,0,1,0,0,0,1,0,0,0,1],
      }]}),fixture);
      await page.waitForFunction(()=>document.getElementById('status').textContent.includes('using Studio body-part geometry'));
      assert.equal(await page.evaluate(()=>{
        const scene=document.getElementById('stage-viewport').buildkitViewport.scene;
        let visible=0;scene.traverse(node=>{if(node.userData.mirrorAvatar && node.visible && !node.material.wireframe) visible++;});return visible;
      }),2);
      assert.deepEqual(assetRequests,[]);
      console.log('Mirror unavailable local assets: visible fallback, zero asset downloads PASS');
      const background=await page.evaluate(async()=>{
        const {createViewport}=await import('./viewport.js');
        const originalUrl=location.href;history.replaceState(null,'','stage.html?session=eye-check');
        const container=document.createElement('div');container.style.cssText='width:64px;height:64px';document.body.append(container);
        const view=createViewport({container,orbit:false,renderOnDemand:true});
        history.replaceState(null,'',originalUrl);
        let hidden=false,frames=0;view.onFrame(()=>frames++);
        Object.defineProperty(document,'hidden',{configurable:true,get:()=>hidden});
        const settle=()=>new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(resolve)));
        try {
          await settle();const before=frames;hidden=true;document.dispatchEvent(new Event('visibilitychange'));await settle();
          const paused=frames===before;let captured=0;
          await view.captureFrames({width:64,height:64,fps:1,duration:1},({dataUrl})=>{if(dataUrl.startsWith('data:image/png'))captured++;});
          hidden=false;document.dispatchEvent(new Event('visibilitychange'));await settle();
          return {paused,captured,resumed:frames>before};
        } finally {delete document.hidden;view.dispose();container.remove();}
      });
      assert.deepEqual(background,{paused:true,captured:1,resumed:true});
      assert.deepEqual(errors,[]);
      console.log('Hidden viewport: callbacks pause/resume, explicit capture completes PASS');
    }
    await page.close();
  }
} finally { await browser.close(); }
