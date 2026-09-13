--!nocheck
-- Shared saved libraries; no generators are executed and inserts always own a new root.
local Core = require(script.Parent.Core)
local handlers = require(script.Parent.Handlers).handlers
local plugin = require(script.Parent.Ctx).plugin
local Selection = game:GetService('Selection')
local function ui(class, parent, properties)
	local node = Instance.new(class)
	for key, value in pairs(properties or {}) do node[key] = value end
	node.Parent = parent
	return node
end
local colors = {base=Color3.fromRGB(19,23,35),surface=Color3.fromRGB(26,33,47),line=Color3.fromRGB(65,90,122),text=Color3.fromRGB(201,215,237),blue=Color3.fromRGB(43,83,132)}
local function text(class,parent,value,size)
	return ui(class,parent,{Text=value,Font=Enum.Font.GothamMedium,TextSize=12,TextColor3=colors.text,BackgroundColor3=colors.surface,BorderSizePixel=0,Size=size or UDim2.new(1,0,0,28),TextWrapped=true})
end
local function fetch(tab, action, id, offset, search)
	local headers = {}
	if Core.BRIDGE_TOKEN ~= '' then headers['X-BuildKit-Token'] = Core.BRIDGE_TOKEN end
	local url = Core.BASE .. '/library?tab=' .. Core.HttpService:UrlEncode(tab) .. '&action=' .. action .. '&id=' .. Core.HttpService:UrlEncode(id or '') .. '&offset=' .. tostring(offset or 0) .. '&search=' .. Core.HttpService:UrlEncode(search or '')
	local response = Core.HttpService:RequestAsync({Url=url,Method=action=='copy' and 'POST' or 'GET',Headers=headers})
	local ok, data = pcall(function() return Core.HttpService:JSONDecode(response.Body) end)
	assert(response.Success and ok and data.ok, ok and data.error or ('BuildKit library: HTTP ' .. response.StatusCode))
	return data
