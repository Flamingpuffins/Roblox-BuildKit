-- BuildKit browser preview compatibility layer, not the ReactRoblox reconciler.
-- Evaluated only inside a disposable Web Worker. Game services are not run; effects use measured browser host mocks.
local diagnostics, seen = {}, {}
local function note(message)
 if not seen[message] then seen[message] = true; table.insert(diagnostics, message) end
end
local function tagged(kind, fields) fields.__type = kind; return fields end
local UDim = {new = function(s,o) return tagged("UDim", {Scale=s or 0, Offset=o or 0}) end}
local UDim2 = {new = function(xs,xo,ys,yo) return tagged("UDim2", {X=UDim.new(xs,xo), Y=UDim.new(ys,yo)}) end}
UDim2.fromScale = function(x,y) return UDim2.new(x,0,y,0) end
UDim2.fromOffset = function(x,y) return UDim2.new(0,x,0,y) end
local Vector2 = {new = function(x,y) return tagged("Vector2", {X=x or 0,Y=y or 0}) end}
local Vector3 = {new = function(x,y,z) return tagged("Vector3", {X=x or 0,Y=y or 0,Z=z or 0}) end}
local Color3 = {}
Color3.new = function(r,g,b) return tagged("Color3", {R=r or 0,G=g or 0,B=b or 0}) end
Color3.fromRGB = function(r,g,b) return Color3.new(r/255,g/255,b/255) end
Color3.fromHex = function(hex)
 hex = string.gsub(hex,"#",""); return Color3.fromRGB(tonumber(string.sub(hex,1,2),16),tonumber(string.sub(hex,3,4),16),tonumber(string.sub(hex,5,6),16))
end
local ColorSequenceKeypoint = {new = function(t,v) return {Time=t,Value=v} end}
local NumberSequenceKeypoint = {new = function(t,v,e) return {Time=t,Value=v,Envelope=e or 0} end}
local function sequence(a,b) return {Keypoints=if type(a)=="table" and not a.__type then a else {{Time=0,Value=a},{Time=1,Value=b or a}}} end
local ColorSequence, NumberSequence = {new=sequence}, {new=sequence}
local Rect = {new=function(a,b,c,d) return {Min=Vector2.new(a,b),Max=Vector2.new(c,d)} end}
local Enum = setmetatable({}, {__index=function(t,k)
 local items=setmetatable({}, {__index=function(values,name) local v="Enum."..k.."."..name; rawset(values,name,v); return v end}); rawset(t,k,items); return items
end})
local Font = {new=function(f,w,s) return {Family=f,Weight=w,Style=s} end}
Font.fromEnum=function(e) return {Family=e} end
local TweenInfo={new=function(...) note("TweenInfo is metadata only; animations require Studio verification"); return {...} end}
local function typeof(v) return type(v)=="table" and v.__type or type(v) end
local hosts, pendingEffects = {}, {}
local task = {
 delay=function() note("task.delay is skipped in browser preview") end,
 defer=function() note("task.defer is skipped in browser preview") end,
 spawn=function() note("task.spawn is skipped in browser preview") end,
 wait=function() error("task.wait requires Studio") end,
 cancel=function() end,
}
local hooks, current, slot = {}, "", 0
local renderRefs = {}
local identities, visited, liveHosts = {}, {}, {}
local function hook(initial)
 slot+=1; local key=current..":"..slot
 if hooks[key]==nil then hooks[key]={value=if type(initial)=="function" then initial() else initial} end
 hooks[key].owner=current; hooks[key].active=true
 return hooks[key]
end
local React = {}
React.Ref = "ref"
React.Fragment = "__Fragment"
React.Event = setmetatable({}, {__index=function(_,key) return "@event:"..key end})
React.Change = setmetatable({}, {__index=function(_,key) return "@change:"..key end})
React.createElement=function(component,props,children)
 local p=table.clone(props or {}); if children~=nil then p.children=children end
 return {component=component,props=p,__element=true}
end
React.cloneElement=function(element,props,children)
 local p=table.clone(element.props); for k,v in pairs(props or {}) do p[k]=v end
 return React.createElement(element.component,p,children)
end
React.useState=function(initial) local h=hook(initial); return h.value,function(v) if not h.active then return end; h.value=if type(v)=="function" then v(h.value) else v end end
React.useReducer=function(reducer,initial) local value,set=React.useState(initial); return value,function(action) set(function(old) return reducer(old,action) end) end end
React.useRef=function(initial) local ref=hook(function() return {current=initial} end).value; table.insert(renderRefs,ref); return ref end
React.createRef=function() return {} end
React.useMemo=function(fn) return fn() end
React.useCallback=function(fn) return fn end
React.useEffect=function(fn,deps)
 local h=hook(nil)
 local changed=not h.mounted or deps==nil or h.deps==nil
 if not changed then
  if #deps~=#h.deps then changed=true else for i,v in ipairs(deps) do if v~=h.deps[i] then changed=true; break end end end
 end
 if changed then h.fn=fn; h.refs=table.clone(renderRefs); h.deps=deps and table.clone(deps); pendingEffects[h]=true end
