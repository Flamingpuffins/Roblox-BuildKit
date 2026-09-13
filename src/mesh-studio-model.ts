import { z } from 'zod';

const id = z.string().regex(/^[A-Za-z0-9_-]{1,80}$/);
const number = z.number().finite().min(-100000).max(100000);
export const meshVector = z.tuple([number, number, number]);
const uv = z.tuple([number, number]);
const png=z.string().max(8*1024*1024).regex(/^data:image\/png;base64,[A-Za-z0-9+/]+=*$/);
export const meshPaintLayer=z.object({id,name:z.string().max(100),image:png,mask:png.optional(),opacity:z.number().min(0).max(1).default(1),enabled:z.boolean().default(true)}).strict();
export const meshMaterial = z.object({
  name:z.string().max(100), color:z.string().regex(/^#[\da-f]{6}$/i).default('#9babc0'),
  roughness:z.number().min(0).max(1).default(.6), metalness:z.number().min(0).max(1).default(0),
  opacity:z.number().min(0).max(1).default(1),
  maps:z.partialRecord(z.enum(['color','normal','roughness','metalness','emissive','occlusion']),z.string().max(8*1024*1024).regex(/^data:image\/png;base64,[A-Za-z0-9+/]+=*$/)).default({}),
  paintLayers:z.array(meshPaintLayer).max(12).default([]),paintBase:png.optional(),
}).strict();
export const meshModifier = z.object({
  id, type:z.enum(['mirror','bevel','subdivision','solidify','array','decimate','bend','taper','boolean']),
  enabled:z.boolean().default(true), amount:number.default(.1), segments:z.number().int().min(1).max(32).default(1),
  axis:z.enum(['X','Y','Z']).default('X'), target:id.optional(), mode:z.enum(['DIFFERENCE','UNION','INTERSECT']).default('DIFFERENCE'),
}).strict();
export const meshObject = z.object({
  id, name:z.string().trim().min(1).max(100), reference:z.boolean().default(false), locked:z.boolean().default(false), visible:z.boolean().default(true),
  position:meshVector.default([0,0,0]), rotation:meshVector.default([0,0,0]), scale:meshVector.default([1,1,1]).refine(v=>v.every(x=>Math.abs(x)>1e-6),'Scale cannot be zero'),
  vertices:z.array(z.object({id:z.number().int().positive(),co:meshVector}).strict()).max(100000),
  faces:z.array(z.object({id:z.number().int().positive(),vertices:z.array(z.number().int().positive()).min(3).max(256),uv:z.array(uv).max(256).optional(),material:z.number().int().min(0).max(31).default(0),smooth:z.boolean().default(false)}).strict()).max(100000),
  seams:z.array(z.tuple([z.number().int().positive(),z.number().int().positive()])).max(100000).default([]),
  protectedVertices:z.array(z.number().int().positive()).max(100000).default([]),
  groups:z.record(id,z.array(z.number().int().positive()).max(100000)).default({}),
  modifiers:z.array(meshModifier).max(12).default([]), materials:z.array(meshMaterial).max(32).default([]),
  intentionalOpen:z.boolean().default(false), intentionalDetached:z.boolean().default(false),
  contactExceptions:z.array(z.object({group:id,reason:z.string().trim().min(1).max(300)}).strict()).max(64).optional(),
  uvStale:z.boolean().default(false), collision:z.enum(['none','box','hull','precise']).default('none'),
}).strict().superRefine((obj,ctx)=>{
  const vertices=new Set(obj.vertices.map(v=>v.id)), faces=new Set(obj.faces.map(f=>f.id));
  if(vertices.size!==obj.vertices.length||faces.size!==obj.faces.length)ctx.addIssue({code:'custom',message:'Duplicate element IDs'});
  for(const face of obj.faces)if(new Set(face.vertices).size!==face.vertices.length||face.vertices.some(v=>!vertices.has(v))||(face.uv&&face.uv.length!==face.vertices.length)||face.material>=Math.max(1,obj.materials.length))ctx.addIssue({code:'custom',message:`Invalid face ${face.id}`});
  if(obj.seams.some(e=>e[0]===e[1]||e.some(v=>!vertices.has(v)))||obj.protectedVertices.some(v=>!vertices.has(v))||Object.values(obj.groups).some(g=>g.some(v=>!vertices.has(v))))ctx.addIssue({code:'custom',message:'Stale seam/group/protected vertex reference'});
});
export const meshDocument = z.object({
  version:z.literal(1), name:z.string().trim().min(1).max(100).default('Untitled mesh'),
  objects:z.array(meshObject).max(64),
  warnings:z.array(z.string().max(500)).max(200).default([]),
  budget:z.object({target:z.number().int().min(12).max(20000).default(5000),hard:z.number().int().min(12).max(20000).default(20000),autoClean:z.boolean().default(true)}).strict().default({target:5000,hard:20000,autoClean:true}),
  attachments:z.array(z.object({id,name:z.string().max(100),objectId:id,position:meshVector,rotation:meshVector}).strict()).max(64).default([]),
}).strict().superRefine((doc,ctx)=>{
  if(new Set(doc.objects.map(o=>o.id)).size!==doc.objects.length)ctx.addIssue({code:'custom',message:'Duplicate object IDs'});
  if(new Set(doc.attachments.map(a=>a.id)).size!==doc.attachments.length||doc.attachments.some(a=>!doc.objects.some(o=>o.id===a.objectId)))ctx.addIssue({code:'custom',message:'Invalid attachment object or duplicate attachment ID'});
  if(doc.budget.target>doc.budget.hard)ctx.addIssue({code:'custom',message:'Target exceeds hard budget'});
  if(doc.objects.reduce((n,o)=>n+o.vertices.length+o.faces.length,0)>250000)ctx.addIssue({code:'custom',message:'Project geometry safety limit exceeded'});
  if(Buffer.byteLength(JSON.stringify(doc))>32*1024*1024)ctx.addIssue({code:'custom',message:'Project exceeds 32 MiB'});
});
export type MeshDocument=z.infer<typeof meshDocument>;
export type MeshObject=z.infer<typeof meshObject>;
export const meshSelection=z.object({vertices:z.array(z.number().int().positive()).max(100000).optional(),faces:z.array(z.number().int().positive()).max(100000).optional(),edges:z.array(z.tuple([z.number().int().positive(),z.number().int().positive()])).max(100000).optional(),group:id.optional()}).strict();
export const meshOperation=z.object({
  type:z.enum(['primitive','transform','extrude','inset','bevel','subdivide','merge','dissolve','fill','bridge','cut','delete','duplicate','join','separate','normals','seam','protect','group','uv','uv_transform','material','paint','bake','modifier','apply_modifier','remove_modifier','optimize','sweep','revolve']),
  objectId:id.optional(), selection:meshSelection.optional(), name:z.string().max(100).optional(),
  primitive:z.enum(['cube','sphere','cylinder','cone','torus','plane']).optional(),
  vector:meshVector.optional(),rotation:meshVector.optional(),scale:meshVector.optional(), amount:number.optional(),
  segments:z.number().int().min(1).max(64).optional(), enabled:z.boolean().optional(),
  axis:z.enum(['X','Y','Z']).optional(),mode:z.enum(['smart','unwrap','cube','cylinder','sphere','pack','planar','translate','rotate','scale']).optional(),
  modifier:meshModifier.optional(),modifierId:id.optional(),material:meshMaterial.optional(),materialIndex:z.number().int().min(0).max(31).optional(),
  points:z.array(meshVector).min(2).max(256).optional(),profile:z.array(uv).min(3).max(64).optional(),
  target:id.optional(),
  layer:meshPaintLayer.optional(),layerId:id.optional(),
  bake:z.enum(['normal','occlusion','color']).optional(),resolution:z.union([z.literal(256),z.literal(512),z.literal(1024),z.literal(2048)]).optional(),
}).strict();
export function emptyMeshDocument():MeshDocument{return meshDocument.parse({version:1,name:'Untitled mesh',objects:[]});}
