--!nocheck
-- Avatar preview is a real Roblox avatar model, not a second primitive prop.
-- The callback is supplied by Handlers so this module does not create a
-- Handlers <-> AvatarPreview require cycle.
--#region imports (generated — do not hand-edit)
local bboxOf = require(script.Parent.Geometry).bboxOf
local pivotWorld = require(script.Parent.Geometry).pivotWorld
--#endregion

local HttpService = game:GetService("HttpService")
local MAX_POSE_JOINTS = 64

local function vector(value, label, positive)
	if type(value) ~= "table" or #value ~= 3 then error(label .. " must be [x,y,z]") end
	for i = 1, 3 do
		local n = tonumber(value[i])
		if not n or n ~= n or n == math.huge or n == -math.huge or (positive and n <= 0) then
			error(label .. " must contain finite " .. (positive and "positive " or "") .. "numbers")
		end
	end
	return Vector3.new(tonumber(value[1]), tonumber(value[2]), tonumber(value[3]))
end

local function applyPose(model, pose)
	if type(pose) ~= "table" then return end
	local poseCount = 0
	for _ in pairs(pose) do
		poseCount += 1
		if poseCount > MAX_POSE_JOINTS then error("avatar pose exceeds " .. MAX_POSE_JOINTS .. " joints") end
	end
	local byParent, matched = {}, {}
	for _, joint in ipairs(model:GetDescendants()) do
		if joint:IsA("Motor6D") and joint.Part0 and joint.Part1 then
			local key = pose[joint.Name] and joint.Name or joint.Part1.Name
			local entry = pose[key]
			if type(entry) == "table" then
				if matched[key] then error("avatar pose joint is ambiguous: " .. key) end
				matched[key] = true
				local position = vector(entry.position, "avatar pose position")
				local rotation = vector(entry.rotation, "avatar pose rotation")
				joint.Transform = CFrame.new(position) * CFrame.Angles(math.rad(rotation.X), math.rad(rotation.Y), math.rad(rotation.Z))
			end
			byParent[joint.Part0] = byParent[joint.Part0] or {}
			table.insert(byParent[joint.Part0], joint)
		end
	end
	for key in pairs(pose) do
		if not matched[key] and key ~= "HumanoidRootPart" then error("avatar pose joint not found: " .. tostring(key)) end
	end
	-- Studio edit mode does not solve Motor6D.Transform for anchored parts. Apply
	-- the effective joint CFrame explicitly, then settle the hierarchy in parent-
	-- before-child order for the same result the runtime animator would produce.
	local visited = {}
	local function settle(part)
		if visited[part] then return end
		visited[part] = true
		for _, joint in ipairs(byParent[part] or {}) do
			if visited[joint.Part1] then error("avatar Motor6D hierarchy contains a cycle") end
			joint.Part1.CFrame = part.CFrame * joint.C0 * joint.Transform * joint.C1:Inverse()
			settle(joint.Part1)
		end
	end
	local root = model:FindFirstChild("HumanoidRootPart")
	if root then settle(root) end
	for _, joint in ipairs(model:GetDescendants()) do
		if joint:IsA("Weld") and joint.Name == "BuildKitAdapterWeld" and joint.Part0 and joint.Part1 then
			joint.Part1.CFrame = joint.Part0.CFrame * joint.C0 * joint.C1:Inverse()
		end
	end
	-- AccessoryWelds are also not solved once their body is anchored. Move only
	-- the accessory side, preserving the body-side CFrame and the weld offsets.
	for _, joint in ipairs(model:GetDescendants()) do
		if joint:IsA("Weld") and joint.Name == "AccessoryWeld" and joint.Part0 and joint.Part1 then
			local part0Accessory = joint.Part0:FindFirstAncestorOfClass("Accessory") ~= nil
			local part1Accessory = joint.Part1:FindFirstAncestorOfClass("Accessory") ~= nil
			if part0Accessory and not part1Accessory then
				joint.Part0.CFrame = joint.Part1.CFrame * joint.C1 * joint.C0:Inverse()
			elseif part1Accessory and not part0Accessory then
				joint.Part1.CFrame = joint.Part0.CFrame * joint.C0 * joint.C1:Inverse()
			end
		end
	end
