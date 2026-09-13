--!nocheck
-- Live-only cache. Explicit scene_dump calls deliberately bypass this module.
local Cache = {}
Cache.__index = Cache
local RECONCILE_SECONDS = 30

function Cache.new(root)
	return setmetatable({ root = root, revision = 1, acknowledged = 0, lastReconcile = os.clock(),
		connections = {}, watched = {}, parents = {}, entries = {}, outfits = {}, paths = {},
		children = {}, descendants = {}, parts = {}, models = {}, lights = {}, structureDirty = true,
		counts = nil, disposed = false }, Cache)
end

function Cache.invalidateAll(self)
	self.revision += 1
	self.entries, self.outfits, self.paths, self.children, self.descendants = {}, {}, {}, {}, {}
	self.counts = nil
	self.structureDirty = true
end

function Cache.changed(self, inst, property)
	if self.disposed then return end
	self.revision += 1
	if property == "Name" or property == "Parent" then
		self:invalidateAll()
		return
	end
	-- Transforms are refreshed cheaply during capture; keep appearance and outfit caches.
	if property == "CFrame" or property == "Position" or property == "Orientation" or property == "Transform" then return end
	local current = inst
	while current do
		self.entries[current] = nil
		self.outfits[current] = nil
		if current == self.root then break end
		current = current.Parent
	end
end

local function disconnect(list)
	for _, connection in ipairs(list) do connection:Disconnect() end
end