end
local function insert(entry)
	assert(not game:GetService('RunService'):IsRunning(),'Stop Play before inserting a library item')
	if entry.kind == 'publish_ui' then
		entry.payload.name = entry.name .. '_' .. Core.HttpService:GenerateGUID(false):sub(1,8)
		entry.payload.documentId = Core.HttpService:GenerateGUID(false)
		return handlers.publish_ui(entry.payload)
	end
	return Core.recorded('BuildKit library insert',function()
		local root = Instance.new(entry.kind == 'image' and 'ScreenGui' or 'Model')
		root.Name = entry.name .. '_' .. Core.HttpService:GenerateGUID(false):sub(1,8)
		local ok, result = pcall(function()
			root.Parent = entry.kind == 'image' and game:GetService('StarterGui') or workspace
			if entry.kind == 'image' then
				assert(tostring(entry.assetId):match('^%d+$'),'Invalid image asset ID')
				ui('ImageLabel',root,{Name='Image',Image='rbxassetid://'..entry.assetId,Size=UDim2.fromOffset(256,256),AnchorPoint=Vector2.new(.5,.5),Position=UDim2.fromScale(.5,.5),BackgroundTransparency=1,ScaleType=Enum.ScaleType.Fit})
			elseif entry.kind == 'build' then
				for _, op in ipairs(entry.payload) do
					assert(op.action=='build','Only saved build operations are insertable')
					op.args.parent = root:GetFullName(); handlers.build(op.args)
				end
			elseif entry.kind == 'avatar_insert' or entry.kind == 'vfx_insert' then
				entry.payload.parent = root:GetFullName(); handlers[entry.kind](entry.payload)
				if entry.kind=='vfx_insert' then
					-- Static display for library placement. Keep the authored VfxPlayer for explicit runtime playback.
					for _, item in ipairs(root:GetDescendants()) do
						if item:IsA('ParticleEmitter') then item.Enabled=true; item:Emit(math.min(50,math.max(1,item.Rate)))
						elseif item:IsA('Beam') then item.Enabled=true end
					end
				end
			elseif entry.kind == 'animation_scene' then
				root.ModelStreamingMode=Enum.ModelStreamingMode.Persistent
				local data=entry.payload
				local actors=ui('Folder',root,{Name='Actors'})
				local props=ui('Folder',root,{Name='Props'})
				local effects=ui('Folder',root,{Name='Effects'})
				local sequences=ui('Folder',root,{Name='Sequences'})
				local companions=ui('Folder',root,{Name='Companions'})
				for _,actor in ipairs(data.project.actors) do
					local outfit=actor.outfit or {assets={}}
					outfit.name=actor.id;outfit.parent=actors:GetFullName();outfit.rigType=actor.rig;outfit.anchored=true
					local result=handlers.avatar_insert(outfit)
					assert(result.rigType==actor.rig,'Avatar assets changed the requested rig; replace incompatible head assets first')
					local model=assert(actors:FindFirstChild(actor.id),'Inserted avatar is missing')
					model:SetAttribute('BuildKitActorName',actor.name)
					local bounds,size=model:GetBoundingBox()
					local delta=CFrame.new(table.unpack(actor.position))*CFrame.Angles(table.unpack(actor.rotation))*CFrame.new(-bounds.X,-(bounds.Y-size.Y/2),-bounds.Z)
					model:PivotTo(delta*model:GetPivot())
				end
				for _,prop in ipairs(data.project.props or {}) do
					local group=ui('Model',props,{Name=prop.name})
					for _,op in ipairs(prop.ops) do op.args.parent=group:GetFullName();handlers.build(op.args) end
					assert(group:FindFirstChildWhichIsA('BasePart',true),'Scene prop geometry was not inserted into its group: '..prop.name)
					group.WorldPivot=CFrame.identity;group:ScaleTo(prop.scale)
					group:PivotTo(CFrame.new(table.unpack(prop.position))*CFrame.Angles(math.rad(prop.rotation[1]),math.rad(prop.rotation[2]),math.rad(prop.rotation[3])))
				end
				handlers.animation_apply({parent=sequences:GetFullName(),sequences=data.sequences})
				for _,sequence in ipairs(data.sequences) do sequences[sequence.sequence.name]:SetAttribute('BuildKitActorId',sequence.actorId) end
				for _,item in ipairs(data.effects) do
					local cue=item.cue
					local holder=ui('Model',effects,{Name=cue.id})
					item.request.parent=holder:GetFullName();handlers.vfx_insert(item.request)
					holder.WorldPivot=CFrame.identity
					local base=CFrame.identity
					if cue.actorId then base=assert(actors[cue.actorId]:FindFirstChild(cue.joint),'VFX joint missing').CFrame end
					holder:PivotTo(base*CFrame.new(table.unpack(cue.position))*CFrame.Angles(table.unpack(cue.rotation)))
					holder:SetAttribute('BuildKitCueTime',cue.time);holder:SetAttribute('BuildKitCueEnabled',cue.enabled)
				end
				for _,file in ipairs(data.files) do
					if file.name:sub(-12)=='.client.luau' then ui('Script',companions,{Name=file.name:sub(1,-13),Source=file.source,RunContext=Enum.RunContext.Client})
					elseif file.name:sub(-5)=='.luau' then ui('ModuleScript',companions,{Name=file.name:sub(1,-6),Source=file.source})
					else ui('StringValue',companions,{Name=file.name,Value=file.source}) end
				end
				root:SetAttribute('BuildKitAnimationScene',true)
				root:SetAttribute('AutoPlay',false);root:SetAttribute('AutoPlayCamera',true)
			else error('Open this reference in its workbench page') end
			if entry.kind~='animation_scene' and root:IsA('Model') and root:FindFirstChildWhichIsA('BasePart',true) then
				local camera=workspace.CurrentCamera
				local bounds,size=root:GetBoundingBox()
				if camera then root:PivotTo(CFrame.new(camera.CFrame.Position+camera.CFrame.LookVector*math.max(12,size.Magnitude)-bounds.Position)*root:GetPivot()) end
			end
			Selection:Set({root});return {name=root.Name}
		end)
		if not ok then root:Destroy();error(result) end
		return result
	end)
end

-- Uses the same saved-item route as the card; useful for bounded Studio verification.
function handlers.library_insert(args)
	return insert(fetch(args.tab,'read',args.id).entry)
end
function handlers.animation_scene_insert(args)
	return insert({kind='animation_scene',name=args.project.name,payload=args})
end

