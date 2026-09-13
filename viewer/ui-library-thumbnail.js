import { renderTree } from './react-dom.js';
const cache = new Map(); let queue = Promise.resolve();
const resize = new ResizeObserver(entries => {for (const {target,contentRect} of entries) {const canvas=target.firstElementChild;if(canvas)canvas.style.transform=`scale(${Math.min(contentRect.width/800,contentRect.height/450)})`;}});
async function preview(item) {
  const response = await fetch('/ui/library-preview?'+new URLSearchParams({id:item.id,bucket:item.bucket,type:item.type}));
  const data = await response.json(); if (!response.ok || data.ok===false) throw Error(data.error || 'Preview unavailable');
  return new Promise((resolve,reject) => {
    const worker = new Worker('./react-worker.js',{type:'module'});
    const done = (error,tree) => {clearTimeout(timer);worker.terminate();error ? reject(error) : resolve(tree);};
    const timer = setTimeout(()=>done(Error('Preview timed out')),12000);
    worker.onerror = event => done(Error(event.message));
    worker.onmessage = ({data:result}) => {
      if (result.initialized) {worker.postMessage({id:1,action:'load',...data});return;}
      if (result.log || result.id!==1) return;
      done(result.error ? Error(result.error) : null,result.report?.tree);
    };
  });
}
const pending = new WeakMap();
const observer = new IntersectionObserver(entries => {
  for (const {target,isIntersecting} of entries) if (isIntersecting) {
    observer.unobserve(target); const {item,key} = pending.get(target);
    if (!cache.has(key)) {
      const result = queue.then(()=>preview(item)); queue=result.catch(()=>{});cache.set(key,result);
      while (cache.size>32) cache.delete(cache.keys().next().value);
    }
    cache.get(key).then(async tree => {
      const canvas = document.createElement('div');canvas.className='bk-ui-preview-canvas';canvas.inert=true;
      await renderTree(canvas,tree,()=>{});if(pending.get(target)?.cancelled)return;target.replaceChildren(canvas);resize.observe(target);target.setAttribute('aria-label',item.name+' preview');
    }).catch(()=>{target.textContent='Preview unavailable';cache.delete(key);});
  }
});
export function uiLibraryThumbnail(item) {
  const element = document.createElement('div'), key=JSON.stringify([item.id,item.bucket,item.type,item.updatedAt]);
  element.className='bk-ui-preview';element.setAttribute('role','img');element.setAttribute('aria-label',item.name+' preview loading');element.textContent='Loading preview…';element.previewKey=key;
  element.cancelPreview = () => {pending.get(element).cancelled=true;observer.unobserve(element);resize.unobserve(element);};
  pending.set(element,{item,key});observer.observe(element);return element;
}
