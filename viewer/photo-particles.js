import * as THREE from 'three';
import {createVfxRenderer} from './vfx-renderer.js';
import {toVfxProject} from './vfx-model.js';

export function photoParticles(view,settings,warning) {
  let previews=[],clock=0;
  function clear(){for(const p of previews)p.renderer.dispose();previews=[];}
  function rebuild(models){
    clear();clock=0;
    for(const model of models)for(const particle of model.particles||[]){
      if(!particle.enabled)continue;
      if(previews.length>=8){warning('Particle preview capped at 8 emitters across the scene.');return;}
      const renderer=createVfxRenderer(view,{onWarning:warning});
      try{
        const project=toVfxProject(particle.effect);project.duration=10;project.layers[0].duration=10;project.layers[0].effect.rate=Math.min(200,project.layers[0].effect.rate);
        renderer.setProject(project);
        const [x,y,z,...r]=particle.cframe;
        previews.push({id:model.id,renderer,capturedTime:particle.effect.trailSamples?.at(-1)?.time,origin:new THREE.Matrix4().set(r[0],r[1],r[2],x,r[3],r[4],r[5],y,r[6],r[7],r[8],z,0,0,0,1)});
      }catch(error){renderer.dispose();warning(`Particle preview: ${error.message}`);}
    }
  }
  function sample(capture=false){
    const s=settings(),time=Math.max(0,Math.min(10,Number(s.time)||0));
    for(const p of previews){p.renderer.root.visible=s.mode!=='hide'&&(!s.isolate||p.id===s.selected);if(p.renderer.root.visible)p.renderer.sample(p.capturedTime ?? (s.mode==='animate'&&!capture?(time+clock)%10:time),{origin:p.origin});}
  }
  const stop=view.onFrame((_now,elapsed)=>{if(settings().mode!=='animate'||!previews.length)return;clock+=elapsed;sample();return true;});
  return {rebuild,sample,ready:()=>Promise.all(previews.map(p=>p.renderer.ready())),dispose(){stop();clear();}};
}
