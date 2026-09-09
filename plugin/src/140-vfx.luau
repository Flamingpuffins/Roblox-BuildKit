--!nocheck
-- VFX insertion: the Node-side contract stays JSON-safe; this module owns the
-- Roblox-only NumberRange/NumberSequence/ColorSequence conversion.
local Core = require(script.Parent.Core)
local VfxRuntime = require(script.Parent.VfxRuntime)
local handlers = require(script.Parent.Handlers).handlers
local recorded = Core.recorded

local MAX_EFFECTS = 16
local MAX_KEYS = 32
local MAX_NAME = 80
local MAX_TEXTURE = 512

local function finite(value, label)
	local number = tonumber(value)
	if not number or number ~= number or number == math.huge or number == -math.huge then error(label .. " must be finite") end
	return number
end

local function bounded(value, label, low, high)
	local number = finite(value, label)
	if number < low or number > high then error(label .. " must be between " .. low .. " and " .. high) end
	return number
end

local function point(value, label)
	if type(value) ~= "table" or #value ~= 3 then error(label .. " must be [x,y,z]") end
	return Vector3.new(finite(value[1], label .. ".x"), finite(value[2], label .. ".y"), finite(value[3], label .. ".z"))
end

local function range(value, label, high)
	if type(value) ~= "table" or #value ~= 2 then error(label .. " must be [min,max]") end
	local a, b = bounded(value[1], label .. ".min", 0, high), bounded(value[2], label .. ".max", 0, high)
	if a > b then error(label .. ".min must not exceed max") end
	return NumberRange.new(a, b)
end

local function keys(value, label, converter)
	if type(value) ~= "table" or #value < 1 or #value > MAX_KEYS then error(label .. " must contain 1-" .. MAX_KEYS .. " keys") end
	local result = {}
	local previous = -1
	for index, item in ipairs(value) do
		if type(item) ~= "table" then error(label .. "[" .. index .. "] must be an object") end
		local time = bounded(item.time, label .. "[" .. index .. "].time", 0, 1)
		if time < previous then error(label .. " times must be sorted") end
		previous = time
		result[index] = converter(item, time, label .. "[" .. index .. ".value")
	end
	return result
end

local function numberSequence(value, label, high)
	return NumberSequence.new(keys(value, label, function(item, time, valueLabel)
		return NumberSequenceKeypoint.new(time, bounded(item.value, valueLabel, 0, high or 1))
	end))
end

local function colorSequence(value, label)
	return ColorSequence.new(keys(value, label, function(item, time, valueLabel)
		local rgb = item.color
		if type(rgb) ~= "table" or #rgb ~= 3 then error(valueLabel .. ".color must be [r,g,b]") end
		return ColorSequenceKeypoint.new(time, Color3.fromRGB(
			bounded(rgb[1], valueLabel .. ".r", 0, 255),
			bounded(rgb[2], valueLabel .. ".g", 0, 255),
			bounded(rgb[3], valueLabel .. ".b", 0, 255)
		))
	end))
end

local function text(value, label, maxLength, required)
	if type(value) ~= "string" or #value == 0 or #value > maxLength then error(label .. " must be a non-empty string of at most " .. maxLength .. " characters") end
	return value
end

local function texture(value)
	if value == nil or value == "" then return "" end
	local result = text(value, "Texture", MAX_TEXTURE, false)
	if not result:match("^rbxassetid://%d+$") then error("Texture must be an rbxassetid:// number") end
	return result
end

local function childPath(root, value)
	if value == nil or value == "" then return root end
	if value == "Workspace" or value == "workspace" or value == "game.Workspace" then return root end
	value = tostring(value):gsub("^game%.Workspace%.", ""):gsub("^Workspace%.", ""):gsub("^workspace%.", "")
	local current = root
	for segment in tostring(value):gmatch("[^%.]+") do
		if segment == "" or #segment > 120 or segment:find("[^%w_ %-]" ) then error("parent contains an invalid path segment") end
		current = current:FindFirstChild(segment)
		if not current then error("parent not found: " .. tostring(value)) end
	end
	return current
end

local function validateRequest(args)
	if type(args) ~= "table" or args.version ~= 1 then error("vfx_insert requires contract version 1") end
	local name = text(args.name, "name", MAX_NAME, true)
	if type(args.effects) ~= "table" or #args.effects < 1 or #args.effects > MAX_EFFECTS then error("effects must contain 1-" .. MAX_EFFECTS .. " entries") end
	local target = childPath(workspace, args.parent)
	if not target:IsA("Model") and not target:IsA("Folder") and not target:IsA("BasePart") then error("parent must resolve to a Model, Folder, or BasePart") end
	return name, target
end

local function attachHost(root, position, label)
	local host = Instance.new("Part")
	host.Name = label
	host.Size = Vector3.new(0.2, 0.2, 0.2)
	host.Transparency = 1
	host.CanCollide = false
	host.CanTouch = false
	host.CanQuery = false
	host.Anchored = true
	host.Position = position
	host.Parent = root
	return host
end