function Cache.watch(self, inst)
	if self.watched[inst] then return end
	local list = {}
	self.watched[inst] = list
	self.parents[inst] = inst.Parent
	-- Name/parent changes affect paths even for otherwise nonvisual containers.
	list[#list + 1] = inst:GetPropertyChangedSignal("Name"):Connect(function() self:changed(inst, "Name") end)
	list[#list + 1] = inst.AncestryChanged:Connect(function()
		if self.parents[inst] ~= inst.Parent then
			self.parents[inst] = inst.Parent
			self:changed(inst, "Parent")
		end
	end)
	local visual = inst:IsA("BasePart") or inst:IsA("Model") or inst:IsA("Light") or inst:IsA("Attachment")
		or inst:IsA("DataModelMesh") or inst:IsA("Decal") or inst:IsA("SurfaceAppearance")
		or inst:IsA("Humanoid") or inst:IsA("HumanoidDescription") or inst:IsA("JointInstance")
		or inst:IsA("Clothing") or inst:IsA("ShirtGraphic") or inst:IsA("BodyColors") or inst:IsA("ValueBase")
		or inst:IsA("Sky") or inst:IsA("PostEffect") or inst:IsA("Atmosphere")
		or inst:IsA("Lighting") or inst:IsA("MaterialService") or inst:IsA("MaterialVariant")
	if visual then
		-- ValueBase.Changed supplies a value, not a property name; that still invalidates safely.
		list[#list + 1] = inst.Changed:Connect(function(property)
			if property ~= "Name" and property ~= "Parent" then
				if inst:IsA("MaterialService") or inst:IsA("MaterialVariant") then self:invalidateAll()
				else self:changed(inst, property) end
			end
		end)
	end
	list[#list + 1] = inst.AttributeChanged:Connect(function(name)
		if string.sub(name, 1, 8) == "BuildKit" then self:changed(inst, name) end
	end)
end

function Cache.attach(self, lighting, materials, world, selection, history, trackSelection)
	self.lighting, self.materials, self.world = lighting, materials, world
	local function structural() self:invalidateAll() end
	for _, source in ipairs({ self.root, lighting, materials }) do
		self.connections[#self.connections + 1] = source.DescendantAdded:Connect(structural)
		self.connections[#self.connections + 1] = source.DescendantRemoving:Connect(structural)
	end
	self.connections[#self.connections + 1] = world:GetPropertyChangedSignal("CurrentCamera"):Connect(structural)
	if trackSelection then self.connections[#self.connections + 1] = selection.SelectionChanged:Connect(structural) end
	self.connections[#self.connections + 1] = history.OnUndo:Connect(structural)
	self.connections[#self.connections + 1] = history.OnRedo:Connect(structural)
	-- Terrain can affect a workspace stream even if the selected subtree has no parts.
	if world.Terrain then self.connections[#self.connections + 1] = world.Terrain.Changed:Connect(structural) end
	self:refresh()
end

function Cache.refresh(self)
	if not self.structureDirty then return end
	self.structureDirty = false
	self.children, self.descendants, self.paths = {}, {}, {}
	self.parts, self.models, self.lights = {}, {}, {}
	local keep = {}
	local function add(inst, scene)
		keep[inst] = true
		self:watch(inst)
		if scene then
			if inst:IsA("BasePart") then self.parts[#self.parts + 1] = inst end
			if inst:IsA("Model") then self.models[#self.models + 1] = inst end
			if inst:IsA("Light") and inst ~= self.root then self.lights[#self.lights + 1] = inst end
		end
	end
	add(self.root, true)
	local descendants = self.root:GetDescendants()
	self.descendants[self.root] = descendants
	for _, inst in ipairs(descendants) do add(inst, true) end
	for _, source in ipairs({ self.lighting, self.materials }) do
		add(source, false)
		for _, inst in ipairs(source:GetDescendants()) do add(inst, false) end
	end
	local ancestor = self.root.Parent
	while ancestor do add(ancestor, false); ancestor = ancestor.Parent end
	local camera = self.world.CurrentCamera
	if camera ~= self.camera then
		if self.cameraConnections then disconnect(self.cameraConnections) end
		self.cameraConnections = {}
		self.camera = camera
		if camera then
			local function structural() self:invalidateAll() end
			self.cameraConnections = { camera.DescendantAdded:Connect(structural), camera.DescendantRemoving:Connect(structural) }
		end
	end
	if camera then
		add(camera, false)
		for _, inst in ipairs(camera:GetDescendants()) do add(inst, false) end
	end
	for inst, list in pairs(self.watched) do
		if not keep[inst] then
			disconnect(list)
			self.watched[inst], self.parents[inst], self.entries[inst], self.outfits[inst] = nil, nil, nil, nil
		end
	end
end

function Cache.descendantsOf(self, inst)
	if not self.descendants[inst] then self.descendants[inst] = inst:GetDescendants() end
	return self.descendants[inst]
end

function Cache.childrenOf(self, inst)
	if not self.children[inst] then self.children[inst] = inst:GetChildren() end
	return self.children[inst]
end

function Cache.shouldCapture(self, now, running)
	if now - self.lastReconcile >= RECONCILE_SECONDS then
		self.lastReconcile = now
		self:invalidateAll()
	end
	return running or self.revision ~= self.acknowledged
end

function Cache.acknowledge(self, revision)
	-- A capture/HTTP yield may have allowed newer changes; never acknowledge those.
	self.acknowledged = revision
end

function Cache.dispose(self)
	if self.disposed then return end
	self.disposed = true
	disconnect(self.connections)
	if self.cameraConnections then disconnect(self.cameraConnections) end
	for _, list in pairs(self.watched) do disconnect(list) end
	self.connections, self.cameraConnections, self.watched, self.parents = {}, {}, {}, {}
	self.entries, self.outfits, self.children, self.descendants, self.paths = {}, {}, {}, {}, {}
	self.parts, self.models, self.lights, self.counts = {}, {}, {}, nil
end

-- Bounded diagnostics live in status, never in snapshots (which would defeat deduplication).
function Cache.diagnostics()
	local stats = { scans = 0, skipped = 0, unchanged = 0, sent = 0, failures = 0, samples = {} }
	function stats.record(self, sample)
		self.scans += 1
		self.samples[#self.samples + 1] = sample
		if #self.samples > 64 then table.remove(self.samples, 1) end
	end
	function stats.status(self)
		local result = { scans = self.scans, skipped = self.skipped, unchanged = self.unchanged,
			sent = self.sent, failures = self.failures, sampleCount = #self.samples, reconcileSeconds = RECONCILE_SECONDS,
			last = self.samples[#self.samples], timingsMs = {} }
		local values = {}
		for _, sample in ipairs(self.samples) do
			for key, value in pairs(sample) do
				if string.sub(key, -2) == "Ms" then
					values[key] = values[key] or {}
					values[key][#values[key] + 1] = value
				end
			end
		end
		for key, list in pairs(values) do
			table.sort(list)
			local sum = 0
			for _, value in ipairs(list) do sum += value end
			result.timingsMs[key] = { mean = sum / #list, max = list[#list], p95 = list[math.ceil(#list * 0.95)] }
		end
		return result
	end
	return stats
end

--#region exports
return { new = Cache.new, diagnostics = Cache.diagnostics }
--#endregion
