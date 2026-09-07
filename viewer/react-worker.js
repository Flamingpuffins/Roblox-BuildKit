const variant=new URL(self.location.href).searchParams.get('runtime')||'auto';
const {LuauState,InternalLuauWasmModule:interop}=await import('./vendor/luau-web/src/index.js?runtime='+encodeURIComponent(variant));

function lua(value) {
  if (value === null || value === undefined) return 'nil';
  if (typeof value === 'string') return '"' + value.replace(/[\\"\x00-\x1f]/g, c => c === '\\' ? '\\\\' : c === '"' ? '\\"' : '\\' + c.charCodeAt(0).toString().padStart(3, '0')) + '"';
  if (typeof value === 'number' || typeof value === 'boolean') return String(value);
  return '{' + Object.entries(value).map(([k,v]) => `[${lua(k)}]=${lua(v)}`).join(',') + '}';
}
// The pinned binding releases registry references separately from its JS cache.
// Only use this for owned temporary handles, never story/module functions.
function releaseTemporary(value) {
  const handle=value?.[interop.LUA_VALUE];
  if (!handle) return;
  handle.release();
  interop.states[handle.stateIdx].luaValueCache.delete(handle.ref);
}
async function convertTemporary(value, name) {
  const chunk=vm.loadstring("return "+lua(value),name,true);
  try { return (await chunk())[0]; }
  finally { releaseTemporary(chunk); }
}
let runtime, vm;
let sourceMap=[];
let queue = Promise.resolve();
self.onmessage = ({data}) => {
  queue = queue.then(async () => {
    try {
      if (data.action === 'load') {
        const prelude = await (await fetch('./react-runtime.luau')).text();
        const suffix = `
local story=require(node(${lua(data.story)}))
if type(story)~="table" or type(story.story)~="function" then error("Only table stories with a story(props) function are supported") end
local controls={}
for key,value in pairs(story.controls or {}) do
 if type(value)=="string" or type(value)=="number" or type(value)=="boolean" then controls[key]=value
 else note("Advanced story control requires an explicit scalar override: "..key) end
end
for key,value in pairs(${lua(data.controls || {})}) do controls[key]=value end
local function render()
 beginRender(); count=0; callbacks={}; current="story"; slot=0
 local tree=expand(React.createElement(story.story,{controls=controls}),"story",0)
 finishRender()
 return json({tree=tree,diagnostics=diagnostics,controls=controls,nodeCount=count})
end
return function(event,value,geometry)
 if geometry then applyMeasurements(geometry) end
 if event then
  local callback=callbacks[event]
  if not callback then error("Stale or unsupported preview event") end
  if string.match(event,"@event:FocusLost$") then callback({Text=value.Text or ""},value.enterPressed==true) else callback({Text=value or ""},value) end
 end
 return render()
end
`;
        vm = await LuauState.createAsync({ __compileModule: path => { const source=data.bundle.modules[path]; if(typeof source!=='string')throw Error('Missing preview module: '+path);return vm.loadstring(source,path+'.luau',true); }, print: (...args) => self.postMessage({log:args.map(String).join(' ')}), warn: (...args) => self.postMessage({log:args.map(String).join(' ')}) });
        const run = vm.loadstring(prelude + '\n' + suffix, 'BuildKitPreview', true);
        [runtime] = await run();
      }
      let geometry, value, report;
      try {
        geometry=data.geometry ? await convertTemporary(data.geometry,"BrowserMeasurements") : undefined;
        value=data.value&&typeof data.value==='object' ? await convertTemporary(data.value,"EventPayload") : data.value;
        [report] = await runtime(data.event, value, geometry);
      } finally {
        releaseTemporary(value);
        releaseTemporary(geometry);
      }
      self.postMessage({id:data.id, report:JSON.parse(report),measured:!!data.geometry});
    } catch (error) {
      let message=String(error?.message || error);
      if(/unreachable|out of memory|OOM|Cannot enlarge/i.test(message))message='WASM runtime stopped (128 MiB memory cap). Reduce the story size; a runtime trap can also cause this failure. '+message;
      const line=Number(message.match(/BuildKitPreview["\]]*:(\d+)/)?.[1]);
      const source=sourceMap.find(s=>line>=s.start&&line<=s.end);
      if(source)message=`${source.path}.luau:${line-source.start+1}\n${message}`;
      self.postMessage({id:data.id,error:message});
    }
  });
};
self.postMessage({initialized:true});
