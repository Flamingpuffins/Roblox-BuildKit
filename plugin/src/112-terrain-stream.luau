--!nocheck
-- Read-only terrain transport. Tiles carry a two-cell normal halo and exact RLE
-- samples, so adjacent independently meshed tiles agree without a giant snapshot.
local HttpService = game:GetService("HttpService")
local Terrain = workspace.Terrain
local Stream = {}
local SESSION = HttpService:GenerateGUID(false)
local CELLS, HALO, STUDS = 32, 2, 128
local revision, lastCount, autoRegion = 0, nil, nil
local cache, cacheOrder, cacheBytes = {}, {}, 0
local nativeReads, cacheHits, readSeconds = 0, 0, 0
local lastBatchAt = -math.huge

local function invalidate()
	revision += 1
	cache, cacheOrder, cacheBytes = {}, {}, 0
end
local history = game:GetService("ChangeHistoryService")
local connections = { Terrain.Changed:Connect(invalidate), history.OnUndo:Connect(invalidate), history.OnRedo:Connect(invalidate) }

local function finite(n)
	return type(n) == "number" and n == n and math.abs(n) < math.huge
end
local function regionOf(raw)
	if type(raw) ~= "table" then error("terrain bounds must be min/max") end
	local lo, hi = raw.min, raw.max
	if raw.center then
		if not finite(raw.radius) or raw.radius <= 0 then error("invalid terrain radius") end
		lo, hi = {}, {}
		for i = 1, 3 do
			if not finite(raw.center[i]) then error("invalid terrain center") end
			lo[i], hi[i] = raw.center[i] - raw.radius, raw.center[i] + raw.radius
		end
	end
	if type(lo) ~= "table" or type(hi) ~= "table" or #lo ~= 3 or #hi ~= 3 then error("terrain bounds must be min/max vectors") end
	local result = { min = {}, max = {} }
	local tiles = 1
	for i = 1, 3 do
		if not finite(lo[i]) or not finite(hi[i]) or lo[i] >= hi[i] or math.abs(lo[i]) > 99000 or math.abs(hi[i]) > 99000 then error("invalid terrain bounds") end
		result.min[i] = math.floor(lo[i] / STUDS) * STUDS
		result.max[i] = math.ceil(hi[i] / STUDS) * STUDS
		tiles *= (result.max[i] - result.min[i]) / STUDS
	end
	if tiles > 4096 then error("terrain bounds exceed 4096 tiles; narrow the bounds or use nearby loading") end
	return result
end

local function defaultRegion()
	local center = workspace.CurrentCamera and workspace.CurrentCamera.Focus.Position or Vector3.zero
	local lo, hi = center - Vector3.new(256, 128, 256), center + Vector3.new(256, 128, 256)
	for _, part in ipairs(workspace:GetDescendants()) do
		if part:IsA("BasePart") and not part:IsA("Terrain") then
			local half, cf = part.Size / 2, part.CFrame
			local r, u, l = cf.RightVector, cf.UpVector, cf.LookVector
			local extent = Vector3.new(math.abs(r.X)*half.X + math.abs(u.X)*half.Y + math.abs(l.X)*half.Z, math.abs(r.Y)*half.X + math.abs(u.Y)*half.Y + math.abs(l.Y)*half.Z, math.abs(r.Z)*half.X + math.abs(u.Z)*half.Y + math.abs(l.Z)*half.Z)
			lo, hi = lo:Min(part.Position - extent), hi:Max(part.Position + extent)
		end
	end
	return regionOf({ min = {lo.X, lo.Y, lo.Z}, max = {hi.X, hi.Y, hi.Z} })
end

function Stream.info(raw, refresh)
	local count = Terrain:CountCells()
	if refresh or (lastCount ~= nil and count ~= lastCount) then invalidate() end
	lastCount = count
	if not raw and (not autoRegion or refresh) then autoRegion = defaultRegion() end
	return { version = 1, kind = "terrain-stream", session = SESSION, revision = revision, chunkCells = CELLS, halo = HALO, estimatedCells = count, autoBounds = raw == nil, region = raw and regionOf(raw) or autoRegion }
end

