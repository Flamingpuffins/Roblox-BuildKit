import {readFileSync} from 'node:fs';
import {runInNewContext} from 'node:vm';
import {expect,it,vi} from 'vitest';

it('exports each isolated model, reports partial failures and restores the original view',async()=>{
  const source=readFileSync(new URL('../viewer/forge.js',import.meta.url),'utf8');
  for(const fail of [false,true]) {
    const controls:any={'photo-bulk':{checked:true},'photo-auto-fit':{checked:true},'photo-isolate':{checked:false},'photo-export-progress':{}};
    const downloads:string[]=[];let handler:any;
    const context:any={models:[{id:'a',name:'First'},{id:'b',name:'Second'}],selectedId:'a',
      $:(id:string)=>controls[id]??={},action:(_:any,callback:any)=>handler=callback,
      captureSettings:()=>({original:true}),restoreSettings:vi.fn(),setPhotoBusy:vi.fn(),selection:vi.fn(),focusModel:vi.fn(),status:vi.fn(),renderReady:Promise.resolve(),
      capturePhoto:vi.fn(async()=>{expect(controls['photo-isolate'].checked).toBe(true);if(fail&&context.selectedId==='b')throw Error('test capture failure');return {dataUrl:'data:image/png;base64,AAAA'};}),
      document:{createElement:()=>({download:'',click(){downloads.push(this.download);}})}};
    runInNewContext(source.slice(source.indexOf("action($('photo-export')"),source.indexOf('const ray =')),context);
    await handler();
    expect(downloads).toHaveLength(fail?1:2);
    expect(downloads[0]).toBe('001-First.png');
    expect(context.selectedId).toBe('a');expect(context.exportBusy).toBe(false);
    expect(context.restoreSettings).toHaveBeenCalledWith({original:true});
    expect(context.setPhotoBusy).toHaveBeenLastCalledWith(false);
    expect(controls['photo-export-progress'].textContent).toContain(fail?'1/2':'2/2');
  }
});
