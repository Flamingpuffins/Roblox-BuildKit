--!nocheck
-- Animation authoring bridge handler. Parent registration is intentionally explicit:
-- local Animation = require(script.Parent.Animation)
-- handlers.animation_apply = Animation.apply
local Core = require(script.Parent.Core)
local Geometry = require(script.Parent.Geometry)

local Animation = {}
local recorded = Core.recorded
local findInst = Geometry.findInst

local RIGS = {
	R6 = { HumanoidRootPart = true, Torso = true, Head = true, ["Left Arm"] = true, ["Right Arm"] = true, ["Left Leg"] = true, ["Right Leg"] = true },
	R15 = {
		HumanoidRootPart = true, LowerTorso = true, UpperTorso = true, Head = true,
		LeftUpperArm = true, LeftLowerArm = true, LeftHand = true,
		RightUpperArm = true, RightLowerArm = true, RightHand = true,
		LeftUpperLeg = true, LeftLowerLeg = true, LeftFoot = true,
		RightUpperLeg = true, RightLowerLeg = true, RightFoot = true,
	},
}

local function finite(value, label)
	if type(value) ~= "number" or value ~= value or value == math.huge or value == -math.huge then
		error(label .. " must be finite")
	end
	return value
end

local function vector(value, label)
	if type(value) ~= "table" or #value ~= 3 then error(label .. " must be [x,y,z]") end
	return Vector3.new(finite(value[1], label .. "[1]"), finite(value[2], label .. "[2]"), finite(value[3], label .. "[3]"))
end

local function resolveParent(value)
	if type(value) ~= "string" or #value < 1 or #value > 512 or string.find(value, "[%c]") then error("animation parent must be a printable DataModel path") end
	local parent = findInst(value)
	if not parent then error("animation parent not found: " .. value) end
	return parent
end

local function enumValue(enum, value, label)
	if type(value) ~= "string" then error(label .. " must be a string") end
	local ok, result = pcall(function() return enum[value] end)
	if not ok or result == nil then error("unknown " .. label .. ": " .. value) end
	return result
end

local function buildPose(node, rig, parent, budget, depth)
	if depth > 16 or budget.remaining <= 0 then error("animation pose budget exceeded") end
	budget.remaining -= 1
	if type(node) ~= "table" or node.className ~= "Pose" or type(node.name) ~= "string" then error("invalid Pose node") end
	if not RIGS[rig][node.name] then error("unknown " .. rig .. " joint: " .. node.name) end
	local props = node.properties or {}
	local cframe = props.CFrame or {}
	local position = vector(cframe.position, node.name .. ".CFrame.position")
	local rotation = vector(cframe.rotation, node.name .. ".CFrame.rotation")
	local pose = Instance.new("Pose")
	pose.Parent = parent
	pose.Name = node.name
	pose.CFrame = CFrame.new(position) * CFrame.Angles(rotation.X, rotation.Y, rotation.Z)
	pose.EasingStyle = enumValue(Enum.PoseEasingStyle, props.EasingStyle or "Linear", "PoseEasingStyle")
	pose.EasingDirection = enumValue(Enum.PoseEasingDirection, props.EasingDirection or "Out", "PoseEasingDirection")
	pose.Weight = math.clamp(finite(props.Weight or 1, "Pose.Weight"), 0, 1)
	local children = node.children or {}
	if type(children) ~= "table" then error(node.name .. ".children must be an array") end
	for _, child in ipairs(children) do buildPose(child, rig, pose, budget, depth + 1) end
	return pose
end

local function buildSequence(args, budget)
	if type(args) ~= "table" then error("animation_apply args must be a table") end
	local sequenceData = args.sequence
	if type(sequenceData) ~= "table" or sequenceData.className ~= "KeyframeSequence" then error("animation_apply requires a KeyframeSequence") end
	local rig = args.rig or sequenceData.properties and sequenceData.properties.Rig or "R15"
	if not RIGS[rig] then error("animation rig must be R6 or R15") end
	local properties = sequenceData.properties or {}
	local name = sequenceData.name or properties.Name
	if type(name) ~= "string" or #name < 1 or #name > 120 or string.find(name, "[%c]") then error("animation name must be printable and 1-120 characters") end
	local frames = sequenceData.children
	if type(frames) ~= "table" or #frames < 1 or #frames > 50000 then error("animation needs 1-50000 baked keyframes") end
	local created
	local ok, failure = pcall(function()
		created = Instance.new("KeyframeSequence")
		created.Name = name
		created.Loop = properties.Loop == true or properties.Looping == true
		created.Priority = enumValue(Enum.AnimationPriority, properties.Priority or "Action", "AnimationPriority")
		local previous = -1
		for index, frame in ipairs(frames) do
			if type(frame) ~= "table" or frame.className ~= "Keyframe" then error("invalid Keyframe " .. index) end
			local time = finite(frame.properties and frame.properties.Time, "Keyframe.Time")
			if time < 0 or time < previous then error("keyframe times must be ordered and non-negative") end
			previous = time
			local keyframe = Instance.new("Keyframe")
			keyframe.Name = frame.name or ("Keyframe_" .. tostring(time))
			keyframe.Time = time
			keyframe.Parent = created
			for _, poseNode in ipairs(frame.children or {}) do
				if poseNode.className == "KeyframeMarker" then
					local value = poseNode.properties and poseNode.properties.Value
					if type(value) ~= "string" or #value > 8000 then error("invalid keyframe comment") end
					local marker = Instance.new("KeyframeMarker")
					marker.Name = poseNode.name
					marker.Value = value
					marker.Parent = keyframe
				else buildPose(poseNode, rig, keyframe, budget, 1) end
			end
		end
	end)
	if not ok then
		if created then created:Destroy() end
		error(failure)
	end
	return created
end

function Animation.apply(args)
	if type(args) ~= "table" then error("animation_apply args must be a table") end
	local parent = resolveParent(args.parent or "ReplicatedStorage")
	local entries = args.sequences or { args }
	if type(entries) ~= "table" or #entries < 1 or #entries > 8 then error("animation needs 1-8 sequences") end
	local created, old, names = {}, {}, {}
	local budget = { remaining = 100000 }
	local ok, failure = pcall(function()
		-- Build and validate every unparented sequence before replacing existing data.
		for _, entry in ipairs(entries) do
			local sequence = buildSequence(entry, budget)
			table.insert(created, sequence)
			if names[sequence.Name] then error("duplicate animation name") end
			names[sequence.Name] = true
			local existing = parent:FindFirstChild(sequence.Name)
			if existing and not existing:IsA("KeyframeSequence") then error("animation name is already used by another instance") end
			if existing then table.insert(old, existing) end
		end
		recorded("BuildKit animations", function()
			for _, sequence in ipairs(created) do sequence.Parent = parent end
			for _, existing in ipairs(old) do existing:Destroy() end
		end)
	end)
	if not ok then
		for _, sequence in ipairs(created) do sequence:Destroy() end
		error(failure)
	end
	local results = {}
	for _, sequence in ipairs(created) do table.insert(results, { name = sequence.Name, keyframes = #sequence:GetChildren() }) end
	return { ok = true, parent = parent:GetFullName(), sequences = results }
end

return Animation
