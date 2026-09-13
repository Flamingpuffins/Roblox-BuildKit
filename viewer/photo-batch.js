// Bounded in-memory review; only Save approved writes captures to the library.
export function photoBatch(container,{models,getSettings,setSettings,select,capture,save,restore,status,setBusy}) {
  const element=(tag,text)=>{const node=document.createElement(tag);if(text)node.textContent=text;return node;};
  const presets=element('select');presets.setAttribute('aria-label','Capture preset');
  let saved={},jobs=[],busy=false,cancelled=false;
  try {saved=JSON.parse(localStorage.getItem('buildkit.photo.capture-presets') || '{}');if(!saved || Array.isArray(saved) || Object.keys(saved).length>30) saved={};} catch {saved={};}
  const refresh=()=>{presets.replaceChildren(new Option('Current settings',''));for(const name of Object.keys(saved))presets.add(new Option(name,name));};refresh();
  const name=element('input');name.placeholder='Preset name';name.maxLength=60;name.setAttribute('aria-label','Capture preset name');
  const store=element('button','Save preset'),load=element('button','Apply preset'),remove=element('button','Delete preset');
  const filter=element('input');filter.placeholder='Only model names containing…';filter.setAttribute('aria-label','Batch model filter');
  const variants=element('select');variants.multiple=true;variants.setAttribute('aria-label','Batch capture variants');
  const syncVariants=()=>{variants.replaceChildren(new Option('Current settings',''));for(const key of Object.keys(saved))variants.add(new Option(key,key));variants.options[0].selected=true;};syncVariants();
  const dry=element('button','Dry run'),shoot=element('button','Capture queue'),cancel=element('button','Cancel'),commit=element('button','Save approved');
  const note=element('p'),list=element('div');list.className='photo-batch-grid';
  container.append(name,presets,store,load,remove,filter,variants,dry,shoot,cancel,commit,note,list);
  const persist=()=>{localStorage.setItem('buildkit.photo.capture-presets',JSON.stringify(saved));refresh();syncVariants();};
  store.onclick=()=>{try {const key=name.value.trim();if(!key)throw Error('Name the preset');if(!(key in saved)&&Object.keys(saved).length>=30)throw Error('Use at most 30 presets');saved={...saved,[key]:getSettings()};persist();status('Capture preset saved on this browser');}catch(error){status(error.message);}};
  load.onclick=()=>{try{if(presets.value)setSettings(structuredClone(saved[presets.value]));}catch(error){status(error.message);}};
  remove.onclick=()=>{if(presets.value&&confirm('Delete capture preset '+presets.value+'?')){delete saved[presets.value];persist();}};
  function plan() {
    const picks=[...variants.selectedOptions].map(option=>option.value),matching=models().filter(model=>model.name.toLowerCase().includes(filter.value.trim().toLowerCase()));
    if (!picks.length||!matching.length)throw Error('Choose at least one variant and matching model');
    if (picks.length*matching.length>30)throw Error('Review at most 30 captures at a time; narrow the name filter');
    return matching.flatMap(model=>picks.map(preset=>({modelId:model.id,name:(model.name+(preset?' — '+preset:'')).slice(0,80),settings:structuredClone(preset?saved[preset]:getSettings()),keep:true})));
  }
  function lock(value){busy=value;setBusy(value);for(const item of [name,presets,store,load,remove,filter,variants,dry,shoot,commit])item.disabled=value;cancel.disabled=!value;render();}
  async function take(job) {
    select(job.modelId);setSettings(job.settings);const next=await capture();
    if(jobs.reduce((sum,item)=>sum+(item===job?next.dataUrl.length:(item.capture?.dataUrl.length||0)),0)>48*1024*1024)throw Error('Review reached 48 MiB; save this batch before capturing more');
    job.capture=next;job.saved=false;
  }
  function render(){
    list.replaceChildren(...jobs.map(job=>{
      const card=element('div');card.className='bk-library-card';
      const image=element('img');image.alt=job.name;image.style.cssText='width:100%;height:120px;object-fit:contain';if(job.capture)image.src=job.capture.dataUrl;
      const label=element('label',job.name),keep=element('input');keep.type='checkbox';keep.checked=job.keep;keep.disabled=busy;keep.onchange=()=>{job.keep=keep.checked;};label.prepend(keep);
      const frame=element('button','Preview / reframe'),recapture=element('button','Recapture');frame.disabled=recapture.disabled=busy;
      frame.onclick=()=>{select(job.modelId);setSettings(job.settings);status('Adjust the camera/effects, then click Recapture on this card');};
      recapture.onclick=async()=>{const previous=restore();lock(true);try{job.settings=getSettings();await take(job);}catch(error){status(error.message);}finally{previous();lock(false);}};
      card.append(image,label,frame,recapture);return card;
    }));
  }
  dry.onclick=()=>{try{jobs=plan();render();note.textContent=jobs.length+' captures planned. No images saved or uploaded.';}catch(error){status(error.message);}};
  shoot.onclick=async()=>{
    try {jobs=plan();}catch(error){status(error.message);return;}
    const previous=restore();cancelled=false;lock(true);
    try {for(let i=0;i<jobs.length;i++){if(cancelled)break;await take(jobs[i]);note.textContent=`Captured ${i+1}/${jobs.length}; review before saving`;render();}}
    catch(error){status(error.message);}finally{previous();lock(false);}
    if(cancelled)note.textContent=`Cancelled: ${jobs.filter(job=>job.capture).length}/${jobs.length} captured; review before saving`;
  };
  cancel.onclick=()=>{cancelled=true;};
  commit.onclick=async()=>{
    const approved=jobs.filter(job=>job.keep&&job.capture&&!job.saved);if(!approved.length){status('No new approved captures');return;}
    cancelled=false;let completed=0;
    lock(true);try{for(const job of approved){if(cancelled)break;await save(job);job.saved=true;completed++;}status(`${cancelled?'Cancelled. ':''}Saved ${completed} approved images locally. Nothing uploaded.`);}catch(error){status(error.message);}finally{lock(false);}
  };
  cancel.disabled=true;
  return {get busy(){return busy;}};
}