end
React.useLayoutEffect=React.useEffect
React.memo=function(fn) return fn end
React.forwardRef=function(fn) return function(props) return fn(props,props.ref) end end
React.useBinding=function(initial)
 local h=hook(initial)
 local binding={getValue=function() return h.value end}
 binding.map=function(_,fn) return {getValue=function() return fn(h.value) end} end
 return binding,function(v) h.value=v end
end
local ReactRoblox={createPortal=function(children) note("Portals are flattened into the preview"); return React.createElement(React.Fragment,nil,children) end}
local nodes, factories, cache, loading = {}, {}, {}, {}
local function node(path)
 if nodes[path] then return nodes[path] end
 local n={__path=path,Name=string.match(path,"([^/]+)$") or "game"}
 nodes[path]=n
 setmetatable(n,{__index=function(self,key)
  if key=="Parent" then return node(string.match(path,"^(.*)/[^/]+$") or "") end
  if key=="WaitForChild" or key=="FindFirstChild" then return function(_,name) return node(path=="" and name or path.."/"..name) end end
  if key=="GetFullName" then return function() return string.gsub(path,"/",".") end end
  if key=="GetService" then return function(_,name) return node(name) end end
  if path=="RunService" and (key=="IsStudio" or key=="IsClient") then return function() return true end end
  if path=="RunService" and (key=="IsRunning" or key=="IsServer") then return function() return false end end
  return node(path=="" and key or path.."/"..key)
 end})
 return n
end
local game=node("")
local workspace=node("Workspace")
local Instance={new=function(class) error("Instance.new("..tostring(class)..") is unsupported; use React host elements or a Studio story") end}
local previewGlobals
local function require(target)
 local path=type(target)=="table" and target.__path or target
 if type(path)~="string" then error("require expects a workspace module") end
 if string.match(path,"/React$") then return React end
 if string.match(path,"/ReactRoblox$") then return ReactRoblox end
 if cache[path]~=nil then return cache[path] end
 if loading[path] then error("Circular require: "..path) end
 loading[path]=true
 local ok,value=pcall(function()
  if not factories[path] then
   factories[path]=__compileModule(path)
   setfenv(factories[path],setmetatable({script=node(path),require=require},{__index=previewGlobals}))
  end
  return factories[path]()
 end)
 loading[path]=nil
 if not ok then error(value,0) end
 cache[path]=value; return value
end
previewGlobals=setmetatable({game=game,workspace=workspace,Instance=Instance,task=task,typeof=typeof,Enum=Enum,UDim=UDim,UDim2=UDim2,Vector2=Vector2,Vector3=Vector3,Color3=Color3,ColorSequence=ColorSequence,ColorSequenceKeypoint=ColorSequenceKeypoint,NumberSequence=NumberSequence,NumberSequenceKeypoint=NumberSequenceKeypoint,Rect=Rect,Font=Font,TweenInfo=TweenInfo},{__index=getfenv()})
local effectTrees = setmetatable({}, {__mode="k"})
previewGlobals.__buildkitUiEffectsElement=function(element,id,root,theme)
 local indexed=effectTrees[root]
 if not indexed then
  indexed={}; effectTrees[root]=indexed
  local function visit(value)
   local surface=table.clone(value); surface.children=nil; indexed[value.id]=surface
   for _,child in ipairs(value.children or {}) do visit(child) end
  end
  visit(root)
 end
 local props=table.clone(element.props)
 props.BuildKitUiEffects={node=indexed[id],theme=theme}
 if indexed[id].animations and #indexed[id].animations>0 then note("HUD motion runs in the HUD Try/timeline preview and Studio; React browser preview shows static effects") end
 return React.cloneElement(element,props)
end
local callbacks={}
local function clean(v,depth)
 if depth>24 then return "<depth limit>" end
 if type(v)=="function" then return nil end
 if type(v)~="table" then return v end
 if v.getValue then return clean(v:getValue(),depth+1) end
 local result={}; for k,item in pairs(v) do
  if k~="children" and k~="ref" and type(k)=="string" and not string.match(k,"^@") then result[k]=clean(item,depth+1) end
  if type(k)=="number" then result[k]=clean(item,depth+1) end
 end
 return result
