--!nocheck
--#region imports (generated — do not hand-edit)
local plugin = require(script.Parent.Ctx).plugin
local Core = require(script.Parent.Core)
local HttpService = Core.HttpService
local BASE = Core.BASE
local PLACE = Core.PLACE
local BRIDGE_TOKEN = Core.BRIDGE_TOKEN
local handlers = require(script.Parent.Handlers).handlers
local sceneDump = require(script.Parent.Geometry).sceneDump
local findInst = require(script.Parent.Geometry).findInst
local bboxOf = require(script.Parent.Geometry).bboxOf
local partsOf = require(script.Parent.Geometry).partsOf
local r1 = require(script.Parent.Geometry).r1
local TerrainStream = require(script.Parent.TerrainStream)
--#endregion
local MirrorCache = require(script.Parent.MirrorCache)
local liveCache = nil
local syncGeneration = 0
local diagnostics = MirrorCache.diagnostics()
local function clearLiveCache()
	syncGeneration += 1
	if liveCache then liveCache:dispose(); liveCache = nil end
end
plugin.Unloading:Connect(clearLiveCache)

-- ---------- long-poll loop ---------------------------------------------------
-- Optional shared-secret bridge auth: must match the server's BRIDGE_TOKEN (env) or
-- config "bridgeToken". Blank = legacy trust boundary (localhost, any local process).
-- When set, the plugin sends it on every request AND only auto-pushes config after a
-- poll answers X-BuildKit-Auth: ok — so secrets never go to an unverified listener.
-- (BRIDGE_TOKEN itself is declared at the top of the chunk; reqHeaders is scoped here
-- because only the poll loop needs it.)
local function reqHeaders()
	local h = { ["Content-Type"] = "application/json" }
	local Ctx = require(script.Parent.Ctx)
	-- Studio rejects JSON punctuation (and URL-encoding percent signs) in headers.
	h["X-BuildKit-Plugin"] = (HttpService:JSONEncode({ sessionId = Ctx.sessionId, build = Ctx.build }):gsub(".", function(c)
		return string.format("%02x", string.byte(c))
	end))
	if BRIDGE_TOKEN ~= "" then
		h["X-BuildKit-Token"] = BRIDGE_TOKEN
	end
	return h
end

local function post(path, body, timings)
	local ok, res = pcall(function()
		local started = os.clock()
		local encoded = HttpService:JSONEncode(body)
		if timings then timings.payloadEncodeMs = (os.clock() - started) * 1000; timings.payloadBytes = #encoded end
		started = os.clock()
		local response = HttpService:RequestAsync({
			Url = BASE .. path,
			Method = "POST",
			Headers = reqHeaders(),
			Body = encoded,
		})
		if timings then timings.httpMs = (os.clock() - started) * 1000 end
		return response
	end)
	return ok and res and res.Success == true
end

-- Keep the live-sync contract at the plugin boundary too. Node validates the same
-- shape, but the bridge is a local trust boundary and callers can still send commands
-- directly. A missing scoped target is an empty scene, not a stale mirror.
local DEFAULT_SYNC_PARTS = 800
local MAX_SYNC_PARTS = 20000
local function finiteNumber(value)
	return type(value) == "number" and value == value and value < math.huge and value > -math.huge
end

local function vector3Table(value, label)
	if type(value) ~= "table" or #value ~= 3 or not finiteNumber(value[1]) or not finiteNumber(value[2]) or not finiteNumber(value[3]) then
		error(label .. " must be [x,y,z] finite numbers")
	end
	return { value[1], value[2], value[3] }
end

local function clampParts(value, fallback)
	if value == nil then return fallback end
	local n = tonumber(value)
	if not n or n ~= n then error("sync maxParts must be a positive integer") end
	return math.min(MAX_SYNC_PARTS, math.max(1, math.floor(n)))
end

