--!nocheck
-- Shared by the Studio builder and generated React Lua. Data never becomes code.
local UiEffects = {}
-- The browser compatibility layer paints the same authored data without simulating Instances.
local previewElement = getfenv().__buildkitUiEffectsElement
function UiEffects.element(element, id, root, theme)
	return type(previewElement) == "function" and previewElement(element,id,root,theme) or element
end
function UiEffects.visible(initial, value)
	if type(previewElement) == "function" then return value end
	return initial
end
local fields = { shape=true, texture=true, rotation=true, opacity=true, clip=true, mask=true, locked=true, textStroke=true, dropShadow=true, highlight=true, animations=true }
local properties = {
	offset={-10000,10000,2}, size={1,10000,2}, rotation={-3600,3600}, opacity={0,1},
	bg={0,255,3}, color={0,255,3}, strokeColor={0,255,3}, strokeThickness={0,100},
	cornerRadius={0,1000}, textureOffset={-10000,10000,2}, textureOpacity={0,1}, gradientRotation={0,360},
}
local function finite(value, low, high)
	return type(value) == "number" and value == value and value >= low and value <= high
end
local function expect(value, message)
	if not value then error("UI effects: " .. message, 0) end
end
local function exact(value, allowed, label)
	expect(type(value) == "table" and getmetatable(value) == nil, label .. " must be a record")
	for key in pairs(value) do expect(type(key) == "string" and allowed[key], label .. " has unknown field " .. tostring(key)) end
