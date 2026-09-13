import {inflateSync} from 'node:zlib';

// Saved browser captures are non-interlaced 8-bit PNGs. Other encodings keep
// their normal asset thumbnail; never guess pixels or decode unbounded images.
export function libraryImagePreview(png:Buffer) {
  if(png.length>32*1024*1024 || png.subarray(0,8).toString('hex')!=='89504e470d0a1a0a') throw Error('Expected PNG capture');
  let width=0,height=0,channels=0;const chunks:Buffer[]=[];
  for(let offset=8;offset+12<=png.length;) {
    const length=png.readUInt32BE(offset),type=png.toString('ascii',offset+4,offset+8);
    if(length>png.length-offset-12) throw Error('Truncated PNG');
    const data=png.subarray(offset+8,offset+8+length);offset+=length+12;
    if(type==='IHDR') {
      if(width || length!==13) throw Error('Invalid PNG header');
      width=data.readUInt32BE(0);height=data.readUInt32BE(4);
      channels=data[9]===6?4:data[9]===2?3:0;
      if(!width||!height||width>4096||height>4096||data[8]!==8||!channels||data[10]||data[11]||data[12]) throw Error('Unsupported PNG preview encoding');
    } else if(type==='IDAT') chunks.push(data);
    else if(type==='IEND') break;
  }
  if(!channels||!chunks.length) throw Error('Missing PNG pixels');
  const stride=width*channels,expected=(stride+1)*height;
  const raw=inflateSync(Buffer.concat(chunks),{maxOutputLength:expected});
  if(raw.length!==expected) throw Error('Invalid PNG pixels');
  const size=96,ratio=Math.min(1,size/width,size/height),w=Math.max(1,Math.round(width*ratio)),h=Math.max(1,Math.round(height*ratio));
  const pixels=Buffer.alloc(w*h*4),previous=Buffer.alloc(stride);let row=Buffer.alloc(stride),outY=0;
  for(let y=0;y<height;y++) {
    const filter=raw[y*(stride+1)];if(filter>4)throw Error('Invalid PNG filter');
    for(let x=0;x<stride;x++) {
      const a=x>=channels?row[x-channels]:0,b=previous[x],c=x>=channels?previous[x-channels]:0;
      const p=a+b-c,pa=Math.abs(p-a),pb=Math.abs(p-b),pc=Math.abs(p-c);
      const prediction=filter===0?0:filter===1?a:filter===2?b:filter===3?Math.floor((a+b)/2):pa<=pb&&pa<=pc?a:pb<=pc?b:c;
      row[x]=(raw[y*(stride+1)+1+x]+prediction)&255;
    }
    if(outY<h && y===Math.floor(outY*height/h)) {
      for(let x=0;x<w;x++) {
        const from=Math.floor(x*width/w)*channels,to=(outY*w+x)*4;
        pixels[to]=row[from];pixels[to+1]=row[from+1];pixels[to+2]=row[from+2];pixels[to+3]=channels===4?row[from+3]:255;
      }
      outY++;
    }
    row.copy(previous);
  }
  return {width:w,height:h,rgba:pixels.toString('hex')};
}
