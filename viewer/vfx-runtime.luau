--!nocheck
-- Shared native runtime used by Studio insertion and exported client modules.
local RunService = game:GetService("RunService")
local Runtime = {}
local function vec(v) return Vector3.new(v[1], v[2], v[3]) end
local function rgb(v) return Color3.fromRGB(v[1], v[2], v[3]) end
local function sample(keys, t, color)
	local a, b = keys[1], keys[#keys]
	for i = 2, #keys do if t <= keys[i].time then a, b = keys[i - 1], keys[i]; break end end
	local u = b.time == a.time and 0 or math.clamp((t - a.time) / (b.time - a.time), 0, 1)
	return color and rgb(a.color):Lerp(rgb(b.color), u) or a.value + (b.value - a.value) * u
end
local function numberSequence(keys)
	local result = {}; for _, k in ipairs(keys) do table.insert(result, NumberSequenceKeypoint.new(k.time, k.value)) end
	return NumberSequence.new(result)
end
local function colorSequence(keys)
	local result = {}; for _, k in ipairs(keys) do table.insert(result, ColorSequenceKeypoint.new(k.time, rgb(k.color))) end
	return ColorSequence.new(result)
end
local function motion(layer, time)
	local t = math.clamp(time - layer.start, 0, layer.duration)
	if layer.motion == "line" then return vec(layer.travel) * (t / layer.duration) end
	if layer.motion == "orbit" then local a = t * layer.motionSpeed; return Vector3.new(layer.travel[1] * (math.cos(a) - 1), layer.travel[2] * math.sin(a), layer.travel[3] * math.sin(a)) end
	return Vector3.zero
end
local function angles(v) return CFrame.Angles(math.rad(v[1]), math.rad(v[2]), math.rad(v[3])) end
local function part(parent, name, size)
	local p = Instance.new("Part"); p.Name = name; p.Anchored = true; p.CanCollide = false; p.CanTouch = false; p.CanQuery = false; p.CastShadow = false; p.Size = size; p.Transparency = 1; p.Parent = parent; return p
end
local function attachment(host, cf)
	local a = Instance.new("Attachment"); a.CFrame = cf; a.Parent = host; return a
end
local function texture(value)
	if value == "" or value:match("^rbxassetid://%d+$") or value == "rbxasset://textures/particles/sparkles_main.dds" or value == "rbxasset://textures/particles/smoke_main.dds" or value == "rbxasset://textures/particles/fire_main.dds" then return value end
	error("Unsupported native VFX texture")
end
local function triangle(parent, a, b, c, pieces)
	local ab, ac, bc = b - a, c - a, c - b
	if ab:Dot(ab) > ac:Dot(ac) and ab:Dot(ab) > bc:Dot(bc) then c, a = a, c
	elseif ac:Dot(ac) > bc:Dot(bc) then a, b = b, a end
	ab, ac, bc = b - a, c - a, c - b
	if ac:Cross(ab).Magnitude < 0.00001 then return end
	local right = ac:Cross(ab).Unit; local up = bc:Cross(right).Unit; local back = bc.Unit; local height = math.abs(ab:Dot(up))
	for _, item in ipairs({ { (a + b) / 2, right, up, back, math.abs(ab:Dot(back)) }, { (a + c) / 2, -right, up, -back, math.abs(ac:Dot(back)) } }) do
		if item[5] > 0.00001 then
			local p = Instance.new("WedgePart"); p.Anchored = true; p.CanCollide = false; p.CanTouch = false; p.CanQuery = false; p.CastShadow = false; p.Material = Enum.Material.Neon; p.Transparency = 1; p.Parent = parent
			table.insert(pieces, { object = p, size = Vector3.new(.015, height, item[5]), cf = CFrame.fromMatrix(item[1], item[2], item[3], item[4]) })
		end
	end
end
local function shape(record)
	local e, host = record.layer.effect, record.host; local d = vec(e.dimensions)
	if e.shape == "ring" or e.shape == "slash" then
		local previous
		for i = 0, 48 do
			local t = i / 48; local a = t * math.rad(e.arc); local taper = e.shape == "slash" and math.sin(math.pi * t) or 1
			local radial = Vector3.new(math.cos(a) * d.X, math.sin(a) * d.Y, 0)
			local pos = radial * (.5 - e.thickness * taper / 2)
			local normal = Vector3.zAxis; local up = radial.Unit; local right = up:Cross(normal).Unit
			local cf = CFrame.fromMatrix(pos, right, up, normal); local at = attachment(host, cf)
			table.insert(record.attachments, { object = at, cf = cf })
			local width = math.max(.001, radial.Magnitude * e.thickness * taper)
			if previous then
				local beam = Instance.new("Beam"); beam.Attachment0 = previous.object; beam.Attachment1 = at; beam.FaceCamera = false; beam.Width0 = previous.width; beam.Width1 = width; beam.Segments = 1; beam.LightEmission = e.lightEmission; beam.Brightness = e.brightness; beam.Texture = texture(e.texture); beam.Enabled = false; beam.Parent = host
				table.insert(record.beams, { object = beam, width0 = previous.width, width1 = width })
			end
			previous = { object = at, width = width }
		end
	elseif e.shape == "dome" then
		-- ponytail: bounded faceted hemisphere, no mesh upload or EditableMesh permissions required.
		local function point(ring, segment) local phi = ring / 8 * math.pi / 2; local theta = segment / 24 * math.pi * 2; return Vector3.new(math.sin(phi) * math.cos(theta) * d.X / 2, math.cos(phi) * d.Y / 2, math.sin(phi) * math.sin(theta) * d.Z / 2) end
		for ring = 0, 7 do for segment = 0, 23 do
			local a, b, c, f = point(ring, segment), point(ring + 1, segment), point(ring + 1, segment + 1), point(ring, segment + 1)
			triangle(host, a, b, c, record.pieces); triangle(host, a, c, f, record.pieces)
		end end
	else
		local p = part(host, e.shape, d); p.Material = e.lightEmission > .5 and Enum.Material.Neon or Enum.Material.SmoothPlastic
		local cf = CFrame.identity
		if e.shape == "sphere" then p.Shape = Enum.PartType.Ball
		elseif e.shape == "cylinder" then p.Shape = Enum.PartType.Cylinder; d = Vector3.new(d.Y, d.X, d.Z); cf = CFrame.Angles(0, 0, math.pi / 2) end
		table.insert(record.pieces, { object = p, size = d, cf = cf })
	end
end

function Runtime.build(project, parent)
	assert(type(project) == "table" and project.version == 2 and type(project.layers) == "table" and #project.layers >= 1 and #project.layers <= 16, "Invalid VFX project")
	assert(type(project.duration) == "number" and project.duration > 0 and project.duration <= 60, "Invalid VFX duration")
	assert(typeof(parent) == "Instance", "VFX parent must be an Instance")
	local root = Instance.new("Model"); root.Name = project.name; local records = {}
	local ok, err = pcall(function()
		for _, layer in ipairs(project.layers) do
			local e = layer.effect; local host = part(root, e.name, Vector3.new(.1, .1, .1)); local record = { layer = layer, host = host, pieces = {}, beams = {}, attachments = {} }; table.insert(records, record)
			host:SetAttribute("VfxLayerId", layer.id); host:SetAttribute("EmitDelay", layer.start); host:SetAttribute("EmitDuration", layer.duration); host:SetAttribute("EmitCount", layer.emitCount)
			if e.kind == "emitter" or e.kind == "beam" or e.kind == "trail" then
				local a0, a1 = attachment(host, CFrame.identity), attachment(host, CFrame.new(vec(e.attachment1) - vec(e.attachment0)))
				local fx = Instance.new(e.kind == "emitter" and "ParticleEmitter" or e.kind == "beam" and "Beam" or "Trail"); fx.Parent = host; record.effect = fx
				fx.Name = e.name; fx.Color = colorSequence(e.colors); fx.Transparency = numberSequence(e.transparency); fx.Texture = texture(e.texture); fx.LightEmission = e.lightEmission; fx.LightInfluence = 0; fx.Enabled = false
				if e.kind == "emitter" then
					fx.Parent = a0; fx.Rate = e.rate; fx.Lifetime = NumberRange.new(unpack(e.lifetime)); fx.Speed = NumberRange.new(unpack(e.speed)); fx.Size = numberSequence(e.size); fx.EmissionDirection = Enum.NormalId[e.direction]; fx.SpreadAngle = Vector2.new(unpack(e.spread)); fx.Acceleration = vec(e.acceleration); fx.Drag = e.drag; fx.Rotation = NumberRange.new(unpack(e.rotation)); fx.RotSpeed = NumberRange.new(unpack(e.rotSpeed)); fx.LockedToPart = e.lockedToPart; fx.Brightness = e.brightness
				else
					fx.Attachment0 = a0; fx.Attachment1 = a1; fx.FaceCamera = true
					if e.kind == "beam" then fx.Width0 = e.width; fx.Width1 = e.width1; fx.CurveSize0 = e.curve0; fx.CurveSize1 = e.curve1; fx.TextureSpeed = e.textureSpeed; fx.TextureLength = e.textureLength; fx.Segments = 32; fx.Brightness = e.brightness
					else fx.WidthScale = NumberSequence.new(math.min(1, e.width)); fx.Lifetime = e.lifetime[2]; fx.TextureLength = e.textureLength end
				end
			elseif e.kind == "shape" then shape(record)
			elseif e.kind == "light" then local light = Instance.new("PointLight"); light.Range = e.lightRange; light.Enabled = false; light.Parent = host; record.light = light
			elseif e.kind ~= "screen" then error("Unsupported VFX kind") end
		end
		assert(#root:GetDescendants() <= 16000, "Native VFX instance budget exceeded")
		root.Parent = parent
	end)
	if not ok then root:Destroy(); error(err) end
	return root, records
end

function Runtime.sample(records, time, origin, previous)
	for _, record in ipairs(records) do
		local layer = record.layer; local e = layer.effect; local age = time - layer.start; local t = math.clamp(age / layer.duration, 0, 1)
		local active = layer.enabled and age >= 0 and age < layer.duration
		local spin = layer.spin or { 0, 0, 0 }; local rotation = {}; for i = 1, 3 do rotation[i] = layer.orientation[i] + spin[i] * math.max(0, age) end
		local cf = origin * CFrame.new(vec(e.attachment0) + motion(layer, time)) * angles(rotation); record.host.CFrame = cf
		if record.effect then
			record.effect.Enabled = active and (e.kind ~= "emitter" or layer.mode == "continuous")
			if e.kind == "emitter" and layer.mode == "burst" and layer.enabled and previous < layer.start and time >= layer.start then record.effect:Emit(layer.emitCount) end
		end
		local color = sample(e.colors, t, true); local transparency = active and sample(e.transparency, t, false) or 1
		local scale = layer.scale and sample(layer.scale, t, false) or 1; scale = math.max(.0001, scale)
		for _, piece in ipairs(record.pieces) do local pos = piece.cf.Position; piece.object.CFrame = cf * CFrame.new(pos * scale) * piece.cf.Rotation; piece.object.Size = piece.size * scale; piece.object.Color = color; piece.object.Transparency = transparency end
		for _, at in ipairs(record.attachments) do at.object.CFrame = CFrame.new(at.cf.Position * scale) * at.cf.Rotation end
		for _, beam in ipairs(record.beams) do beam.object.Enabled = active; beam.object.Width0 = beam.width0 * scale; beam.object.Width1 = beam.width1 * scale; beam.object.Color = ColorSequence.new(color); beam.object.Transparency = NumberSequence.new(transparency) end
		if record.light then record.light.Enabled = active; record.light.Color = color; record.light.Brightness = e.brightness * (1 - transparency) end
		if record.screen then record.screen.BackgroundColor3 = color; record.screen.BackgroundTransparency = transparency; record.screen.Visible = active end
	end
end

function Runtime.play(project, parent, origin, options)
	assert(RunService:IsClient(), "VFX playback must run on the client")
	options = options or {}; parent = parent or workspace; origin = origin or CFrame.identity
	local root, records = Runtime.build(project, parent); local extras = {}; local connection; local stopped = false
	local function stop()
		if stopped then return end; stopped = true; if connection then connection:Disconnect() end
		for _, instance in ipairs(extras) do instance:Destroy() end; root:Destroy()
	end
	local ok, err = pcall(function()
		local camera = workspace.CurrentCamera
		if project.bloom and project.bloom.strength > 0 and camera then local bloom = Instance.new("BloomEffect"); bloom.Name = "BuildKitVfxGlow"; bloom.Intensity = project.bloom.strength; bloom.Size = 8 + project.bloom.radius * 48; bloom.Threshold = project.bloom.threshold; bloom.Parent = camera; table.insert(extras, bloom) end
		for _, record in ipairs(records) do if record.layer.effect.kind == "screen" then
			local gui = Instance.new("ScreenGui"); table.insert(extras, gui); gui.Name = "BuildKitVfxScreen"; gui.IgnoreGuiInset = true; gui.ResetOnSpawn = false; gui.DisplayOrder = 100; gui.Parent = game:GetService("Players").LocalPlayer:WaitForChild("PlayerGui")
			local frame = Instance.new("Frame"); frame.Size = UDim2.fromScale(1, 1); frame.BorderSizePixel = 0; frame.BackgroundTransparency = 1; frame.Parent = gui; record.screen = frame
			if record.layer.effect.screenMode == "vignette" then
				-- Native gradient approximation stays local; never edits the game's Lighting or camera properties.
				local gradient = Instance.new("UIGradient"); gradient.Transparency = NumberSequence.new({ NumberSequenceKeypoint.new(0, 0), NumberSequenceKeypoint.new(.25, .8), NumberSequenceKeypoint.new(.5, 1), NumberSequenceKeypoint.new(.75, .8), NumberSequenceKeypoint.new(1, 0) }); gradient.Parent = frame
			end
		end end
		local elapsed, previous, cycle = 0, -0.000001, 0
		local looping = options.looping; if looping == nil then looping = project.looping end
		local function originNow() local cf = type(origin) == "function" and origin() or origin; assert(typeof(cf) == "CFrame", "VFX origin must resolve to a CFrame"); return cf end
		local initial = options.clock and options.clock() or 0
		assert(type(initial) == "number" and initial == initial and initial >= 0 and initial <= project.duration, "Invalid VFX clock")
		Runtime.sample(records, initial, originNow(), previous); previous = initial
		connection = RunService.Heartbeat:Connect(function(dt)
			if stopped then return end
			local success, failure = pcall(function()
				if not root.Parent then stop(); return end
				elapsed = options.clock and options.clock() or elapsed + dt
				if type(elapsed) ~= "number" or elapsed ~= elapsed or elapsed < 0 or elapsed == math.huge then stop(); return end
				local nextCycle = math.floor(elapsed / project.duration)
				if not looping and elapsed >= project.duration then stop(); return end
				local time = looping and elapsed % project.duration or elapsed
				if nextCycle ~= cycle then for _, record in ipairs(records) do if record.effect and (record.effect:IsA("ParticleEmitter") or record.effect:IsA("Trail")) then record.effect:Clear() end end; previous = -0.000001; cycle = nextCycle end
				Runtime.sample(records, time, originNow(), previous); previous = time
			end)
			if not success then stop(); warn("BuildKit VFX stopped: " .. tostring(failure)) end
		end)
	end)
	if not ok then stop(); error(err) end
	return { root = root, stop = stop, isPlaying = function() return not stopped end }
end
return Runtime
