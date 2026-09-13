import * as THREE from 'three';
import { materialTexturesReady } from './material-textures.js';
import { disposeObject } from './viewport.js';
import { directorPropPart } from './director-scene.js';
import { createVfxRenderer } from './vfx-renderer.js';
import { toVfxProject } from './vfx-model.js';

const cache = new Map(); let queue = Promise.resolve();
// One transient renderer, bounded cached stills; no continuously animating card canvases.
async function renderThumbnail(data) {
  const renderer = new THREE.WebGLRenderer({alpha:true,antialias:true}); renderer.setSize(192,144); renderer.setPixelRatio(1);
  const scene = new THREE.Scene(), camera = new THREE.PerspectiveCamera(38,4/3,.01,10000), root = new THREE.Group();
  scene.add(root,new THREE.HemisphereLight(0xffffff,0x667788,2));
  const light = new THREE.DirectionalLight(0xffffff,3); light.position.set(-4,8,-6); scene.add(light);
  let effect;
  try {
    const addPart = data.ops || data.models ? (await import('./shared.js')).addPart : null;
    for (const op of data.ops || []) for (const part of op.args?.parts || []) addPart(root,directorPropPart({colour:'c8c8c8'},op.args,part));
    for (const model of data.models || []) for (const part of model.parts) addPart(root,{...part,size:part.exactSize || part.size,mirrorMaterial:true});
    if (data.effect) {
      const project = toVfxProject(data.effect);
      effect = createVfxRenderer({scene,camera},{parent:root}); effect.setProject(project);
      await effect.ready(); effect.sample(Math.min(project.duration*.5,1.5));
    }
    await materialTexturesReady();
    const bounds = new THREE.Box3().setFromObject(root);
    if (effect) for (const record of effect.getRecords()) {
      const attr = record.object.geometry?.attributes.offset;
      if (attr) for (let i=0;i<record.object.geometry.instanceCount;i++) bounds.expandByPoint(new THREE.Vector3().fromBufferAttribute(attr,i));
    }
    if (bounds.isEmpty()) bounds.set(new THREE.Vector3(-2,-2,-2),new THREE.Vector3(2,2,2));
    const center = bounds.getCenter(new THREE.Vector3()), radius = Math.max(.1,bounds.getSize(new THREE.Vector3()).length()/2);
    camera.position.copy(center).add(new THREE.Vector3(1,.65,-1).normalize().multiplyScalar(radius/Math.sin(THREE.MathUtils.degToRad(19))*1.2));
    camera.lookAt(center); camera.updateMatrixWorld();
    if (effect) effect.sample(Math.min(toVfxProject(data.effect).duration*.5,1.5));
    renderer.render(scene,camera); return renderer.domElement.toDataURL('image/png');
  } finally {effect?.dispose();disposeObject(root);renderer.dispose();renderer.forceContextLoss();}
}
const pending = new WeakMap();
const observer = new IntersectionObserver(entries => {
  for (const {target:image,isIntersecting} of entries) if (isIntersecting) {
    observer.unobserve(image); const {key,data} = pending.get(image);
    let item = cache.get(key);
    if (!item) {
      item = {}; item.promise = queue.then(()=>renderThumbnail(data)).then(url=>{item.url=url;return url;});
      queue = item.promise.catch(()=>{}); cache.set(key,item);
      while (cache.size>64) cache.delete(cache.keys().next().value);
    }
    item.promise.then(url=>{image.src=url;image.alt='Asset preview';},()=>{image.alt='Preview unavailable';cache.delete(key);});
  }
});
export function libraryThumbnail(data, name) {
  const key = JSON.stringify(data), image = document.createElement('img');
  image.className='bk-library-preview';image.width=192;image.height=144;image.alt=`${name} preview loading`;
  // A stable key lets card refreshes retain the already decoded image element.
  image.previewKey = key;
  image.cancelPreview = () => observer.unobserve(image);
  if (typeof data.preview === 'string' && /^data:image\/(png|jpeg|webp);base64,/.test(data.preview)) image.src=data.preview;
  else if (cache.get(key)?.url) image.src=cache.get(key).url;
  else {pending.set(image,{key,data});observer.observe(image);}
  return image;
}