local function addEffect(root, raw, index)
	if type(raw) ~= "table" then error("effects[" .. index .. "] must be an object") end
	local className = raw.className
	if className ~= "ParticleEmitter" and className ~= "Beam" and className ~= "Trail" then error("effects[" .. index .. "].className is unsupported") end
	local properties = raw.properties
	if type(properties) ~= "table" then error("effects[" .. index .. "].properties is required") end
	local attachments = raw.attachments
	if type(attachments) ~= "table" or attachments.a0 == nil or attachments.a1 == nil then error("effects[" .. index .. "].attachments.a0/a1 are required") end
	local a0, a1 = point(attachments.a0, "effects[" .. index .. ".attachments.a0"), point(attachments.a1, "effects[" .. index .. ".attachments.a1")
	local host = attachHost(root, a0, "VfxHost" .. index)
	local attachment0 = Instance.new("Attachment")
	attachment0.Name = "Attachment0"
	attachment0.Position = Vector3.zero
	attachment0.Parent = host
	local attachment1 = Instance.new("Attachment")
	attachment1.Name = "Attachment1"
	attachment1.Position = a1 - a0
	attachment1.Parent = host
	local effect = Instance.new(className)
	effect.Parent = host -- Keep failures owned by the unparented root's cleanup.
	effect.Name = text(raw.name or className, "effects[" .. index .. "].name", MAX_NAME, true)
	if className == "ParticleEmitter" then
		effect.Rate = bounded(properties.Rate, "Rate", 0, 10000)
		effect.Lifetime = range(properties.Lifetime, "Lifetime", 60)
		effect.Speed = range(properties.Speed, "Speed", 500)
		effect.Size = numberSequence(properties.Size, "Size", 100)
		effect.Transparency = numberSequence(properties.Transparency, "Transparency")
		effect.Color = colorSequence(properties.Color, "Color")
		effect.Texture = texture(properties.Texture)
		effect.Parent = attachment0
	elseif className == "Beam" then
		effect.Width0 = bounded(properties.Width0, "Width0", 0.001, 100)
		effect.Width1 = bounded(properties.Width1, "Width1", 0.001, 100)
		effect.Transparency = numberSequence(properties.Transparency, "Transparency")
		effect.Color = colorSequence(properties.Color, "Color")
		effect.Texture = texture(properties.Texture)
		effect.Attachment0 = attachment0
		effect.Attachment1 = attachment1
		effect.Parent = host
	else
		effect.WidthScale = numberSequence(properties.WidthScale, "WidthScale", 100)
		effect.Lifetime = bounded(properties.Lifetime, "Lifetime", 0, 60)
		effect.Transparency = numberSequence(properties.Transparency, "Transparency")
		effect.Color = colorSequence(properties.Color, "Color")
		effect.Texture = texture(properties.Texture)
		effect.Attachment0 = attachment0
		effect.Attachment1 = attachment1
		effect.Parent = host
	end
	return effect
end

function handlers.vfx_insert(args)
	return recorded("BuildKit insert VFX", function()
		if type(args) == "table" and args.version == 2 then
			local target = childPath(workspace, args.parent)
			if not target:IsA("Model") and not target:IsA("Folder") and not target:IsA("BasePart") then error("parent must be a Model, Folder or BasePart") end
			local project = args.project
			local json = game:GetService("HttpService"):JSONEncode(project)
			if #json > 1024 * 1024 then error("VFX project exceeds 1 MiB") end
			local runtimeModule = script.Parent.VfxRuntime
			local root, records = VfxRuntime.build(project, target)
			local ok, result = pcall(function()
				local equals = "="; while json:find("]" .. equals .. "]", 1, true) do equals ..= "=" end
				local player = Instance.new("ModuleScript"); player.Name = "VfxPlayer"
				player.Source = "local Runtime = (function()\n" .. runtimeModule.Source .. "\nend)()\nlocal project = game:GetService(\"HttpService\"):JSONDecode([" .. equals .. "[" .. json .. "]" .. equals .. "])\nreturn {project=project,play=function(parent,origin,options) return Runtime.play(project,parent,origin,options) end}"
				player.Parent = root
				root:SetAttribute("BuildKitVfxVersion", 2)
				root:SetAttribute("BuildKitVfxProject", json)
				-- Static authoring preview. Playback stays explicit through VfxPlayer.play().
				VfxRuntime.sample(records, math.min(project.duration * .3, 1), CFrame.identity, math.huge)
				for _, record in ipairs(records) do if record.effect then record.effect.Enabled = false end end
				return { name = root.Name, parent = root:GetFullName(), effects = #records, runtime = player:GetFullName(), note = "Require VfxPlayer from a LocalScript and call play(parent, origin); no gameplay or auto-play script was added" }
			end)
			if not ok then root:Destroy(); error(result) end
			return result
		end
		local name, target = validateRequest(args)
		local root = Instance.new("Model")
		root.Name = name
		local ok, result = pcall(function()
			local effects = {}
			for index, raw in ipairs(args.effects) do effects[index] = addEffect(root, raw, index) end
			root.Parent = target
			return { name = root.Name, parent = root:GetFullName(), effects = #effects }
		end)
		if not ok then root:Destroy(); error(result) end
		return result
	end)
end

return true
