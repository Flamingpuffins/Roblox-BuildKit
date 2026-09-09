// Approximate 2D Roblox host layout. Unsupported classes/properties are reported.
import { previewImage, previewFont, gradientCss, fitText, gradientImage } from './react-visuals.js';
import { applyVisualEffects } from './ui-effects-renderer.js';
const list = value => Array.isArray(value) ? value : [];
const enumName = value => String(value ?? '').split('.').at(-1);
const color = (c, opacity=1) => `rgba(${Math.round((c?.R ?? 1)*255)},${Math.round((c?.G ?? 1)*255)},${Math.round((c?.B ?? 1)*255)},${opacity})`;
const dim = (v, fallback='0px') => v ? `calc(${(v.Scale || 0)*100}% + ${v.Offset || 0}px)` : fallback;
const classes = new Set(['Frame','ScreenGui','TextLabel','TextButton','TextBox','ImageLabel','ImageButton','ScrollingFrame','CanvasGroup','ViewportFrame']);
const modifiers = new Set(['UICorner','UIStroke','UIGradient','UIListLayout','UIGridLayout','UIPadding','UIAspectRatioConstraint','UISizeConstraint','UITextSizeConstraint','UIScale']);
const generations=new WeakMap();
function orderLayers(parent){
 const children=[...parent.children].filter(el=>el.dataset.node);
 children.sort((a,b)=>Number(a.dataset.layer)-Number(b.dataset.layer));
 children.forEach((el,index)=>{el.style.zIndex=String(index+1);});
}
function listen(el,type,fn,options){el.addEventListener(type,fn,options);(el.__rbxListeners??=[]).push([type,fn,options]);}
function reconcile(parent,incoming){
  const previous=[...parent.childNodes];
  const keyed=new Map(previous.filter(n=>n.nodeType===1&&n.dataset?.node).map(n=>[n.dataset.node,n]));
  for(let index=0;index<incoming.length;index++){
    const fresh=incoming[index],key=fresh.nodeType===1?fresh.dataset?.node:null;
    let old=key?keyed.get(key):previous[index];
    if(old&&((key&&old.dataset?.node!==key)||(!key&&old.dataset?.node)||old.nodeType!==fresh.nodeType||old.nodeName!==fresh.nodeName))old=null;
    if(!old)old=fresh;
    else if(old.nodeType===3)old.textContent=fresh.textContent;
    else {
      for(const attribute of [...old.attributes])if(!fresh.hasAttribute(attribute.name))old.removeAttribute(attribute.name);
      for(const attribute of [...fresh.attributes])if(old.getAttribute(attribute.name)!==attribute.value)old.setAttribute(attribute.name,attribute.value);
      if(old instanceof HTMLInputElement){if(old.value!==fresh.value)old.value=fresh.value;old.readOnly=fresh.readOnly;}
      for(const [type,fn,options] of old.__rbxListeners||[])old.removeEventListener(type,fn,options);
      old.__rbxListeners=fresh.__rbxListeners||[];for(const [type,fn,options] of old.__rbxListeners)old.addEventListener(type,fn,options);
      reconcile(old,[...fresh.childNodes]);
    }
    if(parent.childNodes[index]!==old)parent.insertBefore(old,parent.childNodes[index]||null);
  }
  while(parent.childNodes.length>incoming.length)parent.lastChild.remove();
}
const extraProperties=new Set(['TextEditable','ScrollBarImageTransparency','ScrollBarImageColor3','Modal','LightColor','Ambient','LightDirection','BuildKitUiEffects']);
const propsSupported = new Set(['Name','Size','Position','AnchorPoint','Visible','ZIndex','LayoutOrder','BackgroundColor3','BackgroundTransparency','BorderSizePixel','BorderColor3','Rotation','ClipsDescendants','Text','TextColor3','TextTransparency','TextSize','TextScaled','TextWrapped','TextXAlignment','TextYAlignment','Font','FontFace','RichText','TextStrokeColor3','TextStrokeTransparency','Image','ImageColor3','ImageTransparency','ScaleType','SliceCenter','SliceScale','ImageRectOffset','ImageRectSize','PlaceholderText','PlaceholderColor3','ClearTextOnFocus','MultiLine','Active','Selectable','AutoButtonColor','AutomaticSize','CanvasSize','AutomaticCanvasSize','ScrollBarThickness','ScrollingDirection','ScrollingEnabled','GroupTransparency','DisplayOrder','Enabled','IgnoreGuiInset','ResetOnSpawn','ZIndexBehavior']);

