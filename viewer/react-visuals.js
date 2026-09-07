const images=new Map(), fonts=new Map();
let imageBytes=0,assetEpoch=0;
const imageUrls=new Set(), imageControllers=new Set();
export function clearPreviewAssets(){assetEpoch++;for(const controller of imageControllers)controller.abort();imageControllers.clear();for(const url of imageUrls)URL.revokeObjectURL(url);imageUrls.clear();images.clear();gradientImages.clear();gradientSizes.clear();imageBytes=0;}
const familyMap={FredokaOne:'FredokaOne',SourceSans:'SourceSansPro',SourceSansPro:'SourceSansPro'};
export async function previewFont(props,diagnostics){
  const raw=props.FontFace?.Family||props.Font;
  if(!raw)return 'Arial, sans-serif';
  const family=String(raw).split('/').at(-1).replace(/\.json$/,'').split('.').at(-1);
  const name=familyMap[family];
  if(!name){diagnostics.add(`Font ${family} uses a browser fallback`);return 'Arial, sans-serif';}
  if(!fonts.has(name))fonts.set(name,(async()=>{try{const font=new FontFace('Buildkit'+name,`url(/react/content/${name})`);await font.load();document.fonts.add(font);return true;}catch{return false;}})());
  if(await fonts.get(name))return `Buildkit${name}, Arial, sans-serif`;
  diagnostics.add(`Roblox font ${name} was not found locally; using a browser fallback`);return 'Arial, sans-serif';
}
export async function previewImage(reference,diagnostics){
  const builtin=reference==='rbxasset://textures/ui/GuiImagePlaceholder.png';
  const id=String(reference).match(/^(?:rbxassetid:\/\/)?(\d+)$/)?.[1]||String(reference).match(/[?&]id=(\d+)/)?.[1];
  if(!builtin&&!id)throw Error(`Unsupported image reference: ${reference}`);
  const endpoint=builtin?'/react/content/GuiImagePlaceholder':`/react/image/${id}`;
  if(!images.has(endpoint)){
    if(images.size>=256)throw Error("Preview image cache exceeds 256 images");
    const epoch=assetEpoch;const controller=new AbortController();imageControllers.add(controller);
    const request=(async()=>{
      const response=await fetch(endpoint,{signal:AbortSignal.any([AbortSignal.timeout(15000),controller.signal])});
      if(!response.ok){let reason=`HTTP ${response.status}`;try{reason=(await response.json()).error||reason;}catch{}throw Error(reason);}
      const blob=await response.blob();
      if(!blob.type.startsWith('image/'))throw Error('Preview response was not an image');
      if(epoch!==assetEpoch)throw Error('Abandoned image load');
      if(imageBytes+blob.size>64*1024*1024)throw Error('Preview images exceed 64 MiB');
      imageBytes+=blob.size;const url=URL.createObjectURL(blob);imageUrls.add(url);
      return {url,thumbnail:response.headers.get('x-buildkit-image-source')==='thumbnail'};
    })();
    request.finally(()=>imageControllers.delete(controller)).catch(()=>{});
    images.set(endpoint,request);request.catch(()=>{setTimeout(()=>{if(images.get(endpoint)===request)images.delete(endpoint);},5000);});
  }
  try{
    const image=await images.get(endpoint);
    if(image.thumbnail)diagnostics.add('Images use public Roblox thumbnails where originals require authentication; resolution and padding may differ');
    return image.url;
  }catch(error){throw Error(`Image ${id||'GuiImagePlaceholder'}: ${error.message}`);}
}

export function gradientCss(props,tint={R:1,G:1,B:1},backgroundOpacity=1){
  const points=Array.isArray(props.Color?.Keypoints)?props.Color.Keypoints:[];
  const alpha=Array.isArray(props.Transparency?.Keypoints)?props.Transparency.Keypoints:[];
  function opacity(time){
    if(!alpha.length)return 1;
    const next=alpha.findIndex(p=>p.Time>=time);
    if(next<=0)return 1-(alpha[Math.max(0,next)]?.Value||0);
    const a=alpha[next-1],b=alpha[next],f=(time-a.Time)/(b.Time-a.Time||1);return 1-(a.Value+(b.Value-a.Value)*f);
  }
  const stops=points.map(k=>`rgba(${Math.round(k.Value.R*tint.R*255)},${Math.round(k.Value.G*tint.G*255)},${Math.round(k.Value.B*tint.B*255)},${opacity(k.Time)*backgroundOpacity}) ${k.Time*100}%`);
  return stops.length?`linear-gradient(${(props.Rotation||0)+90}deg,${stops.join(',')})`:'';
}

