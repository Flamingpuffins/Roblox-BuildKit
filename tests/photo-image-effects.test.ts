import {expect,it} from 'vitest';
import puppeteer from 'puppeteer';
// @ts-ignore browser-neutral SVG builder
import {photoStyles,photoEffectSvg,PHOTO_PRESETS,PHOTO_STYLES} from '../viewer/photo-image-effects.js';

it('validates bounded image effects and builds alpha-only SVG styles without remote resources',()=>{
  expect(()=>photoStyles([{type:'Stroke',color:'red" onload="bad'}])).toThrow();
  expect(()=>photoStyles([{type:'Stroke',size:Infinity}])).toThrow();
  expect(()=>photoStyles(Array(13).fill({type:'Stroke'}))).toThrow();
  expect(()=>photoEffectSvg('https://example.com/a.png',1024,1024,[])).toThrow();
  const svg = photoEffectSvg('data:image/png;base64,AAAA',1024,1024,[...PHOTO_PRESETS.Neon,{type:'Gradient overlay'}]);
  expect(svg).toContain('feMorphology');expect(svg).toContain('feGaussianBlur');
  expect(svg).toContain('mask-type="alpha"');expect(svg).toContain('mask="url(#alpha)"');
  expect(svg.indexOf('filter="url(#fx0)"')).toBeLessThan(svg.lastIndexOf('<use href="#source"/>'));
  expect(photoStyles([{type:'Stroke',enabled:false}])[0].enabled).toBe(false);
});

it('renders every layer style into changed pixels while keeping the empty background transparent',async()=>{
  const browser=await puppeteer.launch({headless:true});
  try {
    const page=await browser.newPage();
    const source=await page.evaluate(()=>{
      const canvas=document.createElement('canvas');canvas.width=canvas.height=128;
      const ctx=canvas.getContext('2d')!;ctx.fillStyle='#287bce';ctx.fillRect(40,40,48,48);
      return canvas.toDataURL();
    });
    const images=[photoEffectSvg(source,128,128,[]),...PHOTO_STYLES.map((type:string)=>photoEffectSvg(source,128,128,[{type,size:64,color:'#ff3300',color2:'#33ff00',y:32}]))];
    const pixels=await page.evaluate(async images=>{
      const results:number[][]=[];
      for(const svg of images){
        const img=new Image();img.src='data:image/svg+xml;charset=utf-8,'+encodeURIComponent(svg);await img.decode();
        const canvas=document.createElement('canvas');canvas.width=canvas.height=128;
        const ctx=canvas.getContext('2d')!;ctx.drawImage(img,0,0);results.push([...ctx.getImageData(0,0,128,128).data]);
      }
      return results;
    },images);
    for(let i=1;i<pixels.length;i++){
      expect(pixels[i][3],PHOTO_STYLES[i-1]+' corner alpha').toBe(0);
      expect(pixels[i].some((value:number,index:number)=>value!==pixels[0][index]),PHOTO_STYLES[i-1]+' changes image').toBe(true);
    }
  } finally {await browser.close();}
},30_000);