local function readTile(key)
	local id = table.concat(key, ",")
	if cache[id] then cacheHits += 1; return cache[id] end
	local started = os.clock()
	nativeReads += 1
	local lo = Vector3.new(key[1]*STUDS - HALO*4, key[2]*STUDS - HALO*4, key[3]*STUDS - HALO*4)
	local side = CELLS + HALO*2
	local materials, occupancy = Terrain:ReadVoxels(Region3.new(lo, lo + Vector3.new(side, side, side)*4), 4)
	local palette, ids, runs = {}, {}, {}
	local run, index, coreCount = nil, 0, 0
	for z = 1, side do
	for y = 1, side do
	for x = 1, side do
		local material, amount = materials[x][y][z], occupancy[x][y][z]
		if material ~= Enum.Material.Air and amount > 0 then
			if ids[material] == nil then
				local color = material == Enum.Material.Water and Terrain.WaterColor or Terrain:GetMaterialColor(material)
				local okMaterials, use2022 = pcall(function() return game:GetService("MaterialService").Use2022Materials end)
				ids[material] = #palette
				palette[#palette + 1] = { name = material.Name, materialVersion = okMaterials and (use2022 and 2022 or 2014) or 0, color = {math.round(color.R*255), math.round(color.G*255), math.round(color.B*255)}, opacity = material == Enum.Material.Water and 1 - Terrain.WaterTransparency or 1 }
			end
			local materialId = ids[material]
			if run and run[1] + run[2] == index and run[3] == materialId and run[4] == amount then run[2] += 1
			else run = {index, 1, materialId, amount}; runs[#runs + 1] = run end
			if x > HALO and x <= CELLS + HALO and y > HALO and y <= CELLS + HALO and z > HALO and z <= CELLS + HALO then coreCount += 1 end
		else run = nil end
		index += 1
	end
	end
	end
	local packet = { key = key, palette = palette, runs = runs, coreCount = coreCount }
	-- Bound cache memory; empty tiles remain cheap. No occupancy quantization.
	local bytes = #runs*96 + #palette*256 + 128
	while #cacheOrder >= 1024 or (#cacheOrder > 0 and cacheBytes + bytes > 32*1024*1024) do
		local oldest = table.remove(cacheOrder, 1)
		cacheBytes -= cache[oldest]._bytes
		cache[oldest] = nil
	end
	packet._bytes = bytes
	cache[id] = packet
	cacheOrder[#cacheOrder + 1] = id
	cacheBytes += bytes
	readSeconds += os.clock() - started
	return packet
end

function Stream.handle(args)
	if type(args) ~= "table" then error("invalid terrain request") end
	if args.action == "info" then return Stream.info(args.region, args.refresh == true) end
	if args.action ~= "read" or args.session ~= SESSION or args.revision ~= revision then error("terrain snapshot changed; refresh terrain") end
	if type(args.keys) ~= "table" or #args.keys < 1 or #args.keys > 4 then error("terrain reads require 1 to 4 tile keys") end
	local seen = {}
	for _, key in ipairs(args.keys) do
		if type(key) ~= "table" or #key ~= 3 then error("invalid terrain tile key") end
		for i = 1, 3 do if not finite(key[i]) or key[i] % 1 ~= 0 or math.abs(key[i]) > 772 then error("invalid terrain tile key") end end
		local id = table.concat(key, ",")
		if seen[id] then error("duplicate terrain tile key") end
		seen[id] = true
	end
	-- Reserve HTTP capacity for autosync/other tools (poll + result per batch).
	local delay = .35 - (os.clock() - lastBatchAt)
	if delay > 0 then task.wait(delay) end
	lastBatchAt = os.clock()
	local packets = {}
	for _, key in ipairs(args.keys) do
		local packet = readTile(key)
		packets[#packets + 1] = { key = packet.key, palette = packet.palette, runs = packet.runs, coreCount = packet.coreCount }
		-- Yield between bounded reads, not inside a tile's consistent sample.
		task.wait()
		if args.revision ~= revision then error("terrain snapshot changed; refresh terrain") end
	end
	return { version = 1, session = SESSION, revision = revision, tiles = packets, metrics = { nativeReads = nativeReads, cacheHits = cacheHits, readSeconds = readSeconds } }
end

function Stream.dispose()
	for _, connection in ipairs(connections) do connection:Disconnect() end
	connections = {}
	cache, cacheOrder, cacheBytes = {}, {}, 0
end

--#region exports
return { info = Stream.info, handle = Stream.handle, dispose = Stream.dispose }
--#endregion