end
local function array(value, count, low, high, label)
	expect(type(value) == "table" and #value == count, label .. " must have " .. count .. " numbers")
	for key, item in pairs(value) do expect(type(key) == "number" and key >= 1 and key <= count and key % 1 == 0 and finite(item, low, high), label .. " has invalid numbers") end
end
local function list(value, maximum, label)
	expect(type(value) == "table" and #value <= maximum, label .. " exceeds its limit")
	for key in pairs(value) do expect(type(key) == "number" and key % 1 == 0 and key >= 1 and key <= #value, label .. " must be a dense array") end
end
local function choice(value, allowed, label)
	expect(type(value) == "string" and allowed[value], label .. " is invalid")
end
local function identifier(value)
	return type(value) == "string" and #value <= 128 and string.match(value, "^[%w][%w%._:%-]*$") ~= nil
end
local function copy(value)
	if type(value) ~= "table" then return value end
	local result = {}; for key, item in pairs(value) do result[key] = copy(item) end; return result
end

function UiEffects.shapePoints(shape)
	if not shape then return {} end
	local kind = shape.kind
	if kind == "triangle" then return {{50,0},{100,100},{0,100}} end
	if kind == "diamond" then return {{50,0},{100,50},{50,100},{0,50}} end
	if kind == "star" or kind == "ellipse" then
		local points = {};
	local count = kind == "star" and 10 or 64
		for i = 0, count - 1 do
			local angle = i * math.pi * 2 / count - math.pi / 2
			local radius = kind == "star" and i % 2 == 1 and 22 or 50
			points[#points + 1] = {50 + math.cos(angle) * radius, 50 + math.sin(angle) * radius}
		end
		return points
	end
	if kind == "polygon" then return shape.points end
	if kind ~= "path" then return {} end
	local path = shape.path
	expect(type(path) == "string" and #path > 0 and #path <= 2048, "shape.path must be a bounded path")
	local tokens = {};
	local cursor = 1
	while cursor <= #path do
		local char = string.sub(path, cursor, cursor)
		if string.match(char, "[%s,]") then cursor += 1
		elseif string.match(char, "[MLQCZ]") then tokens[#tokens + 1] = char; cursor += 1
		else
			local token = string.match(string.sub(path, cursor), "^%-?%d+%.?%d*") or string.match(string.sub(path, cursor), "^%-?%.%d+")
			expect(token ~= nil, "shape.path supports absolute M/L/Q/C/Z only")
			tokens[#tokens + 1] = tonumber(token); cursor += #token
		end
	end
	local result = {};
	local index = 1;
	local point = nil;
	local closed = false
	while index <= #tokens do
		local command = tokens[index]; index += 1
		expect(not closed and ({M=true,L=true,Q=true,C=true,Z=true})[command], "shape.path needs explicit commands")
		expect((point == nil and command == "M") or (point ~= nil and command ~= "M"), "shape.path needs one contour starting with M")
		if command == "Z" then closed = true
		else
			local count = ({M=2,L=2,Q=4,C=6})[command];
	local values = {}
			for offset = 1, count do values[offset] = tokens[index]; index += 1 end
			array(values, count, 0, 100, "shape.path coordinates")
			local last = {values[count - 1], values[count]}
			if command == "M" or command == "L" then result[#result + 1] = last
			else
				for step = 1, 16 do
					local t = step / 16;
	local u = 1 - t;
	local nextPoint = {}
					for axis = 1, 2 do
						if command == "Q" then nextPoint[axis] = u*u*point[axis] + 2*u*t*values[axis] + t*t*last[axis]
						else nextPoint[axis] = u^3*point[axis] + 3*u*u*t*values[axis] + 3*u*t*t*values[axis+2] + t^3*last[axis] end
					end
					result[#result + 1] = nextPoint
				end
			end
			point = last; expect(#result <= 256, "shape.path exceeds 256 sampled points")
		end
	end
	expect(closed and #result >= 3, "shape.path must close with Z and contain at least three points")
	return result
end

function UiEffects.validateNode(node)
	for _, key in ipairs({"rotation", "opacity"}) do
		if node[key] ~= nil then expect(finite(node[key], key == "rotation" and -3600 or 0, key == "rotation" and 3600 or 1), key .. " is out of range") end
	end
	for _, key in ipairs({"clip", "locked"}) do if node[key] ~= nil then expect(type(node[key]) == "boolean", key .. " must be boolean") end end
	local container = node.type == "panel" or node.type == "list" or node.type == "grid"
	if node.mask ~= nil then
		choice(node.mask, {none=true,rectangle=true,rounded=true,ellipse=true}, "mask")
		expect(container, "mask requires a container")
		expect(not node.scroll or (node.mask ~= "rounded" and node.mask ~= "ellipse"), "rounded masks require a non-scrolling container")
	end
	if node.shape ~= nil then
		exact(node.shape, {kind=true,points=true,path=true}, "shape")
		choice(node.shape.kind, {rectangle=true,ellipse=true,triangle=true,diamond=true,star=true,polygon=true,path=true}, "shape.kind")
		expect(node.type == "panel" or node.type == "button" or node.type == "icon", "shape requires a surface node")
		if node.shape.kind == "polygon" then
			list(node.shape.points, 64, "shape.points"); expect(#node.shape.points >= 3, "shape needs at least three points")
			for _, point in ipairs(node.shape.points) do array(point, 2, 0, 100, "shape.points") end
		else expect(node.shape.points == nil, "shape.points requires polygon") end
		if node.shape.kind == "path" then UiEffects.shapePoints(node.shape) else expect(node.shape.path == nil, "shape.path requires path") end
	end
	if node.texture ~= nil then
		local texture = node.texture
		exact(texture, {kind=true,image=true,tint=true,opacity=true,size=true,offset=true,fit=true}, "texture")
		choice(texture.kind, {image=true,checker=true,dots=true,stripes=true,diamonds=true,studs=true}, "texture.kind")
		expect(container or node.type == "button" or node.type == "icon", "texture requires a surface node")
		if texture.kind == "image" then expect(type(texture.image) == "string" and #texture.image <= 40 and (string.match(texture.image, "^rbxassetid://[1-9]%d*$") or string.match(texture.image, "^[1-9]%d*$")), "texture image must be an approved Roblox asset id")
		else expect(texture.image == nil, "texture.image requires image kind") end
		if texture.tint then array(texture.tint, 3, 0, 255, "texture.tint") end
		if texture.size then array(texture.size, 2, 8, 2048, "texture.size") end
		if texture.offset then array(texture.offset, 2, -10000, 10000, "texture.offset") end
		if texture.opacity ~= nil then expect(finite(texture.opacity, 0, 1), "texture.opacity is invalid") end
		if texture.fit then choice(texture.fit, {tile=true,stretch=true,fit=true,crop=true}, "texture.fit"); expect(texture.kind == "image" or texture.fit == "tile", "patterns must tile") end
	end
	for _, key in ipairs({"textStroke", "dropShadow", "highlight"}) do
		local value = node[key]
		if value ~= nil then
			exact(value, key == "dropShadow" and {color=true,opacity=true,offset=true,blur=true} or {color=true,opacity=true,thickness=true}, key)
			if value.color then array(value.color, 3, 0, 255, key .. ".color") end
			if value.opacity ~= nil then expect(finite(value.opacity,0,1), key .. ".opacity is invalid") end
			if value.thickness ~= nil then expect(finite(value.thickness,0,100), key .. ".thickness is invalid") end
			if value.blur ~= nil then expect(finite(value.blur,0,100), key .. ".blur is invalid") end
			if value.offset then array(value.offset,2,-1000,1000,key .. ".offset") end
			if key == "textStroke" then expect(node.type == "label" or node.type == "button" or node.type == "input", "textStroke requires text") end
		end
	end
	if node.animations ~= nil then
		list(node.animations,16,"animations");
	local ids = {}
		for _, clip in ipairs(node.animations) do
			exact(clip,{id=true,name=true,trigger=true,sourceId=true,stateKey=true,stateValue=true,delay=true,["repeat"]=true,direction=true,easing=true,fill=true,reducedMotion=true,keyframes=true},"animation")
			expect(identifier(clip.id) and not ids[clip.id], "animation id must be safe and unique"); ids[clip.id] = true
			if clip.name ~= nil then expect(type(clip.name) == "string" and #clip.name <= 640, "animation name is too long") end
			choice(clip.trigger,{mount=true,show=true,hide=true,hover=true,press=true,state=true,action=true},"animation trigger")
			if clip.sourceId ~= nil then expect(identifier(clip.sourceId) and (clip.trigger == "hover" or clip.trigger == "press" or clip.trigger == "action"),"animation source is invalid") end
			if clip.trigger == "state" then
				expect(type(clip.stateKey) == "string" and #clip.stateKey > 0 and #clip.stateKey <= 512 and not ({__proto__=true,constructor=true,prototype=true})[clip.stateKey],"animation state key is invalid")
				if clip.stateValue ~= nil then expect(type(clip.stateValue) == "boolean" or (type(clip.stateValue) == "string" and #clip.stateValue <= 16384) or finite(clip.stateValue,-math.huge,math.huge) and clip.stateValue ~= math.huge and clip.stateValue ~= -math.huge,"animation state value is invalid") end
			else expect(clip.stateKey == nil and clip.stateValue == nil,"state fields need a state trigger") end
			if clip.delay ~= nil then expect(finite(clip.delay,0,60),"animation delay is invalid") end
			if clip["repeat"] ~= nil then expect(finite(clip["repeat"],-1,100) and clip["repeat"] % 1 == 0,"animation repeats is invalid") end
			expect(clip.trigger ~= "hide" or clip["repeat"] ~= -1,"exit animation must finish")
			if clip.easing then choice(clip.easing,{linear=true,easeIn=true,easeOut=true,easeInOut=true},"animation easing") end
			if clip.direction then choice(clip.direction,{normal=true,alternate=true},"animation direction") end
			if clip.fill then choice(clip.fill,{restore=true,forwards=true},"animation fill") end
			if clip.reducedMotion then choice(clip.reducedMotion,{finish=true,skip=true},"animation reduced motion") end
			list(clip.keyframes,64,"keyframes"); expect(#clip.keyframes >= 2,"animation needs two keyframes")
			local previous = -1;
	local first = nil
			for _, frame in ipairs(clip.keyframes) do
				exact(frame,{time=true,values=true},"keyframe")
				expect(finite(frame.time,0,60) and frame.time > previous and (previous ~= -1 or frame.time == 0),"keyframe times must increase from zero"); previous = frame.time
				exact(frame.values,properties,"keyframe values"); expect(next(frame.values) ~= nil,"keyframe values cannot be empty")
				if first then
					for key in pairs(first) do expect(frame.values[key] ~= nil,"keyframe properties must match") end
					for key in pairs(frame.values) do expect(first[key] ~= nil,"keyframe properties must match") end
				else first = frame.values end
				for key, value in pairs(frame.values) do
					local range = properties[key]
					if range[3] then array(value,range[3],range[1],range[2],key) else expect(finite(value,range[1],range[2]),key .. " is out of range") end
					if key == "textureOffset" or key == "textureOpacity" then expect(node.texture ~= nil,key .. " requires a texture") end
					if key == "gradientRotation" then expect(type(node.gradient) == "table","gradientRotation requires an explicit gradient") end
				end
			end
		end
	end
end

function UiEffects.validateTree(root, state)
	local nodes = {};
	local count = 0;
	local frames = 0;
	local visited = {}
	local function visit(node, depth)
		expect(type(node) == "table" and not visited[node] and depth <= 32,"invalid effects tree")
		visited[node] = true; nodes[node.id] = node; UiEffects.validateNode(node)
		for _, child in ipairs(node.children or {}) do visit(child, depth + 1) end
	end
	visit(root,0)
	for _, node in pairs(nodes) do
	for _, clip in ipairs(node.animations or {}) do
		count += 1; frames += #clip.keyframes; expect(count <= 128 and frames <= 2048,"animation budget exceeded")
		if clip.sourceId then expect(nodes[clip.sourceId] ~= nil,"unknown animation source") end
		if clip.trigger == "action" then local source = nodes[clip.sourceId or node.id]; expect(source.type == "button" or source.type == "icon" and source.button,"action source must be clickable") end
		if clip.trigger == "state" then expect(state[clip.stateKey] ~= nil,"unknown animation state"); if clip.stateValue ~= nil then expect(type(state[clip.stateKey]) == type(clip.stateValue),"animation state value type mismatch") end end
	end end
	return nodes
end

local function color(value, fallback)
	return value and Color3.fromRGB(value[1],value[2],value[3]) or fallback or Color3.new(1,1,1)
end
local function corner(item, radius, scale)
	local component = Instance.new("UICorner"); component.CornerRadius = UDim.new(scale or 0,radius or 0); component.Parent = item
end
local function frame(parent, x,y,w,h, tint, opacity, radius)
	local item = Instance.new("Frame"); item.Name = "Effect"; item.BorderSizePixel = 0; item.Active = false; item.Selectable = false
	item.Position = UDim2.fromOffset(x,y); item.Size = UDim2.fromOffset(math.max(0,w),math.max(0,h)); item.BackgroundColor3 = tint; item.BackgroundTransparency = 1 - opacity
	if radius and radius > 0 then corner(item,radius) end; item.Parent = parent; return item
end
local function line(parent,x1,y1,x2,y2,width,tint,opacity)
	local dx,dy = x2-x1,y2-y1;
	local item = frame(parent,(x1+x2)/2,(y1+y2)/2,math.sqrt(dx*dx+dy*dy),width,tint,opacity,width/2)
	item.AnchorPoint = Vector2.new(.5,.5); item.Rotation = math.deg(math.atan2(dy,dx)); return item
end
local function drawable(node)
	return node.shape ~= nil or node.texture ~= nil or node.dropShadow ~= nil or node.highlight ~= nil
end
function UiEffects.needsContent(node)
	return drawable(node) and (node.type == "panel" or node.type == "list" or node.type == "grid")
end
function UiEffects.needsGroup(node)
	return node.mask == "rounded" or node.mask == "ellipse"
end
local contexts = setmetatable({}, {__mode="k"})

function UiEffects.decorate(item,node,theme)
	if contexts[item] then return contexts[item] end
	UiEffects.validateNode(node)
	local context = {item=item,node=node,theme=theme,connections={},original={},values={}}
	contexts[item] = context
	local hasEffects = false; for key in pairs(fields) do if node[key] ~= nil then hasEffects = true; break end end
	if not hasEffects then return context end
	context.position = item.Position; context.size = item.Size; context.rotation = node.rotation or item.Rotation
	item.Rotation = context.rotation
	if node.clip ~= nil then item.ClipsDescendants = node.clip end
	if node.mask and node.mask ~= "none" then item.ClipsDescendants = true end
	if UiEffects.needsGroup(node) then
		local existing = item:FindFirstChildOfClass("UICorner"); if existing then existing:Destroy() end
		corner(item,node.mask == "ellipse" and 0 or node.cornerRadius or theme.shape.corner,node.mask == "ellipse" and .5 or 0)
	end
	if UiEffects.needsContent(node) and not item:FindFirstChild("BuildKitUiContent") then
		local content = Instance.new("Frame"); content.Name = "BuildKitUiContent"; content.BackgroundTransparency = 1; content.BorderSizePixel = 0; content.Size = UDim2.fromScale(1,1); content.Active = false; content.ZIndex = item.ZIndex + 1
		for _, child in ipairs(item:GetChildren()) do
			if child:IsA("GuiObject") or child:IsA("UIListLayout") or child:IsA("UIGridLayout") or child:IsA("UIPadding") then child.Parent = content end
		end
		content.Parent = item
	end
	if node.textStroke then
		local text = item:FindFirstChild("BuildKitUiButtonText") or item
		local previous = text:FindFirstChild("BuildKitUiTextStroke"); if previous then previous:Destroy() end
		local stroke = Instance.new("UIStroke"); stroke.Name = "BuildKitUiTextStroke"; stroke.Color = color(node.textStroke.color,Color3.new(0,0,0)); stroke.Thickness = node.textStroke.thickness or 1; stroke.Transparency = 1 - (node.textStroke.opacity or 1); stroke.ApplyStrokeMode = Enum.ApplyStrokeMode.Contextual; stroke.Parent = text
	end
	local background = nil
	if drawable(node) then
		local previous = item:FindFirstChild("BuildKitUiVisuals"); if previous then previous:Destroy() end
		background = Instance.new("Frame"); background.Name = "BuildKitUiVisuals"; background.BackgroundTransparency = 1; background.BorderSizePixel = 0; background.Size = UDim2.fromScale(1,1); background.Active = false; background.ZIndex = item.ZIndex
		local padding = item:FindFirstChildOfClass("UIPadding")
		if padding then
			background.Position = UDim2.fromOffset(-padding.PaddingLeft.Offset,-padding.PaddingTop.Offset)
			background.Size = UDim2.new(1,padding.PaddingLeft.Offset+padding.PaddingRight.Offset,1,padding.PaddingTop.Offset+padding.PaddingBottom.Offset)
		end
		background.Parent = item
		item.BackgroundTransparency = 1
		item:SetAttribute("BuildKitUiBase_BackgroundTransparency",1)
		local gradient = item:FindFirstChildOfClass("UIGradient"); if gradient and node.type ~= "label" then gradient.Enabled = false end
		local stroke = item:FindFirstChildOfClass("UIStroke"); if stroke and stroke.Name ~= "BuildKitUiTextStroke" then stroke.Enabled = false end
	end
	context.background = background
	local restored = {}
	local function capture(target,property)
		if target then restored[#restored+1]={target,property,target[property]} end
	end
	capture(item,"BackgroundColor3")
	local textTarget = item:FindFirstChild("BuildKitUiButtonText") or item
	if textTarget:IsA("TextLabel") or textTarget:IsA("TextButton") or textTarget:IsA("TextBox") then capture(textTarget,"TextColor3") end
	capture(item:FindFirstChild("Fill"),"BackgroundColor3")
	capture(item:FindFirstChildOfClass("UICorner"),"CornerRadius")
	capture(item:FindFirstChildOfClass("UIGradient"),"Rotation")
	capture(item:FindFirstChildOfClass("UIStroke"),"Color"); capture(item:FindFirstChildOfClass("UIStroke"),"Thickness")
	local function remember(target,property)
		local key = "BuildKitUiBase_" .. property
		local base = target:GetAttribute(key)
		if base == nil then base = target[property]; target:SetAttribute(key,base) end
		context.original[#context.original + 1] = {target,property,base}
	end
	local originalTargets = item:GetDescendants(); table.insert(originalTargets,1,item)
	for _, target in ipairs(originalTargets) do
		if target:IsA("GuiObject") then
			remember(target,"BackgroundTransparency")
			if target:IsA("TextLabel") or target:IsA("TextButton") or target:IsA("TextBox") then remember(target,"TextTransparency") end
			if target:IsA("ImageLabel") or target:IsA("ImageButton") then remember(target,"ImageTransparency") end
		elseif target:IsA("UIStroke") then remember(target,"Transparency") end
	end
	function context.paint(values)
		values = values or {}
		if not background or not background.Parent then return end
		local originalBackground = background
		background = Instance.new("Frame")
		local staged = background
		local ok, failure = pcall(function()
		local size = item.AbsoluteSize;
	local width,height = math.max(1,size.X),math.max(1,size.Y)
		if size.X < 1 or size.Y < 1 then
			local w,h = string.match(node.size or "","^(%d+%.?%d*),(%d+%.?%d*)$"); width,height = tonumber(w) or 128,tonumber(h) or 128
		end
		local palette = theme.palette;
	local base = color(values.bg or node.bg,color(palette.surface))
		if node.type == "button" and not values.bg and not node.bg then base = color(palette[node.variant == "secondary" and "surfaceAlt" or node.variant == "danger" and "danger" or "accent"]) end
		local points = UiEffects.shapePoints(node.shape);
	local radius = values.cornerRadius or node.cornerRadius or theme.shape.corner or 0
		local opacity = 1 - (node.transparency or (node.type == "label" and 1 or 0))
		local gradient = node.gradient
		if gradient == nil and (node.type == "panel" or node.type == "grid" or node.type == "button" and node.variant ~= "ghost") then local low = 255 * (1 - (theme.effects.gradient or 0)); gradient = {colors={{255,255,255},{low,low,low}},rotation=theme.effects.gradientRotation or 90} end
		local angle = math.rad(values.gradientRotation or (type(gradient) == "table" and gradient.rotation or 0));
	local gx,gy = math.cos(angle),math.sin(angle)
		local function fillColor(x,y)
			if type(gradient) ~= "table" then return base end
			local t = math.clamp(.5 + (x/width-.5)*gx + (y/height-.5)*gy,0,1)
			local tint = color(gradient.colors[1]):Lerp(color(gradient.colors[2]),t)
			return Color3.new(base.R*tint.R,base.G*tint.G,base.B*tint.B)
		end
		local budget = 0
		local function consume(amount) budget += amount; expect(budget <= 8192,"visual exceeds 8192 native pieces; increase the texture tile size") end
		local texture = node.texture and copy(node.texture)
		if texture then texture.offset = values.textureOffset or texture.offset; if values.textureOpacity ~= nil then texture.opacity = values.textureOpacity end end
		local function textureRegion(parent,x,y,w,h)
			if not texture then return end
			local tw,th = (texture.size or {32,32})[1],(texture.size or {32,32})[2]
			local ox,oy = (texture.offset or {0,0})[1],(texture.offset or {0,0})[2]
			local tint = color(texture.tint);
	local alpha = texture.opacity or .2
			if texture.kind == "image" then
				consume(1);
	local image = Instance.new("ImageLabel"); image.Name = "Texture"; image.BackgroundTransparency = 1; image.BorderSizePixel = 0; image.Active = false; image.Image = string.match(texture.image,"^%d+$") and "rbxassetid://" .. texture.image or texture.image; image.ImageColor3 = tint; image.ImageTransparency = 1-alpha
				local fit = texture.fit or "tile"; image.ScaleType = fit == "tile" and Enum.ScaleType.Tile or fit == "fit" and Enum.ScaleType.Fit or fit == "crop" and Enum.ScaleType.Crop or Enum.ScaleType.Stretch
				image.TileSize = UDim2.fromOffset(tw,th)
				if fit == "tile" then ox,oy = ox % tw - tw,oy % th - th end
				image.Position = UDim2.fromOffset(ox-x,oy-y); image.Size = UDim2.fromOffset(width+(fit == "tile" and tw*2 or 0),height+(fit == "tile" and th*2 or 0)); image.Parent = parent; return
			end
			for row = math.floor((y-oy)/th),math.ceil((y+h-oy)/th)-1 do
	for column = math.floor((x-ox)/tw),math.ceil((x+w-ox)/tw)-1 do
				local tx,ty = column*tw+ox-x,row*th+oy-y
				consume(texture.kind == "studs" and 5 or texture.kind == "checker" and 2 or texture.kind == "stripes" and 2 or 1)
				if texture.kind == "checker" then frame(parent,tx,ty,tw/2,th/2,tint,alpha); frame(parent,tx+tw/2,ty+th/2,tw/2,th/2,tint,alpha)
				elseif texture.kind == "dots" then frame(parent,tx+tw/3,ty+th/3,tw/3,th/3,tint,alpha,math.min(tw,th)/6)
				elseif texture.kind == "diamonds" then local tile = frame(parent,tx+tw/2,ty+th/2,tw*.53,th*.53,tint,alpha); tile.AnchorPoint=Vector2.new(.5,.5); tile.Rotation=45
				elseif texture.kind == "stripes" then line(parent,tx-tw/2,ty+th,tx+tw/2,ty,tw/4,tint,alpha); line(parent,tx+tw/2,ty+th,tx+tw*1.5,ty,tw/4,tint,alpha)
				elseif texture.kind == "studs" then
					frame(parent,tx+tw/5,ty+th/5,tw*.6,th*.6,tint,alpha,math.min(tw,th)/12)
					line(parent,tx+tw/5,ty+th*.8,tx+tw/5,ty+th/5,2,Color3.new(1,1,1),alpha*.6); line(parent,tx+tw/5,ty+th/5,tx+tw*.8,ty+th/5,2,Color3.new(1,1,1),alpha*.6)
					line(parent,tx+tw/5,ty+th*.8,tx+tw*.8,ty+th*.8,2,Color3.new(0,0,0),alpha*.4); line(parent,tx+tw*.8,ty+th*.8,tx+tw*.8,ty+th/5,2,Color3.new(0,0,0),alpha*.4)
				end
			end end
		end
		local function solidShape(parent,tint,alpha,shadowOffset,expand)
			local ox,oy = shadowOffset[1]-expand,shadowOffset[2]-expand;
	local w,h = width+expand*2,height+expand*2
			if #points == 0 then consume(1); return frame(parent,ox,oy,w,h,tint,alpha,radius+expand) end
			-- ponytail: 128 scanlines bound native vector cost; use uploaded art for print-resolution silhouettes.
			for row = 0,127 do
				local py = (row+.5)/128*100;
	local intersections = {}
				for i,point in ipairs(points) do local other = points[i % #points + 1]; if (point[2] <= py and other[2] > py) or (other[2] <= py and point[2] > py) then intersections[#intersections+1] = point[1]+(py-point[2])/(other[2]-point[2])*(other[1]-point[1]) end end
				table.sort(intersections)
				for i = 1,#intersections-1,2 do consume(1); frame(parent,ox+intersections[i]/100*w,oy+row/128*h,(intersections[i+1]-intersections[i])/100*w,h/128+.1,tint,alpha) end
			end
		end
		if node.dropShadow then
			local shadow = node.dropShadow;
	local blur = shadow.blur or 4;
	local steps = math.max(1,math.min(6,math.ceil(blur/3)))
			for step = steps,1,-1 do solidShape(background,color(shadow.color,Color3.new(0,0,0)),(shadow.opacity or .4)/steps,shadow.offset or {0,4},blur*step/steps) end
		end
		if #points == 0 then
			local surface = frame(background,0,0,width,height,base,opacity,radius); surface.ClipsDescendants = true; consume(1)
			if type(gradient) == "table" then local component = Instance.new("UIGradient"); component.Color = ColorSequence.new(color(gradient.colors[1]),color(gradient.colors[2])); component.Rotation = math.deg(angle); component.Parent = surface end
			textureRegion(surface,0,0,width,height)
		else
			for row = 0,127 do
				local py = (row+.5)/128*100;
	local intersections = {}
				for i,point in ipairs(points) do local other = points[i % #points+1]; if (point[2] <= py and other[2] > py) or (other[2] <= py and point[2] > py) then intersections[#intersections+1] = point[1]+(py-point[2])/(other[2]-point[2])*(other[1]-point[1]) end end
				table.sort(intersections)
				for i = 1,#intersections-1,2 do
					local x,y,w,h = intersections[i]/100*width,row/128*height,(intersections[i+1]-intersections[i])/100*width,height/128+.1
					consume(1);
	local strip = frame(background,x,y,w,h,Color3.new(1,1,1),opacity); strip.ClipsDescendants = true
					local gradientLine = Instance.new("UIGradient"); gradientLine.Color = ColorSequence.new(fillColor(x,y),fillColor(x+w,y)); gradientLine.Parent = strip
					textureRegion(strip,x,y,w,h)
				end
			end
		end
		local thickness = values.strokeThickness or node.strokeThickness or theme.shape.stroke or 0
		local strokeColor = color(values.strokeColor or node.strokeColor,color(palette.stroke))
		if thickness > 0 then
			if #points == 0 then local border = frame(background,thickness/2,thickness/2,width-thickness,height-thickness,base,0,radius);
	local stroke = Instance.new("UIStroke"); stroke.Thickness=thickness; stroke.Color=strokeColor; stroke.Parent=border
			else for index,point in ipairs(points) do local other = points[index % #points+1]; consume(1); line(background,point[1]/100*width,point[2]/100*height,other[1]/100*width,other[2]/100*height,thickness,strokeColor,1) end end
		end
		if node.highlight then
			local light = node.highlight;
	local inset = light.thickness or 1;
	local border = frame(background,inset,inset,width-inset*2,height-inset*2,Color3.new(1,1,1),0,radius);
	local stroke = Instance.new("UIStroke"); stroke.Thickness=inset; stroke.Color=color(light.color); stroke.Transparency=1-(light.opacity or .5); stroke.Parent=border
		end
		end)
		background = originalBackground
		if ok then
			background:ClearAllChildren()
			for _, child in ipairs(staged:GetChildren()) do child.Parent = background end
		end
		staged:Destroy()
		if not ok then error(failure,0) end
	end
	function context.apply(values, painted)
		values = values or {}; context.values = values
		if values.offset then item.Position = context.position + UDim2.fromOffset(values.offset[1],values.offset[2]) end
		if values.size then item.Size = UDim2.fromOffset(values.size[1],values.size[2]) end
		item.Rotation = values.rotation or context.rotation
		local repaint = false
		for _, key in ipairs({"bg","strokeColor","strokeThickness","cornerRadius","textureOffset","textureOpacity","gradientRotation"}) do if values[key] ~= nil then repaint = true end end
		if repaint and not painted then context.paint(values) end
		if values.bg and not background then item.BackgroundColor3 = color(values.bg) end
		if values.color then
			local target = item:FindFirstChild("BuildKitUiButtonText") or item
			if target:IsA("TextLabel") or target:IsA("TextButton") or target:IsA("TextBox") then target.TextColor3 = color(values.color) end
			local fill = item:FindFirstChild("Fill"); if fill then fill.BackgroundColor3 = color(values.color) end
		end
		if values.cornerRadius ~= nil and not background then local component=item:FindFirstChildOfClass("UICorner"); if component then component.CornerRadius=UDim.new(0,values.cornerRadius) end end
		if values.strokeColor or values.strokeThickness then local stroke=item:FindFirstChildOfClass("UIStroke"); if stroke then if values.strokeColor then stroke.Color=color(values.strokeColor) end; if values.strokeThickness then stroke.Thickness=values.strokeThickness end end end
		if values.gradientRotation ~= nil then local component=item:FindFirstChildOfClass("UIGradient"); if component then component.Rotation=values.gradientRotation end end
		item:SetAttribute("BuildKitUiOpacity",values.opacity or node.opacity or 1)
		local targets = item:GetDescendants(); table.insert(targets,1,item)
		for _, target in ipairs(targets) do
			local alpha = 1;
	local ancestor = target
			while ancestor do alpha *= ancestor:GetAttribute("BuildKitUiOpacity") or 1; ancestor = ancestor.Parent end
			local function applyAlpha(property)
				local key = "BuildKitUiBase_" .. property;
	local base = target:GetAttribute(key)
				if base == nil then base=target[property]; target:SetAttribute(key,base) end
				target[property]=1-(1-base)*alpha
			end
			if target:IsA("GuiObject") then
				applyAlpha("BackgroundTransparency")
				if target:IsA("TextLabel") or target:IsA("TextButton") or target:IsA("TextBox") then applyAlpha("TextTransparency") end
				if target:IsA("ImageLabel") or target:IsA("ImageButton") then applyAlpha("ImageTransparency") end
			elseif target:IsA("UIStroke") then applyAlpha("Transparency") end
		end
	end
	function context.reset()
		item.Position = context.position; item.Size = context.size; item.Rotation = context.rotation
		for _, entry in ipairs(restored) do if entry[1].Parent then entry[1][entry[2]]=entry[3] end end
		context.paint({}); context.apply({})
	end
	context.paint({}); context.apply({})
	if background then context.connections[#context.connections+1]=item:GetPropertyChangedSignal("AbsoluteSize"):Connect(function() context.paint(context.values); context.apply(context.values,true) end) end
	context.connections[#context.connections+1]=item.Destroying:Connect(function() for _, connection in ipairs(context.connections) do connection:Disconnect() end; contexts[item]=nil end)
	return context
end

function UiEffects.sample(clip,time)
	local frames = clip.keyframes;
	local left,right = frames[1],frames[#frames]
	if time <= 0 then return copy(left.values) end
	if time >= right.time then return copy(right.values) end
	for index=2,#frames do if frames[index].time > time then left,right=frames[index-1],frames[index]; break end end
	local t = math.clamp((time-left.time)/(right.time-left.time),0,1)
	if clip.easing == "easeIn" then t=t*t elseif clip.easing == "easeOut" then t=1-(1-t)^2 elseif clip.easing == "easeInOut" then t=t<.5 and 2*t*t or 1-(-2*t+2)^2/2 end
	local values = {}
	for key,value in pairs(left.values) do if type(value) == "table" then local result={}; for index,item in ipairs(value) do result[index]=item+(right.values[key][index]-item)*t end; values[key]=result else values[key]=value+(right.values[key]-value)*t end end
	return values
end

function UiEffects.runtime(root,nodes,initialState,theme)
	local authored = UiEffects.validateTree(root,initialState);
	local contextsById = {};
	local active = {};
	local connections = {};
	local versions = {};
	local state=copy(initialState);
	local sequence=0;
	local disposed=false
	local hasAnimations=false
	for _,node in pairs(authored) do if node.animations and #node.animations > 0 then hasAnimations=true; break end end
	for id,node in pairs(authored) do if nodes[id] then contextsById[id]=UiEffects.decorate(nodes[id],node,theme) end end
	local controller = {}
	local function reduced()
		local ok,value=pcall(function() return game:GetService("GuiService").ReducedMotionEnabled end); return ok and value == true
	end
	local function visible(id)
		local item=nodes[id]; if not item or not item.Parent then return false end
		while item do if item:IsA("GuiObject") and (not item.Visible or item:GetAttribute("BuildKitUiClosing")) then return false end; item=item.Parent end
		return true
	end
	local function finish(entry,cancelled)
		if active[entry.key] ~= entry then return end; active[entry.key]=nil
		local context=contextsById[entry.id]; if context and context.reset and (cancelled or entry.clip.fill ~= "forwards") then context.reset() end
		if entry.done then entry.done() end
	end
	function controller.stop(id)
		local entries={}; for _,entry in pairs(active) do if not id or id == entry.id then entries[#entries+1]=entry end end
		for _,entry in ipairs(entries) do finish(entry,true) end
	end
	local function play(id,clip,done)
		local context=contextsById[id]; if not context or not context.apply then if done then done() end; return end
		local key=id .. "\0" .. clip.id; if active[key] then finish(active[key],true) end
		if reduced() then if clip.reducedMotion ~= "skip" and clip.fill == "forwards" then context.apply(UiEffects.sample(clip,clip.keyframes[#clip.keyframes].time)) end; if done then done() end; return end
		sequence+=1; active[key]={key=key,id=id,clip=clip,start=os.clock(),sequence=sequence,done=done}
		if not clip.delay or clip.delay == 0 then context.apply(UiEffects.sample(clip,0)) end
	end
	function controller.trigger(event,sourceId)
		if disposed then return end
		for id,node in pairs(authored) do
	for _,clip in ipairs(node.animations or {}) do if clip.trigger == event and (clip.sourceId or id) == sourceId and visible(id) then play(id,clip) end end end
	end
	function controller.setVisible(id,value)
		local item=nodes[id]; if not item then return end
		local was=item.Visible and not item:GetAttribute("BuildKitUiClosing")
		if was == value then return end
		versions[id]=(versions[id] or 0)+1;
	local version=versions[id];
	local affected={}
		for candidate,target in pairs(nodes) do if candidate == id or target:IsDescendantOf(item) then affected[#affected+1]=candidate end end
		if value then
			for _,candidate in ipairs(affected) do controller.stop(candidate) end
			item:SetAttribute("BuildKitUiClosing",nil); item.Visible=true
			for _,candidate in ipairs(affected) do controller.trigger("show",candidate) end
		else
			for _,candidate in ipairs(affected) do controller.stop(candidate) end
			local exits={}; for _,candidate in ipairs(affected) do if visible(candidate) then for _,clip in ipairs(authored[candidate].animations or {}) do if clip.trigger == "hide" then exits[#exits+1]={candidate,clip} end end end end
			item:SetAttribute("BuildKitUiClosing",true)
			local pending=#exits
			local function complete() pending-=1; if pending <= 0 and versions[id] == version then item.Visible=false; item:SetAttribute("BuildKitUiClosing",nil) end end
			if pending == 0 then complete() else for _,entry in ipairs(exits) do play(entry[1],entry[2],complete) end end
		end
	end
	function controller.updateState(nextState)
		for id,node in pairs(authored) do
	for _,clip in ipairs(node.animations or {}) do
			if clip.trigger == "state" and state[clip.stateKey] ~= nextState[clip.stateKey] and (clip.stateValue == nil or clip.stateValue == nextState[clip.stateKey]) and visible(id) then play(id,clip) end
		end end
		state=copy(nextState)
	end
	function controller.destroy()
		if disposed then return end; disposed=true; controller.stop(); for _,connection in ipairs(connections) do connection:Disconnect() end
	end
	if not hasAnimations then return controller end
	connections[#connections+1]=game:GetService("RunService").Heartbeat:Connect(function()
		if disposed then return end
		if reduced() then controller.stop(); return end
		local entries={}; for _,entry in pairs(active) do entries[#entries+1]=entry end; table.sort(entries,function(a,b) return a.sequence < b.sequence end)
		local samples={};
	local now=os.clock()
		for _,entry in ipairs(entries) do
			local elapsed=now-entry.start-(entry.clip.delay or 0)
			if elapsed >= 0 then
				local duration=entry.clip.keyframes[#entry.clip.keyframes].time;
	local repeats=entry.clip["repeat"] or 0
				local done=repeats ~= -1 and elapsed >= duration*(repeats+1);
	local cycle=done and repeats or math.floor(elapsed/duration);
	local time=done and duration or elapsed%duration
				if entry.clip.direction == "alternate" and cycle%2 == 1 then time=duration-time end
				local values=UiEffects.sample(entry.clip,time)
				if done then finish(entry,false); if entry.clip.fill == "forwards" then contextsById[entry.id].apply(values) end
				else samples[entry.id]=samples[entry.id] or {}; for key,value in pairs(values) do samples[entry.id][key]=value end end
			end
		end
		for id,values in pairs(samples) do contextsById[id].apply(values) end
	end)
	for id,item in pairs(nodes) do
		connections[#connections+1]=item.MouseEnter:Connect(function() controller.trigger("hover",id) end)
		connections[#connections+1]=item.SelectionGained:Connect(function() controller.trigger("hover",id) end)
		local function stopHover() for target,node in pairs(authored) do
	for _,clip in ipairs(node.animations or {}) do if clip.trigger == "hover" and (clip.sourceId or target) == id then local entry=active[target .. "\0" .. clip.id]; if entry then finish(entry,true) elseif clip.fill == "forwards" and contextsById[target].reset then contextsById[target].reset() end end end end end
		connections[#connections+1]=item.MouseLeave:Connect(stopHover); connections[#connections+1]=item.SelectionLost:Connect(stopHover)
		connections[#connections+1]=item.InputBegan:Connect(function(input) if input.UserInputType == Enum.UserInputType.MouseButton1 or input.UserInputType == Enum.UserInputType.Touch or input.KeyCode == Enum.KeyCode.ButtonA or input.KeyCode == Enum.KeyCode.Return or input.KeyCode == Enum.KeyCode.Space then controller.trigger("press",id) end end)
		if item:IsA("GuiButton") then connections[#connections+1]=item.Activated:Connect(function() if visible(id) then controller.trigger("action",id) end end) end
		controller.trigger("mount",id); controller.trigger("show",id)
	end
	return controller
end

--#region exports
return {
	element = UiEffects.element,
	visible = UiEffects.visible,
	shapePoints = UiEffects.shapePoints,
	validateNode = UiEffects.validateNode,
	validateTree = UiEffects.validateTree,
	needsContent = UiEffects.needsContent,
	needsGroup = UiEffects.needsGroup,
	decorate = UiEffects.decorate,
	sample = UiEffects.sample,
	runtime = UiEffects.runtime,
}
