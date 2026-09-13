// Alpha-based layer styles, not particles. One SVG compositor for preview and PNG.
export const PHOTO_STYLES = ['Stroke', 'Outer glow', 'Drop shadow', 'Inner glow', 'Inner shadow', 'Color overlay', 'Gradient overlay', 'Bevel'];
export const PHOTO_PRESETS = {
  Clean: [],
  Sticker: [{type:'Stroke',color:'#ffffff',size:6}],
  Neon: [{type:'Outer glow',color:'#ffa746',size:20,falloff:2.5},{type:'Stroke',color:'#fff1d4',size:2}],
  Frost: [{type:'Outer glow',color:'#54cfff',size:16},{type:'Inner glow',color:'#d8f7ff',size:5,opacity:.6}],
  Raised: [{type:'Drop shadow',color:'#000000',size:8,y:10,opacity:.5},{type:'Bevel',size:3,opacity:.6}],
};
const number = (value, fallback, min, max) => value === undefined ? fallback : typeof value === 'number' && Number.isFinite(value) && value >= min && value <= max ? value : (() => {throw Error('Invalid image-effect value');})();
export function photoStyles(input = []) {
  if (!Array.isArray(input) || input.length > 12) throw Error('Use at most 12 image effects');
  return input.map(effect => {
    if (!effect || !PHOTO_STYLES.includes(effect.type)) throw Error('Unknown image effect');
    const color = effect.color ?? '#ffffff', color2 = effect.color2 ?? '#507aff';
    if (![color,color2].every(value => typeof value === 'string' && /^#[\da-f]{6}$/i.test(value))) throw Error('Invalid effect color');
    for (const key of ['enabled','clipped']) if (effect[key] !== undefined && typeof effect[key] !== 'boolean') throw Error('Invalid effect toggle');
    return {type:effect.type,color,color2,enabled:effect.enabled !== false,clipped:effect.clipped === true,
      size:number(effect.size,6,0,100),falloff:number(effect.falloff,2,0.1,8),opacity:number(effect.opacity,1,0,1),
      x:number(effect.x,0,-200,200),y:number(effect.y,0,-200,200),angle:number(effect.angle,90,-180,180)};
  });
}
export function photoEffectSvg(source, width, height, input) {
  if (!/^data:image\/png;base64,[A-Za-z0-9+/]+={0,2}$/.test(source) || source.length > 28*1024*1024) throw Error('Expected a PNG image');
  for (const value of [width,height]) if (!Number.isInteger(value) || value < 16 || value > 4096) throw Error('Image size must be 16–4096 pixels');
  const scale = Math.min(width,height)/1024, styles = photoStyles(input).filter(style => style.enabled);
  let defs = '', serial = 0;
  const behind = [], above = [];
  for (const style of styles) {
    const id = `fx${serial++}`, size = style.size*scale, blur = size/style.falloff;
    let body = '', overlay = false;
    if (style.type === 'Color overlay' || style.type === 'Gradient overlay') {
      overlay = true;
      if (style.type === 'Gradient overlay') {
        defs += `<linearGradient id="${id}g" gradientTransform="rotate(${style.angle} .5 .5)"><stop stop-color="${style.color}"/><stop offset="1" stop-color="${style.color2}"/></linearGradient>`;
        above.push(`<rect width="100%" height="100%" fill="url(#${id}g)" mask="url(#alpha)" opacity="${style.opacity}"/>`);
        continue;
      }
      body = `<feFlood flood-color="${style.color}"/><feComposite in2="SourceAlpha" operator="in"/>`;
    } else if (style.type === 'Bevel') {
      overlay = true;
      body = `<feGaussianBlur in="SourceAlpha" stdDeviation="${Math.max(.01,blur)}"/><feSpecularLighting surfaceScale="${size}" specularConstant="1" specularExponent="16" lighting-color="${style.color}"><feDistantLight azimuth="${style.angle}" elevation="45"/></feSpecularLighting><feComposite in2="SourceAlpha" operator="in"/>`;
    } else {
      overlay = style.type.startsWith('Inner');
      if (style.type === 'Stroke') body = `<feMorphology in="SourceAlpha" operator="dilate" radius="${size}"/><feComposite in2="SourceAlpha" operator="out"/>`;
      else if (overlay) body = `<feComponentTransfer in="SourceAlpha"><feFuncA type="table" tableValues="1 0"/></feComponentTransfer><feGaussianBlur stdDeviation="${Math.max(.01,blur)}"/><feOffset dx="${style.x*scale}" dy="${style.y*scale}"/><feComposite in2="SourceAlpha" operator="in"/>`;
      else body = `<feGaussianBlur in="SourceAlpha" stdDeviation="${Math.max(.01,blur)}"/><feOffset dx="${style.x*scale}" dy="${style.y*scale}"/>`;
      body += `<feColorMatrix type="matrix" values="0 0 0 0 ${parseInt(style.color.slice(1,3),16)/255} 0 0 0 0 ${parseInt(style.color.slice(3,5),16)/255} 0 0 0 0 ${parseInt(style.color.slice(5,7),16)/255} 0 0 0 1 0"/>`;
    }
    if (style.clipped) body += '<feComposite in2="SourceAlpha" operator="in"/>';
    defs += `<filter id="${id}" x="-100%" y="-100%" width="300%" height="300%" color-interpolation-filters="sRGB">${body}</filter>`;
    const layer = `<use href="#source" filter="url(#${id})" opacity="${style.opacity}"/>`;
    (overlay ? above : behind).push(layer);
  }
  return `<svg xmlns="http://www.w3.org/2000/svg" xmlns:xlink="http://www.w3.org/1999/xlink" width="${width}" height="${height}" viewBox="0 0 ${width} ${height}"><defs><image id="source" width="${width}" height="${height}" href="${source}"/><mask id="alpha" mask-type="alpha"><use href="#source"/></mask>${defs}</defs>${behind.join('')}<use href="#source"/>${above.join('')}</svg>`;
}
export async function applyPhotoStyles(capture, styles, background) {
  const active = photoStyles(styles).some(effect => effect.enabled);
  if (!active && !background) return capture;
  if (background && !/^#[\da-f]{6}$/i.test(background)) throw Error('Invalid background');
  const image = new Image(), url = URL.createObjectURL(new Blob([photoEffectSvg(capture.dataUrl,capture.width,capture.height,styles)],{type:'image/svg+xml'}));
  try {
    image.src = url; await image.decode();
    const canvas = document.createElement('canvas'); canvas.width = capture.width; canvas.height = capture.height;
    canvas.getContext('2d').drawImage(image,0,0);
    if (background) { const context=canvas.getContext('2d');context.globalCompositeOperation='destination-over';context.fillStyle=background;context.fillRect(0,0,canvas.width,canvas.height); }
    return {...capture,dataUrl:canvas.toDataURL('image/png')};
  } finally { URL.revokeObjectURL(url); }
}