local function normalizeScope(args, previous)
	args = args or {}
	local nextScope = {
		target = previous.target,
		region = previous.region,
		lod = previous.lod,
		maxParts = previous.maxParts,
	}
	if args.target ~= nil and args.region ~= nil then
		error("sync scope accepts target or region, not both")
	elseif args.target ~= nil then
		if type(args.target) ~= "string" or args.target == "" then error("sync target must be a non-empty string") end
		nextScope.target = args.target
		nextScope.region = nil
	elseif args.region ~= nil then
		if type(args.region) ~= "table" then error("sync region must be an object") end
		local raw = args.region
		if raw.center ~= nil or raw.radius ~= nil then
			if raw.radius == nil or not finiteNumber(raw.radius) or raw.radius <= 0 then error("sync region radius must be positive") end
			nextScope.region = { center = vector3Table(raw.center, "sync region center"), radius = raw.radius }
		elseif raw.min ~= nil or raw.max ~= nil then
			local min = vector3Table(raw.min, "sync region min")
			local max = vector3Table(raw.max, "sync region max")
			for i = 1, 3 do if min[i] > max[i] then error("sync region min must not exceed max") end end
			nextScope.region = { min = min, max = max }
		else
			error("sync region must be center/radius or min/max")
		end
		nextScope.target = nil
	end
	if args.lod ~= nil then
		if args.lod ~= "parts" and args.lod ~= "bbox" then error("sync lod must be parts or bbox") end
		nextScope.lod = args.lod
	end
	nextScope.maxParts = clampParts(args.maxParts, nextScope.maxParts)
	return nextScope
end

local savedTarget = plugin:GetSetting("bk_liveSyncTarget")
local savedLod = plugin:GetSetting("bk_liveSyncLod")
local savedMaxParts = plugin:GetSetting("bk_liveSyncMaxParts")
local liveSyncScope = normalizeScope({
	target = (type(savedTarget) == "string" and savedTarget ~= "") and savedTarget or "workspace",
	lod = savedLod == "bbox" and "bbox" or "parts",
	maxParts = savedMaxParts,
}, { target = "workspace", lod = "parts", maxParts = DEFAULT_SYNC_PARTS })

local function emptyDump(scope, coverage)
	return {
		parts = {},
		totalParts = 0,
		dumped = 0,
		truncated = false,
		coverage = coverage or "missing",
		lod = scope.lod,
		scope = scope,
	}
end

local function inRegion(pos, region)
	if not region then return true end
	if region.radius then
		local dx, dy, dz = pos[1] - region.center[1], pos[2] - region.center[2], pos[3] - region.center[3]
		return dx * dx + dy * dy + dz * dz <= region.radius * region.radius
	end
	return pos[1] >= region.min[1] and pos[1] <= region.max[1]
		and pos[2] >= region.min[2] and pos[2] <= region.max[2]
		and pos[3] >= region.min[3] and pos[3] <= region.max[3]
end

local function bboxOfRegion(inst, region, cache)
	local min, max
	local count = 0
	for _, part in ipairs(cache and cache.parts or partsOf(inst)) do
		if part:IsA("Terrain") then continue end
		local position = part.Position
		if inRegion({ position.X, position.Y, position.Z }, region) then
			count += 1
			local half = part.Size / 2
			local right, up, look = part.CFrame.RightVector, part.CFrame.UpVector, part.CFrame.LookVector
			local extent = Vector3.new(
				math.abs(right.X) * half.X + math.abs(up.X) * half.Y + math.abs(look.X) * half.Z,
				math.abs(right.Y) * half.X + math.abs(up.Y) * half.Y + math.abs(look.Y) * half.Z,
				math.abs(right.Z) * half.X + math.abs(up.Z) * half.Y + math.abs(look.Z) * half.Z
			)
			local low, high = position - extent, position + extent
			if not min then
				min, max = low, high
			else
				min = Vector3.new(math.min(min.X, low.X), math.min(min.Y, low.Y), math.min(min.Z, low.Z))
				max = Vector3.new(math.max(max.X, high.X), math.max(max.Y, high.Y), math.max(max.Z, high.Z))
			end
		end
	end
	if not min then return nil, nil, count end
	return (min + max) / 2, max - min, count
