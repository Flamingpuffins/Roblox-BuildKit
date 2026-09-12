import * as THREE from 'three';
import {ConvexGeometry} from 'three/addons/geometries/ConvexGeometry.js';
import {mergeVertices} from 'three/addons/utils/BufferGeometryUtils.js';

// Only the verified default dynamic head uses this path. Its outer shell is
// convex; eyes and sculpted mouth lie inside it. Preserve source vertices for
// skinning, so live posing needs no repeated hull construction.
const shells = new WeakMap();
export function defaultHeadShell(source) {
  let template = shells.get(source);
  if (!template) {
    const positions=source.attributes.position, points=[], indices=new Map();
    const key=(x,y,z)=>`${x},${y},${z}`;
    for(let i=0;i<positions.count;i++){
      const point=new THREE.Vector3().fromBufferAttribute(positions,i);
      points.push(point);indices.set(key(point.x,point.y,point.z),i);
    }
    template=new ConvexGeometry(points);
    template.deleteAttribute('normal');
    const smooth=mergeVertices(template);template.dispose();
    smooth.computeVertexNormals();template=smooth.toNonIndexed();smooth.dispose();
    const mapping=[];
    for(let i=0;i<template.attributes.position.count;i++){
      const p=new THREE.Vector3().fromBufferAttribute(template.attributes.position,i);
      mapping.push(indices.get(key(p.x,p.y,p.z)));
    }
    if(mapping.some(i=>!Number.isInteger(i)))throw Error('Default head shell lost its source vertices');
    template.userData.faceNormals=Array.from(template.attributes.normal.array);
    for(const name of ['uv']){
      const original=source.attributes[name];if(!original)continue;
      const values=new Float32Array(mapping.length*original.itemSize);
      for(let i=0;i<mapping.length;i++)for(let j=0;j<original.itemSize;j++)values[i*original.itemSize+j]=original.array[mapping[i]*original.itemSize+j];
      template.setAttribute(name,new THREE.BufferAttribute(values,original.itemSize));
    }
    template.userData.faceSourceIndices=mapping;shells.set(source,template);
  }
  return template.clone();
}