end

local function uniformScale(target, original)
	local scale = target.X / original.X
	for _, ratio in ipairs({ target.Y / original.Y, target.Z / original.Z }) do
		if math.abs(ratio - scale) > 0.001 * math.max(1, math.max(ratio, scale)) then
			error("avatar preview proxy must use uniform scaling")
		end
	end
	return scale
end

local function build(spec, insertAvatar)
	if type(spec) ~= "table" or spec.kind ~= "prop" then error("avatar preview requires a prop build") end
	local marker = spec.avatar
	if type(marker) ~= "table" or marker.version ~= 1 then error("avatar preview requires avatar version 1") end
	if type(marker.outfit) ~= "table" then error("avatar preview requires an outfit") end
	if spec.meshImport ~= nil or spec.mesh ~= nil or spec.csg ~= nil then
		error("avatar preview cannot use mesh or CSG")
	end
	if type(spec.parts) ~= "table" or #spec.parts ~= 1 then error("avatar preview requires exactly one proxy part") end
	local part = spec.parts[1]
	if type(part) ~= "table" or (part.shape ~= nil and string.lower(tostring(part.shape)) ~= "box") or part.op ~= nil or part.negate ~= nil then
		error("avatar preview proxy must be a plain box part")
	end
	local targetSize = vector(part.size, "avatar preview proxy size", true)
	local originalSize = vector(marker.originalSize, "avatar originalSize", true)
	local scale = uniformScale(targetSize, originalSize)
	local center = vector(spec.center or { 0, 0, 0 }, "avatar preview center")
	local offset = vector(part.pos or { 0, 0, 0 }, "avatar preview part pos")
	local rotation = vector(part.rot or { 0, 0, 0 }, "avatar preview part rot")
	local result = insertAvatar({
		assets = marker.outfit.assets,
		bodyColors = marker.outfit.bodyColors,
		rigType = marker.outfit.rigType,
		scales = marker.outfit.scales,
		hideHead = marker.outfit.hideHead,
		hideFace = marker.outfit.hideFace,
		name = spec.name or "BuildKitAvatar",
		parent = spec.parent,
		anchored = true,
	}, true)
	local model = result.model
	if not model then error("avatar preview insertion returned no model") end
	local ok, failure = pcall(function()
		applyPose(model, marker.pose)
		model:ScaleTo(scale)
		local afterCenter = bboxOf(model)
		local destination = center + offset
		local turn = CFrame.Angles(math.rad(rotation.X), math.rad(rotation.Y), math.rad(rotation.Z))
		-- Use the rendered avatar bounds, not HumanoidRootPart, as the anchor. This
		-- keeps hats, layered clothing, and asymmetric heads centered like the GLB.
		pivotWorld(model, CFrame.new(destination) * turn * CFrame.new(-afterCenter))
	end)
	if not ok then
		pcall(function() model:Destroy() end)
		error(failure)
	end
	local destination = center + offset
	model:SetAttribute("BuildKitAvatarVersion", 1)
	model:SetAttribute("BuildKitAvatarOriginalSize", originalSize)
	model:SetAttribute("BuildKitAvatarScale", scale)
	model:SetAttribute("BuildKitAvatarRootCFrame", model:GetPivot())
	local encoded, ok = nil, false
	ok, encoded = pcall(function() return HttpService:JSONEncode(marker.outfit) end)
	if ok then model:SetAttribute("BuildKitAvatarOutfit", encoded) end
	if marker.pose then
		local poseOk, poseJson = pcall(function() return HttpService:JSONEncode(marker.pose) end)
		if poseOk then model:SetAttribute("BuildKitAvatarPose", poseJson) end
	end
	return {
		model = model,
		metadata = result.metadata,
		avatar = { version = 1, outfit = marker.outfit, originalSize = marker.originalSize, pose = marker.pose },
		center = destination,
		scale = scale,
		boundsCenter = bboxOf(model),
		boundsSize = select(2, bboxOf(model)),
	}
end

--#region exports (generated — do not hand-edit)
return { build = build }
--#endregion