end
local function beneath(value,path) return value==path or string.sub(value,1,#path+1)==path.."/" end
local function dispose(path)
 for key,h in pairs(hooks) do if beneath(h.owner or "",path) then
  h.active=false; pendingEffects[h]=nil
  if type(h.cleanup)=="function" then local ok,err=pcall(h.cleanup);if not ok then note("Effect cleanup: "..tostring(err)) end end
  hooks[key]=nil
 end end
 for key,host in pairs(hosts) do if beneath(key,path) then
  if host.ref and host.ref.current==host then host.ref.current=nil end
  host.Parent=nil; for _,signal in pairs(host.signals) do table.clear(signal.listeners) end
  hosts[key]=nil
 end end
 for key in pairs(identities) do if beneath(key,path) then identities[key]=nil end end
end
local function beginRender() visited={};liveHosts={} end
local function finishRender()
 local removed={}
 for path in pairs(identities) do if not visited[path] then table.insert(removed,path) end end
 for _,path in ipairs(removed) do dispose(path) end
end
local function hostFor(path,class,parent,props)
 liveHosts[path]=true
 local host=hosts[path]
 if not host then
  host={ClassName=class,AbsoluteSize=Vector2.new(0,0),signals={}}
  host.IsA=function(self,name) return name==self.ClassName or name=="Instance" or (name=="GuiObject" and not string.match(self.ClassName,"^UI") and self.ClassName~="ScreenGui") end
  host.GetPropertyChangedSignal=function(self,name)
   if not self.signals[name] then
    local listeners={}
    self.signals[name]={listeners=listeners,Connect=function(_,fn)
     listeners[fn]=true; return {Disconnect=function() listeners[fn]=nil end}
    end}
   end
   return self.signals[name]
  end
  hosts[path]=host
 end
 host.Parent=parent; host.Name=props.Name or class
 return host
end
local function applyMeasurements(geometry)
 for path,size in pairs(geometry) do
  local host=hosts[path]
  if host and (host.AbsoluteSize.X~=size.X or host.AbsoluteSize.Y~=size.Y) then
   host.AbsoluteSize=Vector2.new(size.X,size.Y)
   local signal=host.signals.AbsoluteSize
   if signal then for fn in pairs(signal.listeners) do local ok,err=pcall(fn); if not ok then note("Browser sizing callback: "..tostring(err)) end end end
  end
 end
 local effects=pendingEffects; pendingEffects={}
 for h in pairs(effects) do
  local supported=false
  for _,ref in ipairs(h.refs) do
   if type(ref.current)=="table" and ref.current.ClassName=="UIStroke" then supported=true end
  end
  h.mounted=true
  if supported then
   if type(h.cleanup)=="function" then pcall(h.cleanup) end
   local ok,result=pcall(h.fn)
   if ok then h.cleanup=result else note("Effect needs Studio verification: "..tostring(result)) end
  else note("Only stroke-ref sizing effects run in the browser; other effects and imperative layouts require Studio verification") end
 end
end
local count=0
local function expand(element,path,depth,parent)
 if depth>80 then error("Component nesting exceeds 80") end
 if element==nil or element==false then return {} end
 if type(element)~="table" then error("Expected a React element at "..path) end
 if not element.__element then
  local result={}; local keys={}; for k in pairs(element) do table.insert(keys,k) end; table.sort(keys,function(a,b) return tostring(a)<tostring(b) end)
  for _,k in ipairs(keys) do for _,child in ipairs(expand(element[k],path.."/"..tostring(k),depth+1,parent)) do table.insert(result,child) end end
  return result
 end
 local component,props=element.component,element.props
 if identities[path] and identities[path]~=component then dispose(path) end
 identities[path]=component;visited[path]=true
 if type(component)=="function" then
  current=path; slot=0; renderRefs={}; return expand(component(props),path.."/view",depth+1,parent)
 end
 if component==React.Fragment then return expand(props.children or {},path.."/fragment",depth+1,parent) end
 if type(component)~="string" then error("Unsupported React component type at "..path) end
 count+=1; if count>2048 then error("Preview exceeds 2048 host nodes") end
 local host=hostFor(path,component,parent,props)
 if host.ref and host.ref~=props.ref then host.ref.current=nil end
 host.ref=type(props.ref)=="table" and props.ref or nil
 if host.ref then host.ref.current=host end
 local events={}
 for k,v in pairs(props) do if type(k)=="string" and string.match(k,"^@") and type(v)=="function" then local id=path..k; callbacks[id]=v; events[k]=id end end
 return {{class=component,id=path,props=clean(props,0),events=events,children=expand(props.children or {},path,depth+1,host)}}
end
local function quote(s) return '"'..string.gsub(s,'[%z\1-\31\\"]',function(c)
 local map={['"']='\\"',['\\']='\\\\',['\n']='\\n',['\r']='\\r',['\t']='\\t'}; return map[c] or string.format('\\u%04x',string.byte(c)) end)..'"' end
local function json(value)
 local parts,bytes={},0
 local function put(s) bytes+=#s;if bytes>8*1024*1024 then error("Preview report exceeds 8 MiB") end;table.insert(parts,s) end
 local function encode(v)
  local kind=type(v)
  if kind=="nil" then put("null")
  elseif kind=="string" then put(quote(v))
  elseif kind=="boolean" then put(tostring(v))
  elseif kind=="number" then put(if v==v and math.abs(v)<math.huge then tostring(v) else "null")
  elseif kind~="table" then put("null")
  elseif #v>0 then put("[");for i,item in ipairs(v) do if i>1 then put(",") end;encode(item) end;put("]")
  else put("{");local first=true;for k,item in pairs(v) do if not first then put(",") end;first=false;put(quote(tostring(k)));put(":");encode(item) end;put("}") end
 end
 encode(value);return table.concat(parts)
end
