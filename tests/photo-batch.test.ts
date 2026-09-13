import {it,expect} from 'vitest';
import {readFileSync} from 'node:fs';
import vm from 'node:vm';

it('saves a recapture once, preserves the previous capture on failure, and skips unchecked jobs',async()=>{
  class Element {
    children:any[]=[];style={};value='';selected=false;checked=false;onclick:any;onchange:any;
    constructor(public tag:string,public textContent=''){}
    append(...items:any[]){this.children.push(...items);} prepend(item:any){this.children.unshift(item);}
    replaceChildren(...items:any[]){this.children=items;} add(item:any){this.append(item);} setAttribute(){}
    get options(){return this.children;} get selectedOptions(){return this.children.filter(c=>c.selected);}
  }
  const root=new Element('div'),writes:string[]=[];let serial=0,fail=false,message='',cancelCapture=false;
  let models=[{id:'one',name:'Test model'}];
  const context=vm.createContext({document:{createElement:(tag:string)=>new Element(tag)},
    Option:class extends Element{constructor(text:string,value:string){super('option',text);this.value=value;}},
    localStorage:{getItem:()=>null,setItem:()=>{}},structuredClone});
  vm.runInContext(readFileSync(new URL('../viewer/photo-batch.js',import.meta.url),'utf8').replace('export function','function'),context);
  context.photoBatch(root,{models:()=>models,getSettings:()=>({}),setSettings:()=>{},select:()=>{},
    capture:async()=>{if(fail)throw Error('capture failed');if(cancelCapture)button('Cancel').onclick();return {dataUrl:'capture-'+(++serial)};},
    save:async(job:any)=>writes.push(job.capture.dataUrl),restore:()=>()=>{},status:(text:string)=>message=text,setBusy:()=>{}});
  const button=(text:string)=>root.children.find(c=>c.textContent===text);
  const card=()=>root.children.at(-1).children[0];
  await button('Capture queue').onclick();
  await button('Save approved').onclick();await button('Save approved').onclick();
  expect(writes).toEqual(['capture-1']);
  await card().children.find((c:any)=>c.textContent==='Recapture').onclick();
  await button('Save approved').onclick();expect(writes).toEqual(['capture-1','capture-2']);
  fail=true;await card().children.find((c:any)=>c.textContent==='Recapture').onclick();
  expect(message).toBe('capture failed');expect(card().children[0].src).toBe('capture-2');
  await button('Save approved').onclick();expect(writes).toHaveLength(2);
  models=[{id:'one',name:'First'},{id:'two',name:'Second'}];
  root.children[0].value='Preset';button('Save preset').onclick();
  for(const option of root.children[6].options)option.selected=true;
  button('Dry run').onclick();expect(root.children.at(-1).children).toHaveLength(4);
  fail=false;cancelCapture=true;await button('Capture queue').onclick();
  expect(root.children.at(-2).textContent).toBe('Cancelled: 1/4 captured; review before saving');
  expect(button('Capture queue').disabled).toBe(false);
  fail=false;await card().children.find((c:any)=>c.textContent==='Recapture').onclick();
  const keep=card().children[1].children[0];keep.checked=false;keep.onchange();
  await button('Save approved').onclick();expect(writes).toHaveLength(2);
});