export async function renderTree(container, tree, emit) {
  const generation=(generations.get(container)||0)+1;generations.set(container,generation);
  const measure=document.createElement('div');measure.className='rbx-measure';
  measure.style.cssText=`position:absolute;left:0;top:0;width:${container.clientWidth}px;height:${container.clientHeight}px;visibility:hidden;pointer-events:none`;
  const diagnostics = new Set();
  const pendingImages=[];
  const scaledText=[], corners=[], rings=[], sizing=[], fontLoads=[];
  let tintIndex=0;
  const tintPrefix='rbx-tint-'+crypto.randomUUID();
  function build(node, inLayout=false) {
    const p=node.props || {}, children=list(node.children);
    if (!classes.has(node.class)) { diagnostics.add(`Unsupported host class: ${node.class}`); return null; }
    for (const key of Object.keys(p)) if (!propsSupported.has(key)&&!extraProperties.has(key)) diagnostics.add(`Unsupported property: ${node.class}.${key}`);
    const button=node.class.endsWith('Button'), text=/^Text/.test(node.class), input=node.class==='TextBox';
    const el=document.createElement(input?'input':button?'button':'div');
    el.dataset.node=node.id; el.title=p.Name || node.class;
    el.style.pointerEvents=node.class==='ScreenGui'?'none':'auto';
    Object.assign(el.style,{position:inLayout?'relative':'absolute',boxSizing:'border-box',margin:'0',padding:'0',minWidth:'0',minHeight:'0',flexShrink:'0',color:color(p.TextColor3),fontFamily:'Arial, sans-serif'});
    if (p.Visible===false || p.Enabled===false) el.style.display='none';
    el.style.width=dim(p.Size?.X,node.class==='ScreenGui'?'100%':'100px');
    el.style.height=dim(p.Size?.Y,node.class==='ScreenGui'?'100%':'100px');
    if (!inLayout) {el.style.left=dim(p.Position?.X);el.style.top=dim(p.Position?.Y);}
    el.style.transform=`translate(${inLayout?0:-(p.AnchorPoint?.X||0)*100}%,${inLayout?0:-(p.AnchorPoint?.Y||0)*100}%) rotate(${p.Rotation||0}deg)`;
    el.style.zIndex='1';
    el.dataset.layer=String(node.class==='ScreenGui'?(p.DisplayOrder??0):(p.ZIndex??1));
    if(node.class==='ScreenGui'&&enumName(p.ZIndexBehavior)==='Global')diagnostics.add('ZIndexBehavior.Global is approximated using sibling ordering; verify cross-parent overlaps in Studio');
    el.style.order=String(p.LayoutOrder ?? 0);
    el.style.backgroundColor=node.class==='ScreenGui'?'transparent':color(p.BackgroundColor3,1-(p.BackgroundTransparency??0));
    el.style.border=`${p.BorderSizePixel ?? (node.class==='ScreenGui'?0:1)}px solid ${color(p.BorderColor3 || {R:0,G:0,B:0})}`;
    if (p.ClipsDescendants || node.class==='CanvasGroup') el.style.overflow='hidden';
    if (node.class==='CanvasGroup') el.style.opacity=String(1-(p.GroupTransparency??0));
    if (node.class==='ScrollingFrame') {
      const axis=enumName(p.ScrollingDirection)||'XY';el.classList.add('rbx-scroll');
      el.style.overflowX=p.ScrollingEnabled===false||axis==='Y'?'hidden':'auto';
      el.style.overflowY=p.ScrollingEnabled===false||axis==='X'?'hidden':'auto';
      el.style.setProperty('--rbx-scroll-size',`${p.ScrollBarThickness??12}px`);
      el.style.setProperty('--rbx-scroll-color',color(p.ScrollBarImageColor3||{R:0,G:0,B:0},1-(p.ScrollBarImageTransparency??0)));
      el.style.scrollbarWidth=p.ScrollBarThickness===0||p.ScrollBarImageTransparency===1?'none':'auto';
      el.style.scrollbarColor=`var(--rbx-scroll-color) transparent`;
      if(axis==='X'&&p.ScrollingEnabled!==false)listen(el,'wheel',event=>{
        if(event.ctrlKey||event.defaultPrevented||Math.abs(event.deltaX)>0)return;
        const target=event.currentTarget,old=target.scrollLeft;
        const unit=event.deltaMode===1?16:event.deltaMode===2?target.clientWidth:1;
        target.scrollLeft+=event.deltaY*unit;
        if(target.scrollLeft!==old){event.preventDefault();event.stopPropagation();}
      },{passive:false});
    }
    if (p.AutomaticSize && enumName(p.AutomaticSize)!=='None') diagnostics.add('AutomaticSize is approximated; verify content sizing in Studio');
    if(p.Modal)diagnostics.add('Modal cursor locking is not simulated in the browser');
    let label;
    if (text) {
      label=input?el:document.createElement('span');
      if (!input) {el.append(label);Object.assign(label.style,{display:'flex',position:'absolute',inset:'0',pointerEvents:'none'});}
      if(input) {el.value=String(p.Text??'');el.placeholder=String(p.PlaceholderText??'');el.readOnly=p.TextEditable===false;}
      else label.textContent=String(p.Text??'');
      Object.assign(label.style,{fontSize:`${p.TextSize||14}px`,color:color(p.TextColor3),opacity:String(1-(p.TextTransparency??0)),lineHeight:'1.1',whiteSpace:p.TextWrapped?'pre-wrap':'pre',overflow:'visible',textAlign:enumName(p.TextXAlignment)==='Left'?'left':enumName(p.TextXAlignment)==='Right'?'right':'center',justifyContent:enumName(p.TextXAlignment)==='Left'?'flex-start':enumName(p.TextXAlignment)==='Right'?'flex-end':'center',alignItems:enumName(p.TextYAlignment)==='Top'?'flex-start':enumName(p.TextYAlignment)==='Bottom'?'flex-end':'center'});
      if (p.RichText) diagnostics.add('RichText is displayed literally');
      if(p.TextScaled) scaledText.push({el,label,p,constraint:children.find(c=>c.class==='UITextSizeConstraint')?.props});
      fontLoads.push(previewFont(p,diagnostics).then(font=>{el.style.fontFamily=font;label.style.fontFamily=font;}));
      if(p.TextStrokeTransparency!==undefined&&p.TextStrokeTransparency<1)label.style.webkitTextStroke=`1px ${color(p.TextStrokeColor3||{R:0,G:0,B:0},1-p.TextStrokeTransparency)}`;
      if(input&&p.ClearTextOnFocus)listen(el,'focus',event=>{event.currentTarget.value='';const id=node.events?.['@change:Text'];if(id)emit(id,'');});
    }
    if (node.class==='ViewportFrame') {el.textContent='3D preview · verify in Studio';el.style.color='#fff';diagnostics.add('ViewportFrame 3D content is not rendered');}
    const imageGradient=p.Image?children.find(c=>c.class==='UIGradient')?.props:null;
    if (p.Image && p.Image!=='') {
        const img=document.createElement('img');img.alt='';
        Object.assign(img.style,{position:'absolute',inset:'0',width:'100%',height:'100%',pointerEvents:'none',objectFit:enumName(p.ScaleType)==='Fit'?'contain':enumName(p.ScaleType)==='Crop'?'cover':'fill',opacity:String(1-(p.ImageTransparency??0))});
        pendingImages.push((async()=>{
          try{let url=await previewImage(p.Image,diagnostics);if(imageGradient)url=await gradientImage(url,imageGradient,p.ImageColor3);await new Promise((resolve,reject)=>{img.onload=resolve;img.onerror=()=>reject(Error(`Image decode failed: ${p.Image}`));img.src=url;});}
          catch(error){diagnostics.add(error.message);img.style.display='none';el.style.outline='1px dashed #708090';}
        })());
        el.prepend(img);
      if (!imageGradient && p.ImageColor3 && [p.ImageColor3.R,p.ImageColor3.G,p.ImageColor3.B].some(v=>v!==1)) {
        const svgNS='http://www.w3.org/2000/svg',svg=document.createElementNS(svgNS,'svg'),filter=document.createElementNS(svgNS,'filter'),matrix=document.createElementNS(svgNS,'feColorMatrix');
        const id=tintPrefix+'-'+(++tintIndex),c=p.ImageColor3;
        svg.setAttribute('width','0');svg.setAttribute('height','0');svg.style.position='absolute';
        filter.id=id;filter.setAttribute('color-interpolation-filters','sRGB');
        matrix.setAttribute('type','matrix');matrix.setAttribute('values',`${c.R} 0 0 0 0 0 ${c.G} 0 0 0 0 0 ${c.B} 0 0 0 0 0 1 0`);
        filter.append(matrix);svg.append(filter);el.append(svg);img.style.filter=`url(#${id})`;
      }
      if (enumName(p.ScaleType)==='Slice' || p.ImageRectSize) diagnostics.add('Nine-slice and sprite crops require Studio verification');
    }
    const layout=children.find(c=>c.class==='UIListLayout'||c.class==='UIGridLayout');
    if(layout) {
      const lp=layout.props;
      if(layout.class==='UIListLayout') {
        el.style.display=p.Visible===false?'none':'flex';el.style.flexDirection=enumName(lp.FillDirection)==='Horizontal'?'row':'column';el.style.gap=dim(lp.Padding);
        const align=v=>({Center:'center',Right:'flex-end',Bottom:'flex-end'})[enumName(v)]||'flex-start';
        const horizontal=enumName(lp.FillDirection)==='Horizontal';el.style.justifyContent=align(horizontal?lp.HorizontalAlignment:lp.VerticalAlignment);el.style.alignItems=align(horizontal?lp.VerticalAlignment:lp.HorizontalAlignment);
      } else {el.style.display=p.Visible===false?'none':'grid';el.style.gridTemplateColumns=`repeat(auto-fill, ${dim(lp.CellSize?.X,'100px')})`;el.style.gridAutoRows=dim(lp.CellSize?.Y,'100px');el.style.columnGap=dim(lp.CellPadding?.X);el.style.rowGap=dim(lp.CellPadding?.Y);}
    }
    sizing.push({el,layout,p,padding:children.find(c=>c.class==='UIPadding')?.props,aspect:children.find(c=>c.class==='UIAspectRatioConstraint')?.props});
    for (const child of children) {
      const q=child.props || {};
      if (child.class==='UICorner') corners.push({el,radius:q.CornerRadius});
      else if(child.class==='UIStroke') {
        const thickness=typeof q.Thickness==='number'?q.Thickness:1;
        if(label&&enumName(q.ApplyStrokeMode)!=='Border'){label.style.webkitTextStroke=`${thickness*2}px ${color(q.Color||{R:0,G:0,B:0},1-(q.Transparency||0))}`;label.style.paintOrder='stroke fill';}
        else if(thickness>0){
          const ring=document.createElement('div');ring.dataset.stroke=child.id;
          const gradient=list(child.children).find(c=>c.class==='UIGradient');
          Object.assign(ring.style,{position:'absolute',inset:'0',padding:`${thickness}px`,borderRadius:'inherit',pointerEvents:'none',zIndex:String(q.ZIndex??1),background:gradient?gradientCss(gradient.props,q.Color||{R:1,G:1,B:1}):color(q.Color||{R:0,G:0,B:0}),opacity:String(1-(q.Transparency??0)),mask:'linear-gradient(#fff 0 0) content-box, linear-gradient(#fff 0 0)',maskComposite:'exclude'});
          rings.push({el,ring,thickness,inside:!!p.ClipsDescendants||node.class==='CanvasGroup'});
          el.append(ring);
        }
      }
      else if(child.class==='UIGradient'&&!p.Image) {
        const gradient=gradientCss(q,text?(p.TextColor3||{R:1,G:1,B:1}):(p.BackgroundColor3||{R:1,G:1,B:1}));
        if(gradient){if(label){label.style.backgroundImage=gradient;label.style.backgroundClip='text';label.style.webkitBackgroundClip='text';label.style.color='transparent';}el.style.backgroundImage=gradientCss(q,p.BackgroundColor3||{R:1,G:1,B:1},1-(p.BackgroundTransparency??0));}
      }
      else if(child.class==='UIPadding') for(const side of ['Top','Right','Bottom','Left']) el.style['padding'+side]=dim(q['Padding'+side]);
      else if(child.class==='UIAspectRatioConstraint') { /* resolved against measured parent below */ }
      else if(child.class==='UISizeConstraint') {if(q.MinSize){el.style.minWidth=q.MinSize.X+'px';el.style.minHeight=q.MinSize.Y+'px';}if(q.MaxSize){el.style.maxWidth=q.MaxSize.X+'px';el.style.maxHeight=q.MaxSize.Y+'px';}}
      else if(child.class==='UIScale') el.style.transform+=` scale(${q.Scale??1})`;
      else if(!modifiers.has(child.class)) {const dom=build(child,!!layout);if(dom){if(layout?.class==='UIGridLayout'){dom.style.width='100%';dom.style.height='100%';}el.append(dom);}}
    }
    if(label&&parseFloat(label.style.webkitTextStrokeWidth)>0&&!input){
      const outline=label.cloneNode(true);outline.dataset.textOutline='true';
      Object.assign(outline.style,{backgroundImage:'none',backgroundClip:'border-box',color:label.style.webkitTextStrokeColor,opacity:'1',zIndex:'0'});
      label.style.webkitTextStrokeWidth='0px';label.style.zIndex='1';
      el.insertBefore(outline,label);
      fontLoads.push(Promise.allSettled([...fontLoads]).then(()=>{outline.style.fontFamily=label.style.fontFamily;}));
      if(p.TextScaled)scaledText.push({el,label:outline,p,constraint:children.find(c=>c.class==='UITextSizeConstraint')?.props});
    }
    if(!input){
      const paint=document.createElement('div');paint.dataset.paint='true';
      Object.assign(paint.style,{position:'absolute',inset:'0',borderRadius:'inherit',pointerEvents:'none',zIndex:'0'});
      for(const child of [...el.childNodes])if(!child.dataset?.node)paint.append(child);
      el.prepend(paint);
    }
    orderLayers(el);
    const events=node.events || {};
    for(const name of Object.keys(events))if(!['@event:Activated','@event:MouseButton1Click','@event:MouseEnter','@event:MouseLeave','@event:MouseButton1Down','@event:MouseButton1Up','@event:FocusLost','@event:SelectionGained','@event:SelectionLost','@change:Text'].includes(name))diagnostics.add(`Unsupported event: ${name}`);
    if(button)el.tabIndex=p.Selectable===false?-1:0;
    for (const [eventName,domName] of [['Activated','click'],['MouseButton1Click','click'],['MouseEnter','mouseenter'],['MouseLeave','mouseleave'],['MouseButton1Down','mousedown'],['MouseButton1Up','mouseup'],['SelectionGained','focus'],['SelectionLost','blur']]) {
      const id=events['@event:'+eventName];if(id)listen(el,domName,event=>emit(id,input?event.currentTarget.value:undefined));
    }
    if(input&&events['@event:FocusLost']){
      listen(el,'keydown',event=>{if(event.key==='Enter'&&!event.isComposing){event.preventDefault();event.currentTarget.__rbxEnterPressed=true;event.currentTarget.blur();}});
      listen(el,'blur',event=>{const field=event.currentTarget;const enterPressed=field.__rbxEnterPressed===true;field.__rbxEnterPressed=false;emit(events['@event:FocusLost'],{Text:field.value,enterPressed});});
    }
    if(events['@change:Text'])listen(el,'input',event=>emit(events['@change:Text'],event.currentTarget.value));
    if(p.BuildKitUiEffects){
      const {node:surface,theme}=p.BuildKitUiEffects;
      const paint=source=>applyVisualEffects(el,surface,theme,()=>source);
      if(surface.texture?.kind==='image')pendingImages.push(previewImage(surface.texture.image,diagnostics).then(paint).catch(error=>diagnostics.add(error.message)));
      else paint(null);
    }
    return el;
  }
  for(const node of list(tree)){const el=build(node);if(el)measure.append(el);}
  orderLayers(measure);
  container.append(measure);
  const pixels=(d,size)=>(d?.Scale||0)*size+(d?.Offset||0);
  for(const {el,p,layout,padding,aspect} of sizing){
    if(aspect?.AspectRatio>0){
      let width=el.clientWidth,height=el.clientHeight;
      if(enumName(aspect.AspectType)==='ScaleWithParentSize'){
        if(enumName(aspect.DominantAxis)==='Height')width=height*aspect.AspectRatio;else height=width/aspect.AspectRatio;
      }else{width=Math.min(width,height*aspect.AspectRatio);height=width/aspect.AspectRatio;}
      el.style.width=width+'px';el.style.height=height+'px';
    }
    if(padding)for(const side of ['Top','Right','Bottom','Left'])el.style['padding'+side]=pixels(padding['Padding'+side],['Top','Bottom'].includes(side)?el.clientHeight:el.clientWidth)+'px';
    if(layout){const q=layout.props;
      if(layout.class==='UIListLayout')el.style.gap=pixels(q.Padding,enumName(q.FillDirection)==='Horizontal'?el.clientWidth:el.clientHeight)+'px';
      else {const width=pixels(q.CellSize?.X,el.clientWidth)||100,height=pixels(q.CellSize?.Y,el.clientHeight)||100;el.style.gridTemplateColumns=`repeat(auto-fill,${width}px)`;el.style.gridAutoRows=height+'px';el.style.columnGap=pixels(q.CellPadding?.X,el.clientWidth)+'px';el.style.rowGap=pixels(q.CellPadding?.Y,el.clientHeight)+'px';}
    }
    if(el.classList.contains('rbx-scroll')&&!layout&&(p.CanvasSize?.X||p.CanvasSize?.Y)){
      const extent=document.createElement('div');extent.style.cssText=`position:absolute;pointer-events:none;width:1px;height:1px;left:${Math.max(0,pixels(p.CanvasSize.X,el.clientWidth)-1)}px;top:${Math.max(0,pixels(p.CanvasSize.Y,el.clientHeight)-1)}px`;el.append(extent);
    }
  }
  for(const {el,radius} of corners){
    const side=Math.min(el.clientWidth,el.clientHeight);
    el.style.borderRadius=`${Math.max(0,Math.min(side/2,side*(radius?.Scale||0)+(radius?.Offset??8)))}px`;
    for(const img of el.querySelectorAll(':scope > [data-paint] > img'))img.style.borderRadius='inherit';
  }
  for(const {el,ring,thickness,inside} of rings){
    const outside=inside?0:thickness/2;
    ring.style.inset=`-${outside}px`;
    ring.style.borderRadius=`${parseFloat(el.style.borderRadius||'0')+outside}px`;
  }
  await Promise.allSettled(fontLoads);
  for(const {label,p,constraint} of scaledText)fitText(label,p,constraint);
  await Promise.race([Promise.allSettled(pendingImages),new Promise(resolve=>setTimeout(resolve,16000))]);
  for(const img of measure.querySelectorAll('img'))if(!img.complete)diagnostics.add('Some image requests are still pending');
  measure.remove();
  if(generations.get(container)===generation)reconcile(container,[...measure.childNodes]);
  return [...diagnostics];
}
