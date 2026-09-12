import {expect,it} from 'vitest';
import {setAvatarFaceHidden} from '../viewer/avatar-face.js';
import {hasHiddenDefaultFace} from '../viewer/avatar-face.js';
import {defaultHeadShell} from '../viewer/avatar-face-geometry.js';
import {bakeAvatarGeometry} from '../viewer/avatar-stage-export.js';
import * as THREE from 'three';
function instance(className:string,props:Record<string,unknown>,children:any[]=[]){return {className,props,HasProperty:(key:string)=>key in props,PropOrDefault:(key:string,fallback:unknown)=>props[key]??fallback,setProperty:(key:string,value:unknown)=>{props[key]=value;},GetDescendants:()=>children};}
it('hides and restores baked/decal textures without changing geometry or accessories',()=>{
 const decal=instance('Decal',{Texture:'grin'}),accessory=instance('MeshPart',{TextureID:'hat'});
 const head=instance('MeshPart',{TextureID:'baked-smile',MeshId:'default-head'},[decal,accessory]);
 expect(setAvatarFaceHidden(head,true)).toBe(true);
 expect(head.props).toEqual({TextureID:'',MeshId:'default-head'});expect(decal.props.Texture).toBe('');expect(accessory.props.TextureID).toBe('hat');
 expect(setAvatarFaceHidden(head,true)).toBe(false);
 expect(setAvatarFaceHidden(head,false)).toBe(true);
 expect(head.props.TextureID).toBe('baked-smile');expect(decal.props.Texture).toBe('grin');
 expect(setAvatarFaceHidden(head,false)).toBe(false);
 const other=instance('MeshPart',{TextureID:'other-head'});setAvatarFaceHidden(other,true);setAvatarFaceHidden(other,false);expect(other.props.TextureID).toBe('other-head');
});
it('restricts cleanup to the hidden default mesh and preserves its skinned outer shell',()=>{
 const head=instance('MeshPart',{MeshId:'rbxassetid://138332934635504',TextureID:'smile'});
 expect(hasHiddenDefaultFace(head)).toBe(false);setAvatarFaceHidden(head,true);expect(hasHiddenDefaultFace(head)).toBe(true);
 const custom=instance('MeshPart',{MeshId:'rbxassetid://999',TextureID:'custom'});setAvatarFaceHidden(custom,true);expect(hasHiddenDefaultFace(custom)).toBe(false);
 const source=new THREE.BufferGeometry(),points=[];
 for(const x of [-1,1])for(const y of [-1,1])for(const z of [-1,1])points.push(x,y,z);
 points.push(.1,.2,-.9,-.1,.2,-.9); // interior eye pieces must not survive
 source.setAttribute('position',new THREE.Float32BufferAttribute(points,3));
 source.setAttribute('normal',new THREE.Float32BufferAttribute(points.map(()=>0),3));
 const shell=defaultHeadShell(source);
 expect(shell.userData.faceSourceIndices.every((i:number)=>i<8)).toBe(true);
 const offset=new THREE.Vector3(3,4,5);
 const node:any={geometry:source,isSkinnedMesh:true,skeleton:{update(){}},getVertexPosition:(i:number,v:THREE.Vector3)=>v.fromBufferAttribute(source.attributes.position,i).add(offset),applyBoneTransform:(_i:number,v:THREE.Vector3)=>v.add(offset)};
 bakeAvatarGeometry(node,shell);
 expect(shell.boundingBox!.min.toArray()).toEqual([2,3,4]);expect(shell.boundingBox!.max.toArray()).toEqual([4,5,6]);
 const again=defaultHeadShell(source);again.computeBoundingBox();expect(again.boundingBox!.min.toArray()).toEqual([-1,-1,-1]);
 setAvatarFaceHidden(head,false);expect(hasHiddenDefaultFace(head)).toBe(false);
 shell.dispose();again.dispose();source.dispose();
});