end

local function bboxDump(inst, scope, cache)
	local center, size, totalParts = bboxOfRegion(inst, scope.region, cache)
	if not center then return emptyDump(scope, "complete") end
	local path = inst:GetFullName()
	return {
		parts = {{
			name = inst.Name,
			class = inst.ClassName,
			shape = "box",
			pos = { r1(center.X), r1(center.Y), r1(center.Z) },
			rot = { 0, 0, 0 },
			size = { r1(size.X), r1(size.Y), r1(size.Z) },
			color = { 128, 128, 128 },
			material = "SmoothPlastic",
			anchored = true,
			path = path,
			fullPath = path,
			relativePath = "",
		}},
		totalParts = totalParts,
		dumped = 1,
		truncated = false,
		coverage = "complete",
		lod = "bbox",
		scope = scope,
	}
end

local function captureTerrain(raw)
	if type(raw) ~= "table" then error("terrainRegion must be min/max") end
	local lo, hi = vector3Table(raw.min, "terrain min"), vector3Table(raw.max, "terrain max")
	local dimensions, count = {}, 1
	for axis = 1, 3 do
		if lo[axis] >= hi[axis] or math.abs(lo[axis]) > 100000 or math.abs(hi[axis]) > 100000 then error("invalid terrain bounds") end
		lo[axis], hi[axis] = math.floor(lo[axis] / 4) * 4, math.ceil(hi[axis] / 4) * 4
		dimensions[axis] = (hi[axis] - lo[axis]) / 4
		if dimensions[axis] > 256 then error("terrain region exceeds 256 voxels per axis") end
		count *= dimensions[axis]
	end
	if count > 1048576 then error("terrain region exceeds 1048576 voxels; reduce bounds") end
	local terrain = workspace.Terrain
	local palette, indices, cells = {}, {}, {}
	-- Bound each native allocation to 32^3 cells. The wire keeps global cell
	-- coordinates so the renderer shares occupancy and normals across chunks.
	for bx = 0, dimensions[1] - 1, 32 do
	for by = 0, dimensions[2] - 1, 32 do
	for bz = 0, dimensions[3] - 1, 32 do
		local sx, sy, sz = math.min(32, dimensions[1] - bx), math.min(32, dimensions[2] - by), math.min(32, dimensions[3] - bz)
		local chunkMin = Vector3.new(lo[1] + bx * 4, lo[2] + by * 4, lo[3] + bz * 4)
		local materials, occupancy = terrain:ReadVoxels(Region3.new(chunkMin, chunkMin + Vector3.new(sx, sy, sz) * 4), 4)
	for x = 1, sx do
	for y = 1, sy do
	for z = 1, sz do
		local material, amount = materials[x][y][z], occupancy[x][y][z]
		if material ~= Enum.Material.Air and amount > 0 then
			if #cells >= 262144 then error("terrain capture exceeds 262144 occupied voxels; reduce bounds") end
			if indices[material] == nil then
				local color = material == Enum.Material.Water and terrain.WaterColor or terrain:GetMaterialColor(material)
				local okMaterials, use2022 = pcall(function() return game:GetService("MaterialService").Use2022Materials end)
				indices[material] = #palette
				palette[#palette + 1] = { name = material.Name, materialVersion = okMaterials and (use2022 and 2022 or 2014) or 0, color = { math.round(color.R * 255), math.round(color.G * 255), math.round(color.B * 255) }, opacity = material == Enum.Material.Water and 1 - terrain.WaterTransparency or 1 }
			end
			cells[#cells + 1] = { bx + x - 1, by + y - 1, bz + z - 1, indices[material], amount }
		end
	end
	end
	end
	end
	end
	end
	return { version = 1, resolution = 4, origin = lo, dimensions = dimensions, palette = palette, cells = cells }
end

local function captureEnvironment(inst, dump, cache)
	local lighting = game:GetService("Lighting")
	local function rgb(color) return { color.R * 255, color.G * 255, color.B * 255 } end
	local function xyz(value) return { value.X, value.Y, value.Z } end
	local env = {
		version = 1, ambient = rgb(lighting.Ambient), outdoorAmbient = rgb(lighting.OutdoorAmbient),
		brightness = lighting.Brightness, exposure = lighting.ExposureCompensation, globalShadows = lighting.GlobalShadows,
		shadowSoftness = lighting.ShadowSoftness,
		clockTime = lighting.ClockTime,
		sunDirection = xyz(lighting:GetSunDirection()), moonDirection = xyz(lighting:GetMoonDirection()),
		fogColor = rgb(lighting.FogColor), fogStart = lighting.FogStart, fogEnd = lighting.FogEnd,
		diffuseScale = lighting.EnvironmentDiffuseScale, specularScale = lighting.EnvironmentSpecularScale,
		lights = {}, warnings = {},
	}
	if not pcall(function() return game:GetService("MaterialService").Use2022Materials end) then
		env.warnings[#env.warnings + 1] = "Studio restricts the material-version read; material version is unknown, not legacy"
	end
	local sky = lighting:FindFirstChildOfClass("Sky")
	if sky then
		env.skybox = { sky.SkyboxRt, sky.SkyboxLf, sky.SkyboxUp, sky.SkyboxDn, sky.SkyboxBk, sky.SkyboxFt }
		env.skyOrientation = xyz(sky.SkyboxOrientation)
		env.celestialBodiesShown = sky.CelestialBodiesShown
		env.starCount = sky.StarCount
		env.moon = { texture = sky.MoonTextureId, angularSize = sky.MoonAngularSize }
		env.sun = { texture = sky.SunTextureId, angularSize = sky.SunAngularSize }
	end
	local sources = lighting:GetChildren()
	if workspace.CurrentCamera then
		for _, child in ipairs(workspace.CurrentCamera:GetChildren()) do sources[#sources + 1] = child end
	end
	for _, effect in ipairs(sources) do
		if effect:IsA("BloomEffect") and effect.Enabled then env.bloom = { strength = effect.Intensity, radius = effect.Size / 56, threshold = effect.Threshold }
		elseif effect:IsA("ColorCorrectionEffect") and effect.Enabled then env.colorCorrection = { brightness = effect.Brightness, contrast = effect.Contrast, saturation = effect.Saturation, tint = rgb(effect.TintColor) }
		elseif effect:IsA("Atmosphere") then
			env.atmosphere = { density = effect.Density, haze = effect.Haze, color = rgb(effect.Color), decay = rgb(effect.Decay), offset = effect.Offset, glare = effect.Glare }
			env.warnings[#env.warnings + 1] = "Atmospheric scattering is approximated by distance fog"
		elseif (effect:IsA("SunRaysEffect") or effect:IsA("DepthOfFieldEffect") or effect:IsA("BlurEffect")) and effect.Enabled then env.warnings[#env.warnings + 1] = effect.ClassName .. " is not reproduced"
		end
	end
	local lightCount = 0
	for _, light in ipairs(cache and cache.lights or inst:GetDescendants()) do
		if light:IsA("Light") and light.Enabled then
			local parent = light.Parent
			if parent:IsA("Attachment") or parent:IsA("BasePart") then
				lightCount += 1
				if #env.lights < 32 then
					local cf = parent:IsA("Attachment") and parent.WorldCFrame or parent.CFrame
					local direction = (light:IsA("PointLight") or parent:IsA("Attachment")) and Vector3.new(0, 0, -1) or Vector3.FromNormalId(light.Face)
					local position = cf.Position
					if parent:IsA("BasePart") and not light:IsA("PointLight") then position = cf:PointToWorldSpace(direction * parent.Size / 2) end
					env.lights[#env.lights + 1] = { kind = light.ClassName, color = rgb(light.Color), brightness = light.Brightness, range = light.Range, shadows = light.Shadows, position = xyz(position), direction = xyz(cf:VectorToWorldSpace(direction)), angle = not light:IsA("PointLight") and light.Angle or nil }
				end
			end
		end
	end
	if lightCount > 32 then env.warnings[#env.warnings + 1] = tostring(lightCount - 32) .. " lights exceed the 32-light preview budget" end
	local groups, groupNames = {}, {}
	for _, part in ipairs(dump.parts) do
		local name = part.collisionGroup or "Default"
		if not groups[name] and #groupNames < 32 then groups[name] = {}; groupNames[#groupNames + 1] = name end
	end
	local physics = game:GetService("PhysicsService")
	for _, a in ipairs(groupNames) do
		for _, b in ipairs(groupNames) do groups[a][b] = physics:CollisionGroupsAreCollidable(a, b) end
	end
	dump.collisionGroups = groups
	return env
end

local function scopedSceneDump(args, allowMissing, live, timings)
	local scope = normalizeScope(args or {}, { target = "workspace", lod = "parts", maxParts = DEFAULT_SYNC_PARTS })
	local inst
	if args and (args.selection == true or args.target == "selection") then
		local selected = game:GetService("Selection"):Get()
		inst = selected[1]
		scope.target = "selection"
		scope.region = nil
	else
		inst = findInst(scope.target or "workspace") or (scope.region and workspace)
	end
	if not inst then
		if live then clearLiveCache(); live.generation = syncGeneration end
		if allowMissing then return emptyDump(scope) end
		error("target not found: " .. tostring(scope.target))
	end
	local cache
	if live then
		local started = os.clock()
		if not liveCache or liveCache.root ~= inst then
			clearLiveCache()
			liveCache = MirrorCache.new(inst)
			liveCache:attach(game:GetService("Lighting"), game:GetService("MaterialService"), workspace,
				game:GetService("Selection"), game:GetService("ChangeHistoryService"), scope.target == "selection")
		else liveCache:refresh() end
		cache = liveCache
		live.cache, live.revision, live.generation = cache, cache.revision, syncGeneration
		if timings then
			timings.registryMs = (os.clock() - started) * 1000
			timings.sceneInstances = #cache:descendantsOf(inst) + 1
		end
	end
	if scope.lod == "bbox" then return bboxDump(inst, scope, cache) end
	local dump = sceneDump(inst, scope.maxParts, scope.region and function(part)
		local position = part.Position
		return inRegion({ position.X, position.Y, position.Z }, scope.region)
	end or nil, args ~= nil and args.precise == true, cache, timings)
	if scope.region then
		-- The hierarchy was built before the region filter; omit it rather than expose
		-- a tree that contains nodes outside the requested scope.
		dump.tree = nil
	end
	dump.lod = scope.lod
	dump.scope = scope
	local started = os.clock()
	dump.environment = captureEnvironment(inst, dump, cache)
	if timings then timings.environmentMs = (os.clock() - started) * 1000 end
	started = os.clock()
	if args and args.terrainRegion ~= nil then
		dump.terrain = captureTerrain(args.terrainRegion); dump.omittedTerrain = 0
	elseif (not args or args.terrain ~= false) and (inst == workspace or inst == workspace.Terrain) then
		local ok, result = pcall(TerrainStream.info, scope.region)
		if ok then dump.terrainStream = result; dump.omittedTerrain = 0 else dump.terrainError = tostring(result) end
	end
	if timings then timings.terrainMs = (os.clock() - started) * 1000 end
	return dump
end

-- Extend the existing command without changing the generated handler module. This
-- keeps scene_dump's normal error semantics while giving live sync the missing-target
-- behavior above.
handlers.scene_dump = function(args)
	return scopedSceneDump(args, false)
end
handlers.terrain_stream = TerrainStream.handle
plugin.Unloading:Connect(TerrainStream.dispose)

-- The plugin owns the autosync timer. It reads the Edit datamodel directly, then pushes
-- changed snapshots to the MCP bridge; the Node side only persists/fans them out to SSE.
local LIVE_SYNC_DEFAULT_INTERVAL_MS = 1500
local LIVE_SYNC_MIN_INTERVAL_MS = 100
local LIVE_SYNC_MAX_INTERVAL_MS = 60000
local function clampLiveSyncInterval(value)
	return math.clamp(math.floor((tonumber(value) or LIVE_SYNC_DEFAULT_INTERVAL_MS) + 0.5), LIVE_SYNC_MIN_INTERVAL_MS, LIVE_SYNC_MAX_INTERVAL_MS)
end
local liveSyncEnabled = plugin:GetSetting("bk_liveSync") ~= false
local liveSyncIntervalMs = clampLiveSyncInterval(plugin:GetSetting("bk_liveSyncIntervalMs"))
local mirrorJson = nil

local function liveSyncStatus()
	local result = { enabled = liveSyncEnabled, intervalMs = liveSyncIntervalMs, lod = liveSyncScope.lod, maxParts = liveSyncScope.maxParts }
	result.diagnostics = diagnostics:status()
	if liveSyncScope.target then result.target = liveSyncScope.target else result.region = liveSyncScope.region end
	return result
end

local function configureLiveSync(args)
	args = args or {}
	if args.readOnly == true then return liveSyncStatus() end
	if args.enabled ~= nil then liveSyncEnabled = args.enabled == true end
	if args.intervalMs ~= nil then liveSyncIntervalMs = clampLiveSyncInterval(args.intervalMs) end
	if args.target ~= nil or args.region ~= nil or args.lod ~= nil or args.maxParts ~= nil then
		liveSyncScope = normalizeScope(args, liveSyncScope)
		plugin:SetSetting("bk_liveSyncTarget", liveSyncScope.target or "")
		plugin:SetSetting("bk_liveSyncLod", liveSyncScope.lod)
		plugin:SetSetting("bk_liveSyncMaxParts", liveSyncScope.maxParts)
	end
	plugin:SetSetting("bk_liveSync", liveSyncEnabled)
	plugin:SetSetting("bk_liveSyncIntervalMs", liveSyncIntervalMs)
	-- Re-enable/reconfigure sends a fresh snapshot, including after a bridge restart.
	clearLiveCache()
	mirrorJson = nil
	return liveSyncStatus()
end

-- rbx_live_sync_start/stop use the normal command path to control this plugin-side loop.
handlers.live_sync = configureLiveSync

-- Website-driven plugin settings. Studio no longer has a settings panel — the localhost
-- website owns all settings UI — so the website pushes plugin-local keys over the bridge.
-- Server-file keys (openCloudKey/comfyUrl/...) live in the MCP config file, never here.
handlers.set_setting = function(args)
	args = args or {}
	local key = tostring(args.key or "")
	if key == "bridgeToken" then
		if type(args.value) ~= "string" or #args.value > 2048 then error("bridgeToken must be a short string") end
		plugin:SetSetting("bk_bridgeToken", args.value)
		return { key = key, applied = true, restart = "studio" }
	elseif key == "autoQA" then
		if type(args.value) ~= "boolean" then error("autoQA must be boolean") end
		plugin:SetSetting("bk_autoQA", args.value)
		return { key = key, applied = true, value = args.value }
	elseif key == "liveSync" then
		if type(args.value) ~= "boolean" then error("liveSync must be boolean") end
		return configureLiveSync({ enabled = args.value })
	elseif key == "liveSyncIntervalMs" then
		local ms = tonumber(args.value)
		if not ms then error("liveSyncIntervalMs must be a number") end
		return configureLiveSync({ intervalMs = ms })
	end
	error("unknown plugin setting: " .. key)
end

local function pushMirror()
	local started = os.clock()
	if liveCache and not liveCache:shouldCapture(started, game:GetService("RunService"):IsRunning()) and mirrorJson ~= nil then
		diagnostics.skipped += 1
		return true
	end
	local sample, live = {}, { generation = syncGeneration }
	local ok, dump = pcall(function() return scopedSceneDump(liveSyncScope, true, live, sample) end)
	sample.captureMs = (os.clock() - started) * 1000
	local function finish(success)
		sample.totalMs = (os.clock() - started) * 1000
		if not success then diagnostics.failures += 1 end
		diagnostics:record(sample)
		return success
	end
	if not ok then return finish(false) end
	sample.totalParts, sample.dumpedParts = dump.totalParts, dump.dumped
	local encodedAt = os.clock()
	local okJson, json = pcall(function() return HttpService:JSONEncode(dump) end)
	sample.jsonMs = (os.clock() - encodedAt) * 1000
	if not okJson then return finish(false) end
	sample.snapshotBytes = #json
	local function acknowledge()
		if live.generation == syncGeneration then
			mirrorJson = json
			if live.cache and live.cache == liveCache then live.cache:acknowledge(live.revision) end
		end
	end
	if json == mirrorJson then
		diagnostics.unchanged += 1
		acknowledge()
		return finish(true)
	end
	if post("/mirror", { place = PLACE(), dump = dump }, sample) then
		diagnostics.sent += 1
		acknowledge()
		return finish(true)
	end
	return finish(false)
end

task.spawn(function()
	local backoff = 1.0
	while true do
		if not Core.RUNNING or not liveSyncEnabled then
			if liveCache then clearLiveCache(); mirrorJson = nil end
			task.wait(0.5)
		else
			local ok = pushMirror()
			local waitFor = liveSyncIntervalMs / 1000
			if ok then
				backoff = 1.0
			else
				waitFor = math.max(waitFor, backoff)
				backoff = math.min(backoff * 2, 10)
			end
			task.wait(waitFor)
		end
	end
end)

task.spawn(function()
	local backoff = 1.0
	local connected = false
	while true do
	if not Core.RUNNING then
			task.wait(0.5)
			continue
		end
		local ok, res = pcall(function()
			return HttpService:RequestAsync({
				Url = BASE .. "/poll?place=" .. HttpService:UrlEncode(PLACE()),
				Method = "GET",
				Headers = reqHeaders(),
			})
		end)
		if ok and res and res.Success then
			if not connected then
				-- A restarted bridge may have lost the scene even when Studio is unchanged.
				syncGeneration += 1
				mirrorJson = nil
				if liveCache then liveCache:invalidateAll() end
			end
			connected = true
			backoff = 1.0 -- server answered; reset the failure backoff
			if res.Body and #res.Body > 0 then
				local okd, cmd = pcall(function()
					return HttpService:JSONDecode(res.Body)
				end)
				if okd and cmd and cmd.id then
					local handler = handlers[cmd.action]
					local result, err
					if handler then
						local ok2, r = pcall(handler, cmd.args or {})
						if ok2 then
							result = r
						else
							err = tostring(r) .. "\n" .. tostring(debug.traceback("", 2))
						end
					else
						err = "unknown action: " .. tostring(cmd.action)
					end
					post("/result", { id = cmd.id, ok = (err == nil), result = result, error = err })
				elseif not okd then
					-- A command we can't decode still needs an answer, else the server
					-- waits on it forever. Report it so the tool gets a real error.
					post("/result", { ok = false, error = "plugin could not decode command: " .. tostring(res.Body) })
				end
			else
				-- Empty long-poll timeout: nothing to do, loop immediately for the next poll.
				-- (Tiny yield so a server that answers instantly with "" can't make a hot loop.)
				task.wait(0.1)
			end
		else
			-- Report the first failure in each retry cycle, without exposing auth tokens.
			connected = false
			if backoff == 1.0 then
				local message = ok and ("HTTP " .. tostring(res and res.StatusCode)) or tostring(res)
				if BRIDGE_TOKEN ~= "" then message = table.concat(string.split(message, BRIDGE_TOKEN), "[redacted]") end
				warn("[BuildKit] Studio connection failed: " .. string.sub(message, 1, 500) .. "; retrying " .. BASE)
			end
			-- Server down: back off exponentially to avoid forge.
			task.wait(backoff)
			backoff = math.min(backoff * 2, 10)
		end
	end
end)

--#region exports (generated — do not hand-edit)
return { post = post, configureLiveSync = configureLiveSync }
--#endregion
