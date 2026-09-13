--!nocheck
local Core = require(script.Parent.Core)
local Geometry = require(script.Parent.Geometry)
local handlers = require(script.Parent.Handlers).handlers
local AssetService = game:GetService('AssetService')

local function capture(roots)
	local models,total,triangles,cache,trailCaptures={},0,0,{},{}
	local function xyz(v) return {v.X,v.Y,v.Z} end
	local function curve(sequence,color)
		local keys={};for _,key in ipairs(sequence.Keypoints) do table.insert(keys,color and {time=key.Time,color={key.Value.R*255,key.Value.G*255,key.Value.B*255}} or {time=key.Time,value=key.Value}) end;return keys
	end
	for _,root in ipairs(roots) do
		local dump=Geometry.sceneDump(root,20000,nil,true)
		assert(not dump.truncated and (#dump.parts>0 or root==workspace),'Selection is empty or exceeds 20000 parts')
		total+=#dump.parts;assert(total<=20000,'Selection exceeds 20000 parts')
		local sources={}
		local function remember(item) if item:IsA('BasePart') then sources[item:GetFullName()]=item end end
		remember(root);for _,item in ipairs(root:GetDescendants()) do remember(item) end
		for _,part in ipairs(dump.parts) do
			local source=sources[part.fullPath]
			local special=source and source:FindFirstChildWhichIsA('SpecialMesh')
			local meshId=source and source:IsA('MeshPart') and source.MeshId or special and special.MeshId
			if meshId and meshId~='' then
				part.meshId=meshId
				local preview=cache[meshId]
				if preview==nil then
					local editable
					local ok,result=pcall(function()
						editable=AssetService:CreateEditableMeshAsync(Content.fromUri(meshId))
						assert(editable,'Mesh memory budget exhausted')
						local faces=editable:GetFaces();assert(#faces>0 and #faces<=20000,'Mesh exceeds 20000 triangles')
						local vertices,indices,uvs,normals={},{},{},{}
						local low,high=Vector3.new(math.huge,math.huge,math.huge),Vector3.new(-math.huge,-math.huge,-math.huge)
						for _,face in ipairs(faces) do
							local faceVertices,faceUVs,faceNormals=editable:GetFaceVertices(face),editable:GetFaceUVs(face),editable:GetFaceNormals(face)
							assert(#faceVertices==3,'Non-triangle mesh face')
							for index,vertex in ipairs(faceVertices) do
								local position=editable:GetPosition(vertex);low=low:Min(position);high=high:Max(position)
								table.insert(indices,#vertices/3);table.insert(vertices,position.X);table.insert(vertices,position.Y);table.insert(vertices,position.Z)
								local uv=editable:GetUV(faceUVs[index]);table.insert(uvs,uv.X);table.insert(uvs,uv.Y)
								local normal=editable:GetNormal(faceNormals[index]);table.insert(normals,normal.X);table.insert(normals,normal.Y);table.insert(normals,normal.Z)
							end
						end
						local center,size=(low+high)/2,high-low
						return {version=1,triangles=#faces,pivot={0,0,0},bounds={min={low.X,low.Y,low.Z},max={high.X,high.Y,high.Z},center={center.X,center.Y,center.Z},size={size.X,size.Y,size.Z}},meshes={{name='Mesh',vertices=vertices,indices=indices,uvs=uvs,normals=normals,transform={1,0,0,0,0,1,0,0,0,0,1,0,0,0,0,1}}}}
					end)
					if editable then editable:Destroy() end
					preview=ok and result or tostring(result);cache[meshId]=preview
				end
				if type(preview)=='table' and triangles+preview.triangles<=60000 then
					triangles+=preview.triangles;part.meshPreview=preview
					if special then
						local size=Vector3.new(table.unpack(preview.bounds.size))*special.Scale
						part.exactSize={math.max(.001,size.X),math.max(.001,size.Y),math.max(.001,size.Z)}
						part.cframe={ (source.CFrame*CFrame.new(special.Offset)):GetComponents() }
						if special.TextureId~='' then part.assets=part.assets or {};table.insert(part.assets,{kind='MeshPartTexture',id=tonumber(special.TextureId:match('%d+'))}) end
					end
				else part.meshError=type(preview)=='string' and preview or 'Capture exceeds 60000 mesh triangles' end
			end
		end
		local particles,warnings={},{}
		for _,item in ipairs(root:GetDescendants()) do
			if item:IsA('ParticleEmitter') then
				local host=item.Parent
				local frame=host:IsA('Attachment') and host.WorldCFrame or host:IsA('BasePart') and host.CFrame
				if frame and #particles<8 then
					table.insert(particles,{enabled=item.Enabled,cframe={frame:GetComponents()},effect={kind='emitter',name=item.Name:sub(1,80),texture=item.Texture,rate=math.min(item.Rate,200),lifetime={item.Lifetime.Min,item.Lifetime.Max},speed={item.Speed.Min,item.Speed.Max},size=curve(item.Size),transparency=curve(item.Transparency),colors=curve(item.Color,true),direction=item.EmissionDirection.Name,spread={item.SpreadAngle.X,item.SpreadAngle.Y},acceleration={item.Acceleration.X,item.Acceleration.Y,item.Acceleration.Z},drag=item.Drag,lightEmission=item.LightEmission,lockedToPart=item.LockedToPart}})
					local effect=particles[#particles].effect
					effect.rotation={item.Rotation.Min,item.Rotation.Max};effect.rotSpeed={item.RotSpeed.Min,item.RotSpeed.Max};effect.brightness=math.min(10,item.Brightness)
					-- Acceleration is world-space in Studio; preview origin is attachment-local.
					effect.acceleration=xyz(frame:VectorToObjectSpace(item.Acceleration))
					if item.Shape.Name~='Box' or item.FlipbookLayout.Name~='None' or item.TimeScale~=1 or item.VelocityInheritance~=0 then table.insert(warnings,'Emitter shape, flipbook, time scale or inherited velocity uses a browser approximation') end
				else table.insert(warnings,'Emitter skipped: unsupported host or more than 8 effects') end
			elseif item:IsA('Beam') or item:IsA('Trail') then
				local a,b=item.Attachment0,item.Attachment1
				if a and b and #particles<8 then
					local frame=a.WorldCFrame
					local endpoint=frame:PointToObjectSpace(b.WorldPosition)
					local effect={kind=item:IsA('Beam') and 'beam' or 'trail',name=item.Name:sub(1,80),texture=item.Texture,colors=curve(item.Color,true),transparency=curve(item.Transparency),lightEmission=item.LightEmission,attachment0={0,0,0},attachment1=xyz(endpoint),textureLength=math.max(.01,item.TextureLength)}
					if item:IsA('Beam') then
						effect.width=math.max(.001,item.Width0);effect.width1=math.max(.001,item.Width1);effect.textureSpeed=item.TextureSpeed
						effect.control0={item.CurveSize0,0,0};effect.control1=xyz(frame:PointToObjectSpace(b.WorldPosition-b.WorldCFrame.RightVector*item.CurveSize1))
						if not item.FaceCamera then table.insert(warnings,'Beam preview faces the camera; native fixed-plane orientation may differ') end
					else
						effect.width=1;effect.size=curve(item.WidthScale);effect.lifetime={item.Lifetime,item.Lifetime};effect.textureSpeed=0
						effect.trailSamples={{time=0,a={0,0,0},b=xyz(endpoint)}}
						if #trailCaptures<8 then table.insert(trailCaptures,{a=a,b=b,frame=frame,effect=effect}) else effect.trailSamples=nil;table.insert(warnings,'Trail motion capture capped at 8 trails') end
						table.insert(warnings,'Trail captures the next 1 second of attachment movement, not pre-existing native trail history')
					end
					table.insert(particles,{enabled=item.Enabled,cframe={frame:GetComponents()},effect=effect})
				else table.insert(warnings,'Beam/Trail skipped: missing attachments or more than 8 effects') end
			elseif item:IsA('Fire') or item:IsA('Smoke') or item:IsA('Sparkles') then table.insert(warnings,item.ClassName..' preview is not transferred; use ParticleEmitter') end
		end
		table.insert(models,{id=Core.HttpService:GenerateGUID(false),name=root.Name,pivot={root:GetPivot():GetComponents()},parts=dump.parts,particles=particles,particleWarnings=warnings})
	end
	-- ponytail: 32 read-only samples over one second; no source objects are moved or scripted.
	if #trailCaptures>0 then
		local started=os.clock()
		for i=1,32 do
			task.wait(1/32)
			local elapsed=math.min(2,os.clock()-started)
			for _,trail in ipairs(trailCaptures) do
				table.insert(trail.effect.trailSamples,{time=elapsed,a=xyz(trail.frame:PointToObjectSpace(trail.a.WorldPosition)),b=xyz(trail.frame:PointToObjectSpace(trail.b.WorldPosition))})
			end
			if elapsed>=1 then break end
		end
	end
	return {models=models}
end

function handlers.forge_import(args)
	assert(type(args)=='table' and type(args.ids)=='table' and #args.ids>0 and #args.ids<=20,'Import 1–20 asset IDs')
	assert(args.kind=='asset' or args.kind=='mesh','Choose asset or mesh import')
	local copies={}
	local ok,result=pcall(function()
		for _,id in ipairs(args.ids) do
			assert(type(id)=='number' and id>0 and id%1==0 and id<=9007199254740991,'Invalid Roblox asset ID')
			local model=args.kind=='mesh' and AssetService:CreateMeshPartAsync(Content.fromAssetId(id)) or game:GetService('InsertService'):LoadAsset(id)
			table.insert(copies,model)
			-- Never parent downloaded scripts into the DataModel or execute them.
			for _,child in ipairs(model:GetDescendants()) do if child:IsA('LuaSourceContainer') then child:Destroy() end end
			model.Name='Asset '..tostring(id)
		end
		return capture(copies)
	end)
	for _,copy in ipairs(copies) do copy:Destroy() end
	if not ok then error(result) end
	return result
end
function handlers.forge_scene()
	local result=capture({workspace})
	result.models[1].name='Studio scene'
	return result
end
--#region exports (generated — do not hand-edit)
return { capture = capture }
--#endregion
