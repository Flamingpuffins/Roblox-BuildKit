--!nocheck
-- Studio-side FBX asset materialization. The model asset ID comes from the
-- approved Open Cloud Model upload; it is never treated as a raw MeshId.
local InsertService = game:GetService("InsertService")
local Detail = require(script.Parent.Detail)
local getOrMakeModel = Detail.getOrMakeModel

local MeshImport = {}
local MAX_NAME = 80

local function finite(value, label)
	local number = tonumber(value)
	if not number or number ~= number or number == math.huge or number == -math.huge then error(label .. " must be finite") end
	return number
end

local function vector(value, label)
	if type(value) ~= "table" or #value ~= 3 then error(label .. " must be [x,y,z]") end
	return Vector3.new(finite(value[1], label .. ".x"), finite(value[2], label .. ".y"), finite(value[3], label .. ".z"))
end

local function assetId(value)
	local number = tonumber(value)
	if not number or number < 1 or number % 1 ~= 0 or number > 9007199254740991 then error("mesh assetId must be a positive integer") end
	return number
end

local function cleanScripts(root)
	local removed = 0
	for _, descendant in ipairs(root:GetDescendants()) do
		if descendant:IsA("Script") or descendant:IsA("LocalScript") or descendant:IsA("ModuleScript") then
			descendant:Destroy()
			removed += 1
		end
	end
	return removed
end

local function meshParts(root)
	local result = {}
	for _, descendant in ipairs(root:GetDescendants()) do
		if descendant:IsA("MeshPart") then result[#result + 1] = descendant end
	end
	if #result == 0 then error("uploaded model contains no MeshParts") end
	return result
end

local function uniformScale(source, size)
	local bounds = source.originalBounds
	if type(bounds) ~= "table" or type(bounds.size) ~= "table" then error("mesh import original bounds are required") end
	local original = vector(bounds.size, "mesh original bounds size")
	local ratios = {
		math.max(size.X, 0.001) / math.max(original.X, 0.001),
		math.max(size.Y, 0.001) / math.max(original.Y, 0.001),
		math.max(size.Z, 0.001) / math.max(original.Z, 0.001),
	}
	local spread = math.max(ratios[1], ratios[2], ratios[3]) - math.min(ratios[1], ratios[2], ratios[3])
	if spread > 0.001 * math.max(1, ratios[1], ratios[2], ratios[3]) then
		error("mesh import only supports uniform scaling")
	end
	return ratios[1]
end

local function proxySpec(spec)
	local parts = spec.parts
	local proxy = type(parts) == "table" and parts[1]
	if type(proxy) ~= "table" then error("mesh import requires a mesh-bounds proxy part") end
	local center = vector(spec.center or { 0, 0, 0 }, "mesh center")
	local offset = vector(proxy.pos or { 0, 0, 0 }, "mesh proxy position")
	local size = vector(proxy.size, "mesh proxy size")
	local rotation = vector(proxy.rot or { 0, 0, 0 }, "mesh proxy rotation")
	return center + offset, size, rotation
end

local function applyProxyTransform(root, center, size, rotation, scale)
	local target = CFrame.new(center) * CFrame.Angles(math.rad(rotation.X), math.rad(rotation.Y), math.rad(rotation.Z))
	-- Establish the live proxy transform first. The imported asset's own pivot is
	-- deliberately ignored; the proxy center is the canonical Stage placement.
	root:PivotTo(target)
	root:ScaleTo(scale)
	local boundsFrame = root:GetBoundingBox()
	local translation = center - boundsFrame.Position
	root:PivotTo(CFrame.new(translation) * root:GetPivot())
end

function MeshImport.prepare(spec)
	spec = spec or {}
	local source = spec.meshImport or spec.mesh
	if type(source) ~= "table" then error("mesh import marker is required") end
	local id = assetId(source.assetId or spec.assetId)
	local name = tostring(source.name or spec.name or ("Mesh_" .. id))
	if #name == 0 or #name > MAX_NAME or name:find("[%c]" ) then error("mesh name is invalid") end
	-- Validate the live proxy before LoadAsset or model creation. A rejected
	-- nonuniform edit must not consume an asset or leave a destructive partial root.
	local center, size, rotation = proxySpec(spec)
	local scale = uniformScale(source, size)
	local ok, asset = pcall(function() return InsertService:LoadAsset(id) end)
	if not ok or not asset then error("LoadAsset(" .. id .. ") failed: " .. tostring(asset)) end
	return { asset = asset, id = id, name = name, center = center, size = size, rotation = rotation, scale = scale }
end

function MeshImport.build(spec, stageContext, prepared)
	spec = spec or {}
	local source = spec.meshImport or spec.mesh
	if type(source) ~= "table" then error("mesh import marker is required") end
	local plan = prepared or MeshImport.prepare(spec)
	local id, name = plan.id, plan.name
	local center, size, rotation, scale = plan.center, plan.size, plan.rotation, plan.scale
	local asset = plan.asset
	local root
	local createdRoot = false
	local success, failure = pcall(function()
		-- getOrMakeModel is the shared routing point for ordinary builds, private
		-- StageCommit candidates, and in-place parametric regeneration. Do not use
		-- stageContext as a parent: it is only the active transaction token.
		root = getOrMakeModel(spec.parent, name)
		createdRoot = Detail._regenTarget == nil
		root.Name = name
		local removedScripts = cleanScripts(asset)
		local sourceModel = asset:IsA("Model") and asset or asset:FindFirstChildOfClass("Model")
		if sourceModel then
			for _, child in ipairs(sourceModel:GetChildren()) do child.Parent = root end
		else
			for _, child in ipairs(asset:GetChildren()) do child.Parent = root end
		end
		asset:Destroy()
		local parts = meshParts(root)
		for _, part in ipairs(parts) do part.Anchored = true end
		applyProxyTransform(root, center, size, rotation, scale)
		root:SetAttribute("BuildKitMeshImport", true)
		root:SetAttribute("BuildKitMeshAssetId", id)
		root:SetAttribute("BuildKitMeshParts", #parts)
		root:SetAttribute("BuildKitMeshScriptsRemoved", removedScripts)
	end)
	if not success then
		if asset then pcall(function() asset:Destroy() end) end
		if root and createdRoot then pcall(function() root:Destroy() end) end
		error(failure)
	end
	return root
end

--#region exports (generated — do not hand-edit)
return { build = MeshImport.build, prepare = MeshImport.prepare }
--#endregion