local function mount(toolbar)
	local button=toolbar:CreateButton('BuildKit.Library','Browse all saved BuildKit libraries','rbxassetid://83960267361652','Library')
	button.Name='BuildKitLibrary';button.Enabled=true;button.ClickableWhenViewportHidden=true
	local dock=plugin:CreateDockWidgetPluginGui('BuildKitLibrary',DockWidgetPluginGuiInfo.new(Enum.InitialDockState.Float,false,false,540,620,330,300));dock.Title='BuildKit / Library'
	local background=ui('Frame',dock,{Size=UDim2.fromScale(1,1),BackgroundColor3=colors.base,BorderSizePixel=0})
	local tabs=ui('ScrollingFrame',background,{Size=UDim2.new(1,-20,0,72),Position=UDim2.fromOffset(10,8),BackgroundTransparency=1,BorderSizePixel=0,AutomaticCanvasSize=Enum.AutomaticSize.Y,CanvasSize=UDim2.new(),ScrollBarThickness=4})
	ui('UIGridLayout',tabs,{CellSize=UDim2.fromOffset(94,28),CellPadding=UDim2.fromOffset(4,4),SortOrder=Enum.SortOrder.LayoutOrder})
	local search=text('TextBox',background,'',UDim2.new(1,-110,0,28));search.Position=UDim2.fromOffset(10,84);search.PlaceholderText='Search name or asset ID';search.ClearTextOnFocus=false
	local refresh=text('TextButton',background,'Refresh',UDim2.fromOffset(84,28));refresh.Position=UDim2.new(1,-94,0,84)
	local undo=text('TextButton',background,'Undo',UDim2.fromOffset(80,26));undo.Position=UDim2.fromOffset(10,118)
	local redo=text('TextButton',background,'Redo',UDim2.fromOffset(80,26));redo.Position=UDim2.fromOffset(96,118)
	local hint=text('TextLabel',background,'Studio history',UDim2.new(1,-190,0,26));hint.Position=UDim2.fromOffset(182,118);hint.BackgroundTransparency=1
	local list=ui('ScrollingFrame',background,{Position=UDim2.fromOffset(10,150),Size=UDim2.new(1,-20,1,-210),BackgroundTransparency=1,BorderSizePixel=0,CanvasSize=UDim2.new(),AutomaticCanvasSize=Enum.AutomaticSize.Y,ScrollBarThickness=5})
	ui('UIGridLayout',list,{CellSize=UDim2.new(.5,-6,0,230),CellPadding=UDim2.fromOffset(6,8),SortOrder=Enum.SortOrder.LayoutOrder})
	local message=text('TextLabel',background,'Saved items stay unchanged.',UDim2.new(1,-112,0,44));message.Position=UDim2.new(0,10,1,-50);message.BackgroundTransparency=1
	local previous=text('TextButton',background,'←',UDim2.fromOffset(40,28));previous.Position=UDim2.new(1,-98,1,-42)
	local nextPage=text('TextButton',background,'→',UDim2.fromOffset(40,28));nextPage.Position=UDim2.new(1,-50,1,-42)
	local tab,offset,busy,total='Stage',0,false,0
	local function run(work)
		if busy then return end;busy=true;message.Text='Working…'
		local ok,result=pcall(work);message.Text=ok and (result or 'Done') or tostring(result);busy=false
	end
	local function load()
		run(function()
			local data=fetch(tab,'list',nil,offset,search.Text);total=data.total
			for _,child in ipairs(list:GetChildren()) do if child:IsA('Frame') then child:Destroy() end end
			for order,entry in ipairs(data.entries) do
				local card=ui('Frame',list,{LayoutOrder=order,BackgroundColor3=colors.surface,BorderSizePixel=0});ui('UICorner',card,{CornerRadius=UDim.new(0,6)});ui('UIStroke',card,{Color=colors.line})
				if entry.assetId then ui('ImageLabel',card,{Size=UDim2.new(1,-12,0,86),Position=UDim2.fromOffset(6,6),BackgroundTransparency=1,Image='rbxthumb://type=Asset&id='..entry.assetId..'&w=150&h=150',ScaleType=Enum.ScaleType.Fit})
				else local icon=text('TextLabel',card,({build='▧',avatar_insert='◉',animation_scene='▶',vfx_insert='✦',publish_ui='▤'})[entry.kind] or '▣',UDim2.new(1,-12,0,86));icon.Position=UDim2.fromOffset(6,6);icon.TextSize=36;icon.BackgroundTransparency=1 end
				if tab=='Images' or tab=='Mesh Studio' then
					local imageTab=tab
					task.spawn(function()
						local editable
						local ok,failure=pcall(function()
							local preview=fetch(imageTab,'preview',entry.id).preview
							if not card.Parent then return end
							assert(preview.width>=1 and preview.width<=96 and preview.height>=1 and preview.height<=96,'Invalid preview size')
							assert(#preview.rgba==preview.width*preview.height*8 and preview.rgba:match('^[%da-f]+$'),'Invalid preview pixels')
							local pixels=buffer.create(#preview.rgba/2)
							for index = 1,#preview.rgba,2 do
								buffer.writeu8(pixels,(index-1)/2,tonumber(preview.rgba:sub(index,index+1),16))
							end
							editable=assert(game:GetService('AssetService'):CreateEditableImage({Size=Vector2.new(preview.width,preview.height)}),'Studio image memory unavailable')
							editable:WritePixelsBuffer(Vector2.zero,editable.Size,pixels)
							ui('ImageLabel',card,{Size=UDim2.new(1,-12,0,86),Position=UDim2.fromOffset(6,6),BackgroundColor3=colors.surface,BorderSizePixel=0,ImageContent=Content.fromObject(editable),ScaleType=Enum.ScaleType.Fit})
							card.Destroying:Connect(function()editable:Destroy()end)
						end)
						if not ok then if editable then editable:Destroy() end;warn('BuildKit image preview: '..tostring(failure)) end
					end)
				end
				local name=text('TextLabel',card,entry.name,UDim2.new(1,-12,0,30));name.Position=UDim2.fromOffset(6,92);name.TextTruncate=Enum.TextTruncate.AtEnd
				local note=text('TextLabel',card,entry.note or tab,UDim2.new(1,-12,0,42));note.Position=UDim2.fromOffset(6,122);note.TextSize=10
				if entry.assetId then
					local id=text('TextBox',card,entry.assetId,UDim2.new(1,-84,0,26));id.Position=UDim2.fromOffset(6,166);id.ClearTextOnFocus=false
					local copy=text('TextButton',card,'COPY ID',UDim2.fromOffset(70,26));copy.Position=UDim2.new(1,-76,0,166)
					copy.Activated:Connect(function() run(function() local ok,result=pcall(fetch,tab,'copy',entry.id);if not ok then id:CaptureFocus();id.SelectionStart=1;id.CursorPosition=#id.Text+1;error(tostring(result)..' — press Ctrl+C / Cmd+C') end;return 'Asset ID copied' end) end)
				end
				if entry.insertable then local add=text('TextButton',card,'INSERT',UDim2.new(1,-12,0,28));add.Position=UDim2.new(0,6,1,-34);add.BackgroundColor3=colors.blue
					add.Activated:Connect(function() run(function() handlers.library_insert({tab=tab,id=entry.id});return 'Inserted '..entry.name..'. Undo is available.' end) end)
				end
			end
			return ('%s · %d–%d / %d'):format(tab,total==0 and 0 or offset+1,math.min(total,offset+24),total)
		end)
	end
	for order,label in ipairs({'Stage','Avatar','Animator','VFX','HUD / React','Images','Mesh Studio'}) do
		local item=text('TextButton',tabs,label);item.LayoutOrder=order
		item.Activated:Connect(function() if busy then return end;tab=label;offset=0;for _,child in ipairs(tabs:GetChildren()) do if child:IsA('TextButton') then child.BackgroundColor3=child==item and colors.blue or colors.surface end end;load() end)
	end
	refresh.Activated:Connect(function()offset=0;load()end);search.FocusLost:Connect(function()offset=0;load()end)
	local function history(redoAction)
		run(function()
			assert(not game:GetService('RunService'):IsRunning(),'Stop Play before changing Studio history')
			local result=handlers.undo({steps=1,redo=redoAction})
			return result.steps==0 and 'Nothing to '..result.action or 'Studio '..result.action..' complete. Saved library items unchanged.'
		end)
	end
	undo.Activated:Connect(function()history(false)end);redo.Activated:Connect(function()history(true)end)
	previous.Activated:Connect(function()if not busy then offset=math.max(0,offset-24);load()end end)
	nextPage.Activated:Connect(function()if not busy and offset+24<total then offset+=24;load()end end)
	button.Click:Connect(function()dock.Enabled=not dock.Enabled end)
	dock:GetPropertyChangedSignal('Enabled'):Connect(function()button:SetActive(dock.Enabled);if dock.Enabled then load() end end)
	plugin.Unloading:Connect(function()dock:Destroy()end)
end
--#region exports (generated — do not hand-edit)
return { mount = mount }
--#endregion
