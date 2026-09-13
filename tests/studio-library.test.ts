import {it,expect} from 'vitest';
import {readFileSync} from 'node:fs';
import {deflateSync} from 'node:zlib';
import {libraryImagePreview} from '../src/library-image-preview.js';
import {animationSceneInsert} from '../src/animation-project.js';
import {toAnimationProject} from '../viewer/animation-project.js';

it('decodes bounded RGBA capture pixels and rejects oversized or corrupt input',()=>{
  const chunk=(type:string,data:Buffer)=>{const size=Buffer.alloc(4);size.writeUInt32BE(data.length);return Buffer.concat([size,Buffer.from(type),data,Buffer.alloc(4)]);};
  const header=Buffer.alloc(13);header.writeUInt32BE(2,0);header.writeUInt32BE(1,4);header[8]=8;header[9]=6;
  const png=()=>Buffer.concat([Buffer.from('89504e470d0a1a0a','hex'),chunk('IHDR',header),chunk('IDAT',deflateSync(Buffer.from([0,255,0,0,255,0,0,255,0]))),chunk('IEND',Buffer.alloc(0))]);
  expect(libraryImagePreview(png())).toEqual({width:2,height:1,rgba:'ff0000ff0000ff00'});
  expect(()=>libraryImagePreview(Buffer.from('not png'))).toThrow();
  header.writeUInt32BE(999999,0);expect(()=>libraryImagePreview(png())).toThrow();
});

it('packages a complete Animator scene without mutating the saved project',()=>{
  const project=toAnimationProject();project.actors[0].outfit={assets:[],rigType:project.actors[0].rig};
  project.props=[{source:'library',name:'Crate',position:[1,2,3],rotation:[0,45,0],scale:1,size:[2,2,2],colour:'ffffff',ops:[{action:'build',args:{kind:'prop',center:[0,0,0],parts:[{shape:'box',pos:[0,0,0],size:[2,2,2]}]}}]}];
  project.camera.keyframes=[{time:0,position:[0,4,10],quaternion:[0,0,0,1],fov:60}];
  const before=structuredClone(project),result=animationSceneInsert(project);
  expect(project).toEqual(before);expect(result.project.props).toEqual(project.props);
  expect(result.project.actors[0].outfit?.assets).toEqual([]);
  expect(result.sequences).toHaveLength(1);expect(result.files.some(file=>file.name==='CameraPlayer.luau')).toBe(true);
  expect(result.files.some(file=>file.name==='animation.json')).toBe(true);
  expect(result.files.some(file=>file.name==='ScenePlayback.client.luau')).toBe(true);
});

it('compiles the plugin modules and keeps the requested Library tabs and native history',async()=>{
  // @ts-ignore vendored Luau compiler
  const {LuauState}=await import('../viewer/vendor/luau-web/src/index.js?runtime=asyncify');
  const state=await LuauState.createAsync();
  try {
    const core=readFileSync(new URL('../plugin/src/00-header.luau',import.meta.url),'utf8');
    const identity=core.slice(core.indexOf('local function PLACE()'),core.indexOf('local Core = {}'));
    await state.loadstring(`local game={Name='Place1',PlaceId=0}
      ${identity}
      assert(PLACE()=='Place1')
      game.PlaceId=123; assert(PLACE()=='Place1 [123]')
      game.Name='Saved'; assert(PLACE()=='Saved [123]')
      game.PlaceId=456; assert(PLACE()=='Saved [456]')
    `,'PlaceIdentity',true)();
    const detail=readFileSync(new URL('../plugin/src/20-detail.luau',import.meta.url),'utf8');
    const resolver=detail.slice(detail.indexOf('local function resolveBuildParent('),detail.indexOf('local function getOrMakeModel('));
    await state.loadstring(`
      local function node(name,class)
        return {Name=name,ClassName=class,children={},IsA=function(self,c)return self.ClassName==c end,
          FindFirstChild=function(self,name,recursive)
            for _,child in ipairs(self.children) do if child.Name==name then return child end end
            if recursive then for _,child in ipairs(self.children) do local found=child:FindFirstChild(name,true);if found then return found end end end
          end}
      end
      local workspace=node('Workspace','Workspace')
      local scene=node('Scene — test','Model');local props=node('Props','Folder');local lamp=node('Lamp','Model')
      workspace.children={scene};scene.children={props};props.children={lamp}
      ${resolver}
      assert(resolveBuildParent('Workspace.Scene — test.Props.Lamp')==lamp)
      assert(resolveBuildParent('game.Workspace.Scene — test.Props')==props)
      assert(resolveBuildParent('Lamp')==lamp)
      assert(resolveBuildParent(nil)==workspace)
      assert(not pcall(resolveBuildParent,'Workspace.Missing.Props'))
    `,'BuildParentRegression',true)();
    for(const name of ['115-forge','125-library']) {
      const source=readFileSync(new URL(`../plugin/src/${name}.luau`,import.meta.url),'utf8');
      expect(typeof state.loadstring(source,name,true)).toBe('function');
      if(name==='125-library') {
        expect(source).toContain("{'Stage','Avatar','Animator','VFX','HUD / React','Images','Mesh Studio'}");
        expect(source).toContain('handlers.undo({steps=1,redo=redoAction})');
        expect(source).toContain('Content.fromObject(editable)');
        expect(source).toContain("root:SetAttribute('AutoPlay',false)");
        expect(source).toContain("assert(group:FindFirstChildWhichIsA('BasePart',true)");
      }
    }
    const player=readFileSync(new URL('../viewer/animation-scene-player.client.luau',import.meta.url),'utf8');
    expect(typeof state.loadstring(player,'ScenePlayback',true)).toBe('function');
    expect(player).toContain("item:IsA('Motor6D') or item:IsA('AnimationConstraint')");
    expect(player).toContain("Instance.new('ProximityPrompt')");
    expect(player).toContain('prompt.Triggered:Connect');
    expect(player).toContain("if scene:GetAttribute('AutoPlay')==true then play() end");
  } finally {state.destroy();}
});