export function fitText(label,props,constraint){
  const width=label.clientWidth,height=label.clientHeight;
  if(!width||!height)return;
  const canvas=document.createElement('canvas'),context=canvas.getContext('2d');
  const style=getComputedStyle(label),text=String(props.Text??'');
  const min=constraint?.MinTextSize??1,max=constraint?.MaxTextSize??100;
  let wrap=false;
  function fits(size){
    context.font=`${style.fontWeight} ${size}px ${style.fontFamily}`;
    let lines=0;
    for(const paragraph of text.split('\n')){
      if(!wrap){if(context.measureText(paragraph).width>width)return false;lines++;continue;}
      let line='';for(const word of paragraph.split(/(\s+)/)){
        if(context.measureText(line+word).width>width&&line){lines++;line=word.trimStart();}else line+=word;
        if(context.measureText(line).width>width)return false;
      }lines++;
    }
    return Math.max(1,lines)*size*1.1<=height;
  }
  wrap=!!props.TextWrapped&&!fits(min);
  label.style.whiteSpace=wrap?'pre-wrap':'pre';
  let lo=min,hi=max;
  for(let i=0;i<12;i++){const mid=(lo+hi)/2;if(fits(mid))lo=mid;else hi=mid;}
  label.style.fontSize=lo+'px';
}

// Multiply the gradient into the source pixels, preserving transparent artwork.
const gradientImages=new Map(),gradientSizes=new Map();
export async function gradientImage(url,props,tint={R:1,G:1,B:1}){
 const key=JSON.stringify([url,props,tint]);
 if(!gradientImages.has(key)){if(gradientImages.size>=32){const oldest=gradientImages.keys().next().value;gradientImages.delete(oldest);gradientSizes.delete(oldest);}gradientImages.set(key,(async()=>{
  const epoch=assetEpoch;const img=new Image();img.src=url;await img.decode();if(epoch!==assetEpoch)throw Error('Abandoned gradient load');
  const ratio=Math.min(1,2048/Math.max(img.naturalWidth,img.naturalHeight));
  const canvas=document.createElement('canvas');canvas.width=Math.max(1,Math.round(img.naturalWidth*ratio));canvas.height=Math.max(1,Math.round(img.naturalHeight*ratio));
  const ctx=canvas.getContext('2d',{willReadFrequently:true});ctx.drawImage(img,0,0,canvas.width,canvas.height);
  const source=ctx.getImageData(0,0,canvas.width,canvas.height);
  const angle=(props.Rotation||0)*Math.PI/180,dx=Math.cos(angle),dy=Math.sin(angle),length=Math.abs(dx)*canvas.width+Math.abs(dy)*canvas.height;
  const g=ctx.createLinearGradient(canvas.width/2-dx*length/2,canvas.height/2-dy*length/2,canvas.width/2+dx*length/2,canvas.height/2+dy*length/2);
  const colors=Array.isArray(props.Color?.Keypoints)?props.Color.Keypoints:[{Time:0,Value:{R:1,G:1,B:1}},{Time:1,Value:{R:1,G:1,B:1}}];
  const alpha=Array.isArray(props.Transparency?.Keypoints)?props.Transparency.Keypoints:[];
  function sample(points,time,fallback){if(!points.length)return fallback;let a=points[0];for(const b of points){if(b.Time>=time){const f=(time-a.Time)/(b.Time-a.Time||1);if(typeof a.Value==='number')return a.Value+(b.Value-a.Value)*f;return {R:a.Value.R+(b.Value.R-a.Value.R)*f,G:a.Value.G+(b.Value.G-a.Value.G)*f,B:a.Value.B+(b.Value.B-a.Value.B)*f};}a=b;}return a.Value;}
  for(const time of [...new Set([0,1,...colors.map(p=>p.Time),...alpha.map(p=>p.Time)])].sort((a,b)=>a-b)){
   const c=sample(colors,time,{R:1,G:1,B:1});g.addColorStop(time,`rgba(${c.R*tint.R*255},${c.G*tint.G*255},${c.B*tint.B*255},${1-sample(alpha,time,0)})`);
  }
  ctx.clearRect(0,0,canvas.width,canvas.height);ctx.fillStyle=g;ctx.fillRect(0,0,canvas.width,canvas.height);
  const gradient=ctx.getImageData(0,0,canvas.width,canvas.height);
  for(let i=0;i<source.data.length;i++)source.data[i]=Math.round(source.data[i]*gradient.data[i]/255);
  ctx.putImageData(source,0,0);const result=canvas.toDataURL();
  const bytes=result.length*2;
  if(bytes>32*1024*1024){gradientImages.delete(key);return result;}
  gradientSizes.set(key,bytes);
  while([...gradientSizes.values()].reduce((sum,n)=>sum+n,0)>32*1024*1024){const oldest=gradientSizes.keys().next().value;gradientSizes.delete(oldest);gradientImages.delete(oldest);}
  return result;
 })());}
 try{return await gradientImages.get(key);}catch(error){gradientImages.delete(key);throw error;}
}
