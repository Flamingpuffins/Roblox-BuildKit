--!nocheck
-- BuildKitPlugin: long-polls the roblox-buildkit MCP server and runs build/camera
-- commands in the Edit datamodel. Pair with the roblox-buildkit-mcp Node server.
-- Drop this file in: %LOCALAPPDATA%\Roblox\Plugins\

local HttpService = game:GetService("HttpService")
local Lighting = game:GetService("Lighting")
local ChangeHistoryService = game:GetService("ChangeHistoryService")

local BASE = "http://127.0.0.1:44760"
local PLACE = tostring(game.Name)
local RUNNING = true

-- Optional shared-secret bridge auth: must match the server's BRIDGE_TOKEN (env) or
-- config "bridgeToken". Blank = legacy trust boundary (localhost, any local process).
-- When set, the plugin sends it on every request AND only auto-pushes config after a
-- poll answers X-BuildKit-Auth: ok — so secrets never go to an unverified listener.
-- Declared here (top of the chunk) because runtime_install, far below, bakes it into
-- the embedded runtime harness.
local BRIDGE_TOKEN = tostring(plugin:GetSetting("bk_bridgeToken") or "")

-- Source for the LAST-RESORT in-game runtime harness (rbx_runtime install drops
-- this as a Script into ServerScriptService so it runs during Play). Polls the
-- bridge with ctx=runtime and runs rbx_run code via loadstring. Prefer the official
-- execute_luau(Server/Client); this only earns its keep as a persistent/parallel
-- in-game channel, and needs ServerScriptService.LoadStringEnabled ticked + HTTP on.
-- Every command is pcall-guarded (incl. the loadstring call) so the poll loop can
-- never die — a disabled loadstring just returns a clear error.
-- __BRIDGE_TOKEN__ is replaced by runtime_install with the plugin's configured token.
local RUNTIME_SOURCE = [==[
-- BuildKitRuntime (installed by rbx_runtime). Runs in the PLAY datamodel.
local HttpService = game:GetService("HttpService")
local BASE = "http://127.0.0.1:44760"
local PLACE = tostring(game.Name)
local BRIDGE_TOKEN = "__BRIDGE_TOKEN__"

local function reqHeaders()
	local h = { ["Content-Type"] = "application/json" }
	if BRIDGE_TOKEN ~= "" and BRIDGE_TOKEN ~= "__BRIDGE_TOKEN__" then
		h["X-BuildKit-Token"] = BRIDGE_TOKEN
	end
	return h
end

local MAXNODES = 500
local function safe(v, depth, budget)
	local t = typeof(v)
	if t == "number" or t == "string" or t == "boolean" or t == "nil" then
		return v
	elseif t == "table" and depth < 5 then
		local o = {}
		for k, val in pairs(v) do
			if budget.n >= MAXNODES then
				o.__truncated = true
				break
			end
			budget.n += 1
			o[tostring(k)] = safe(val, depth + 1, budget)
		end
		return o
	end
	return tostring(v)
end

local function post(path, body)
	pcall(function()
		HttpService:RequestAsync({
			Url = BASE .. path,
			Method = "POST",
			Headers = reqHeaders(),
			Body = HttpService:JSONEncode(body),
		})
	end)
end

-- Deadlines originate in the local bridge as Unix epoch milliseconds. Both
-- processes use the same machine clock, and DateTime keeps millisecond precision,
-- so a command that timed out at the bridge must not receive a grace window here.
local function commandIsStale(cmd)
	return type(cmd.deadline) == "number"
		and cmd.deadline <= DateTime.now().UnixTimestampMillis
end

local function handle(cmd)
	if cmd.action == "ping" then
		return { pong = true, place = game.Name, ctx = "runtime" }, nil
	elseif cmd.action == "eval" then
		local code = (cmd.args or {}).code or ""
		-- loadstring() THROWS (not nil) when LoadStringEnabled is off, so pcall it.
		local ok0, fn, loaderr = pcall(loadstring, code)
		if not ok0 then
			return nil, "loadstring unavailable — tick ServerScriptService.LoadStringEnabled in Properties, then replay (" .. tostring(fn) .. ")"
		elseif not fn then
			return nil, "compile: " .. tostring(loaderr)
		end
		local ok2, r = pcall(fn)
		if not ok2 then
			return nil, tostring(r)
		end
		return safe(r, 0, { n = 0 }), nil
	end
	return nil, "unknown runtime action: " .. tostring(cmd.action)
end

task.spawn(function()
	local backoff = 1.0
	while true do
		local ok, res = pcall(function()
			return HttpService:RequestAsync({
				Url = BASE .. "/poll?place=" .. HttpService:UrlEncode(PLACE) .. "&ctx=runtime",
				Method = "GET",
				Headers = reqHeaders(),
			})
		end)
		if ok and res and res.Success and res.Body and #res.Body > 0 then
			backoff = 1.0
			local okd, cmd = pcall(function()
				return HttpService:JSONDecode(res.Body)
			end)
			if okd and cmd and cmd.id then
				if commandIsStale(cmd) then
					post("/result", { id = cmd.id, ok = false, stale = true, error = "runtime command deadline expired before execution" })
				else
					-- pcall handle() too: nothing a command does can kill the loop.
					local okh, result, err = pcall(handle, cmd)
					if not okh then
						post("/result", { id = cmd.id, ok = false, error = "runtime error: " .. tostring(result) })
					else
						post("/result", { id = cmd.id, ok = (err == nil), result = result, error = err })
					end
				end
			elseif not okd then
				post("/result", { ok = false, error = "runtime could not decode command: " .. tostring(res.Body) })
			end
		elseif ok and res and res.Success then
			task.wait(0.1) -- empty long-poll timeout; avoid a hot loop
		else
			task.wait(backoff)
			backoff = math.min(backoff * 2, 10)
		end
	end
end)

print("[BuildKitRuntime] live (last-resort harness), polling " .. BASE)
]==]

-- Wrap a mutating action in a ChangeHistoryService recording so Studio's native
-- Ctrl+Z (and rbx_undo) can revert it as one step. Ordinary single operations keep
-- their historical fallback when Studio cannot open a recording. Atomic callers
-- use requiredRecorded, which refuses to run before fn can mutate anything.
local recordingDepth = 0
local recordingOwner = nil

local function runRecorded(name, fn, requireRecording)
	local id
	local ownsRecording = false
	local currentThread = coroutine.running()
	local nestedRecording = recordingDepth > 0 and recordingOwner == currentThread
	if recordingDepth == 0 then
		local okBegin, recordingOrError = pcall(function()
			return ChangeHistoryService:TryBeginRecording(name, name)
		end)
		if okBegin then id = recordingOrError end
		if id then
			ownsRecording = true
			recordingOwner = currentThread
		elseif requireRecording then
			local detail = okBegin and "Studio did not grant a recording" or tostring(recordingOrError)
			error("BuildKit batch refused before mutation: unable to begin ChangeHistory recording (" .. detail .. ")", 0)
		end
	elseif not nestedRecording then
		-- Never let a different coroutine mutate while an atomic batch owns the
		-- recording. Otherwise its changes could be committed or cancelled as part
		-- of a batch it does not belong to.
		error("BuildKit mutation refused before mutation: another BuildKit task owns the active ChangeHistory recording", 0)
	end

	local participatesInRecording = ownsRecording or nestedRecording
	if participatesInRecording then recordingDepth += 1 end
	local ok, res = pcall(fn)
	if participatesInRecording then recordingDepth -= 1 end
	if ownsRecording then recordingOwner = nil end

	if ownsRecording then
		local finishOperation = ok and Enum.FinishRecordingOperation.Commit or Enum.FinishRecordingOperation.Cancel
		local okFinish, finishError = pcall(function()
			ChangeHistoryService:FinishRecording(id, finishOperation)
		end)
		if not okFinish then
			-- The wrapper state is already clear. Make one best-effort cancellation
			-- attempt so Studio does not retain an open recording after any finish error.
			pcall(function()
				ChangeHistoryService:FinishRecording(id, Enum.FinishRecordingOperation.Cancel)
			end)
			error("BuildKit could not finish ChangeHistory recording: " .. tostring(finishError), 0)
		end
	end
	if not ok then error(res, 0) end
	return res
end

local function recorded(name, fn)
	return runRecorded(name, fn, false)
end

local function requiredRecorded(name, fn)
	return runRecorded(name, fn, true)
end

-- ---------- geometry helpers -------------------------------------------------
local function colorOf(arr, default)
	if arr and #arr == 3 then
		return Color3.fromRGB(arr[1], arr[2], arr[3])
	end
	return default
end

local function matOf(name, default)
	if name then
		local ok, m = pcall(function()
			return Enum.Material[name]
		end)
		if ok and m then
			return m
		end
	end
	return default
end

local function findInst(target)
	if not target or target == "" or target == "workspace" then
		return workspace
	end
	return workspace:FindFirstChild(target, true)
end

-- workspace.CurrentCamera can be nil (edit mode with the viewport closed, or a fresh
-- session before Studio wires the camera up). Every camera handler must route through
-- this so a nil camera fails with a clear message instead of a raw dereference error.
local function camera()
	local cam = workspace.CurrentCamera
	if not cam then
		error("no active camera — open/focus the Studio 3D viewport, then retry")
	end
	return cam
end

local function bboxOf(inst)
	if inst:IsA("Model") then
		local cf, size = inst:GetBoundingBox()
		return cf.Position, size
	elseif inst:IsA("BasePart") then
		return inst.Position, inst.Size
	else
		-- container / workspace: union over BaseParts. Expand over each part's 8 oriented-box
		-- corners (not axis-aligned Position±Size/2) so rotated loose parts aren't clipped.
		local min, max
		for _, d in ipairs(inst:GetDescendants()) do
			if d:IsA("BasePart") then
				local sx, sy, sz = d.Size.X / 2, d.Size.Y / 2, d.Size.Z / 2
				for _, sgn in ipairs({
					{ 1, 1, 1 }, { 1, 1, -1 }, { 1, -1, 1 }, { 1, -1, -1 },
					{ -1, 1, 1 }, { -1, 1, -1 }, { -1, -1, 1 }, { -1, -1, -1 },
				}) do
					local c = (d.CFrame * CFrame.new(sgn[1] * sx, sgn[2] * sy, sgn[3] * sz)).Position
					if not min then
						min, max = c, c
					else
						min = Vector3.new(math.min(min.X, c.X), math.min(min.Y, c.Y), math.min(min.Z, c.Z))
						max = Vector3.new(math.max(max.X, c.X), math.max(max.Y, c.Y), math.max(max.Z, c.Z))
					end
				end
			end
		end
		if not min then
			return Vector3.new(0, 0, 0), Vector3.new(10, 10, 10)
		end
		return (min + max) / 2, (max - min)
	end
end

local function getBBox(target)
	local inst = findInst(target)
	if not inst then
		error("target not found: " .. tostring(target))
	end
	return bboxOf(inst)
end

-- Flatten a target to its BaseParts (includes the instance itself if it is one).
local function partsOf(inst)
	local list = {}
	if inst:IsA("BasePart") then
		table.insert(list, inst)
	end
	for _, d in ipairs(inst:GetDescendants()) do
		if d:IsA("BasePart") then
			table.insert(list, d)
		end
	end
	return list
end

-- Apply a world-space transform (pre-multiplied) to a Model or BasePart.
local function pivotWorld(inst, worldCF)
	if inst:IsA("Model") then
		inst:PivotTo(worldCF * inst:GetPivot())
	elseif inst:IsA("BasePart") then
		inst.CFrame = worldCF * inst.CFrame
	end
end

-- Round to 1 decimal so JSON readbacks stay compact (cheap "eyes" for the LLM).
local function r1(n)
	return math.floor(n * 10 + 0.5) / 10
end

-- Compact recursive scene readback: name/class/bbox per node, BasePart props,
-- children to `depth`. Lets the LLM verify a build/edit in text without a capture.
local function describeInst(inst, depth)
	local c, sz = bboxOf(inst)
	local node = {
		name = inst.Name,
		class = inst.ClassName,
		center = { r1(c.X), r1(c.Y), r1(c.Z) },
		size = { r1(sz.X), r1(sz.Y), r1(sz.Z) },
	}
	if inst:IsA("BasePart") then
		node.anchored = inst.Anchored
		node.material = inst.Material.Name
		node.color = {
			math.floor(inst.Color.R * 255 + 0.5),
			math.floor(inst.Color.G * 255 + 0.5),
			math.floor(inst.Color.B * 255 + 0.5),
		}
		if inst.Transparency > 0 then
			node.transparency = r1(inst.Transparency)
		end
	end
	local kids = inst:GetChildren()
	node.childCount = #kids
	if depth > 0 and #kids > 0 then
		node.children = {}
		for _, k in ipairs(kids) do
			if #node.children >= 40 then
				node.truncated = true
				break
			end
			table.insert(node.children, describeInst(k, depth - 1))
		end
	end
	return node
end

local function makeBox(parent, cx, cy, cz, sx, sy, sz, color, mat, name)
	local p = Instance.new("Part")
	p.Anchored = true
	p.Size = Vector3.new(sx, sy, sz)
	p.CFrame = CFrame.new(cx, cy, cz)
	p.Color = color
	p.Material = mat
	p.TopSurface = Enum.SurfaceType.Smooth
	p.BottomSurface = Enum.SurfaceType.Smooth
	if name then
		p.Name = name
	end
	p.Parent = parent
	return p
end

-- ---------- rounded-detail helpers (fidelity: legs / pulls / knobs / spouts) ----
-- a Cylinder oriented along an axis: "x" (length = local X, default), "y" (vertical),
-- "z" (along depth). len = length on that axis; dia = diameter. NOTE rbx_qa reads
-- world-AABBs so rotated cylinders look like fat boxes — expect harmless overlap/
-- z-fight flags on cylinder detail; trust the capture.
local function makeCyl(parent, cx, cy, cz, len, dia, axis, color, mat, name)
	local p = Instance.new("Part")
	p.Shape = Enum.PartType.Cylinder
	p.Anchored = true
	p.Size = Vector3.new(len, dia, dia)
	local cf = CFrame.new(cx, cy, cz)
	if axis == "y" then
		cf = cf * CFrame.Angles(0, 0, math.rad(90))
	elseif axis == "z" then
		cf = cf * CFrame.Angles(0, math.rad(90), 0)
	end
	p.CFrame = cf
	p.Color = color
	p.Material = mat or Enum.Material.SmoothPlastic
	p.TopSurface = Enum.SurfaceType.Smooth
	p.BottomSurface = Enum.SurfaceType.Smooth
	if name then p.Name = name end
	p.Parent = parent
	return p
end

local function makeBall(parent, cx, cy, cz, dia, color, mat, name)
	local p = Instance.new("Part")
	p.Shape = Enum.PartType.Ball
	p.Anchored = true
	p.Size = Vector3.new(dia, dia, dia)
	p.CFrame = CFrame.new(cx, cy, cz)
	p.Color = color
	p.Material = mat or Enum.Material.SmoothPlastic
	if name then p.Name = name end
	p.Parent = parent
	return p
end

-- modern bar pull: a horizontal round bar standing off the front on 2 short posts.
local function barPull(parent, cx, cy, frontZ, w, color)
	local bw = math.clamp(w * 0.6, 1.2, 3.0)
	makeCyl(parent, cx, cy, frontZ + 0.34, bw, 0.16, "x", color, Enum.Material.Metal, "Pull")
	for _, s in ipairs({ -1, 1 }) do
		-- post spans from INTO the drawer front (frontZ-0.07) out to the bar — touches both
		makeBox(parent, cx + s * bw * 0.42, cy, frontZ + 0.15, 0.13, 0.13, 0.44, color, Enum.Material.Metal, "PullPost")
	end
end

-- round knob: a short stem + a ball cap standing off the front.
local function roundKnob(parent, x, y, frontZ, color)
	makeCyl(parent, x, y, frontZ + 0.11, 0.42, 0.14, "z", color, Enum.Material.Metal, "KnobStem") -- stem reaches INTO the door (frontZ-0.1) so it's joined
	makeBall(parent, x, y, frontZ + 0.34, 0.42, color, Enum.Material.Metal, "Knob")
end

-- a turned round leg (single vertical cylinder from y0 to y1).
local function roundLeg(parent, x, y0, y1, z, dia, color, mat, name)
	return makeCyl(parent, x, (y0 + y1) / 2, z, y1 - y0, dia, "y", color, mat, name or "Leg")
end

local _regenTarget = nil -- during in-place regen, getOrMakeModel returns this instead of a new Model
local function getOrMakeModel(parentName, name)
	if _regenTarget then
		return _regenTarget
	end
	local parent = workspace
	if parentName then
		local found = workspace:FindFirstChild(parentName, true)
		if found and found:IsA("Model") then
			parent = found
		end
	end
	local m = Instance.new("Model")
	m.Name = name
	m.Parent = parent
	return m
end

-- ===== Parametric furniture: self-describing, editable, plugin-regenerated =======
-- Each built piece is TAGGED with its spec (Width/Height/Depth/Color attributes + a
-- BuildKitSpec JSON for nested fields). The plugin WATCHES these models and rebuilds
-- the geometry in place when an attribute changes — tweak a value in the Properties
-- panel and it regenerates. (A real engine ProceduralModel only renders when Roblox's
-- backend created it, so BuildKit acts as the engine here.)
local regenBuildKit -- forward decl (assigned after the builders are defined)
local BUILDERS -- forward decl (kind -> builder fn; filled after the builders)
local PARAMETRIC_KINDS = {
	cabinet = true, table = true, shelf = true, bed = true, chair = true, sofa = true,
	armchair = true, desk = true, nightstand = true, dresser = true, wardrobe = true,
	fridge = true, stove = true, toilet = true, bathtub = true, prop = true,
	glazing = true, arcade = true,
}
local _watched, _pending, _regenBusy = {}, {}, {}
local GENERATED_CHILD_ATTRIBUTE = "BuildKitGenerated"

local function isInternalBuildKitAttribute(attr)
	return string.sub(attr, 1, 8) == "BuildKit"
end

local function markGeneratedChildren(model)
	for _, child in ipairs(model:GetChildren()) do
		child:SetAttribute(GENERATED_CHILD_ATTRIBUTE, true)
		-- Mark nested generated parts too.  A generated drawer/door is a child Model,
		-- while its actual BaseParts are descendants; QA and fix passes must be able to
		-- distinguish those from hand-added geometry without moving user-owned parts.
		for _, descendant in ipairs(child:GetDescendants()) do
			if descendant:IsA("BasePart") or descendant:IsA("Model") then
				descendant:SetAttribute(GENERATED_CHILD_ATTRIBUTE, true)
			end
		end
	end
end

local function tagBuildKit(model, spec)
	if not (model and spec) then return end
	-- Map-plan identity applies to EVERY generated model, including structural room /
	-- slab / stairs kinds that are not parametric. This makes staged execution
	-- restart-safe and lets plan_check reconcile the live scene by stable operation id.
	if spec.planId then model:SetAttribute("BuildKitPlanId", tostring(spec.planId)) end
	if spec.planDigest then model:SetAttribute("BuildKitPlanDigest", tostring(spec.planDigest)) end
	if spec.stageId then model:SetAttribute("BuildKitStageId", tostring(spec.stageId)) end
	if spec.opId then model:SetAttribute("BuildKitOpId", tostring(spec.opId)) end
	if spec.structureId then model:SetAttribute("BuildKitStructureId", tostring(spec.structureId)) end
	if type(spec.structureRotation) == "table" and #spec.structureRotation == 3 then
		model:SetAttribute("BuildKitStructureRotationX", tonumber(spec.structureRotation[1]) or 0)
		model:SetAttribute("BuildKitStructureRotationY", tonumber(spec.structureRotation[2]) or 0)
		model:SetAttribute("BuildKitStructureRotationZ", tonumber(spec.structureRotation[3]) or 0)
	end
	-- Semantic tags are deliberately persisted on the generated model.  They are
	-- consumed by QA (glazing, fixtures, protected circulation) and by staged
	-- verification; arbitrary existing models do not acquire these tags.
	if spec.role ~= nil then model:SetAttribute("BuildKitRole", tostring(spec.role)) end
	if spec.semanticRole ~= nil then model:SetAttribute("BuildKitSemanticRole", tostring(spec.semanticRole)) end
	if spec.constructionRole ~= nil then model:SetAttribute("BuildKitConstructionRole", tostring(spec.constructionRole)) end
	if spec.semanticId ~= nil then model:SetAttribute("BuildKitSemanticId", tostring(spec.semanticId)) end
	if spec.capacity ~= nil then model:SetAttribute("BuildKitCapacity", tonumber(spec.capacity) or 0) end
	if spec.support ~= nil then model:SetAttribute("BuildKitSupport", tostring(spec.support)) end
	if spec.supportSurface ~= nil then model:SetAttribute("BuildKitSupportSurface", spec.supportSurface == true or tostring(spec.supportSurface)) end
	if spec.supports ~= nil then model:SetAttribute("BuildKitSupports", tostring(spec.supports)) end
	if spec.relation ~= nil then model:SetAttribute("BuildKitRelation", tostring(spec.relation)) end
	if spec.joint ~= nil then model:SetAttribute("BuildKitJoint", tostring(spec.joint)) end
	if spec.jointWith ~= nil then model:SetAttribute("BuildKitJointWith", tostring(spec.jointWith)) end
	if spec.trimJoint ~= nil then model:SetAttribute("BuildKitTrimJoint", spec.trimJoint == true or tostring(spec.trimJoint)) end
	if spec.fixture == true or tostring(spec.role or ""):lower() == "fixture" then model:SetAttribute("BuildKitFixture", true) end
	if spec.protectedCirculation == true or spec.circulation == true or spec.circulationVolume == true
		or spec.circulationRoute ~= nil or tostring(spec.role or ""):lower() == "circulation"
		or tostring(spec.kind or ""):lower() == "circulation" then
		model:SetAttribute("BuildKitProtectedCirculation", true)
		if spec.circulationRoute ~= nil then model:SetAttribute("BuildKitCirculationRoute", tostring(spec.circulationRoute)) end
	end
	if spec.pairId ~= nil then model:SetAttribute("BuildKitPairId", tostring(spec.pairId)) end
	if spec.groupId ~= nil then model:SetAttribute("BuildKitGroupId", tostring(spec.groupId)) end
	-- Every generated model, including structural room/slab/stairs models, owns
	-- the children created by its builder. Children users add later remain unmarked
	-- and survive parametric swaps.
	markGeneratedChildren(model)
	if not PARAMETRIC_KINDS[spec.kind] then return end
	model:SetAttribute("BuildKitKind", spec.kind)
	local ok, json = pcall(function() return HttpService:JSONEncode(spec) end)
	if ok then model:SetAttribute("BuildKitSpec", json) end
	if spec.kind == "prop" then
		-- props resize uniformly via one Scale knob (W/H/D don't map to a free-form prop)
		model:SetAttribute("Scale", tonumber(spec.scale) or 1)
	elseif spec.size then
		model:SetAttribute("Width", spec.size[1])
		model:SetAttribute("Height", spec.size[2])
		model:SetAttribute("Depth", spec.size[3])
	end
	if spec.color then
		model:SetAttribute("Color", Color3.fromRGB(spec.color[1], spec.color[2], spec.color[3]))
	end
end

local function watchBuildKit(model)
	if _watched[model] or not model:GetAttribute("BuildKitKind") then return end
	_watched[model] = true
	model.AttributeChanged:Connect(function(attr)
		-- ignore internal tags + ignore changes made BY a regen
		if isInternalBuildKitAttribute(attr) or _regenBusy[model] or _pending[model] then return end
		_pending[model] = true
		task.defer(function() -- debounce so multi-attribute edits batch into one rebuild
			_pending[model] = nil
			if model.Parent and regenBuildKit then regenBuildKit(model) end
		end)
	end)
	model.AncestryChanged:Connect(function()
		if not model.Parent then _watched[model] = nil end
	end)
end

local function scanBuildKit()
	for _, m in ipairs(workspace:GetDescendants()) do
		if m:IsA("Model") and m:GetAttribute("BuildKitKind") then watchBuildKit(m) end
	end
end

-- ===== Quality kit: real-proportion defaults, era presets, weathering, sit-Seats,
-- bevel + plinth + CSG (opt-in, guarded) ========================================
-- sane default sizes (studs) per kind so output looks right with no size given.
local DEFAULT_SIZE = {
	chair = { 2.4, 3.4, 2.4 }, sofa = { 9, 3, 3.6 }, armchair = { 4, 3, 3.6 }, table = { 7, 3, 4 },
	desk = { 7, 3, 3.2 }, nightstand = { 2.6, 2.8, 2.2 }, dresser = { 8, 4, 2.4 }, wardrobe = { 7, 10, 2.6 },
	bed = { 7, 3.5, 8 }, shelf = { 4, 8, 1.6 }, cabinet = { 16, 7, 3.2 }, fridge = { 4.5, 9, 3.5 },
	stove = { 5, 6, 3.4 }, toilet = { 2.6, 4, 3.6 }, bathtub = { 3.5, 2.5, 7 },
}
-- era/style presets: bundles of color/material/style/hardware merged in (no override of explicit fields).
local PRESETS = {
	victorian = { color = { 92, 60, 40 }, material = "Wood", style = "shaker", hardwareColor = { 150, 120, 60 }, weather = true },
	midcentury = { color = { 150, 112, 72 }, material = "WoodPlanks", hardwareColor = { 184, 186, 190 } },
	rustic = { color = { 120, 86, 56 }, material = "Wood", hardwareColor = { 96, 74, 52 }, weather = true },
	modern = { color = { 232, 234, 236 }, material = "SmoothPlastic", hardwareColor = { 120, 122, 128 } },
	artdeco = { color = { 64, 52, 44 }, material = "WoodPlanks", hardwareColor = { 198, 168, 96 } },
	-- muted, cohesive kitchen (cream cabinet, soft sage counter, warm wood) — the
	-- KitchenUnit-style restraint: matched low-contrast tones read higher quality.
	farmhouse = { color = { 234, 228, 214 }, material = "SmoothPlastic", style = "shaker", counterColor = { 150, 166, 150 }, counterMaterial = "SmoothPlastic", backsplashColor = { 224, 218, 204 }, hardwareColor = { 120, 112, 96 } },
}
local function prepSpec(spec)
	if type(spec) ~= "table" then return spec end
	local pre = spec.preset and PRESETS[tostring(spec.preset):lower()]
	if pre then
		for k, v in pairs(pre) do
			if spec[k] == nil then spec[k] = v end
		end
	end
	if not spec.size and DEFAULT_SIZE[spec.kind] then
		spec.size = DEFAULT_SIZE[spec.kind]
	end
	return spec
end

-- subtle weathering so surfaces aren't dead-flat uniform (tiny per-part colour jitter).
local function applyWeather(model)
	for _, d in ipairs(model:GetDescendants()) do
		if d:IsA("BasePart") and d.Material ~= Enum.Material.Glass and d.Material ~= Enum.Material.Neon then
			local c, j = d.Color, (math.random() - 0.5) * 0.06
			d.Color = Color3.new(math.clamp(c.R + j, 0, 1), math.clamp(c.G + j, 0, 1), math.clamp(c.B + j, 0, 1))
		end
	end
end

-- one invisible Roblox Seat over a seating piece's cushion so a player can sit.
local function addSitSeat(model, cx, cz, w, d, seatTop)
	local s = Instance.new("Seat")
	s.Name = "SitSeat"; s.Anchored = true
	s.Size = Vector3.new(math.max(1, w), 0.4, math.max(1, d))
	s.CFrame = CFrame.new(cx, seatTop + 0.25, cz)
	s.Transparency = 1; s.CanCollide = true
	s.TopSurface = Enum.SurfaceType.Smooth; s.BottomSurface = Enum.SurfaceType.Smooth
	s.Parent = model
end

-- cheap bevel: thin 45deg wedge strips along the front+back top edges of a slab (no CSG).
local function bevelTopEdges(model, cx, topY, cz, w, d, col, mat)
	for _, sz in ipairs({ -1, 1 }) do
		local wp = Instance.new("WedgePart")
		wp.Name = "Bevel"; wp.Anchored = true
		wp.Size = Vector3.new(w, 0.25, 0.25)
		wp.CFrame = CFrame.new(cx, topY - 0.12, cz + sz * (d / 2 - 0.12)) * CFrame.Angles(0, sz < 0 and math.rad(180) or 0, 0)
		wp.Color = col; wp.Material = mat
		wp.Parent = model
	end
end

-- 2-tier plinth base under a case good (procedural-gen style), opt-in. baseY = carcass bottom.
local function plinthBase(model, cx, cz, w, d, baseY, col, mat)
	makeBox(model, cx, baseY - 0.25, cz, w + 0.6, 0.5, d + 0.4, col, mat, "PlinthBottom")
	makeBox(model, cx, baseY - 0.7, cz, w + 0.3, 0.4, d + 0.2, col, mat, "PlinthTop")
end

-- CSG (opt-in spec.csg): union the model's DIRECT static carcass parts into one smooth
-- shell, leaving sub-Models (drawers/doors/sink) untouched. pcall-guarded -> on any
-- failure the original parts are kept, so a build can never break.
local GeometryService = nil
pcall(function() GeometryService = game:GetService("GeometryService") end)
local function csgShell(model)
	if not GeometryService then return end
	local parts = {}
	for _, d in ipairs(model:GetChildren()) do
		if d:IsA("BasePart") and not d:IsA("UnionOperation") and d.Name ~= "SitSeat" then
			parts[#parts + 1] = d
		end
	end
	if #parts < 2 then return end
	local _, sz0 = model:GetBoundingBox()
	local primary = parts[1]
	local rest = {}
	for i = 2, #parts do
		rest[#rest + 1] = parts[i]
	end
	-- classic part method returns the UnionOperation directly (GeometryService:UnionAsync
	-- returns a TABLE here, not the part — that was the carcass-destroying bug).
	local ok, union = pcall(function()
		return primary:UnionAsync(rest)
	end)
	-- BULLETPROOF: only replace the carcass if we got a real BasePart of sane footprint.
	-- Otherwise leave the original parts untouched (csg becomes a harmless no-op) — a bad
	-- union must NEVER destroy the geometry.
	if not ok or typeof(union) ~= "Instance" or not union:IsA("BasePart") then
		return
	end
	if union.Size.X < sz0.X * 0.6 or union.Size.Y < sz0.Y * 0.6 or union.Size.Z < sz0.Z * 0.6 then
		pcall(function() union:Destroy() end)
		return
	end
	union.Name = "Shell"; union.Anchored = true; union.Parent = model
	for _, p in ipairs(parts) do
		pcall(function() p:Destroy() end)
	end
	model.PrimaryPart = union
end

-- Post-build quality is best-effort: guarded helpers leave usable builder geometry on
-- failure rather than aborting a build/regeneration. Props perform their own specialized
-- subtract/union in buildProp, so never run the generic shell union on them as well.
local function applyQuality(model, spec)
	if not (model and type(spec) == "table") then return end
	if spec.csg and spec.kind ~= "prop" then pcall(csgShell, model) end
	if spec.weather then pcall(applyWeather, model) end
end

-- Generic primitive for the `prop` composer. One part from a spec: shape (box/
-- cylinder/ball/wedge), local pos (offset from the prop origin), size, optional
-- rotation (deg), color/material/neon/transparency, optional PointLight.
-- NOTE: a Cylinder's length is along its LOCAL X — rotate to orient it.
local PART_SHAPES = { box = Enum.PartType.Block, cylinder = Enum.PartType.Cylinder, ball = Enum.PartType.Ball }

-- Pillar 3 (effects): attach a tuned ParticleEmitter (+ additive LightEmission glow) for
-- fire/smoke/magic/energy/sparkle. Research steer: use ParticleEmitter (NOT Fire/Smoke
-- shortcuts) with lifetime Color/Size/Transparency sequences. A part opts in via
-- `fx = "fire"` or `fx = {preset="magic", color=[r,g,b], rate=40, size=1.5, speed=2, texture=...}`.
local FX_TEX = {
	fire = "rbxasset://textures/particles/fire_main.dds",
	smoke = "rbxasset://textures/particles/smoke_main.dds",
	sparkles = "rbxasset://textures/particles/sparkles_main.dds",
}
local function nseq(a, b, c) -- 3-keypoint NumberSequence (start / mid@0.5 / end)
	return NumberSequence.new({
		NumberSequenceKeypoint.new(0, a),
		NumberSequenceKeypoint.new(0.5, b),
		NumberSequenceKeypoint.new(1, c),
	})
end
local FX_PRESETS = {
	fire = function(e)
		e.Texture = FX_TEX.fire
		e.Color = ColorSequence.new(Color3.fromRGB(255, 200, 70), Color3.fromRGB(160, 40, 10))
		e.Size = nseq(0.2, 0.9, 0.1); e.Transparency = nseq(0.25, 0.4, 1)
		e.Lifetime = NumberRange.new(0.4, 0.8); e.Rate = 32; e.Speed = NumberRange.new(1.5, 3)
		e.SpreadAngle = Vector2.new(8, 8); e.Acceleration = Vector3.new(0, 6, 0)
		e.LightEmission = 0.85; e.LightInfluence = 0; e.RotSpeed = NumberRange.new(-40, 40)
	end,
	smoke = function(e)
		e.Texture = FX_TEX.smoke
		e.Color = ColorSequence.new(Color3.fromRGB(95, 95, 95), Color3.fromRGB(40, 40, 40))
		e.Size = nseq(0.4, 1.3, 2.2); e.Transparency = nseq(0.6, 0.75, 1)
		e.Lifetime = NumberRange.new(1.2, 2.2); e.Rate = 12; e.Speed = NumberRange.new(1, 2)
		e.SpreadAngle = Vector2.new(14, 14); e.Acceleration = Vector3.new(0, 3, 0)
		e.LightEmission = 0; e.RotSpeed = NumberRange.new(-15, 15)
	end,
	magic = function(e)
		e.Texture = FX_TEX.sparkles
		e.Color = ColorSequence.new(Color3.fromRGB(180, 90, 255), Color3.fromRGB(90, 200, 255))
		e.Size = nseq(0.1, 0.45, 0); e.Transparency = nseq(0.1, 0.3, 1)
		e.Lifetime = NumberRange.new(0.6, 1.3); e.Rate = 28; e.Speed = NumberRange.new(0.5, 2)
		e.SpreadAngle = Vector2.new(28, 28); e.Acceleration = Vector3.new(0, 1.5, 0)
		e.LightEmission = 1; e.LightInfluence = 0; e.RotSpeed = NumberRange.new(-90, 90)
	end,
	energy = function(e)
		e.Texture = FX_TEX.sparkles
		e.Color = ColorSequence.new(Color3.fromRGB(90, 255, 190), Color3.fromRGB(40, 170, 255))
		e.Size = nseq(0.15, 0.35, 0); e.Transparency = nseq(0.05, 0.3, 1)
		e.Lifetime = NumberRange.new(0.3, 0.7); e.Rate = 40; e.Speed = NumberRange.new(2, 5)
		e.SpreadAngle = Vector2.new(20, 20); e.LightEmission = 1; e.LightInfluence = 0
	end,
	sparkle = function(e)
		e.Texture = FX_TEX.sparkles
		e.Color = ColorSequence.new(Color3.fromRGB(255, 250, 220), Color3.fromRGB(255, 200, 90))
		e.Size = nseq(0.08, 0.25, 0); e.Transparency = nseq(0.1, 0.4, 1)
		e.Lifetime = NumberRange.new(0.5, 1); e.Rate = 16; e.Speed = NumberRange.new(0.3, 1)
		e.SpreadAngle = Vector2.new(40, 40); e.LightEmission = 1; e.LightInfluence = 0
	end,
}
local function attachFx(part, fx)
	if not fx then return end
	if type(fx) == "string" then fx = { preset = fx } end
	if type(fx) ~= "table" then return end
	local preset = FX_PRESETS[tostring(fx.preset or "fire"):lower()] or FX_PRESETS.fire
	local e = Instance.new("ParticleEmitter")
	preset(e)
	if type(fx.color) == "table" and #fx.color == 3 then
		e.Color = ColorSequence.new(Color3.fromRGB(fx.color[1], fx.color[2], fx.color[3]))
	end
	if tonumber(fx.rate) then e.Rate = tonumber(fx.rate) end
	if tonumber(fx.speed) then e.Speed = NumberRange.new(tonumber(fx.speed) * 0.5, tonumber(fx.speed)) end
	if tonumber(fx.size) then -- scale every Size keypoint
		local s = tonumber(fx.size)
		local kp = {}
		for _, k in ipairs(e.Size.Keypoints) do kp[#kp + 1] = NumberSequenceKeypoint.new(k.Time, k.Value * s) end
		e.Size = NumberSequence.new(kp)
	end
	if fx.texture then e.Texture = tostring(fx.texture) end
	e.Parent = part
	return e
end

-- Non-fatal build warnings (degenerate/oversize/ball-collapse), surfaced in the build result.
-- handlers.build clears this at the start of each build and merges it into the qa warnings.
local buildWarnings = {}
local function makePart(parent, ps, ox, oy, oz)
	local shape = tostring(ps.shape or "box"):lower()
	local sz = ps.size or { 1, 1, 1 }
	local pos = ps.pos or { 0, 0, 0 }
	-- D: primitive guards. A non-positive axis collapses the part -> clamp + warn. A non-uniform
	-- BALL can't be an ellipsoid (Roblox renders the MIN axis as a sphere) -> make it uniform (mean)
	-- so the result matches the intended bulk, and warn rather than silently shrink to a tiny sphere.
	sz = { tonumber(sz[1]) or 1, tonumber(sz[2]) or 1, tonumber(sz[3]) or 1 }
	local nm = ps.name or shape
	for i = 1, 3 do
		if sz[i] <= 0.001 then
			buildWarnings[#buildWarnings + 1] = string.format("'%s' had a non-positive size axis -> clamped to 0.05", nm)
			sz[i] = 0.05
		end
	end
	if shape == "ball" and math.max(sz[1], sz[2], sz[3]) - math.min(sz[1], sz[2], sz[3]) > 0.05 then
		local mean = (sz[1] + sz[2] + sz[3]) / 3
		buildWarnings[#buildWarnings + 1] = string.format("ball '%s' non-uniform [%.2f,%.2f,%.2f] -> Roblox renders a min-axis sphere; made uniform %.2f (use a cylinder/CSG for an elongated round shape)", nm, sz[1], sz[2], sz[3], mean)
		sz = { mean, mean, mean }
	end
	local p
	if shape == "wedge" then
		p = Instance.new("WedgePart")
	else
		p = Instance.new("Part")
		p.Shape = PART_SHAPES[shape] or Enum.PartType.Block
	end
	p.Anchored = true
	p.Size = Vector3.new(sz[1], sz[2], sz[3])
	local cf
	if ps.groupRot then
		cf = CFrame.new(ox, oy, oz)
			* CFrame.Angles(math.rad(ps.groupRot[1]), math.rad(ps.groupRot[2]), math.rad(ps.groupRot[3]))
			* CFrame.new(pos[1], pos[2], pos[3])
	else
		cf = CFrame.new(ox + pos[1], oy + pos[2], oz + pos[3])
	end
	if ps.rot then
		cf = cf * CFrame.Angles(math.rad(ps.rot[1]), math.rad(ps.rot[2]), math.rad(ps.rot[3]))
	end
	p.CFrame = cf
	p.Color = colorOf(ps.color, Color3.fromRGB(160, 160, 160))
	p.Material = ps.neon and Enum.Material.Neon or matOf(ps.material, Enum.Material.SmoothPlastic)
	p.Transparency = ps.transparency or 0
	-- Preserve explicit physics properties, then apply safe defaults only to a
	-- declared generated glazing role.  Material.Glass by itself is intentionally
	-- not semantic: existing/untagged glass keeps its authored collision policy.
	local role = ps.role or ps.buildRole or ps.semanticRole
	local roleName = role and tostring(role):lower() or ""
	local declaredGlazing = ps.glazing == true or roleName == "glazing" or roleName == "window-glazing"
	if declaredGlazing then
		p:SetAttribute("BuildKitGlazing", true)
		p:SetAttribute("BuildKitRole", tostring(role or "glazing"))
		if ps.transparency == nil then p.Transparency = 0.35 end
		if ps.canCollide == nil then p.CanCollide = false end
		if ps.canQuery == nil then p.CanQuery = false end
		if ps.canTouch == nil then p.CanTouch = false end
	end
	if ps.canCollide ~= nil then p.CanCollide = ps.canCollide end
	if ps.canQuery ~= nil then p.CanQuery = ps.canQuery end
	if ps.canTouch ~= nil then p.CanTouch = ps.canTouch end
	if role ~= nil then p:SetAttribute("BuildKitRole", tostring(role)) end
	if ps.semanticRole ~= nil then p:SetAttribute("BuildKitSemanticRole", tostring(ps.semanticRole)) end
	if ps.constructionRole ~= nil then p:SetAttribute("BuildKitConstructionRole", tostring(ps.constructionRole)) end
	if ps.semanticId ~= nil then p:SetAttribute("BuildKitSemanticId", tostring(ps.semanticId)) end
	if ps.capacity ~= nil then p:SetAttribute("BuildKitCapacity", tonumber(ps.capacity) or 0) end
	if ps.fixture == true then p:SetAttribute("BuildKitFixture", true) end
	if ps.support ~= nil then p:SetAttribute("BuildKitSupport", tostring(ps.support)) end
	if ps.supportSurface ~= nil then p:SetAttribute("BuildKitSupportSurface", ps.supportSurface == true or tostring(ps.supportSurface)) end
	if ps.supports ~= nil then p:SetAttribute("BuildKitSupports", tostring(ps.supports)) end
	if ps.relation ~= nil then p:SetAttribute("BuildKitRelation", tostring(ps.relation)) end
	if ps.joint ~= nil then p:SetAttribute("BuildKitJoint", tostring(ps.joint)) end
	if ps.jointWith ~= nil then p:SetAttribute("BuildKitJointWith", tostring(ps.jointWith)) end
	if ps.trimJoint ~= nil then p:SetAttribute("BuildKitTrimJoint", ps.trimJoint == true or tostring(ps.trimJoint)) end
	if ps.pairId ~= nil then p:SetAttribute("BuildKitPairId", tostring(ps.pairId)) end
	if ps.groupId ~= nil then p:SetAttribute("BuildKitGroupId", tostring(ps.groupId)) end
	if ps.circulation == true or ps.protectedCirculation == true or ps.circulationRoute ~= nil then
		p:SetAttribute("BuildKitProtectedCirculation", true)
		if ps.circulationRoute ~= nil then p:SetAttribute("BuildKitCirculationRoute", tostring(ps.circulationRoute)) end
	end
	p.TopSurface = Enum.SurfaceType.Smooth
	p.BottomSurface = Enum.SurfaceType.Smooth
	if ps.name then p.Name = ps.name end
	if ps.negate then p:SetAttribute("__negate", true) end -- subtracted during opt-in CSG
	p.Parent = parent
	if ps.light then
		local l = Instance.new("PointLight")
		l.Color = colorOf(ps.light.color, p.Color)
		l.Brightness = ps.light.brightness or 1
		l.Range = ps.light.range or 8
		l.Parent = p
	end
	if ps.fx then attachFx(p, ps.fx) end
	return p
end

-- Embedded in every built prop as a child Script so the prop is a SELF-CONTAINED
-- procedural model (KitchenUnit-style): at runtime it rebuilds its own geometry from
-- the stashed BuildKitParts (+ the Scale attribute), with no dependency on the plugin.
-- A bare model (just this script + attributes) builds itself; an already-built one only
-- rebuilds when Scale changes. (Scripts don't run in Edit, so edit-time regen still goes
-- through the plugin watcher — this is the runtime/standalone path.)
local PROP_REGEN_SOURCE = [==[
local model = script.Parent
local Http = game:GetService("HttpService")
local SHAPES = { box = Enum.PartType.Block, cylinder = Enum.PartType.Cylinder, ball = Enum.PartType.Ball }
local function col(a, d) if type(a) == "table" and #a == 3 then return Color3.fromRGB(a[1], a[2], a[3]) end return d end
local function matOf(n) if n then local ok, m = pcall(function() return Enum.Material[n] end) if ok and m then return m end end return Enum.Material.SmoothPlastic end
local FXT = { fire = "rbxasset://textures/particles/fire_main.dds", smoke = "rbxasset://textures/particles/smoke_main.dds", sparkles = "rbxasset://textures/particles/sparkles_main.dds" }
local function nseq(a, b, c) return NumberSequence.new({ NumberSequenceKeypoint.new(0, a), NumberSequenceKeypoint.new(0.5, b), NumberSequenceKeypoint.new(1, c) }) end
local function fx(part, f)
	if not f then return end
	if type(f) == "string" then f = { preset = f } end
	if type(f) ~= "table" then return end
	local pr = tostring(f.preset or "fire"):lower()
	local e = Instance.new("ParticleEmitter")
	if pr == "smoke" then
		e.Texture = FXT.smoke; e.Color = ColorSequence.new(Color3.fromRGB(95, 95, 95), Color3.fromRGB(40, 40, 40))
		e.Size = nseq(0.4, 1.3, 2.2); e.Transparency = nseq(0.6, 0.75, 1); e.Lifetime = NumberRange.new(1.2, 2.2)
		e.Rate = 12; e.Speed = NumberRange.new(1, 2); e.Acceleration = Vector3.new(0, 3, 0)
	elseif pr == "magic" or pr == "energy" or pr == "sparkle" then
		e.Texture = FXT.sparkles; e.Color = ColorSequence.new(Color3.fromRGB(150, 120, 255), Color3.fromRGB(80, 200, 255))
		e.Size = nseq(0.12, 0.4, 0); e.Transparency = nseq(0.1, 0.3, 1); e.Lifetime = NumberRange.new(0.5, 1.1)
		e.Rate = 30; e.Speed = NumberRange.new(0.5, 2.5); e.SpreadAngle = Vector2.new(25, 25); e.LightEmission = 1; e.LightInfluence = 0
	else
		e.Texture = FXT.fire; e.Color = ColorSequence.new(Color3.fromRGB(255, 200, 70), Color3.fromRGB(160, 40, 10))
		e.Size = nseq(0.2, 0.9, 0.1); e.Transparency = nseq(0.25, 0.4, 1); e.Lifetime = NumberRange.new(0.4, 0.8)
		e.Rate = 32; e.Speed = NumberRange.new(1.5, 3); e.Acceleration = Vector3.new(0, 6, 0); e.LightEmission = 0.85; e.LightInfluence = 0
	end
	if type(f.color) == "table" and #f.color == 3 then e.Color = ColorSequence.new(Color3.fromRGB(f.color[1], f.color[2], f.color[3])) end
	if tonumber(f.rate) then e.Rate = tonumber(f.rate) end
	e.Parent = part
end
local function getParts()
	local j = model:GetAttribute("BuildKitParts")
	if type(j) ~= "string" then return {} end
	local ok, d = pcall(function() return Http:JSONDecode(j) end)
	return (ok and type(d) == "table") and d or {}
end
local building = false
local function build()
	if building then return end
	building = true
	local scale = tonumber(model:GetAttribute("Scale")) or 1
	local c = model:GetPivot().Position
	for _, ch in ipairs(model:GetChildren()) do if ch:IsA("BasePart") then ch:Destroy() end end
	for _, ps in ipairs(getParts()) do
		local sz, pos = ps.size or { 1, 1, 1 }, ps.pos or { 0, 0, 0 }
		local p
		if tostring(ps.shape):lower() == "wedge" then
			p = Instance.new("WedgePart")
		else
			p = Instance.new("Part"); p.Shape = SHAPES[tostring(ps.shape or "box"):lower()] or Enum.PartType.Block
		end
		p.Anchored = true
		p.Size = Vector3.new(sz[1] * scale, sz[2] * scale, sz[3] * scale)
		local cf
		if ps.groupRot then
			cf = CFrame.new(c) * CFrame.Angles(math.rad(ps.groupRot[1]), math.rad(ps.groupRot[2]), math.rad(ps.groupRot[3])) * CFrame.new(pos[1] * scale, pos[2] * scale, pos[3] * scale)
		else
			cf = CFrame.new(c.X + pos[1] * scale, c.Y + pos[2] * scale, c.Z + pos[3] * scale)
		end
		if ps.rot then cf = cf * CFrame.Angles(math.rad(ps.rot[1]), math.rad(ps.rot[2]), math.rad(ps.rot[3])) end
		p.CFrame = cf
		p.Color = col(ps.color, Color3.fromRGB(160, 160, 160))
		p.Material = ps.neon and Enum.Material.Neon or matOf(ps.material)
		p.Transparency = ps.transparency or 0
		local role = ps.role or ps.buildRole or ps.semanticRole
		local roleName = role and tostring(role):lower() or ""
		local declaredGlazing = ps.glazing == true or roleName == "glazing" or roleName == "window-glazing"
		if declaredGlazing then
			p:SetAttribute("BuildKitGlazing", true)
			p:SetAttribute("BuildKitRole", tostring(role or "glazing"))
			if ps.transparency == nil then p.Transparency = 0.35 end
			if ps.canCollide == nil then p.CanCollide = false end
			if ps.canQuery == nil then p.CanQuery = false end
			if ps.canTouch == nil then p.CanTouch = false end
		end
		if ps.canCollide ~= nil then p.CanCollide = ps.canCollide end
		if ps.canQuery ~= nil then p.CanQuery = ps.canQuery end
		if ps.canTouch ~= nil then p.CanTouch = ps.canTouch end
		if role ~= nil then p:SetAttribute("BuildKitRole", tostring(role)) end
		if ps.pairId ~= nil then p:SetAttribute("BuildKitPairId", tostring(ps.pairId)) end
		if ps.groupId ~= nil then p:SetAttribute("BuildKitGroupId", tostring(ps.groupId)) end
		p.TopSurface = Enum.SurfaceType.Smooth; p.BottomSurface = Enum.SurfaceType.Smooth
		p.Parent = model
		if ps.fx then fx(p, ps.fx) end
		if ps.light then
			local l = Instance.new("PointLight"); l.Color = col(ps.light.color, p.Color)
			l.Brightness = ps.light.brightness or 1; l.Range = ps.light.range or 8; l.Parent = p
		end
	end
	if not model.PrimaryPart then model.PrimaryPart = model:FindFirstChildWhichIsA("BasePart") end
	building = false
end
local hasGeom = false
for _, ch in ipairs(model:GetChildren()) do if ch:IsA("BasePart") then hasGeom = true break end end
if not hasGeom then build() end
model:GetAttributeChangedSignal("Scale"):Connect(build)
]==]

-- Prop preset library: ready-made multi-part props (noir set-dressing) so a caller
-- can `{kind="prop", prop="lamp"}` instead of hand-listing primitives. Each entry
-- returns a parts list (same schema makePart takes); s.color overrides the hero
-- colour where it makes sense. Built base-at-origin (parts offset up from center).
local PROP_PRESETS
do
	local CER = { 222, 218, 208 } -- ceramic offwhite
	local WAX = { 224, 216, 196 }
	local WOOD = { 84, 62, 44 }
	local BRASS = { 132, 104, 56 }
	local BLACK = { 30, 30, 32 }
	local SHADE = { 212, 198, 168 }
	local PAPER = { 210, 202, 182 }
	local AMBER = { 140, 82, 36 }
	local VROT = { rot = { 0, 0, 90 } } -- cylinder upright (length along Y)
	local ZROT = { rot = { 0, 90, 0 } } -- cylinder axis along Z (disc faces +/-Z)
	local function pp(shape, x, y, z, sx, sy, sz, color, mat, extra)
		local t = { shape = shape, pos = { x, y, z }, size = { sx, sy, sz }, color = color, material = mat or "SmoothPlastic" }
		if extra then for k, v in pairs(extra) do t[k] = v end end
		return t
	end
	PROP_PRESETS = {
		mug = function(s)
			local b = s.color or CER
			return {
				pp("cylinder", 0, 0.45, 0, 0.9, 0.72, 0.72, b, "SmoothPlastic", VROT),
				pp("cylinder", 0, 0.88, 0, 0.05, 0.60, 0.60, { 96, 64, 42 }, "SmoothPlastic", VROT), -- coffee surface, inset from rim (reads as a full mug, not a closed cylinder)
				pp("box", 0.39, 0.63, 0, 0.38, 0.10, 0.12, b), -- top arm: inner edge bites body (x0.20 < r0.36) so it seats, not floats
				pp("box", 0.39, 0.30, 0, 0.38, 0.10, 0.12, b), -- bottom arm
				pp("box", 0.56, 0.465, 0, 0.10, 0.43, 0.12, b), -- outer grip bar (joins both arm ends)
			}
		end,
		bottle = function(s)
			local g = s.color or AMBER
			return {
				pp("cylinder", 0, 0.625, 0, 1.25, 0.78, 0.78, g, "Glass", { rot = { 0, 0, 90 }, transparency = 0.18 }), -- body w/ flat shoulder
				pp("cylinder", 0, 1.5, 0, 0.6, 0.32, 0.32, g, "Glass", { rot = { 0, 0, 90 }, transparency = 0.18 }), -- neck rising from the shoulder
				pp("cylinder", 0, 1.85, 0, 0.2, 0.36, 0.36, BLACK, "SmoothPlastic", VROT), -- cap
				pp("box", 0, 0.55, 0.31, 0.42, 0.55, 0.04, PAPER, "SmoothPlastic"), -- label, inset into the curve
			}
		end,
		glass = function(s)
			return {
				pp("cylinder", 0, 0.26, 0, 0.46, 0.54, 0.54, s.color or { 175, 105, 45 }, "SmoothPlastic", VROT), -- liquid (opaque amber, shows a fill line)
				pp("cylinder", 0, 0.36, 0, 0.72, 0.64, 0.64, { 225, 232, 235 }, "SmoothPlastic", { rot = { 0, 0, 90 }, transparency = 0.6 }), -- clear tumbler shell (SmoothPlastic, not Glass — Glass hides the liquid)
				pp("cylinder", 0, 0.72, 0, 0.05, 0.64, 0.64, { 232, 240, 243 }, "SmoothPlastic", { rot = { 0, 0, 90 }, transparency = 0.45 }), -- rim
			}
		end,
		ashtray = function(s)
			return {
				pp("cylinder", 0, 0.1, 0, 0.2, 1.5, 1.5, { 120, 120, 118 }, "Glass", { rot = { 0, 0, 90 }, transparency = 0.25 }),
				pp("cylinder", 0, 0.17, 0, 0.1, 1.05, 1.05, { 70, 70, 70 }, "SmoothPlastic", VROT),
				pp("cylinder", 0.28, 0.24, 0, 0.95, 0.11, 0.11, { 235, 232, 224 }, "SmoothPlastic"),
				pp("cylinder", 0.74, 0.24, 0, 0.09, 0.11, 0.11, { 210, 90, 30 }, "Neon", { light = { color = { 255, 120, 40 }, brightness = 1.2, range = 3 } }),
			}
		end,
		tablelamp = function(s)
			return {
				pp("cylinder", 0, 0.15, 0, 0.3, 1.6, 1.6, BRASS, "Metal", VROT),
				pp("cylinder", 0, 1.5, 0, 2.6, 0.22, 0.22, BRASS, "Metal", VROT),
				pp("box", 0, 2.9, 0, 0.3, 0.3, 0.3, BLACK, "SmoothPlastic"),
				pp("cylinder", 0, 3.55, 0, 1.3, 2.2, 2.2, s.color or SHADE, "SmoothPlastic", { rot = { 0, 0, 90 }, transparency = 0.12, light = { color = { 255, 228, 182 }, brightness = 2.2, range = 18 } }),
			}
		end,
		floorlamp = function(s)
			return {
				pp("cylinder", 0, 0.15, 0, 0.3, 1.9, 1.9, BRASS, "Metal", VROT),
				pp("cylinder", 0, 3.75, 0, 7.2, 0.2, 0.2, BRASS, "Metal", VROT),
				pp("cylinder", 0, 7.85, 0, 1.5, 2.5, 2.5, s.color or SHADE, "SmoothPlastic", { rot = { 0, 0, 90 }, transparency = 0.12, light = { color = { 255, 226, 180 }, brightness = 2.4, range = 22 } }),
			}
		end,
		book = function(s)
			local cov = s.color or { 110, 44, 44 }
			return {
				pp("box", 0, 0.16, 0, 1.5, 0.32, 1.05, cov, "SmoothPlastic"),
				pp("box", 0.06, 0.16, 0, 1.42, 0.22, 0.95, PAPER, "SmoothPlastic"),
				pp("box", -0.72, 0.16, 0, 0.08, 0.3, 1.0, cov, "SmoothPlastic"),
			}
		end,
		bookstack = function(s)
			local cols = { { 110, 44, 44 }, { 48, 66, 92 }, { 70, 88, 60 }, { 150, 120, 60 } }
			local ys = { 0.16, 0.5, 0.84, 1.16 }
			local rots = { 0, 7, -5, 3 }
			local ws = { 1.5, 1.4, 1.55, 1.3 }
			local out = {}
			for i = 1, 4 do
				out[#out + 1] = pp("box", 0, ys[i], 0, ws[i], 0.32, 1.05, cols[i], "SmoothPlastic", { rot = { 0, rots[i], 0 } })
				out[#out + 1] = pp("box", 0.06, ys[i], 0, ws[i] - 0.1, 0.22, 0.95, PAPER, "SmoothPlastic", { rot = { 0, rots[i], 0 } })
			end
			return out
		end,
		plate = function(s)
			local b = s.color or CER
			return {
				pp("cylinder", 0, 0.06, 0, 0.12, 0.85, 0.85, { 206, 200, 188 }, "SmoothPlastic", VROT), -- foot ring (raises the plate off the surface)
				pp("cylinder", 0, 0.20, 0, 0.16, 2.0, 2.0, b, "SmoothPlastic", VROT), -- plate body
			}
		end,
		candle = function(s)
			return {
				pp("cylinder", 0, 0.12, 0, 0.25, 1.0, 1.0, BRASS, "Metal", VROT),
				pp("cylinder", 0, 0.42, 0, 0.35, 0.5, 0.5, BRASS, "Metal", VROT),
				pp("cylinder", 0, 1.2, 0, 1.45, 0.36, 0.36, s.color or WAX, "SmoothPlastic", VROT),
				pp("box", 0, 1.95, 0, 0.04, 0.12, 0.04, { 20, 20, 20 }, "SmoothPlastic"),
				pp("ball", 0, 2.12, 0, 0.3, 0.3, 0.3, { 255, 180, 80 }, "Neon", { light = { color = { 255, 170, 90 }, brightness = 2.4, range = 12 } }),
			}
		end,
		pictureframe = function(s)
			return {
				pp("box", 0, 1.3, 0, 2.0, 2.6, 0.14, WOOD, "Wood"),
				pp("box", 0, 1.4, 0.08, 1.6, 2.0, 0.04, s.color or { 150, 148, 138 }, "SmoothPlastic"),
				pp("box", 0, 0.95, -0.45, 0.18, 1.7, 0.07, WOOD, "Wood", { rot = { 18, 0, 0 } }),
			}
		end,
		clock = function(s)
			local w = s.color or WOOD
			return {
				pp("box", 0, 0.8, 0, 2.0, 1.6, 1.0, w, "Wood"),
				pp("cylinder", 0, 1.6, 0, 1.0, 2.0, 2.0, w, "Wood", ZROT),
				pp("cylinder", 0, 1.0, 0.52, 0.06, 1.35, 1.35, { 236, 230, 216 }, "SmoothPlastic", ZROT),
				pp("box", 0, 1.22, 0.58, 0.05, 0.46, 0.03, { 30, 30, 30 }, "SmoothPlastic"),
				pp("box", 0, 1.05, 0.58, 0.05, 0.62, 0.03, { 30, 30, 30 }, "SmoothPlastic", { rot = { 0, 0, 60 } }),
			}
		end,
		telephone = function(s)
			return {
				pp("box", 0, 0.28, 0, 2.0, 0.56, 1.5, BLACK, "SmoothPlastic"),
				pp("cylinder", 0, 0.62, 0.2, 0.14, 1.1, 1.1, { 44, 44, 46 }, "SmoothPlastic", ZROT), -- dial plate
				pp("cylinder", 0, 0.62, 0.22, 0.06, 0.74, 0.74, { 118, 118, 122 }, "SmoothPlastic", ZROT), -- finger wheel
				pp("cylinder", 0, 0.62, 0.24, 0.05, 0.3, 0.3, { 214, 212, 206 }, "SmoothPlastic", ZROT), -- number card
				pp("box", -0.85, 0.62, -0.35, 0.2, 0.3, 0.3, BLACK, "SmoothPlastic"),
				pp("box", 0.85, 0.62, -0.35, 0.2, 0.3, 0.3, BLACK, "SmoothPlastic"),
				pp("box", 0, 0.9, -0.35, 1.9, 0.24, 0.3, BLACK, "SmoothPlastic"), -- handset bar (rests on cradle)
				pp("cylinder", -0.95, 0.74, -0.35, 0.42, 0.5, 0.5, BLACK, "SmoothPlastic", VROT),
				pp("cylinder", 0.95, 0.74, -0.35, 0.42, 0.5, 0.5, BLACK, "SmoothPlastic", VROT),
			}
		end,
		radio = function(s)
			local w = s.color or { 86, 60, 40 }
			return {
				pp("box", 0, 1.4, 0, 2.4, 2.4, 1.2, w, "Wood"),
				pp("cylinder", 0, 2.6, 0, 1.2, 2.4, 2.4, w, "Wood", ZROT),
				pp("box", 0, 1.7, 0.62, 1.6, 1.3, 0.06, { 52, 44, 38 }, "SmoothPlastic"),
				pp("cylinder", 0, 0.7, 0.62, 0.06, 0.8, 0.8, BRASS, "Metal", ZROT),
				pp("cylinder", -0.7, 0.5, 0.64, 0.2, 0.34, 0.34, BRASS, "Metal", ZROT),
				pp("cylinder", 0.7, 0.5, 0.64, 0.2, 0.34, 0.34, BRASS, "Metal", ZROT),
			}
		end,
		-- modern electronics ----------------------------------------------------
		smartphone = function(s)
			return {
				pp("box", 0, 0.07, 0, 1.05, 0.14, 2.05, { 28, 28, 30 }, "SmoothPlastic"), -- body (lies flat, screen up)
				pp("box", 0, 0.145, 0, 0.92, 0.04, 1.86, s.color or { 34, 44, 70 }, "SmoothPlastic"), -- screen
				pp("cylinder", 0, 0.155, 0.80, 0.04, 0.12, 0.12, { 55, 65, 85 }, "SmoothPlastic", VROT), -- front camera
			}
		end,
		laptop = function(s)
			local body = s.color or { 175, 178, 182 }
			return {
				pp("box", 0, 0.06, 0, 2.4, 0.12, 1.7, body, "Metal"), -- deck
				pp("box", 0, 0.12, 0.25, 2.1, 0.04, 1.0, { 44, 44, 48 }, "SmoothPlastic"), -- keyboard
				pp("box", 0, 0.12, -0.45, 0.7, 0.03, 0.42, { 130, 132, 136 }, "SmoothPlastic"), -- trackpad
				pp("box", 0, 0.9, -0.95, 2.4, 1.6, 0.08, body, "Metal", { rot = { -20, 0, 0 } }), -- lid (leans back)
				pp("box", 0, 0.92, -0.88, 2.2, 1.4, 0.03, { 24, 28, 40 }, "SmoothPlastic", { rot = { -20, 0, 0 } }), -- display
			}
		end,
		tv = function(s)
			local frame = s.color or { 22, 22, 24 }
			return { -- wide 16:9 flatscreen on two end feet + risers (reads as a TV, not a monitor)
				pp("box", 0, 2.5, 0, 6.4, 3.6, 0.18, frame, "SmoothPlastic"), -- bezel
				pp("box", 0, 2.5, 0.1, 6.2, 3.4, 0.04, { 16, 18, 26 }, "SmoothPlastic"), -- display
				pp("box", -2.4, 0.45, 0, 0.25, 0.7, 0.3, { 26, 26, 30 }, "SmoothPlastic"), -- riser L
				pp("box", 2.4, 0.45, 0, 0.25, 0.7, 0.3, { 26, 26, 30 }, "SmoothPlastic"), -- riser R
				pp("box", -2.4, 0.06, 0.1, 1.5, 0.1, 1.1, { 30, 30, 32 }, "SmoothPlastic"), -- foot L
				pp("box", 2.4, 0.06, 0.1, 1.5, 0.1, 1.1, { 30, 30, 32 }, "SmoothPlastic"), -- foot R
			}
		end,
		desklamp = function(s)
			local m = s.color or { 62, 64, 68 }
			return { -- midcentury task lamp: base, post, ball joint, angled arm, glowing globe head
				pp("cylinder", 0, 0.1, 0, 0.2, 1.4, 1.4, m, "Metal", VROT),
				pp("box", 0, 1.0, 0, 0.13, 1.8, 0.13, m, "Metal"),
				pp("ball", 0, 1.9, 0, 0.26, 0.26, 0.26, m, "Metal"),
				pp("box", 0.45, 2.05, 0, 0.13, 1.3, 0.13, m, "Metal", { rot = { 0, 0, 70 } }),
				pp("ball", 1.05, 1.9, 0, 0.85, 0.85, 0.85, { 220, 210, 180 }, "SmoothPlastic", { light = { color = { 255, 228, 182 }, brightness = 2, range = 14 } }),
			}
		end,
		-- kitchen / utility ------------------------------------------------------
		trashcan = function(s)
			local steel = s.color or { 170, 172, 176 }
			return { -- modern stainless step-can: body, rim band, lid, raised lid top, foot pedal
				pp("cylinder", 0, 1.5, 0, 3.0, 2.2, 2.2, steel, "Metal", VROT),
				pp("cylinder", 0, 2.92, 0, 0.12, 2.26, 2.26, { 120, 122, 126 }, "Metal", VROT),
				pp("cylinder", 0, 3.1, 0, 0.28, 2.3, 2.3, { 160, 162, 166 }, "Metal", VROT),
				pp("cylinder", 0, 3.28, 0, 0.16, 1.5, 1.5, { 155, 157, 161 }, "Metal", VROT),
				pp("box", 0, 0.12, 1.05, 0.7, 0.16, 0.45, { 90, 92, 96 }, "Metal"),
			}
		end,
		knifeblock = function(s)
			local wood = s.color or { 120, 82, 50 }
			local h = { rot = { -12, 0, 0 } } -- handles share the block's lean
			return { -- angled wood block with 5 staggered knife handles
				pp("box", 0, 1.1, 0, 1.8, 2.2, 1.4, wood, "Wood", h),
				pp("box", -0.6, 2.55, -0.32, 0.16, 0.95, 0.14, { 30, 28, 26 }, "SmoothPlastic", h),
				pp("box", -0.3, 2.6, -0.3, 0.16, 0.8, 0.14, { 30, 28, 26 }, "SmoothPlastic", h),
				pp("box", 0, 2.62, -0.28, 0.16, 1.05, 0.14, { 30, 28, 26 }, "SmoothPlastic", h),
				pp("box", 0.3, 2.6, -0.3, 0.16, 0.8, 0.14, { 30, 28, 26 }, "SmoothPlastic", h),
				pp("box", 0.6, 2.55, -0.32, 0.16, 0.9, 0.14, { 30, 28, 26 }, "SmoothPlastic", h),
			}
		end,
		-- decor (organic-lite; for HIGH-fidelity flowers/plants prefer the official
		-- generate_procedural_model tool — native ProceduralModel, but part-heavy) ---
		vase = function(s)
			local v = s.color or { 70, 90, 110 }
			local out = {
				pp("cylinder", 0, 0.15, 0, 0.3, 0.8, 0.8, v, "SmoothPlastic", VROT),
				pp("cylinder", 0, 1.05, 0, 1.6, 1.5, 1.5, v, "SmoothPlastic", VROT),
				pp("cylinder", 0, 1.95, 0, 0.5, 0.7, 0.7, v, "SmoothPlastic", VROT),
				pp("cylinder", 0, 2.25, 0, 0.12, 0.92, 0.92, { v[1] - 10, v[2] - 10, v[3] - 10 }, "SmoothPlastic", VROT),
			}
			local GREEN = { 70, 120, 60 }
			local flowers = { -- x, headY, petalColor, centerColor
				{ 0.0, 3.72, { 205, 75, 85 }, { 230, 200, 80 } },
				{ -0.3, 3.57, { 225, 195, 95 }, { 180, 120, 60 } },
				{ 0.3, 3.47, { 185, 135, 215 }, { 150, 90, 170 } },
			}
			local stemH = { 1.4, 1.3, 1.2 }
			for i, f in ipairs(flowers) do
				local x, y, pc, cc = f[1], f[2], f[3], f[4]
				out[#out + 1] = pp("cylinder", x, y - 0.7, 0, stemH[i], 0.05, 0.05, GREEN, "SmoothPlastic", VROT)
				out[#out + 1] = pp("ball", x, y, 0, 0.17, 0.17, 0.17, cc, "SmoothPlastic")
				out[#out + 1] = pp("box", x + 0.2, y + 0.03, 0, 0.32, 0.06, 0.18, pc, "SmoothPlastic", { rot = { 0, 0, -25 } })
				out[#out + 1] = pp("box", x - 0.2, y + 0.03, 0, 0.32, 0.06, 0.18, pc, "SmoothPlastic", { rot = { 0, 0, 25 } })
				out[#out + 1] = pp("box", x, y + 0.03, 0.2, 0.18, 0.06, 0.32, pc, "SmoothPlastic", { rot = { 25, 0, 0 } })
				out[#out + 1] = pp("box", x, y + 0.03, -0.2, 0.18, 0.06, 0.32, pc, "SmoothPlastic", { rot = { -25, 0, 0 } })
			end
			return out
		end,
		teapot = function(s)
			local c = s.color or { 90, 140, 150 }
			return {
				pp("ball", 0, 0.72, 0, 1.7, 1.25, 1.7, c, "SmoothPlastic"), -- body (ellipsoid)
				pp("cylinder", 0, 1.35, 0, 0.18, 0.95, 0.95, c, "SmoothPlastic", VROT), -- lid
				pp("ball", 0, 1.55, 0, 0.32, 0.32, 0.32, c, "SmoothPlastic"), -- knob
				pp("cylinder", 0.9, 0.95, 0, 1.0, 0.3, 0.3, c, "SmoothPlastic", { rot = { 0, 0, 50 } }), -- spout
				pp("box", -0.92, 1.05, 0, 0.5, 0.12, 0.14, c, "SmoothPlastic"), -- handle top
				pp("box", -1.15, 0.7, 0, 0.12, 0.7, 0.14, c, "SmoothPlastic"), -- handle mid
				pp("box", -0.95, 0.4, 0, 0.4, 0.12, 0.14, c, "SmoothPlastic"), -- handle bot
			}
		end,
		desktop = function(s)
			return { -- modern desktop: monitor + tower (drive bay + power LED) + keyboard + mouse
				pp("box", 0, 2.5, 0, 3.4, 2.2, 0.16, { 28, 28, 30 }, "SmoothPlastic"), -- monitor bezel
				pp("box", 0, 2.5, 0.1, 3.2, 2.0, 0.04, { 22, 26, 36 }, "SmoothPlastic"), -- display
				pp("box", 0, 1.4, -0.05, 0.35, 0.6, 0.35, { 34, 34, 38 }, "SmoothPlastic"), -- neck
				pp("box", 0, 0.06, 0, 1.5, 0.1, 0.8, { 40, 40, 44 }, "SmoothPlastic"), -- foot
				pp("box", 2.7, 1.5, 0, 1.1, 3.0, 2.4, s.color or { 36, 36, 42 }, "SmoothPlastic"), -- tower
				pp("box", 2.7, 2.4, 1.21, 0.9, 0.5, 0.05, { 55, 55, 62 }, "SmoothPlastic"), -- drive bay
				pp("cylinder", 2.7, 1.9, 1.22, 0.06, 0.18, 0.18, { 90, 200, 120 }, "Neon", ZROT), -- power LED
				pp("box", 0, 0.08, 1.7, 2.6, 0.16, 0.9, { 44, 44, 48 }, "SmoothPlastic"), -- keyboard
				pp("box", 1.5, 0.11, 1.7, 0.45, 0.22, 0.7, { 50, 50, 54 }, "SmoothPlastic"), -- mouse
			}
		end,
		alarmclock = function(s)
			local b = s.color or { 180, 60, 55 }
			return { -- 1960s twin-bell wind-up alarm clock
				pp("cylinder", 0, 0.95, 0, 0.5, 1.6, 1.6, b, "SmoothPlastic", ZROT), -- body
				pp("cylinder", 0, 0.95, 0.28, 0.06, 1.3, 1.3, { 235, 230, 218 }, "SmoothPlastic", ZROT), -- face
				pp("box", 0, 1.05, 0.32, 0.05, 0.45, 0.03, { 25, 25, 25 }, "SmoothPlastic"), -- hour hand
				pp("box", 0, 0.9, 0.32, 0.05, 0.6, 0.03, { 25, 25, 25 }, "SmoothPlastic", { rot = { 0, 0, 55 } }), -- minute hand
				pp("ball", -0.55, 1.85, 0, 0.6, 0.6, 0.6, { 185, 188, 192 }, "Metal"), -- bell L
				pp("ball", 0.55, 1.85, 0, 0.6, 0.6, 0.6, { 185, 188, 192 }, "Metal"), -- bell R
				pp("box", 0, 2.0, 0, 0.06, 0.3, 0.06, { 120, 122, 126 }, "Metal"), -- hammer
				pp("ball", -0.5, 0.12, 0.25, 0.3, 0.35, 0.3, { 185, 188, 192 }, "Metal"), -- foot L
				pp("ball", 0.5, 0.12, 0.25, 0.3, 0.35, 0.3, { 185, 188, 192 }, "Metal"), -- foot R
			}
		end,
		retropc = function(s)
			local beige = s.color or { 205, 195, 165 }
			return { -- 80s/90s beige CRT computer: case + boxy monitor + greenish screen + floppy + LED + keyboard
				pp("box", 0, 0.42, 0, 3.2, 0.85, 2.2, beige, "SmoothPlastic"), -- desktop case
				pp("box", 0, 2.05, -0.1, 2.6, 2.4, 2.2, beige, "SmoothPlastic"), -- monitor body
				pp("box", 0, 2.25, 1.0, 2.0, 1.7, 0.12, { 45, 48, 45 }, "SmoothPlastic"), -- screen bezel
				pp("box", 0, 2.25, 1.06, 1.7, 1.45, 0.05, { 120, 150, 135 }, "SmoothPlastic"), -- CRT glass
				pp("box", 0.7, 0.6, 1.11, 0.9, 0.1, 0.05, { 60, 60, 58 }, "SmoothPlastic"), -- floppy slot
				pp("cylinder", -1.0, 0.55, 1.11, 0.06, 0.14, 0.14, { 120, 200, 120 }, "Neon", ZROT), -- power LED
				pp("box", 0, 0.09, 2.4, 2.8, 0.18, 1.0, beige, "SmoothPlastic"), -- keyboard
			}
		end,
		digitalclock = function(s)
			local lit = s.color or { 230, 40, 30 }
			return { -- modern LED alarm clock: dark slab + glowing digit blocks + colon + buttons
				pp("box", 0, 0.5, 0, 2.2, 1.0, 1.0, { 30, 30, 34 }, "SmoothPlastic"), -- body
				pp("box", 0, 0.55, 0.51, 1.7, 0.62, 0.04, { 18, 6, 6 }, "SmoothPlastic"), -- display panel
				pp("box", -0.5, 0.55, 0.53, 0.25, 0.4, 0.02, lit, "Neon"),
				pp("box", -0.18, 0.55, 0.53, 0.25, 0.4, 0.02, lit, "Neon"),
				pp("box", 0, 0.55, 0.53, 0.06, 0.28, 0.02, lit, "Neon"), -- colon
				pp("box", 0.2, 0.55, 0.53, 0.25, 0.4, 0.02, lit, "Neon"),
				pp("box", 0.52, 0.55, 0.53, 0.25, 0.4, 0.02, lit, "Neon"),
				pp("box", -0.6, 1.02, 0, 0.22, 0.12, 0.3, { 60, 60, 66 }, "SmoothPlastic"), -- button L
				pp("box", 0.6, 1.02, 0, 0.22, 0.12, 0.3, { 60, 60, 66 }, "SmoothPlastic"), -- button R
			}
		end,
		gamingpc = function(s)
			return { -- modern gaming PC: thin-bezel monitor + glass-panel tower w/ RGB + cyan fan + kbd/mouse
				pp("box", 0, 2.6, 0, 3.6, 2.0, 0.1, { 22, 22, 24 }, "SmoothPlastic"), -- monitor bezel
				pp("box", 0, 2.6, 0.06, 3.5, 1.9, 0.04, { 20, 28, 45 }, "SmoothPlastic"), -- display
				pp("box", 0, 1.5, -0.05, 0.3, 0.6, 0.4, { 28, 28, 30 }, "SmoothPlastic"), -- neck
				pp("box", 0, 0.05, 0, 1.6, 0.08, 0.9, { 30, 30, 32 }, "SmoothPlastic"), -- base
				pp("box", 2.8, 1.7, 0, 1.4, 3.4, 2.6, s.color or { 24, 24, 28 }, "SmoothPlastic"), -- tower
				pp("box", 3.51, 1.7, 0, 0.06, 3.0, 2.2, { 120, 150, 180 }, "SmoothPlastic", { transparency = 0.55 }), -- glass side panel
				pp("box", 3.2, 1.7, 0.9, 0.1, 2.6, 0.1, { 80, 120, 255 }, "Neon"), -- RGB strip
				pp("box", 3.2, 1.7, -0.9, 0.1, 2.6, 0.1, { 255, 60, 160 }, "Neon"), -- RGB strip
				pp("cylinder", 2.8, 2.5, 1.31, 0.06, 0.7, 0.7, { 80, 160, 255 }, "Neon", ZROT), -- front fan glow
				pp("box", 0, 0.08, 1.9, 2.8, 0.16, 0.9, { 26, 26, 30 }, "SmoothPlastic"), -- keyboard
				pp("box", 1.6, 0.11, 1.9, 0.45, 0.22, 0.7, { 30, 30, 34 }, "SmoothPlastic"), -- mouse
			}
		end,
		drone = function(s)
			local body = s.color or { 235, 235, 238 }
			local rotor = { rot = { 0, 0, 90 }, transparency = 0.25 }
			return { -- quadcopter (primitives matched to an AI generate_mesh reference)
				pp("box", 0, 0.6, 0, 1.3, 0.55, 1.5, body, "SmoothPlastic"), -- body
				pp("box", 0, 0.88, -0.2, 0.5, 0.18, 0.45, { 40, 42, 46 }, "SmoothPlastic"), -- camera/top
				pp("box", 0.6, 0.6, 0.6, 0.16, 0.12, 1.5, { 60, 62, 66 }, "SmoothPlastic", { rot = { 0, 45, 0 } }),
				pp("box", -0.6, 0.6, -0.6, 0.16, 0.12, 1.5, { 60, 62, 66 }, "SmoothPlastic", { rot = { 0, 45, 0 } }),
				pp("box", -0.6, 0.6, 0.6, 0.16, 0.12, 1.5, { 60, 62, 66 }, "SmoothPlastic", { rot = { 0, -45, 0 } }),
				pp("box", 0.6, 0.6, -0.6, 0.16, 0.12, 1.5, { 60, 62, 66 }, "SmoothPlastic", { rot = { 0, -45, 0 } }),
				pp("cylinder", 1.2, 0.7, 1.2, 0.05, 1.3, 1.3, { 210, 212, 216 }, "SmoothPlastic", rotor),
				pp("cylinder", -1.2, 0.7, 1.2, 0.05, 1.3, 1.3, { 210, 212, 216 }, "SmoothPlastic", rotor),
				pp("cylinder", 1.2, 0.7, -1.2, 0.05, 1.3, 1.3, { 210, 212, 216 }, "SmoothPlastic", rotor),
				pp("cylinder", -1.2, 0.7, -1.2, 0.05, 1.3, 1.3, { 210, 212, 216 }, "SmoothPlastic", rotor),
				pp("box", 0.5, 0.3, 0, 0.1, 0.5, 1.0, { 45, 47, 50 }, "SmoothPlastic"), -- skid
				pp("box", -0.5, 0.3, 0, 0.1, 0.5, 1.0, { 45, 47, 50 }, "SmoothPlastic"), -- skid
			}
		end,
		-- game-mechanic / medieval ----------------------------------------------
		crate = function(s)
			local w = s.color or { 150, 110, 65 }
			local f = { 110, 78, 45 }
			return { -- wooden shipping crate: body + corner posts + rims + front X-brace
				pp("box", 0, 1.2, 0, 2.3, 2.3, 2.3, w, "Wood"),
				pp("box", -1.1, 1.2, -1.1, 0.25, 2.4, 0.25, f, "Wood"),
				pp("box", 1.1, 1.2, -1.1, 0.25, 2.4, 0.25, f, "Wood"),
				pp("box", -1.1, 1.2, 1.1, 0.25, 2.4, 0.25, f, "Wood"),
				pp("box", 1.1, 1.2, 1.1, 0.25, 2.4, 0.25, f, "Wood"),
				pp("box", 0, 2.35, 0, 2.55, 0.22, 2.55, f, "Wood"),
				pp("box", 0, 0.12, 0, 2.55, 0.22, 2.55, f, "Wood"),
				pp("box", 0, 1.2, 1.18, 0.2, 2.9, 0.08, f, "Wood", { rot = { 0, 0, 45 } }),
				pp("box", 0, 1.2, 1.18, 0.2, 2.9, 0.08, f, "Wood", { rot = { 0, 0, -45 } }),
			}
		end,
		chest = function(s)
			local w = s.color or { 120, 80, 45 }
			local iron = { 70, 72, 76 }
			return { -- treasure chest: body + domed lid + iron bands + brass lock + keyhole
				pp("box", 0, 0.65, 0, 2.6, 1.3, 1.8, w, "Wood"),
				pp("cylinder", 0, 1.35, 0, 2.6, 1.7, 1.7, w, "Wood"), -- domed lid (axis X, half-buried)
				pp("box", -0.8, 0.65, 0, 0.2, 1.3, 1.85, iron, "Metal"),
				pp("box", 0.8, 0.65, 0, 0.2, 1.3, 1.85, iron, "Metal"),
				pp("cylinder", -0.8, 1.35, 0, 0.2, 1.75, 1.75, iron, "Metal"), -- band over lid
				pp("cylinder", 0.8, 1.35, 0, 0.2, 1.75, 1.75, iron, "Metal"),
				pp("box", 0, 0.95, 0.92, 0.45, 0.5, 0.18, { 210, 180, 90 }, "Metal"), -- brass lock
				pp("cylinder", 0, 0.9, 1.0, 0.05, 0.12, 0.12, { 30, 25, 15 }, "SmoothPlastic", ZROT), -- keyhole
			}
		end,
		sword = function(s)
			return { -- medieval longsword: pommel, grip, guard, fullered blade, wedge tip
				pp("ball", 0, 0.2, 0, 0.4, 0.4, 0.4, { 120, 100, 55 }, "Metal"), -- pommel
				pp("cylinder", 0, 0.75, 0, 0.95, 0.22, 0.22, { 70, 50, 35 }, "SmoothPlastic", VROT), -- grip
				pp("box", 0, 1.28, 0, 1.7, 0.24, 0.32, { 120, 100, 55 }, "Metal"), -- crossguard
				pp("box", 0, 2.9, 0, 0.55, 3.0, 0.12, s.color or { 205, 210, 216 }, "Metal"), -- blade
				pp("box", 0, 2.85, 0, 0.12, 2.6, 0.14, { 165, 170, 178 }, "SmoothPlastic"), -- fuller
				-- tip: two mirrored wedges tapering to a point at top-CENTER (front view), seated into blade
				pp("wedge", 0.1375, 4.7, 0, 0.12, 0.7, 0.275, s.color or { 205, 210, 216 }, "Metal", { rot = { 0, -90, 0 } }), -- right half
				pp("wedge", -0.1375, 4.7, 0, 0.12, 0.7, 0.275, s.color or { 205, 210, 216 }, "Metal", { rot = { 0, 90, 0 } }), -- left half
			}
		end,
		shield = function(s)
			return { -- round medieval shield: brass rim, painted face, metal boss, cross emblem
				pp("cylinder", 0, 1.5, -0.05, 0.3, 2.9, 2.9, { 120, 100, 55 }, "Metal", ZROT), -- rim
				pp("cylinder", 0, 1.5, 0.06, 0.22, 2.7, 2.7, s.color or { 150, 45, 45 }, "SmoothPlastic", ZROT), -- face
				pp("ball", 0, 1.5, 0.25, 0.6, 0.6, 0.55, { 185, 188, 192 }, "Metal"), -- boss
				pp("box", 0, 1.5, 0.2, 0.26, 1.9, 0.04, { 225, 225, 230 }, "SmoothPlastic"), -- cross V
				pp("box", 0, 1.5, 0.2, 1.9, 0.26, 0.04, { 225, 225, 230 }, "SmoothPlastic"), -- cross H
			}
		end,
		torch = function(s)
			return { -- wood handle + wrapped head + layered tapered flame (+ light)
				pp("cylinder", 0, 1.2, 0, 2.4, 0.22, 0.22, s.color or { 90, 62, 40 }, "Wood", VROT), -- handle
				pp("cylinder", 0, 2.5, 0, 0.6, 0.5, 0.5, { 60, 45, 32 }, "SmoothPlastic", VROT), -- wrapped head
				pp("ball", 0, 2.8, 0, 0.55, 0.4, 0.55, { 45, 32, 26 }, "SmoothPlastic"), -- coals
				pp("ball", 0, 3.2, 0, 0.72, 0.95, 0.72, { 235, 110, 25 }, "Neon", { light = { color = { 255, 150, 50 }, brightness = 3, range = 16 } }), -- flame base
				pp("ball", 0, 3.5, 0, 0.5, 1.0, 0.5, { 248, 155, 45 }, "Neon"), -- flame mid
				pp("ball", 0, 3.95, 0, 0.28, 0.7, 0.28, { 252, 190, 75 }, "Neon"), -- flame tip
				pp("ball", 0, 3.2, 0, 0.3, 0.6, 0.3, { 255, 235, 150 }, "Neon"), -- bright core
			}
		end,
		coinstack = function(s)
			local g = s.color or { 230, 190, 70 }
			return { -- gold coin pickup: leaning stack + scattered coins
				pp("cylinder", 0, 0.07, 0, 0.13, 0.9, 0.9, g, "Metal", VROT),
				pp("cylinder", 0.03, 0.2, 0.02, 0.13, 0.9, 0.9, g, "Metal", VROT),
				pp("cylinder", -0.02, 0.33, 0, 0.13, 0.9, 0.9, g, "Metal", VROT),
				pp("cylinder", 0.02, 0.46, -0.02, 0.13, 0.9, 0.9, g, "Metal", VROT),
				pp("cylinder", 0, 0.59, 0.01, 0.13, 0.9, 0.9, g, "Metal", VROT),
				pp("cylinder", 1.0, 0.07, 0.3, 0.13, 0.9, 0.9, g, "Metal", VROT),
				pp("cylinder", -0.9, 0.07, -0.3, 0.13, 0.9, 0.9, g, "Metal", VROT),
			}
		end,
		-- futuristic ------------------------------------------------------------
		holoorb = function(s)
			local glow = s.color or { 90, 200, 255 }
			return { -- holo projector: tech base + emitter ring + glowing orb + core + orbital rings
				pp("cylinder", 0, 0.2, 0, 0.4, 1.8, 1.8, { 40, 44, 52 }, "Metal", VROT),
				pp("cylinder", 0, 0.48, 0, 0.16, 1.3, 1.3, { 70, 150, 190 }, "Neon", VROT),
				pp("ball", 0, 2.2, 0, 1.5, 1.5, 1.5, glow, "Neon", { transparency = 0.45, light = { color = glow, brightness = 3, range = 18 } }),
				pp("ball", 0, 2.2, 0, 0.7, 0.7, 0.7, { 190, 240, 255 }, "Neon", { transparency = 0.25 }),
				pp("cylinder", 0, 2.2, 0, 0.05, 2.3, 2.3, { 120, 220, 255 }, "Neon", { rot = { 0, 0, 90 }, transparency = 0.45 }),
				pp("cylinder", 0, 2.2, 0, 0.05, 2.3, 2.3, { 120, 220, 255 }, "Neon", { rot = { 30, 0, 90 }, transparency = 0.45 }),
			}
		end,
		lootbox = function(s)
			local edge = s.color or { 120, 90, 255 }
			return { -- glowing reward crate: dark cube + neon edge frame + gold star icon
				pp("box", 0, 1.3, 0, 2.2, 2.2, 2.2, { 48, 52, 78 }, "SmoothPlastic"),
				pp("box", -1.07, 1.3, -1.07, 0.14, 2.3, 0.14, edge, "Neon"),
				pp("box", 1.07, 1.3, -1.07, 0.14, 2.3, 0.14, edge, "Neon"),
				pp("box", -1.07, 1.3, 1.07, 0.14, 2.3, 0.14, edge, "Neon"),
				pp("box", 1.07, 1.3, 1.07, 0.14, 2.3, 0.14, edge, "Neon"),
				pp("box", 0, 2.46, 0, 2.34, 0.12, 2.34, edge, "Neon"),
				pp("box", 0, 0.14, 0, 2.34, 0.12, 2.34, edge, "Neon"),
				pp("box", 0, 1.3, 1.12, 0.8, 0.8, 0.06, { 255, 215, 90 }, "Neon", { rot = { 0, 0, 45 } }),
				pp("box", 0, 1.3, 1.14, 1.0, 0.28, 0.05, { 255, 228, 130 }, "Neon"),
			}
		end,
		barrel = function(s)
			local w = s.color or { 140, 98, 58 }
			local iron = { 85, 68, 50 }
			return { -- wooden barrel: staved body + lid + 3 iron hoops
				pp("cylinder", 0, 1.5, 0, 3.0, 2.2, 2.2, w, "Wood", VROT),
				pp("cylinder", 0, 3.0, 0, 0.16, 2.0, 2.0, { 115, 80, 46 }, "Wood", VROT),
				pp("cylinder", 0, 0.55, 0, 0.24, 2.32, 2.32, iron, "Metal", VROT),
				pp("cylinder", 0, 1.5, 0, 0.24, 2.32, 2.32, iron, "Metal", VROT),
				pp("cylinder", 0, 2.45, 0, 0.24, 2.32, 2.32, iron, "Metal", VROT),
			}
		end,
		potion = function(s)
			return { -- glowing potion flask: glass round body + glowing liquid + neck + cork
				pp("ball", 0, 0.7, 0, 1.0, 0.9, 1.0, { 200, 225, 230 }, "SmoothPlastic", { transparency = 0.5 }),
				pp("ball", 0, 0.62, 0, 0.78, 0.62, 0.78, s.color or { 140, 60, 210 }, "Neon", { transparency = 0.12, light = { color = { 150, 70, 230 }, brightness = 2, range = 10 } }),
				pp("cylinder", 0, 1.4, 0, 0.7, 0.42, 0.42, { 200, 225, 230 }, "SmoothPlastic", { rot = { 0, 0, 90 }, transparency = 0.5 }),
				pp("cylinder", 0, 1.82, 0, 0.32, 0.36, 0.36, { 150, 110, 70 }, "SmoothPlastic", VROT),
			}
		end,
		-- appliances / dishware -------------------------------------------------
		toaster = function(s)
			return { -- chrome 2-slot toaster: body + slots + lever + dial + feet
				pp("box", 0, 0.85, 0, 2.6, 1.6, 1.4, s.color or { 190, 193, 198 }, "Metal"),
				pp("box", -0.55, 1.6, 0, 0.95, 0.12, 0.34, { 28, 28, 30 }, "SmoothPlastic"),
				pp("box", 0.55, 1.6, 0, 0.95, 0.12, 0.34, { 28, 28, 30 }, "SmoothPlastic"),
				pp("box", 1.36, 1.05, 0.35, 0.22, 0.5, 0.18, { 55, 57, 62 }, "Metal"), -- lever
				pp("cylinder", 0, 0.6, 0.71, 0.08, 0.34, 0.34, { 70, 72, 76 }, "Metal", ZROT), -- dial
				pp("box", -1.0, 0.08, 0, 0.25, 0.18, 1.2, { 60, 62, 66 }, "SmoothPlastic"), -- foot
				pp("box", 1.0, 0.08, 0, 0.25, 0.18, 1.2, { 60, 62, 66 }, "SmoothPlastic"), -- foot
			}
		end,
		bowl = function(s)
			return { -- bowl: rounded body + foot ring + flared interior rim (csg-hollow for a real bowl)
				pp("ball", 0, 0.55, 0, 2.0, 1.2, 2.0, s.color or { 216, 210, 198 }, "SmoothPlastic"),
				pp("cylinder", 0, 0.06, 0, 0.2, 0.85, 0.85, { 200, 194, 182 }, "SmoothPlastic", VROT),
				pp("cylinder", 0, 1.02, 0, 0.1, 1.55, 1.55, { 176, 170, 158 }, "SmoothPlastic", VROT),
			}
		end,
		candlestick = function(s)
			return { -- 1920s candlestick telephone: base, stem, mouthpiece horn, side hook + earpiece
				pp("cylinder", 0, 0.1, 0, 0.2, 1.4, 1.4, { 30, 30, 32 }, "Metal", VROT),
				pp("cylinder", 0, 1.1, 0, 2.0, 0.26, 0.26, { 40, 40, 43 }, "Metal", VROT),
				pp("cylinder", 0, 2.25, 0, 0.35, 0.55, 0.55, { 32, 32, 35 }, "Metal", VROT),
				pp("cylinder", 0, 2.45, 0, 0.18, 0.75, 0.75, { 32, 32, 35 }, "Metal", VROT),
				pp("box", 0.32, 1.65, 0, 0.75, 0.1, 0.12, { 40, 40, 43 }, "Metal"),
				pp("cylinder", 0.68, 1.4, 0, 0.55, 0.34, 0.34, { 30, 30, 32 }, "Metal", VROT),
			}
		end,
		transistor = function(s)
			return { -- 1960s transistor radio: body + grille + dial + knobs + handle + antenna
				pp("box", 0, 1.3, 0, 1.8, 2.6, 0.7, s.color or { 180, 150, 90 }, "SmoothPlastic"),
				pp("box", -0.35, 1.4, 0.37, 1.0, 1.5, 0.06, { 60, 50, 42 }, "SmoothPlastic"),
				pp("box", 0.45, 1.85, 0.37, 0.55, 0.5, 0.06, { 225, 215, 185 }, "SmoothPlastic"),
				pp("cylinder", 0.45, 0.95, 0.37, 0.14, 0.24, 0.24, { 150, 120, 60 }, "Metal", ZROT),
				pp("cylinder", 0.45, 1.3, 0.37, 0.14, 0.24, 0.24, { 150, 120, 60 }, "Metal", ZROT),
				pp("box", 0, 2.74, 0, 1.3, 0.1, 0.12, { 40, 40, 42 }, "SmoothPlastic"),
				pp("box", -0.6, 2.64, 0, 0.08, 0.2, 0.08, { 40, 40, 42 }, "SmoothPlastic"),
				pp("box", 0.6, 2.64, 0, 0.08, 0.2, 0.08, { 40, 40, 42 }, "SmoothPlastic"),
				pp("cylinder", 0.7, 3.4, 0, 1.6, 0.04, 0.04, { 150, 150, 155 }, "Metal", VROT),
			}
		end,
		crttv = function(s)
			return { -- 1960s console TV: wood cabinet + green CRT + grille + knobs + peg legs + rabbit ears
				pp("box", 0, 1.85, 0, 3.4, 2.4, 2.4, s.color or { 112, 76, 48 }, "Wood"),
				pp("box", -0.35, 1.95, 1.21, 2.3, 1.8, 0.2, { 40, 40, 42 }, "SmoothPlastic"),
				pp("box", -0.35, 1.95, 1.3, 2.0, 1.5, 0.06, { 120, 150, 135 }, "SmoothPlastic"),
				pp("box", 1.25, 1.95, 1.21, 0.7, 1.8, 0.06, { 72, 56, 42 }, "SmoothPlastic"),
				pp("cylinder", 1.25, 1.1, 1.22, 0.1, 0.28, 0.28, { 30, 30, 32 }, "SmoothPlastic", ZROT),
				pp("cylinder", 1.25, 1.5, 1.22, 0.1, 0.28, 0.28, { 30, 30, 32 }, "SmoothPlastic", ZROT),
				pp("box", -1.4, 0.35, 1.0, 0.18, 0.7, 0.18, { 80, 55, 35 }, "Wood"),
				pp("box", 1.4, 0.35, 1.0, 0.18, 0.7, 0.18, { 80, 55, 35 }, "Wood"),
				pp("box", -1.4, 0.35, -1.0, 0.18, 0.7, 0.18, { 80, 55, 35 }, "Wood"),
				pp("box", 1.4, 0.35, -1.0, 0.18, 0.7, 0.18, { 80, 55, 35 }, "Wood"),
				pp("cylinder", -0.5, 3.2, -0.4, 2.2, 0.05, 0.05, { 150, 150, 155 }, "Metal", { rot = { 0, 0, 72 } }),
				pp("cylinder", 0.5, 3.2, -0.4, 2.2, 0.05, 0.05, { 150, 150, 155 }, "Metal", { rot = { 0, 0, 108 } }),
			}
		end,
		speaker = function(s)
			return { -- modern speaker: body + woofer + dome + tweeter + cyan glow strip + top control
				pp("box", 0, 1.3, 0, 1.6, 2.6, 1.4, s.color or { 35, 35, 40 }, "SmoothPlastic"),
				pp("cylinder", 0, 0.95, 0.71, 0.1, 1.05, 1.05, { 22, 22, 25 }, "SmoothPlastic", ZROT),
				pp("cylinder", 0, 0.95, 0.74, 0.12, 0.35, 0.35, { 45, 45, 50 }, "SmoothPlastic", ZROT),
				pp("cylinder", 0, 1.95, 0.71, 0.08, 0.5, 0.5, { 22, 22, 25 }, "SmoothPlastic", ZROT),
				pp("box", 0, 0.25, 0.71, 1.42, 0.08, 0.05, { 80, 160, 255 }, "Neon"),
				pp("cylinder", 0, 2.62, 0, 0.06, 0.55, 0.55, { 60, 62, 68 }, "Metal", VROT),
			}
		end,
		axe = function(s)
			return { -- battle axe: wood haft + butt cap + steel head (socket + blade + wedge edge)
				pp("cylinder", 0, 1.5, 0, 3.0, 0.18, 0.18, { 95, 65, 42 }, "Wood", VROT),
				pp("box", 0, 2.85, 0, 0.5, 0.85, 0.34, { 105, 108, 112 }, "Metal"),
				pp("box", 0.65, 2.85, 0, 1.1, 1.05, 0.13, s.color or { 160, 163, 168 }, "Metal"),
				pp("wedge", 1.32, 2.85, 0, 0.45, 1.05, 0.13, { 175, 178, 184 }, "Metal", { rot = { 0, 90, 0 } }),
				pp("cylinder", 0, 0.08, 0, 0.16, 0.24, 0.24, { 70, 55, 40 }, "SmoothPlastic", VROT),
			}
		end,
		microwave = function(s)
			return { -- microwave: body + door + tinted window + handle + control panel + LED display
				pp("box", 0, 1.0, 0, 3.0, 2.0, 2.4, s.color or { 62, 64, 70 }, "SmoothPlastic"),
				pp("box", -0.45, 1.0, 1.21, 2.0, 1.7, 0.1, { 42, 44, 50 }, "SmoothPlastic"),
				pp("box", -0.45, 1.0, 1.27, 1.5, 1.25, 0.05, { 26, 30, 36 }, "SmoothPlastic"),
				pp("box", -0.45, 1.0, 1.29, 1.35, 1.1, 0.02, { 55, 60, 68 }, "SmoothPlastic"),
				pp("box", 0.62, 1.0, 1.3, 0.12, 1.45, 0.13, { 180, 182, 186 }, "Metal"), -- handle
				pp("box", 1.15, 1.0, 1.22, 0.8, 1.7, 0.06, { 45, 47, 52 }, "SmoothPlastic"), -- panel
				pp("box", 1.15, 1.62, 1.25, 0.6, 0.28, 0.04, { 60, 230, 120 }, "Neon"), -- LED display
			}
		end,
		wineglass = function(s)
			return { -- stemware: foot + stem + bowl + wine
				pp("cylinder", 0, 0.04, 0, 0.08, 1.0, 1.0, { 225, 232, 235 }, "SmoothPlastic", { rot = { 0, 0, 90 }, transparency = 0.4 }),
				pp("cylinder", 0, 0.65, 0, 1.2, 0.12, 0.12, { 225, 232, 235 }, "SmoothPlastic", { rot = { 0, 0, 90 }, transparency = 0.4 }),
				pp("ball", 0, 1.7, 0, 1.1, 1.4, 1.1, { 225, 232, 235 }, "SmoothPlastic", { transparency = 0.5 }),
				pp("ball", 0, 1.45, 0, 0.88, 0.75, 0.88, s.color or { 110, 28, 38 }, "SmoothPlastic", { transparency = 0.05 }),
			}
		end,
		kettle = function(s)
			return { -- electric kettle: power base + steel body + lid + knob + spout + handle
				pp("cylinder", 0, 0.12, 0, 0.25, 1.9, 1.9, { 60, 62, 68 }, "SmoothPlastic", VROT),
				pp("cylinder", 0, 1.25, 0, 2.0, 1.7, 1.7, s.color or { 200, 203, 208 }, "Metal", VROT),
				pp("cylinder", 0, 2.3, 0, 0.3, 1.45, 1.45, { 190, 193, 198 }, "Metal", VROT),
				pp("ball", 0, 2.5, 0, 0.3, 0.3, 0.3, { 55, 57, 62 }, "SmoothPlastic"),
				pp("box", 0, 1.95, 0.92, 0.45, 0.6, 0.35, { 200, 203, 208 }, "Metal", { rot = { -35, 0, 0 } }), -- spout
				pp("box", 0, 2.45, -0.9, 0.16, 0.16, 0.5, { 42, 44, 48 }, "SmoothPlastic"),
				pp("box", 0, 1.85, -1.15, 0.16, 1.1, 0.16, { 42, 44, 48 }, "SmoothPlastic"),
				pp("box", 0, 1.3, -0.95, 0.16, 0.16, 0.4, { 42, 44, 48 }, "SmoothPlastic"),
			}
		end,
		pottedplant = function(s)
			-- DETAILED leafy plant (~38 parts; favour detail over part-optimization).
			-- 13 two-segment fronds fan 360deg, rise upright then arc/taper out, + tall center
			-- blades + inner sprouts. Built with a loop (sin/cos around the pot).
			local pot = s.color or { 150, 90, 60 }
			local out = {
				pp("cylinder", 0, 0.6, 0, 1.2, 1.6, 1.6, pot, "SmoothPlastic", VROT),
				pp("cylinder", 0, 1.25, 0, 0.2, 1.85, 1.85, { 165, 100, 68 }, "SmoothPlastic", VROT),
				pp("cylinder", 0, 1.3, 0, 0.1, 1.55, 1.55, { 60, 45, 35 }, "SmoothPlastic", VROT),
			}
			local greens = { { 60, 120, 52 }, { 72, 138, 62 }, { 52, 108, 46 }, { 66, 128, 58 }, { 84, 150, 70 } }
			local N = 13
			for i = 1, N do
				local ang = (i / N) * 360
				local r = math.rad(ang)
				local g = greens[(i % #greens) + 1]
				local tilt1 = 18 + (i % 3) * 7
				out[#out + 1] = pp("box", math.sin(r) * 0.28, 1.95, math.cos(r) * 0.28, 0.34, 1.8, 0.09, g, "Grass", { rot = { tilt1, ang, 0 } })
				out[#out + 1] = pp("box", math.sin(r) * 1.13, 2.95, math.cos(r) * 1.13, 0.22, 1.4, 0.07, g, "Grass", { rot = { tilt1 + 36, ang, 0 } })
			end
			for i = 1, 4 do
				local ang = (i / 4) * 360 + 45
				local r = math.rad(ang)
				out[#out + 1] = pp("box", math.sin(r) * 0.12, 2.2, math.cos(r) * 0.12, 0.26, 2.0, 0.08, { 70, 132, 60 }, "Grass", { rot = { 8, ang, 0 } })
			end
			for i = 1, 5 do
				local ang = (i / 5) * 360 + 25
				local r = math.rad(ang)
				out[#out + 1] = pp("box", math.sin(r) * 0.22, 1.75, math.cos(r) * 0.22, 0.18, 1.0, 0.07, { 88, 152, 72 }, "Grass", { rot = { 22, ang, 0 } })
			end
			return out
		end,
		lantern = function(s)
			local m = s.color or { 72, 56, 40 }
			return { -- oil lantern: base + fuel font + glass globe + flame + cap + bail handle
				pp("cylinder", 0, 0.1, 0, 0.2, 0.9, 0.9, m, "Metal", VROT),
				pp("cylinder", 0, 0.45, 0, 0.5, 0.72, 0.72, { 92, 72, 46 }, "Metal", VROT),
				pp("cylinder", 0, 1.3, 0, 1.2, 0.88, 0.88, { 228, 234, 238 }, "SmoothPlastic", { rot = { 0, 0, 90 }, transparency = 0.55 }),
				pp("ball", 0, 1.25, 0, 0.36, 0.62, 0.36, { 255, 180, 80 }, "Neon", { light = { color = { 255, 160, 60 }, brightness = 2.5, range = 12 } }),
				pp("cylinder", 0, 2.0, 0, 0.28, 0.72, 0.72, m, "Metal", VROT),
				pp("box", 0.32, 2.35, 0, 0.06, 0.55, 0.06, m, "Metal"),
				pp("box", -0.32, 2.35, 0, 0.06, 0.55, 0.06, m, "Metal"),
				pp("box", 0, 2.62, 0, 0.7, 0.06, 0.06, m, "Metal"),
			}
		end,
		ereader = function(s)
			return { -- e-reader tablet: dark frame + e-ink screen + text lines
				pp("box", 0, 0.06, 0, 1.6, 0.12, 2.2, s.color or { 58, 60, 64 }, "SmoothPlastic"),
				pp("box", 0, 0.13, 0, 1.3, 0.04, 1.9, { 222, 220, 212 }, "SmoothPlastic"),
				pp("box", 0, 0.155, 0.65, 1.0, 0.02, 0.07, { 95, 95, 98 }, "SmoothPlastic"),
				pp("box", 0, 0.155, 0.33, 1.0, 0.02, 0.07, { 95, 95, 98 }, "SmoothPlastic"),
				pp("box", 0, 0.155, 0, 1.0, 0.02, 0.07, { 95, 95, 98 }, "SmoothPlastic"),
				pp("box", 0, 0.155, -0.33, 1.0, 0.02, 0.07, { 95, 95, 98 }, "SmoothPlastic"),
				pp("box", -0.15, 0.155, -0.65, 0.7, 0.02, 0.07, { 95, 95, 98 }, "SmoothPlastic"),
			}
		end,
		travelmug = function(s)
			return { -- insulated tumbler: body + grip band + lid + dome + sip spout (official showed: taper body)
				pp("cylinder", 0, 1.2, 0, 2.4, 1.25, 1.25, s.color or { 185, 187, 191 }, "Metal", VROT),
				pp("cylinder", 0, 0.9, 0, 0.5, 1.28, 1.28, { 80, 140, 180 }, "SmoothPlastic", VROT),
				pp("cylinder", 0, 2.55, 0, 0.4, 1.3, 1.3, { 42, 44, 48 }, "SmoothPlastic", VROT),
				pp("cylinder", 0, 2.8, 0, 0.22, 0.95, 0.95, { 42, 44, 48 }, "SmoothPlastic", VROT),
				pp("box", 0, 2.86, 0.35, 0.35, 0.16, 0.55, { 62, 64, 68 }, "SmoothPlastic"),
			}
		end,
		futurecup = function(s)
			return { -- sci-fi energy cup: dark body + glowing energy band + glow rim + lid + straw
				pp("cylinder", 0, 0.6, 0, 1.2, 0.72, 0.72, { 42, 44, 52 }, "SmoothPlastic", VROT),
				pp("cylinder", 0, 0.55, 0, 0.45, 0.74, 0.74, s.color or { 80, 255, 200 }, "Neon", VROT),
				pp("cylinder", 0, 0.96, 0, 0.08, 0.72, 0.72, { 120, 255, 220 }, "Neon", VROT),
				pp("cylinder", 0, 1.05, 0, 0.18, 0.7, 0.7, { 30, 32, 40 }, "SmoothPlastic", VROT),
				pp("cylinder", 0.18, 1.4, 0, 0.9, 0.09, 0.09, { 180, 230, 255 }, "SmoothPlastic", { rot = { 0, 0, 90 }, transparency = 0.3 }),
			}
		end,
		winebottle = function(s)
			local g = s.color or { 48, 88, 54 }
			return { -- tall green wine bottle: body + sloped shoulder + long neck + foil + label
				pp("cylinder", 0, 0.85, 0, 1.7, 0.72, 0.72, g, "Glass", { rot = { 0, 0, 90 }, transparency = 0.2 }),
				pp("cylinder", 0, 1.85, 0, 0.45, 0.5, 0.5, g, "Glass", { rot = { 0, 0, 90 }, transparency = 0.2 }),
				pp("cylinder", 0, 2.6, 0, 1.3, 0.28, 0.28, g, "Glass", { rot = { 0, 0, 90 }, transparency = 0.2 }),
				pp("cylinder", 0, 3.1, 0, 0.45, 0.32, 0.32, { 130, 35, 45 }, "SmoothPlastic", VROT),
				pp("box", 0, 0.85, 0.36, 0.58, 0.7, 0.04, { 232, 226, 210 }, "SmoothPlastic"),
			}
		end,
		holotv = function(s)
			local glow = s.color or { 100, 200, 255 }
			return { -- holographic display: tech base + emitter + floating glowing panel + UI + beams
				pp("cylinder", 0, 0.2, 0, 0.4, 2.4, 2.4, { 35, 38, 46 }, "Metal", VROT),
				pp("cylinder", 0, 0.45, 0, 0.16, 1.9, 1.9, { 80, 200, 255 }, "Neon", VROT),
				pp("cylinder", 0, 0.55, 0, 0.25, 1.4, 1.4, { 45, 48, 56 }, "Metal", VROT),
				pp("cylinder", 0, 0.78, 0, 0.3, 0.5, 0.5, { 140, 235, 255 }, "Neon", { rot = { 0, 0, 90 }, light = { color = { 120, 220, 255 }, brightness = 3, range = 20 } }),
				pp("box", 0, 4.0, 0, 6.0, 3.4, 0.08, glow, "Neon", { transparency = 0.62 }),
				pp("box", 0, 5.72, 0, 6.15, 0.12, 0.12, { 150, 235, 255 }, "Neon"),
				pp("box", 0, 2.28, 0, 6.15, 0.12, 0.12, { 150, 235, 255 }, "Neon"),
				pp("box", 3.04, 4.0, 0, 0.12, 3.5, 0.12, { 150, 235, 255 }, "Neon"),
				pp("box", -3.04, 4.0, 0, 0.12, 3.5, 0.12, { 150, 235, 255 }, "Neon"),
				pp("box", -1.0, 4.9, 0.06, 3.5, 0.22, 0.04, { 190, 245, 255 }, "Neon", { transparency = 0.35 }),
				pp("box", -1.5, 4.4, 0.06, 2.4, 0.18, 0.04, { 190, 245, 255 }, "Neon", { transparency = 0.4 }),
				pp("box", -1.8, 4.0, 0.06, 1.8, 0.18, 0.04, { 190, 245, 255 }, "Neon", { transparency = 0.4 }),
				pp("box", 1.5, 3.4, 0.06, 2.0, 0.7, 0.04, { 170, 240, 255 }, "Neon", { transparency = 0.5 }),
				pp("box", 1.4, 2.3, 0, 0.1, 3.6, 0.1, { 120, 210, 255 }, "Neon", { rot = { 0, 0, 22 }, transparency = 0.82 }),
				pp("box", -1.4, 2.3, 0, 0.1, 3.6, 0.1, { 120, 210, 255 }, "Neon", { rot = { 0, 0, -22 }, transparency = 0.82 }),
			}
		end,
		candelabra = function(s)
			local b = s.color or { 130, 108, 60 }
			local wax, fo, fy = { 226, 218, 198 }, { 240, 140, 40 }, { 255, 220, 110 }
			local out = {
				pp("cylinder", 0, 0.17, 0, 0.35, 1.5, 1.5, b, "Metal", VROT),
				pp("cylinder", 0, 0.45, 0, 0.22, 1.05, 1.05, b, "Metal", VROT),
				pp("cylinder", 0, 1.45, 0, 2.6, 0.24, 0.24, b, "Metal", VROT),
				pp("ball", 0, 0.95, 0, 0.46, 0.52, 0.46, b, "Metal"),
				pp("ball", 0, 1.7, 0, 0.36, 0.4, 0.36, b, "Metal"),
				pp("ball", 0, 2.55, 0, 0.3, 0.3, 0.3, b, "Metal"),
			}
			for _, a in ipairs({ 90, 210, 330 }) do
				local r = math.rad(a)
				out[#out + 1] = pp("ball", math.sin(r) * 0.5, 0.18, math.cos(r) * 0.5, 0.34, 0.28, 0.5, b, "Metal")
			end
			-- CONNECTED scroll arms: polyline, each segment spans exact endpoints (+0.08 overlap
			-- to seal joints) so arms are continuous, not floating segments.
			local function arm(sgn)
				local P = { { 0.16 * sgn, 1.95 }, { 0.7 * sgn, 1.78 }, { 1.15 * sgn, 2.2 }, { 1.2 * sgn, 2.9 } }
				for i = 1, #P - 1 do
					local x1, y1, x2, y2 = P[i][1], P[i][2], P[i + 1][1], P[i + 1][2]
					local dx, dy = x2 - x1, y2 - y1
					local len = math.sqrt(dx * dx + dy * dy)
					local w = 0.16 - (i - 1) * 0.015
					out[#out + 1] = pp("cylinder", (x1 + x2) / 2, (y1 + y2) / 2, 0, len + 0.08, w, w, b, "Metal", { rot = { 0, 0, math.deg(math.atan2(dy, dx)) } })
				end
			end
			arm(-1)
			arm(1)
			-- 3 candle stations (center higher): bobeche plate + cup + candle + layered flame
			for _, st in ipairs({ { 0, 2.65, true }, { -1.2, 2.9, false }, { 1.2, 2.9, false } }) do
				local x, by, lit = st[1], st[2], st[3]
				out[#out + 1] = pp("cylinder", x, by, 0, 0.08, 0.85, 0.85, { 134, 112, 64 }, "Metal", VROT)
				out[#out + 1] = pp("cylinder", x, by + 0.18, 0, 0.3, 0.4, 0.4, b, "Metal", VROT)
				out[#out + 1] = pp("cylinder", x, by + 0.75, 0, 1.0, 0.3, 0.3, wax, "SmoothPlastic", VROT)
				out[#out + 1] = pp("ball", x, by + 1.35, 0, 0.26, 0.5, 0.26, fo, "Neon", lit and { light = { color = { 255, 160, 60 }, brightness = 2, range = 15 } } or nil)
				out[#out + 1] = pp("ball", x, by + 1.4, 0, 0.14, 0.32, 0.14, fy, "Neon")
			end
			return out
		end,
		tankard = function(s)
			local glass = { 218, 228, 230 }
			local out = {
				pp("cylinder", 0, 0.12, 0, 0.22, 1.65, 1.65, { 205, 210, 214 }, "SmoothPlastic", { rot = { 0, 0, 90 }, transparency = 0.4 }),
				pp("cylinder", 0, 1.05, 0, 1.85, 1.34, 1.34, s.color or { 205, 150, 38 }, "SmoothPlastic", { rot = { 0, 0, 90 }, transparency = 0.05 }), -- beer
				pp("cylinder", 0, 1.15, 0, 2.0, 1.5, 1.5, glass, "SmoothPlastic", { rot = { 0, 0, 90 }, transparency = 0.5 }), -- glass
				pp("cylinder", 0, 2.0, 0, 0.45, 1.42, 1.42, { 245, 240, 226 }, "SmoothPlastic", VROT), -- foam head
				pp("ball", 0, 2.25, 0, 0.5, 0.34, 0.5, { 249, 245, 232 }, "SmoothPlastic"),
				pp("box", 0.9, 1.75, 0, 0.4, 0.18, 0.2, glass, "SmoothPlastic", { transparency = 0.45 }), -- handle
				pp("box", 1.12, 1.15, 0, 0.18, 1.15, 0.2, glass, "SmoothPlastic", { transparency = 0.45 }),
				pp("box", 0.9, 0.6, 0, 0.4, 0.18, 0.2, glass, "SmoothPlastic", { transparency = 0.45 }),
			}
			for i = 1, 6 do
				local a = math.rad((i / 6) * 360)
				out[#out + 1] = pp("ball", math.sin(a) * 0.5, 2.18, math.cos(a) * 0.5, 0.42, 0.34, 0.42, { 248, 244, 230 }, "SmoothPlastic") -- froth
			end
			return out
		end,
		mace = function(s)
			local steel = s.color or { 150, 152, 158 }
			local out = {
				pp("cylinder", 0, 1.5, 0, 3.0, 0.2, 0.2, { 82, 56, 38 }, "Wood", VROT), -- haft
				pp("ball", 0, 0.1, 0, 0.34, 0.34, 0.34, { 120, 100, 55 }, "Metal"), -- pommel
				pp("ball", 0, 3.35, 0, 1.0, 1.0, 1.0, { 120, 122, 128 }, "Metal"), -- head
				pp("cylinder", 0, 4.3, 0, 0.7, 0.2, 0.2, steel, "Metal", VROT), -- top spike
			}
			for _, gy in ipairs({ 0.6, 1.0, 1.4 }) do
				out[#out + 1] = pp("cylinder", 0, gy, 0, 0.12, 0.22, 0.22, { 48, 38, 28 }, "SmoothPlastic", VROT) -- grip bands
			end
			local function ring(cy, n, r, len, off)
				for i = 1, n do
					local a = (i / n) * 360 + off
					local rr = math.rad(a)
					out[#out + 1] = pp("cylinder", math.sin(rr) * r, cy, math.cos(rr) * r, len, 0.2, 0.2, steel, "Metal", { rot = { 0, a, 0 } }) -- spike
				end
			end
			ring(3.35, 8, 0.6, 0.7, 0)
			ring(3.78, 5, 0.45, 0.55, 30)
			ring(2.92, 5, 0.45, 0.55, 30)
			return out
		end,
	}
end

-- Scale a part spec's pos/size (+ light range) by k for uniform prop resizing.
local function scaleP(ps, k)
	if k == 1 then return ps end
	local s, p = ps.size or { 1, 1, 1 }, ps.pos or { 0, 0, 0 }
	local t = {}
	for key, v in pairs(ps) do t[key] = v end
	t.size = { s[1] * k, s[2] * k, s[3] * k }
	t.pos = { p[1] * k, p[2] * k, p[3] * k }
	if ps.light and ps.light.range then
		t.light = { color = ps.light.color, brightness = ps.light.brightness, range = ps.light.range * k }
	end
	return t
end

-- Opt-in CSG for props: SUBTRACT parts flagged `negate` (real hollow vessels), then
-- UNION the remaining solids into one smooth operation. Guarded — any failure leaves
-- the parts as-is and returns false. Returns true if a union replaced the parts.
local function csgProp(model)
	local solids, negs = {}, {}
	for _, p in ipairs(model:GetChildren()) do
		if p:IsA("BasePart") then
			if p:GetAttribute("__negate") then table.insert(negs, p) else table.insert(solids, p) end
		end
	end
	if #solids == 0 then return false end
	-- tri-budget guard: a CSG union simplifies/errors past Roblox's ~20k-tri cap, so skip CSG
	-- on very part-heavy props (keep them as separate parts) rather than risk a degenerate union.
	if (#solids + #negs) > 48 then return false end
	-- (BasePart:Union/SubtractAsync used here for reliability — they consume inputs and return
	-- the operation directly. GeometryService:UnionAsync is the recommended future path but
	-- returns an array + doesn't consume inputs; migrate once it can be verified post-restart.)
	local primary = table.remove(solids, 1)
	if #negs > 0 then
		local ok, res = pcall(function() return primary:SubtractAsync(negs) end)
		if not ok or typeof(res) ~= "Instance" or not res:IsA("BasePart") then return false end
		res.Parent = model
		primary = res
	end
	if #solids > 0 then
		local ok, res = pcall(function() return primary:UnionAsync(solids) end)
		if not ok or typeof(res) ~= "Instance" or not res:IsA("BasePart") then return false end
		res.Parent = model
		primary = res
	end
	primary.Name = model.Name .. "Union"
	primary.Anchored = true
	pcall(function() primary.UsePartColor = true end) -- keep the source parts' colours
	pcall(function() primary.CollisionFidelity = Enum.CollisionFidelity.Box end) -- cheap collision for small props
	pcall(function() primary.RenderFidelity = Enum.RenderFidelity.Precise end) -- crisp up-close render
		-- BasePart Union/SubtractAsync do NOT consume their inputs: the source parts and the
		-- intermediate subtract-union survive as orphan children. Destroy everything but the
		-- final union so the prop is ONE clean solid (not union + leftover raw parts).
		for _, p in ipairs(model:GetChildren()) do
			if p:IsA("BasePart") and p ~= primary then pcall(function() p:Destroy() end) end
		end
	model.PrimaryPart = primary
	return true
end

-- prop: a multi-part prop from either a named preset (spec.prop) or an explicit
-- `parts` list (relative to spec.center). Lets rbx_build make ANY prop (cigarette,
-- mug, lamp...) without a dedicated kind or execute_luau. Tagged parametric so the
-- Scale attribute (and spec edits) rebuild it in place like the furniture kinds.
-- With spec.csg it is unioned into one smooth solid; plugin regeneration rebuilds and
-- reapplies that dedicated prop CSG path from the persisted spec.
local function buildProp(spec)
	local c = spec.center or { 0, 0, 0 }
	local k = tonumber(spec.scale) or 1
	local wantCsg = spec.csg
	local parts = spec.parts
	local pname = spec.prop and tostring(spec.prop):lower() or nil
	if pname and PROP_PRESETS[pname] then
		parts = PROP_PRESETS[pname](spec)
	end
	parts = parts or {}
	local inherited = {}
	for _, raw in ipairs(parts) do
		local ps = {}
		for key, value in pairs(raw) do ps[key] = value end
		if ps.color == nil and spec.color ~= nil then ps.color = spec.color end
		if ps.material == nil and spec.material ~= nil then ps.material = spec.material end
		if ps.groupRot == nil and spec.rotation ~= nil then ps.groupRot = spec.rotation end
		if ps.role == nil and spec.role ~= nil then ps.role = spec.role end
		if ps.glazing == nil and spec.glazing ~= nil then ps.glazing = spec.glazing end
		if ps.support == nil and spec.support ~= nil then ps.support = spec.support end
		if ps.supportSurface == nil and spec.supportSurface ~= nil then ps.supportSurface = spec.supportSurface end
		if ps.canCollide == nil and spec.canCollide ~= nil then ps.canCollide = spec.canCollide end
		if ps.canQuery == nil and spec.canQuery ~= nil then ps.canQuery = spec.canQuery end
		if ps.canTouch == nil and spec.canTouch ~= nil then ps.canTouch = spec.canTouch end
		if ps.transparency == nil and spec.transparency ~= nil then ps.transparency = spec.transparency end
		if ps.pairId == nil and spec.pairId ~= nil then ps.pairId = spec.pairId end
		if ps.groupId == nil and spec.groupId ~= nil then ps.groupId = spec.groupId end
		inherited[#inherited + 1] = ps
	end
	parts = inherited
	local default = pname and (pname:sub(1, 1):upper() .. pname:sub(2)) or "Prop"
	local model = getOrMakeModel(spec.parent, spec.name or default)
	for _, ps in ipairs(parts) do
		makePart(model, scaleP(ps, k), c[1], c[2], c[3])
	end
	model.PrimaryPart = model:FindFirstChildWhichIsA("BasePart")
	-- Opt-in CSG: union solids (subtract `negate` parts first) into one smooth solid.
	-- Successful CSG props skip the embedded raw-parts runtime script; the plugin's tagged
	-- spec remains parametric and recreates an equivalent union when attributes change.
	if wantCsg and csgProp(model) then
		return model
	end
	-- Self-contained procedural model: stash the UNSCALED parts + embed a runtime
	-- regen Script so the prop rebuilds itself from Scale/parts without the plugin.
	local okj, jp = pcall(function() return HttpService:JSONEncode(parts) end)
	if okj then model:SetAttribute("BuildKitParts", jp) end
	local rs = Instance.new("Script")
	rs.Name = "BuildKitRegen"
	rs.Source = PROP_REGEN_SOURCE
	rs.Parent = model
	return model
end

-- Validated semantic helpers used by map/build integrations.  These stay small and
-- deterministic so a schema-side `kind:"glazing"` or `kind:"arcade"` can opt into
-- the same generated ownership and QA policies as ordinary props.  Explicit physics
-- fields are passed through to makePart; omitted glazing fields receive safe defaults.
local function buildGlazing(spec)
	local c = spec.center or { 0, 0, 0 }
	local size = spec.size or { 4, 3, 0.12 }
	local model = getOrMakeModel(spec.parent, spec.name or "Glazing")
	model:SetAttribute("BuildKitRole", "glazing")
	local partSpec = {
		shape = "box", pos = { 0, 0, 0 }, size = size,
		color = spec.color or { 210, 225, 235 }, material = spec.material or "Glass",
		role = "glazing", glazing = true,
	}
	for _, key in ipairs({ "transparency", "canCollide", "canQuery", "canTouch", "rot" }) do
		if spec[key] ~= nil then partSpec[key] = spec[key] end
	end
	local pane = makePart(model, partSpec, c[1], c[2], c[3])
	pane.Name = spec.paneName or "GlazingPane"
	model.PrimaryPart = pane
	return model
end

local function buildArcade(spec)
	local c = spec.center or { 0, 0, 0 }
	local size = spec.size or { 3.2, 5.2, 2.2 }
	local W, H, D = tonumber(size[1]) or 3.2, tonumber(size[2]) or 5.2, tonumber(size[3]) or 2.2
	local model = getOrMakeModel(spec.parent, spec.name or "Arcade")
	model:SetAttribute("BuildKitRole", "arcade")
	model:SetAttribute("BuildKitFixture", true)
	local body = makePart(model, {
		shape = "box", pos = { 0, 0, 0 }, size = { W, H, D },
		color = spec.color or { 34, 36, 42 }, material = spec.material or "SmoothPlastic",
		role = "fixture", fixture = true,
	}, c[1], c[2] + H / 2, c[3])
	body.Name = "ArcadeBody"
	local screen = makePart(model, {
		shape = "box", pos = { 0, H * 0.18, D / 2 + 0.02 }, size = { W * 0.72, H * 0.36, 0.05 },
		color = spec.screenColor or { 20, 55, 80 }, material = "Glass", role = "glazing", glazing = true,
	}, c[1], c[2] + H / 2, c[3])
	screen.Name = "ArcadeScreen"
	local controls = makePart(model, {
		shape = "box", pos = { 0, -H * 0.22, D / 2 + 0.06 }, size = { W * 0.72, 0.22, 0.38 },
		color = { 55, 58, 68 }, material = "Metal", role = "fixture",
	}, c[1], c[2] + H / 2, c[3])
	controls.Name = "ArcadeControls"
	model.PrimaryPart = body
	return model
end

-- a wall along an axis with optional openings (doors/windows)
-- axis "X": wall runs along world X, normal is Z (fixed = z)
-- axis "Z": wall runs along world Z, normal is X (fixed = x)
-- openings: { {center=lateralOffset, width=w, sill=fromBase, top=fromBase}, ... }
local function buildWall(parent, axis, fixed, spanCenter, spanLen, baseY, height, thickness, color, mat, openings)
	local left = spanCenter - spanLen / 2
	local right = spanCenter + spanLen / 2
	openings = openings or {}
	table.sort(openings, function(a, b)
		return a.center < b.center
	end)

	local function vSeg(a, b)
		if b - a <= 0.05 then
			return
		end
		local c = (a + b) / 2
		local len = b - a
		if axis == "X" then
			makeBox(parent, c, baseY + height / 2, fixed, len, height, thickness, color, mat, "Wall")
		else
			makeBox(parent, fixed, baseY + height / 2, c, thickness, height, len, color, mat, "Wall")
		end
	end
	local function fill(aL, aR, yb, yt)
		if (aR - aL) <= 0.05 or (yt - yb) <= 0.05 then
			return
		end
		local c = (aL + aR) / 2
		local len = aR - aL
		local cy = (yb + yt) / 2
		local hh = yt - yb
		if axis == "X" then
			makeBox(parent, c, cy, fixed, len, hh, thickness, color, mat, "Wall")
		else
			makeBox(parent, fixed, cy, c, thickness, hh, len, color, mat, "Wall")
		end
	end

	local cursor = left
	for _, o in ipairs(openings) do
		local oL = spanCenter + o.center - o.width / 2
		local oR = spanCenter + o.center + o.width / 2
		vSeg(cursor, oL)
		if o.sill and o.sill > 0 then
			fill(oL, oR, baseY, baseY + o.sill)
		end
		local top = o.top or height
		if top < height then
			fill(oL, oR, baseY + top, baseY + height)
		end
		cursor = oR
	end
	vSeg(cursor, right)
end

local function buildRoom(spec)
	local c = Vector3.new(spec.center[1], spec.center[2], spec.center[3])
	local w, h, d = spec.size[1], spec.size[2], spec.size[3]
	local t = tonumber(spec.thickness)
	if not t or t <= 0 then error("room requires an explicit positive thickness; choose a building sheet or provide thickness") end
	local color = colorOf(spec.color, Color3.fromRGB(150, 140, 128))
	local mat = matOf(spec.material, Enum.Material.Concrete)
	local model = getOrMakeModel(spec.parent, spec.name or "Room")
	local baseY = c.Y - h / 2

	if spec.floor ~= false then
		makeBox(model, c.X, baseY - t / 2, c.Z, w, t, d, color, Enum.Material.WoodPlanks, "Floor")
	end
	if spec.ceiling ~= false then
		makeBox(model, c.X, baseY + h + t / 2, c.Z, w, t, d, color, mat, "Ceiling")
	end

	local function openingsFor(wall)
		local list = {}
		if spec.door and spec.door.wall == wall then
			table.insert(list, { center = 0, width = spec.door.width, sill = 0, top = spec.door.height })
		end
		if spec.windows then
			for _, wd in ipairs(spec.windows) do
				if wd.wall == wall then
					table.insert(
						list,
						{ center = wd.offset or 0, width = wd.width, sill = wd.sill, top = wd.sill + wd.height }
					)
				end
			end
		end
		return list
	end

	buildWall(model, "X", c.Z + d / 2 + t / 2, c.X, w + 2 * t, baseY, h, t, color, mat, openingsFor("front"))
	buildWall(model, "X", c.Z - d / 2 - t / 2, c.X, w + 2 * t, baseY, h, t, color, mat, openingsFor("back"))
	buildWall(model, "Z", c.X - w / 2 - t / 2, c.Z, d, baseY, h, t, color, mat, openingsFor("left"))
	buildWall(model, "Z", c.X + w / 2 + t / 2, c.Z, d, baseY, h, t, color, mat, openingsFor("right"))
	return model
end

local function buildStairs(spec)
	local c = Vector3.new(spec.center[1], spec.center[2], spec.center[3])
	local w, h, d = spec.size[1], spec.size[2], spec.size[3]
	local color = colorOf(spec.color, Color3.fromRGB(140, 134, 122))
	local mat = matOf(spec.material, Enum.Material.Concrete)
	local model = getOrMakeModel(spec.parent, spec.name or "Stairs")
	local steps = spec.steps or math.max(2, math.floor(h / 0.6))
	local rise = h / steps
	local run = d / steps
	for i = 0, steps - 1 do
		local sy = (c.Y - h / 2) + rise * (i + 0.5)
		local sz = (c.Z - d / 2) + run * (i + 0.5)
		makeBox(model, c.X, sy, sz, w, rise, run, color, mat, "Step")
	end
	return model
end

local function buildSlab(spec)
	local c = Vector3.new(spec.center[1], spec.center[2], spec.center[3])
	local w, h, d = spec.size[1], spec.size[2], spec.size[3]
	local color = colorOf(spec.color, Color3.fromRGB(150, 140, 128))
	local mat = matOf(spec.material, Enum.Material.Concrete)
	local model = getOrMakeModel(spec.parent, spec.name or "Slab")
	makeBox(model, c.X, c.Y, c.Z, w, h, d, color, mat, "Slab")
	return model
end

-- ---------- cabinet: clean parametric furniture ------------------------------
-- Encodes the joinery lessons so the geometry is z-fight-/gap-free by construction:
-- sides are the outer frame; top/bottom/back fit BETWEEN them (butt, never coplanar-
-- overlapping); drawer trays MEET their fronts (one joined assembly); doors fill the
-- opening with a tight reveal, hinge on the OUTER edge, and swing OUTWARD (+Z front).
-- rbx_qa stays the verifier. Animated out of the box via an embedded controller.
local CABINET_CONTROLLER = [==[
local TweenService = game:GetService("TweenService")
local model = script.Parent
for _, m in ipairs(model:GetDescendants()) do
	if m:IsA("Model") then
		local kind = m:GetAttribute("Kind")
		if (kind == "drawer" or kind == "door") and m.PrimaryPart then
			local prompt = m.PrimaryPart:FindFirstChildWhichIsA("ProximityPrompt")
			if prompt then
				local closed = m:GetPivot()
				local opened
				if kind == "drawer" then
					opened = closed * CFrame.new(0, 0, m:GetAttribute("Travel") or 3)
				else
					-- hinge stored as a LOCAL offset so it travels with the cabinet when moved/rotated
					local hl = m:GetAttribute("HingeLocal")
					local pc
					if hl then
						pc = closed * CFrame.new(hl)
					else
						pc = CFrame.new(m:GetAttribute("HingeX"), closed.Position.Y, m:GetAttribute("HingeZ"))
					end
					opened = pc * CFrame.Angles(0, math.rad(m:GetAttribute("Swing") or 100), 0) * pc:Inverse() * closed
				end
				local isOpen = false
				local nv = Instance.new("NumberValue"); nv.Parent = m
				nv.Changed:Connect(function(a) m:PivotTo(closed:Lerp(opened, a)) end)
				prompt.Triggered:Connect(function()
					isOpen = not isOpen
					prompt.ActionText = isOpen and "Close" or "Open"
					TweenService:Create(nv, TweenInfo.new(0.45, Enum.EasingStyle.Quad, Enum.EasingDirection.Out), { Value = isOpen and 1 or 0 }):Play()
				end)
			end
		end
	end
end
]==]

local function cabinetDrawer(parent, cx, cy, w, h, frontZ, depth, col, hw, inner)
	local dm = Instance.new("Model"); dm.Name = "Drawer"; dm:SetAttribute("Kind", "drawer")
	local t = 0.3
	local front = makeBox(dm, cx, cy, frontZ - t / 2, w, h, t, col, Enum.Material.WoodPlanks, "Front")
	dm.PrimaryPart = front
	dm:SetAttribute("Travel", math.min(depth - 1.2, 3.4))
	barPull(dm, cx, cy + 0.02, frontZ, w, hw)
	local bd = math.min(depth - 1.4, 3.8)
	local tf = frontZ - t + 0.05 -- tray front overlaps the front's back -> joined assembly
	local tb = tf - bd
	local bw = w - 0.5
	makeBox(dm, cx, cy - h / 2 + 0.16, (tf + tb) / 2, bw, 0.12, bd, inner, Enum.Material.WoodPlanks, "TrayBottom")
	makeBox(dm, cx - bw / 2, cy, (tf + tb) / 2, 0.12, h - 0.28, bd, inner, Enum.Material.WoodPlanks, "TrayL")
	makeBox(dm, cx + bw / 2, cy, (tf + tb) / 2, 0.12, h - 0.28, bd, inner, Enum.Material.WoodPlanks, "TrayR")
	makeBox(dm, cx, cy, tb + 0.06, bw, h - 0.28, 0.12, inner, Enum.Material.WoodPlanks, "TrayBack")
	local pp = Instance.new("ProximityPrompt"); pp.ActionText = "Open"; pp.ObjectText = "Drawer"
	pp.HoldDuration = 0; pp.MaxActivationDistance = 12; pp.RequiresLineOfSight = false; pp.Parent = front
	dm.Parent = parent
end

local function cabinetDoor(parent, cx, cy, dw, dh, frontZ, hingeX, swing, col, hw, style, panelCol)
	local dm = Instance.new("Model"); dm.Name = "Door"; dm:SetAttribute("Kind", "door")
	dm:SetAttribute("Swing", swing)
	local t = 0.3
	-- hinge = outer-front corner, stored LOCAL to the door (relative to its PrimaryPart pivot at
	-- cx, frontZ-t/2) so opening stays correct after the cabinet is moved/rotated. cx = door centre,
	-- hingeX = outer edge -> local X = hingeX-cx (±dw/2); front face -> local Z = +t/2.
	dm:SetAttribute("HingeLocal", Vector3.new(hingeX - cx, 0, t / 2))
	local front
	if style == "shaker" then
		-- frame (4 rails butting at corners) + a recessed center panel that overlaps the
		-- rails' inner edge (joined) but shares NO coincident face with them (no z-fight,
		-- and no big front slab to deep-overlap). True shaker, qa-clean.
		local rw = math.max(0.4, math.min(0.7, dw * 0.16, dh * 0.1))
		front = makeBox(dm, cx, cy + dh / 2 - rw / 2, frontZ - t / 2, dw, rw, t, col, Enum.Material.WoodPlanks, "RailTop")
		makeBox(dm, cx, cy - dh / 2 + rw / 2, frontZ - t / 2, dw, rw, t, col, Enum.Material.WoodPlanks, "RailBottom")
		makeBox(dm, cx - dw / 2 + rw / 2, cy, frontZ - t / 2, rw, dh - 2 * rw, t, col, Enum.Material.WoodPlanks, "RailLeft")
		makeBox(dm, cx + dw / 2 - rw / 2, cy, frontZ - t / 2, rw, dh - 2 * rw, t, col, Enum.Material.WoodPlanks, "RailRight")
		makeBox(dm, cx, cy, frontZ - t / 2 + 0.02, dw - 2 * rw + 0.1, dh - 2 * rw + 0.1, 0.1, panelCol or col, Enum.Material.WoodPlanks, "Panel")
		dm.PrimaryPart = front
	else
		front = makeBox(dm, cx, cy, frontZ - t / 2, dw, dh, t, col, Enum.Material.WoodPlanks, "Front")
		dm.PrimaryPart = front
	end
	local freeSign = (cx > hingeX) and 1 or -1
	roundKnob(dm, cx + freeSign * (dw / 2 - 0.4), cy, frontZ, hw)
	local pp = Instance.new("ProximityPrompt"); pp.ActionText = "Open"; pp.ObjectText = "Cabinet"
	pp.HoldDuration = 0; pp.MaxActivationDistance = 12; pp.RequiresLineOfSight = false; pp.Parent = front
	dm.Parent = parent
end

-- Drop-in basin (its own joined Model) that sits THROUGH the counter/top hole the
-- cabinet cut for it: walls + bottom hang below, top stays OPEN (no capping rim).
-- ow/od = the hole's width/depth; wallZ = hole's BACK (-Z, wall-side) edge — the
-- faucet rises there and the gooseneck arches FORWARD (+Z) over the basin.
local function buildSink(parent, sCx, topY, cz, ow, od, wallZ, sink, hw)
	local sm = Instance.new("Model"); sm.Name = "Sink"
	local bc = colorOf(sink.basinColor, Color3.fromRGB(230, 231, 234))
	local wt = 0.25
	local rimTop = topY + 0.44 -- = the counter top surface; basin walls rise flush to it
	local down = sink.basinDepth or 2.6
	local botY = rimTop - down
	-- carcass pattern: L/R are the frame; Front(+Z)/Back(-Z)/Bottom fit BETWEEN them
	-- (butt joints — no coplanar outer faces, so no self z-fight). Top left OPEN.
	local iw = ow - 2 * wt
	makeBox(sm, sCx - ow / 2 + wt / 2, rimTop - down / 2, cz, wt, down, od, bc, Enum.Material.SmoothPlastic, "BasinL")
	makeBox(sm, sCx + ow / 2 - wt / 2, rimTop - down / 2, cz, wt, down, od, bc, Enum.Material.SmoothPlastic, "BasinR")
	makeBox(sm, sCx, rimTop - down / 2, cz - od / 2 + wt / 2, iw, down, wt, bc, Enum.Material.SmoothPlastic, "BasinBack")
	makeBox(sm, sCx, rimTop - down / 2, cz + od / 2 - wt / 2, iw, down, wt, bc, Enum.Material.SmoothPlastic, "BasinFront")
	makeBox(sm, sCx, botY + wt / 2, cz, iw, wt, od - 2 * wt, bc, Enum.Material.SmoothPlastic, "BasinBottom")
	if sink.faucet ~= false then
		local fz = wallZ - 0.35 -- behind the basin, between it and the backsplash
		makeCyl(sm, sCx, rimTop + 1.3, fz, 2.6, 0.22, "y", hw, Enum.Material.Metal, "FaucetRiser") -- slimmer, taller gooseneck
		makeCyl(sm, sCx, rimTop + 2.55, (fz + cz) / 2, cz - fz, 0.19, "z", hw, Enum.Material.Metal, "FaucetArm")
		makeCyl(sm, sCx, rimTop + 2.1, cz - 0.05, 1.0, 0.16, "y", hw, Enum.Material.Metal, "FaucetSpout")
		makeBall(sm, sCx, rimTop + 2.55, fz, 0.24, hw, Enum.Material.Metal, "FaucetElbow")
		makeBall(sm, sCx, rimTop + 2.55, cz - 0.05, 0.2, hw, Enum.Material.Metal, "FaucetBend")
	end
	sm.Parent = parent
	return sm
end

-- N interior shelf boards evenly spaced in a carcass opening (behind doors / inside
-- a fridge). Inset off the back + sides so they clear the door swing and back panel.
local function interiorShelves(model, cx, cz, w, depth, openBot, openTop, n, col, mat)
	n = math.floor(n or 0)
	if n < 1 then return end
	local gap = (openTop - openBot) / (n + 1)
	for i = 1, n do
		makeBox(model, cx, openBot + gap * i, cz + 0.2, w, 0.18, depth - 1.0, col, mat, "Shelf")
	end
end

-- spec.front = list of sections L->R, each { type = "drawers"|"doors", count, shelves }.
-- spec.sink = { width, depth, offset, basinDepth, basinColor, faucet } cuts a basin
-- hole through the countertop + carcass top so the basin isn't capped (see buildSink).
local function buildCabinet(spec)
	local cx, cyc, cz = spec.center[1], spec.center[2], spec.center[3]
	local W, H, D = spec.size[1], spec.size[2], spec.size[3]
	local wt = spec.thickness or 0.4
	local col = colorOf(spec.color, Color3.fromRGB(108, 78, 54))
	local mat = matOf(spec.material, Enum.Material.WoodPlanks)
	local hw = colorOf(spec.hardwareColor, Color3.fromRGB(156, 124, 66))
	local inner = colorOf(spec.interiorColor, Color3.fromRGB(64, 48, 38))
	local panelCol = colorOf(spec.panelColor, col:Lerp(Color3.fromRGB(255, 255, 255), 0.12))
	local style = spec.style -- "shaker" => frame+panel doors; else flat
	local toeH = spec.toeKick and 0.5 or 0
	local reveal = 0.06
	local model = getOrMakeModel(spec.parent, spec.name or "Cabinet")

	local botY, topY = cyc - H / 2, cyc + H / 2
	local frontZ = cz + D / 2
	local innerW = W - 2 * wt
	local carcassBot = botY + toeH
	local openBot, openTop = carcassBot + wt, topY - wt
	local openH = openTop - openBot

	-- sink cutout geometry, shared by the carcass Top split + the countertop frame so
	-- the basin drops THROUGH a real hole instead of being capped by counter/top blocks.
	local sink = spec.sink
	local sHx0, sHx1, sHz0, sHz1, sCx
	if sink then
		local sw = sink.width or math.min(innerW * 0.55, 6)
		local sd = sink.depth or math.max(2, D - 1.2)
		sCx = cx + (sink.offset or 0)
		sHx0, sHx1 = sCx - sw / 2, sCx + sw / 2
		sHz0, sHz1 = cz - sd / 2, cz + sd / 2
	end

	makeBox(model, cx - (W / 2 - wt / 2), (carcassBot + topY) / 2, cz, wt, topY - carcassBot, D, col, mat, "SideL")
	makeBox(model, cx + (W / 2 - wt / 2), (carcassBot + topY) / 2, cz, wt, topY - carcassBot, D, col, mat, "SideR")
	makeBox(model, cx, carcassBot + wt / 2, cz, innerW, wt, D, col, mat, "Bottom")
	if sink then
		-- split the top so the basin isn't capped by it
		local lw, rw = sHx0 - (cx - innerW / 2), (cx + innerW / 2) - sHx1
		if lw > 0.1 then makeBox(model, (cx - innerW / 2 + sHx0) / 2, topY - wt / 2, cz, lw, wt, D, col, mat, "TopL") end
		if rw > 0.1 then makeBox(model, (sHx1 + cx + innerW / 2) / 2, topY - wt / 2, cz, rw, wt, D, col, mat, "TopR") end
	else
		makeBox(model, cx, topY - wt / 2, cz, innerW, wt, D, col, mat, "Top")
	end
	if spec.back ~= false then
		makeBox(model, cx, (openBot + openTop) / 2, cz - D / 2 + wt / 2, innerW, openH, wt, col, mat, "Back")
	end
	if toeH > 0 then
		makeBox(model, cx, botY + toeH / 2, cz - 0.4, W - 0.8, toeH, D - 1.0, colorOf(spec.toeColor, Color3.fromRGB(38, 34, 38)), Enum.Material.Wood, "ToeKick")
	end
	if spec.countertop then
		local cc = colorOf(spec.counterColor, Color3.fromRGB(58, 56, 62))
		local cmat = matOf(spec.counterMaterial, Enum.Material.Slate)
		local cyT = topY + 0.22
		if sink then
			-- counter as a 4-strip frame around the basin hole (no slab over the basin)
			local cl, cr = cx - (W + 1) / 2, cx + (W + 1) / 2
			local cf, cb = cz - (D + 0.5) / 2, cz + (D + 0.5) / 2
			makeBox(model, (cl + sHx0) / 2, cyT, cz, sHx0 - cl, 0.44, D + 0.5, cc, cmat, "CounterL")
			makeBox(model, (sHx1 + cr) / 2, cyT, cz, cr - sHx1, 0.44, D + 0.5, cc, cmat, "CounterR")
			makeBox(model, sCx, cyT, (sHz1 + cb) / 2, sHx1 - sHx0, 0.44, cb - sHz1, cc, cmat, "CounterB")
			makeBox(model, sCx, cyT, (cf + sHz0) / 2, sHx1 - sHx0, 0.44, sHz0 - cf, cc, cmat, "CounterF")
		else
			makeBox(model, cx, cyT, cz, W + 1, 0.44, D + 0.5, cc, cmat, "Countertop")
		end
		if spec.bullnose then
			-- rounded front edge (KitchenUnit-style) — a cylinder nose along the counter front
			makeCyl(model, cx, cyT, cz + (D + 0.5) / 2, W + 1, 0.44, "x", cc, cmat, "Bullnose")
		end
		if spec.backsplash then
			makeBox(model, cx, topY + 1.29, cz - D / 2 - 0.15, W + 1, 1.7, 0.3, colorOf(spec.backsplashColor, Color3.fromRGB(150, 140, 122)), Enum.Material.Plaster, "Backsplash")
		end
	end
	if sink then
		buildSink(model, sCx, topY, cz, sHx1 - sHx0, sHz1 - sHz0, sHz0, sink, hw)
		if sink.apron then
			-- farmhouse apron: a big exposed basin front flush at the cabinet face (hero element)
			local aH = math.min(2.6, H * 0.5)
			makeBox(model, sCx, topY - aH / 2 + 0.1, cz + D / 2 + 0.06, sHx1 - sHx0 + 0.5, aH, 0.4, colorOf(sink.basinColor, Color3.fromRGB(236, 238, 240)), Enum.Material.SmoothPlastic, "SinkApron")
		end
	end

	local sections = spec.front or { { type = "doors", count = (W > 7 and 2 or 1) } }
	local nsec = #sections
	local stile = 0.3
	local secW = (innerW - stile * (nsec + 1)) / nsec
	for s = 0, nsec do
		local sx = cx - innerW / 2 + stile / 2 + s * (secW + stile)
		makeBox(model, sx, (openBot + openTop) / 2, frontZ - 0.12, stile, openH, 0.25, col, mat, "Stile")
	end
	for si, sec in ipairs(sections) do
		local secCx = cx - innerW / 2 + stile + (si - 1) * (secW + stile) + secW / 2
		if sec.type == "drawers" then
			local n = sec.count or 3
			local dh = (openH - reveal * (n + 1)) / n
			for i = 1, n do
				cabinetDrawer(model, secCx, openBot + reveal + dh / 2 + (i - 1) * (dh + reveal), secW - reveal, dh, frontZ, D, col, hw, inner)
			end
		else
			local n = sec.count or 2
			local dh, cyo = openH - 2 * reveal, (openBot + openTop) / 2
			if n <= 1 then
				local dw = secW - 2 * reveal
				cabinetDoor(model, secCx, cyo, dw, dh, frontZ, secCx - dw / 2, -100, col, hw, style, panelCol)
			else
				local dw = (secW - 3 * reveal) / 2
				local lcx, rcx = secCx - reveal / 2 - dw / 2, secCx + reveal / 2 + dw / 2
				cabinetDoor(model, lcx, cyo, dw, dh, frontZ, lcx - dw / 2, -100, col, hw, style, panelCol)
				cabinetDoor(model, rcx, cyo, dw, dh, frontZ, rcx + dw / 2, 100, col, hw, style, panelCol)
			end
			if sec.shelves then
				interiorShelves(model, secCx, cz, secW - 0.6, D, openBot, openTop, sec.shelves, col, mat)
			end
		end
	end

	local ctrl = Instance.new("Script"); ctrl.Name = "CabinetController"; ctrl.Source = CABINET_CONTROLLER; ctrl.Parent = model
	model.PrimaryPart = model:FindFirstChild("Bottom")
	return model
end

-- ---------- table / shelf / bed: clean joinery, textured-material defaults -----
local function buildTable(spec)
	local cx, cyc, cz = spec.center[1], spec.center[2], spec.center[3]
	local W, H, D = spec.size[1], spec.size[2], spec.size[3]
	local col = colorOf(spec.color, Color3.fromRGB(110, 80, 56))
	local mat = matOf(spec.material, Enum.Material.WoodPlanks)
	local model = getOrMakeModel(spec.parent, spec.name or "Table")
	local topThick = 0.4
	local topY = cyc + H / 2 - topThick / 2
	makeBox(model, cx, topY, cz, W, topThick, D, col, mat, "Top")
	if spec.bevel then bevelTopEdges(model, cx, topY + topThick / 2, cz, W, D, col, mat) end
	local legW = math.max(0.4, math.min(0.8, W * 0.1, D * 0.1))
	local inset = legW / 2 + 0.4
	local legBot, legTop = cyc - H / 2, topY - topThick / 2
	for _, sx in ipairs({ -1, 1 }) do
		for _, sz in ipairs({ -1, 1 }) do
			roundLeg(model, cx + sx * (W / 2 - inset), legBot, legTop, cz + sz * (D / 2 - inset), legW, col, mat)
		end
	end
	-- apron skirt under the top, inset from the edge, tying the legs together
	-- (learned from procedural-gen: tables read flimsy without it).
	local apY = legTop - 0.5
	local apIn = inset + 0.1
	makeBox(model, cx, apY, cz + D / 2 - apIn, W - 2 * apIn, 0.7, 0.15, col, mat, "Apron")
	makeBox(model, cx, apY, cz - D / 2 + apIn, W - 2 * apIn, 0.7, 0.15, col, mat, "Apron")
	makeBox(model, cx - W / 2 + apIn, apY, cz, 0.15, 0.7, D - 2 * apIn, col, mat, "Apron")
	makeBox(model, cx + W / 2 - apIn, apY, cz, 0.15, 0.7, D - 2 * apIn, col, mat, "Apron")
	model.PrimaryPart = model:FindFirstChild("Top")
	return model
end

local function buildShelf(spec)
	local cx, cyc, cz = spec.center[1], spec.center[2], spec.center[3]
	local W, H, D = spec.size[1], spec.size[2], spec.size[3]
	local wt = spec.thickness or 0.4
	local col = colorOf(spec.color, Color3.fromRGB(110, 80, 56))
	local mat = matOf(spec.material, Enum.Material.WoodPlanks)
	local model = getOrMakeModel(spec.parent, spec.name or "Shelf")
	local botY, topY = cyc - H / 2, cyc + H / 2
	local innerW = W - 2 * wt
	makeBox(model, cx - (W / 2 - wt / 2), cyc, cz, wt, H, D, col, mat, "SideL")
	makeBox(model, cx + (W / 2 - wt / 2), cyc, cz, wt, H, D, col, mat, "SideR")
	makeBox(model, cx, botY + wt / 2, cz, innerW, wt, D, col, mat, "Bottom")
	makeBox(model, cx, topY - wt / 2, cz, innerW, wt, D, col, mat, "Top")
	if spec.back ~= false then
		makeBox(model, cx, cyc, cz - D / 2 + wt / 2, innerW, H - 2 * wt, wt, col, mat, "Back")
	end
	local nshelf = math.max(0, math.floor(spec.shelves or 3))
	local openBot, openTop = botY + wt, topY - wt
	local gap = (openTop - openBot) / (nshelf + 1)
	for i = 1, nshelf do
		makeBox(model, cx, openBot + gap * i, cz + 0.3, innerW, wt * 0.6, D - 1, col, mat, "ShelfBoard")
	end
	model.PrimaryPart = model:FindFirstChild("Bottom")
	return model
end

local function buildBed(spec)
	local cx, cyc, cz = spec.center[1], spec.center[2], spec.center[3]
	local W, H, D = spec.size[1], spec.size[2], spec.size[3] -- D = bed length (head at -Z)
	local col = colorOf(spec.color, Color3.fromRGB(96, 66, 46))
	local mat = matOf(spec.material, Enum.Material.WoodPlanks)
	local matCol = colorOf(spec.mattressColor, Color3.fromRGB(224, 221, 212))
	local model = getOrMakeModel(spec.parent, spec.name or "Bed")
	local botY = cyc - H / 2
	local frameH = math.min(1.4, H * 0.45)
	local matH = math.min(1.2, H * 0.35)
	makeBox(model, cx, botY + frameH / 2, cz, W, frameH, D, col, mat, "Frame")
	makeBox(model, cx, botY + frameH + matH / 2, cz, W - 0.4, matH, D - 0.4, matCol, Enum.Material.Fabric, "Mattress")
	-- framed-and-panel headboard (procedural-gen style: 2 posts + top/bottom rails +
	-- a recessed center panel) instead of a flat slab. Head at -Z.
	local hz = cz - D / 2 - 0.2
	local hbTop, hbBot = botY + H, botY + frameH + matH * 0.3
	local postW, railT = 0.4, 0.5
	for _, sx in ipairs({ -1, 1 }) do
		makeBox(model, cx + sx * (W / 2 - postW / 2), (hbBot + hbTop) / 2, hz, postW, hbTop - hbBot, 0.4, col, mat, "HeadboardPost")
	end
	makeBox(model, cx, hbTop - railT / 2, hz, W - 2 * postW, railT, 0.4, col, mat, "HeadboardTopRail")
	makeBox(model, cx, hbBot + 0.2, hz, W - 2 * postW, 0.4, 0.4, col, mat, "HeadboardBotRail")
	makeBox(model, cx, (hbBot + 0.4 + hbTop - railT) / 2, hz - 0.05, W - 2 * postW, (hbTop - railT) - (hbBot + 0.4), 0.25, colorOf(spec.panelColor, col:Lerp(Color3.fromRGB(255, 255, 255), 0.08)), mat, "HeadboardPanel")
	-- footboard at the foot (+Z), lower than the headboard
	makeBox(model, cx, botY + frameH + 0.5, cz + D / 2 + 0.1, W, 1.2, 0.35, col, mat, "Footboard")
	makeBox(model, cx, botY + frameH + matH + 0.2, cz - D / 2 + 1.6, W - 1.6, 0.5, 1.8, colorOf(spec.pillowColor, Color3.fromRGB(240, 238, 232)), Enum.Material.Fabric, "Pillow")
	model.PrimaryPart = model:FindFirstChild("Frame")
	return model
end

-- ---------- shared carcass + controller (reused by storage furniture) --------
-- 5-panel box (sides full height, top/bottom/back butt BETWEEN them). Returns the
-- open interior bounds so callers can lay drawers/doors. Front = +Z.
local function carcass(model, cx, cyc, cz, W, H, D, wt, col, mat)
	local botY, topY = cyc - H / 2, cyc + H / 2
	local innerW = W - 2 * wt
	makeBox(model, cx - (W / 2 - wt / 2), cyc, cz, wt, H, D, col, mat, "SideL")
	makeBox(model, cx + (W / 2 - wt / 2), cyc, cz, wt, H, D, col, mat, "SideR")
	makeBox(model, cx, botY + wt / 2, cz, innerW, wt, D, col, mat, "Bottom")
	makeBox(model, cx, topY - wt / 2, cz, innerW, wt, D, col, mat, "Top")
	makeBox(model, cx, cyc, cz - D / 2 + wt / 2, innerW, H - 2 * wt, wt, col, mat, "Back")
	return botY + wt, topY - wt, innerW, cz + D / 2 -- openBot, openTop, innerW, frontZ
end

local function addController(model)
	local s = Instance.new("Script"); s.Name = "CabinetController"; s.Source = CABINET_CONTROLLER; s.Parent = model
end

-- ---------- house furniture set (clean joinery, textured defaults, +Z front) --
local function buildChair(spec)
	local cx, cyc, cz = spec.center[1], spec.center[2], spec.center[3]
	local W, H, D = spec.size[1], spec.size[2], spec.size[3]
	local col = colorOf(spec.color, Color3.fromRGB(110, 80, 56))
	local mat = matOf(spec.material, Enum.Material.WoodPlanks)
	local model = getOrMakeModel(spec.parent, spec.name or "Chair")
	local botY = cyc - H / 2
	local seatH = math.min(2.0, H * 0.42)
	local legW = 0.4
	makeBox(model, cx, botY + seatH, cz, W, 0.3, D, col, mat, "Seat")
	for _, sx in ipairs({ -1, 1 }) do
		for _, sz in ipairs({ -1, 1 }) do
			roundLeg(model, cx + sx * (W / 2 - legW / 2 - 0.1), botY, botY + seatH, cz + sz * (D / 2 - legW / 2 - 0.1), legW, col, mat)
		end
	end
	-- slatted back: 2 posts + top rail + a LOWER rail that sits on the seat back, with
	-- vertical slats butting BOTH rails (so they reach the bottom — no floating slats).
	-- rails span between the posts; everything connects seat->lower rail->slats->top rail.
	local bz = cz - D / 2 + 0.25
	local px = W / 2 - legW / 2 - 0.1
	for _, sx in ipairs({ -1, 1 }) do
		roundLeg(model, cx + sx * px, botY + seatH, botY + H, bz, legW, col, mat, "BackPost")
	end
	local backW = 2 * px - legW -- span between the posts (butt their inner faces)
	local railTopY = botY + H - 0.3
	local railBotY = botY + seatH + 0.3 -- 0.3-tall rail; its bottom meets the seat top
	makeBox(model, cx, railTopY, bz, backW, 0.4, 0.18, col, mat, "TopRail")
	makeBox(model, cx, railBotY, bz, backW, 0.3, 0.18, col, mat, "LowerRail")
	local slatBot, slatTop = railBotY + 0.1, railTopY - 0.15
	local nslat = 4
	for i = 1, nslat - 1 do
		makeBox(model, cx - backW / 2 + (backW / nslat) * i, (slatBot + slatTop) / 2, bz, 0.18, slatTop - slatBot, 0.12, col, mat, "Slat")
	end
	-- aprons: thin rails under the seat tying the legs together (procedural-gen style)
	local apY = botY + seatH - 0.4
	makeBox(model, cx, apY, cz + D / 2 - 0.45, W - 0.7, 0.3, 0.12, col, mat, "Apron")
	makeBox(model, cx, apY, cz - D / 2 + 0.45, W - 0.7, 0.3, 0.12, col, mat, "Apron")
	makeBox(model, cx - W / 2 + 0.45, apY, cz, 0.12, 0.3, D - 0.7, col, mat, "Apron")
	makeBox(model, cx + W / 2 - 0.45, apY, cz, 0.12, 0.3, D - 0.7, col, mat, "Apron")
	makeBox(model, cx, botY + seatH + 0.2, cz + 0.1, W - 0.4, 0.22, D - 0.5, colorOf(spec.cushionColor, Color3.fromRGB(120, 110, 96)), Enum.Material.Fabric, "SeatCushion")
	-- NOTE: kept the chair a clean slat-back (seat+cushion / 4 legs / 2 posts / top rail
	-- + slats / aprons). Removed the blind-added finials+stretchers — mixing rustic
	-- (finials/stretchers) with formal (aprons/slats) read as an incoherent frankenchair.
	addSitSeat(model, cx, cz + 0.1, W - 0.6, D - 0.7, botY + seatH + 0.15) -- sittable
	model.PrimaryPart = model:FindFirstChild("Seat")
	return model
end

-- sofa (seats=3) / armchair (seats=1): upholstered base + back + arms + cushions.
local function buildSeating(spec, seats)
	local cx, cyc, cz = spec.center[1], spec.center[2], spec.center[3]
	local W, H, D = spec.size[1], spec.size[2], spec.size[3]
	local fcol = colorOf(spec.color, Color3.fromRGB(70, 74, 82))
	local fmat = matOf(spec.material, Enum.Material.Fabric)
	local ccol = colorOf(spec.cushionColor, fcol:Lerp(Color3.fromRGB(255, 255, 255), 0.08))
	local model = getOrMakeModel(spec.parent, spec.name or (seats > 1 and "Sofa" or "Armchair"))
	local botY = cyc - H / 2
	local baseH = H * 0.45
	local armH = H * 0.66
	-- arms are the OUTER frame; base + back + cushions fit BETWEEN them (butt joints,
	-- no coplanar outer faces / no deep overlap — the old version buried the base).
	local armW = 0.8
	local innerW = W - 2 * armW
	-- arms get a ROLLED top (cylinder along the arm + a ball front cap) — procedural-
	-- gen technique, reads far softer than a square arm; no CSG needed.
	for _, sx in ipairs({ -1, 1 }) do
		local ax = cx + sx * (W - armW) / 2
		makeBox(model, ax, botY + armH / 2, cz + 0.2, armW, armH, D - 0.4, fcol, fmat, "Arm")
		makeCyl(model, ax, botY + armH, cz + 0.2, D - 0.4, armW, "z", fcol, fmat, "ArmRoll")
		makeBall(model, ax, botY + armH, cz + (D - 0.4) / 2 + 0.2, armW, fcol, fmat, "ArmRollCap")
	end
	makeBox(model, cx, botY + baseH / 2, cz, innerW, baseH, D, fcol, fmat, "Base")
	makeBox(model, cx, botY + H / 2, cz - D / 2 + 0.4, innerW, H, 0.8, fcol, fmat, "Back")
	local cw = innerW / seats
	for i = 1, seats do
		local scx = cx - innerW / 2 + cw / 2 + (i - 1) * cw
		makeBox(model, scx, botY + baseH + 0.35, cz + 0.5, cw - 0.25, 0.7, D - 1.4, ccol, fmat, "SeatCushion")
		makeBox(model, scx, botY + baseH + 1.1, cz - D / 2 + 1.0, cw - 0.55, H - baseH - 0.5, 0.6, ccol, fmat, "BackCushion")
	end
	-- throw pillows at the back corners (sofas only)
	if seats > 1 then
		for _, sx in ipairs({ -1, 1 }) do
			makeBox(model, cx + sx * innerW * 0.32, botY + baseH + 1.0, cz - D / 2 + 1.35, 1.3, 1.3, 0.4, colorOf(spec.pillowColor, ccol:Lerp(Color3.fromRGB(40, 40, 50), 0.35)), fmat, "ThrowPillow")
		end
	end
	addSitSeat(model, cx, cz + 0.4, innerW - 0.4, D - 1.6, botY + baseH + 0.7) -- sittable
	model.PrimaryPart = model:FindFirstChild("Base")
	return model
end

local function buildNightstand(spec)
	local cx, cyc, cz = spec.center[1], spec.center[2], spec.center[3]
	local W, H, D = spec.size[1], spec.size[2], spec.size[3]
	local wt = spec.thickness or 0.4
	local col = colorOf(spec.color, Color3.fromRGB(110, 80, 56))
	local mat = matOf(spec.material, Enum.Material.WoodPlanks)
	local hw = colorOf(spec.hardwareColor, Color3.fromRGB(156, 124, 66))
	local inner = colorOf(spec.interiorColor, Color3.fromRGB(64, 48, 38))
	local model = getOrMakeModel(spec.parent, spec.name or "Nightstand")
	local openBot, openTop, innerW, frontZ = carcass(model, cx, cyc, cz, W, H, D, wt, col, mat)
	local n, reveal = math.max(1, math.floor(spec.drawers or 2)), 0.06
	local dh = (openTop - openBot - reveal * (n + 1)) / n
	for i = 1, n do
		cabinetDrawer(model, cx, openBot + reveal + dh / 2 + (i - 1) * (dh + reveal), innerW - reveal, dh, frontZ, D, col, hw, inner)
	end
	addController(model)
	model.PrimaryPart = model:FindFirstChild("Bottom")
	return model
end

local function buildDresser(spec)
	local cx, cyc, cz = spec.center[1], spec.center[2], spec.center[3]
	local W, H, D = spec.size[1], spec.size[2], spec.size[3]
	local wt = spec.thickness or 0.4
	local col = colorOf(spec.color, Color3.fromRGB(110, 80, 56))
	local mat = matOf(spec.material, Enum.Material.WoodPlanks)
	local hw = colorOf(spec.hardwareColor, Color3.fromRGB(156, 124, 66))
	local inner = colorOf(spec.interiorColor, Color3.fromRGB(64, 48, 38))
	local model = getOrMakeModel(spec.parent, spec.name or "Dresser")
	local openBot, openTop, innerW, frontZ = carcass(model, cx, cyc, cz, W, H, D, wt, col, mat)
	local cols = math.max(1, math.floor(spec.columns or 2))
	local rows = math.max(1, math.floor(spec.rows or 3))
	local stile, reveal = 0.3, 0.06
	local secW = (innerW - stile * (cols + 1)) / cols
	for s = 0, cols do
		makeBox(model, cx - innerW / 2 + stile / 2 + s * (secW + stile), (openBot + openTop) / 2, frontZ - 0.12, stile, openTop - openBot, 0.25, col, mat, "Stile")
	end
	local dh = (openTop - openBot - reveal * (rows + 1)) / rows
	for c = 1, cols do
		local secCx = cx - innerW / 2 + stile + (c - 1) * (secW + stile) + secW / 2
		for i = 1, rows do
			cabinetDrawer(model, secCx, openBot + reveal + dh / 2 + (i - 1) * (dh + reveal), secW - reveal, dh, frontZ, D, col, hw, inner)
		end
	end
	-- overhanging top cap (procedural-gen: case goods have a top that overhangs the body)
	makeBox(model, cx, cyc + H / 2 + 0.2, cz, W + 0.8, 0.4, D + 0.4, col, mat, "TopCap")
	if spec.plinth then plinthBase(model, cx, cz, W, D, cyc - H / 2, col, mat) end
	addController(model)
	model.PrimaryPart = model:FindFirstChild("Bottom")
	return model
end

local function buildWardrobe(spec)
	local cx, cyc, cz = spec.center[1], spec.center[2], spec.center[3]
	local W, H, D = spec.size[1], spec.size[2], spec.size[3]
	local wt = spec.thickness or 0.4
	local col = colorOf(spec.color, Color3.fromRGB(110, 80, 56))
	local mat = matOf(spec.material, Enum.Material.WoodPlanks)
	local hw = colorOf(spec.hardwareColor, Color3.fromRGB(156, 124, 66))
	local style = spec.style
	local panelCol = colorOf(spec.panelColor, col:Lerp(Color3.fromRGB(255, 255, 255), 0.12))
	local model = getOrMakeModel(spec.parent, spec.name or "Wardrobe")
	local openBot, openTop, innerW, frontZ = carcass(model, cx, cyc, cz, W, H, D, wt, col, mat)
	local reveal = 0.06
	local dh, cyo = openTop - openBot - 2 * reveal, (openBot + openTop) / 2
	local dw = (innerW - 3 * reveal) / 2
	local lcx, rcx = cx - reveal / 2 - dw / 2, cx + reveal / 2 + dw / 2
	cabinetDoor(model, lcx, cyo, dw, dh, frontZ, lcx - dw / 2, -100, col, hw, style, panelCol)
	cabinetDoor(model, rcx, cyo, dw, dh, frontZ, rcx + dw / 2, 100, col, hw, style, panelCol)
	makeCyl(model, cx, openTop - 0.8, cz, innerW - 0.6, 0.18, "x", hw, Enum.Material.Metal, "Rail")
	makeBox(model, cx, openTop - 1.3, cz, innerW, 0.3, D - 1.0, col, mat, "ShelfBoard")
	-- cornice cap overhanging the top (procedural-gen: case goods read better with a cap)
	makeBox(model, cx, cyc + H / 2 + 0.2, cz, W + 0.6, 0.4, D + 0.4, col, mat, "Cornice")
	addController(model)
	model.PrimaryPart = model:FindFirstChild("Bottom")
	return model
end

local function buildDesk(spec)
	local cx, cyc, cz = spec.center[1], spec.center[2], spec.center[3]
	local W, H, D = spec.size[1], spec.size[2], spec.size[3]
	local wt = spec.thickness or 0.4
	local col = colorOf(spec.color, Color3.fromRGB(110, 80, 56))
	local mat = matOf(spec.material, Enum.Material.WoodPlanks)
	local hw = colorOf(spec.hardwareColor, Color3.fromRGB(156, 124, 66))
	local inner = colorOf(spec.interiorColor, Color3.fromRGB(64, 48, 38))
	local model = getOrMakeModel(spec.parent, spec.name or "Desk")
	local topThick = 0.4
	local topY = cyc + H / 2 - topThick / 2
	makeBox(model, cx, topY, cz, W, topThick, D, col, mat, "Top")
	local pedW = math.min(W * 0.32, 3)
	local pedCx = cx + W / 2 - pedW / 2 - 0.1
	local pedTopY, pedBotY = topY - topThick / 2, cyc - H / 2
	local pedCyc = (pedTopY + pedBotY) / 2
	local oB, oT, pInner, pFrontZ = carcass(model, pedCx, pedCyc, cz, pedW, pedTopY - pedBotY, D, wt, col, mat)
	local n, reveal = 2, 0.06
	local dh = (oT - oB - reveal * (n + 1)) / n
	for i = 1, n do
		cabinetDrawer(model, pedCx, oB + reveal + dh / 2 + (i - 1) * (dh + reveal), pInner - reveal, dh, pFrontZ, D, col, hw, inner)
	end
	local legW = 0.5
	for _, sz in ipairs({ -1, 1 }) do
		roundLeg(model, cx - W / 2 + 0.6, pedBotY, pedTopY, cz + sz * (D / 2 - 0.6), legW, col, mat)
	end
	addController(model)
	model.PrimaryPart = model:FindFirstChild("Top")
	return model
end

local function buildFridge(spec)
	local cx, cyc, cz = spec.center[1], spec.center[2], spec.center[3]
	local W, H, D = spec.size[1], spec.size[2], spec.size[3]
	local wt = spec.thickness or 0.4
	local col = colorOf(spec.color, Color3.fromRGB(214, 217, 221))
	local mat = matOf(spec.material, Enum.Material.SmoothPlastic)
	local hw = colorOf(spec.hardwareColor, Color3.fromRGB(120, 122, 128))
	local model = getOrMakeModel(spec.parent, spec.name or "Fridge")
	local openBot, openTop, innerW, frontZ = carcass(model, cx, cyc, cz, W, H, D, wt, col, mat)
	local reveal = 0.05
	local splitY = openBot + (openTop - openBot) * 0.62
	local dw = innerW - reveal
	cabinetDoor(model, cx, (openBot + splitY) / 2, dw, splitY - openBot - reveal, frontZ, cx - dw / 2, -100, col, hw, nil, nil)
	cabinetDoor(model, cx, (splitY + openTop) / 2, dw, openTop - splitY - reveal, frontZ, cx - dw / 2, -100, col, hw, nil, nil)
	-- fridge/freezer divider + interior shelves (visible when the doors open)
	local shelfCol = colorOf(spec.shelfColor, Color3.fromRGB(226, 229, 233))
	makeBox(model, cx, splitY, cz, innerW, 0.3, D - 0.4, col, mat, "Divider")
	interiorShelves(model, cx, cz, innerW - 0.4, D, openBot + 0.3, splitY - 0.3, math.floor(spec.shelves or 3), shelfCol, Enum.Material.SmoothPlastic)
	interiorShelves(model, cx, cz, innerW - 0.4, D, splitY + 0.3, openTop - 0.3, 1, shelfCol, Enum.Material.SmoothPlastic)
	addController(model)
	model.PrimaryPart = model:FindFirstChild("Bottom")
	return model
end

local function buildStove(spec)
	local cx, cyc, cz = spec.center[1], spec.center[2], spec.center[3]
	local W, H, D = spec.size[1], spec.size[2], spec.size[3]
	local wt = spec.thickness or 0.4
	local col = colorOf(spec.color, Color3.fromRGB(62, 62, 68))
	local mat = matOf(spec.material, Enum.Material.SmoothPlastic)
	local hw = colorOf(spec.hardwareColor, Color3.fromRGB(150, 152, 158))
	local model = getOrMakeModel(spec.parent, spec.name or "Stove")
	local openBot, openTop, innerW, frontZ = carcass(model, cx, cyc, cz, W, H, D, wt, col, mat)
	local topY = cyc + H / 2
	makeBox(model, cx, topY + 0.15, cz + 0.3, W, 0.3, D - 0.6, colorOf(spec.cooktopColor, Color3.fromRGB(38, 38, 42)), Enum.Material.Metal, "Cooktop")
	for _, sx in ipairs({ -1, 1 }) do
		for _, sz in ipairs({ -1, 1 }) do
			makeCyl(model, cx + sx * W * 0.22, topY + 0.32, cz + 0.3 + sz * (D - 0.6) * 0.22, 0.14, 1.1, "y", Color3.fromRGB(22, 22, 24), Enum.Material.Metal, "Burner")
		end
	end
	-- dark oven cavity liner (reads as a real oven interior when the door opens) — procedural-gen
	makeBox(model, cx, (openBot + openTop) / 2, cz + 0.2, innerW - 0.3, openTop - openBot - 0.3, D - 1.2, Color3.fromRGB(20, 20, 22), Enum.Material.SmoothPlastic, "OvenInterior")
	cabinetDoor(model, cx, (openBot + openTop) / 2, innerW - 0.1, openTop - openBot - 0.1, frontZ, cx - (innerW - 0.1) / 2, -100, col, hw, nil, nil)
	makeBox(model, cx, topY + 1.0, cz - D / 2 + 0.2, W, 1.6, 0.3, col, mat, "Backguard")
	for i = 0, 3 do
		makeCyl(model, cx - W * 0.32 + i * (W * 0.21), topY + 1.0, cz - D / 2 + 0.05, 0.34, 0.42, "z", hw, Enum.Material.Metal, "Knob")
	end
	-- vintage range stands on metal feet
	local botY = cyc - H / 2
	for _, sx in ipairs({ -1, 1 }) do
		for _, sz in ipairs({ -1, 1 }) do
			makeBox(model, cx + sx * (W / 2 - 0.5), botY - 0.3, cz + sz * (D / 2 - 0.5), 0.5, 0.6, 0.5, hw, Enum.Material.Metal, "Foot")
		end
	end
	addController(model)
	model.PrimaryPart = model:FindFirstChild("Bottom")
	return model
end

local function buildToilet(spec)
	local cx, cyc, cz = spec.center[1], spec.center[2], spec.center[3]
	local W, H, D = spec.size[1], spec.size[2], spec.size[3]
	local pcol = colorOf(spec.color, Color3.fromRGB(238, 238, 240))
	local pmat = matOf(spec.material, Enum.Material.SmoothPlastic)
	local model = getOrMakeModel(spec.parent, spec.name or "Toilet")
	local f = cyc - H / 2 -- floor
	makeBox(model, cx, f + 0.7, cz + 0.1, 1.4, 1.4, 1.8, pcol, pmat, "Pedestal")
	makeBox(model, cx, f + 1.8, cz + 0.3, 2.2, 0.8, 2.6, pcol, pmat, "Bowl")
	makeBox(model, cx, f + 2.29, cz + 0.3, 2.3, 0.18, 2.7, pcol, pmat, "Seat")
	makeBox(model, cx, f + 2.7, cz - D / 2 + 0.6, 2.4, 2.0, 1.0, pcol, pmat, "Tank") -- bottom above bowl's, rests on its back (no coplanar z-fight)
	makeBox(model, cx, f + 3.85, cz - D / 2 + 0.6, 2.5, 0.3, 1.1, pcol, pmat, "TankLid")
	model.PrimaryPart = model:FindFirstChild("Bowl")
	return model
end

local function buildBathtub(spec)
	local cx, cyc, cz = spec.center[1], spec.center[2], spec.center[3]
	local W, H, D = spec.size[1], spec.size[2], spec.size[3] -- D = tub length
	local pcol = colorOf(spec.color, Color3.fromRGB(238, 238, 240))
	local pmat = matOf(spec.material, Enum.Material.SmoothPlastic)
	local hw = colorOf(spec.hardwareColor, Color3.fromRGB(150, 152, 158))
	local model = getOrMakeModel(spec.parent, spec.name or "Bathtub")
	local botY = cyc - H / 2
	local t = 0.4
	-- carcass pattern: L/R sides are the frame; ends + floor butt BETWEEN them (no
	-- coplanar outer faces -> kills the 8 self z-fights the naive open-box had).
	local iw, id = W - 2 * t, D - 2 * t
	makeBox(model, cx - W / 2 + t / 2, cyc, cz, t, H, D, pcol, pmat, "TubSideL")
	makeBox(model, cx + W / 2 - t / 2, cyc, cz, t, H, D, pcol, pmat, "TubSideR")
	makeBox(model, cx, cyc, cz - D / 2 + t / 2, iw, H, t, pcol, pmat, "TubEndBack")
	makeBox(model, cx, cyc, cz + D / 2 - t / 2, iw, H, t, pcol, pmat, "TubEndFront")
	makeBox(model, cx, botY + t / 2, cz, iw, t, id, pcol, pmat, "TubFloor")
	-- rounded gooseneck faucet at the back-left corner
	makeCyl(model, cx, cyc + H / 2 + 0.5, cz - D / 2 + 0.6, 1.0, 0.28, "y", hw, Enum.Material.Metal, "FaucetRiser")
	makeCyl(model, cx, cyc + H / 2 + 0.95, cz - D / 2 + 1.05, 1.1, 0.22, "z", hw, Enum.Material.Metal, "FaucetSpout")
	makeBall(model, cx, cyc + H / 2 + 0.95, cz - D / 2 + 0.6, 0.3, hw, Enum.Material.Metal, "FaucetBend")
	-- rolled rim around the top + claw feet (procedural-gen clawfoot style) — the rim
	-- is 4 cylinders along the top edges; each foot = a ball paw on a short metal leg.
	local rimY = cyc + H / 2
	makeCyl(model, cx, rimY, cz - D / 2 + t / 2, W, 0.45, "x", pcol, pmat, "RolledRimBack")
	makeCyl(model, cx, rimY, cz + D / 2 - t / 2, W, 0.45, "x", pcol, pmat, "RolledRimFront")
	makeCyl(model, cx - W / 2 + t / 2, rimY, cz, D, 0.45, "z", pcol, pmat, "RolledRimL")
	makeCyl(model, cx + W / 2 - t / 2, rimY, cz, D, 0.45, "z", pcol, pmat, "RolledRimR")
	for _, sx in ipairs({ -1, 1 }) do
		for _, sz in ipairs({ -1, 1 }) do
			local fx, fz = cx + sx * (W / 2 - 0.5), cz + sz * (D / 2 - 0.9)
			makeBox(model, fx, botY - 0.2, fz, 0.4, 0.7, 0.4, hw, Enum.Material.Metal, "FootLeg")
			makeBall(model, fx, botY - 0.55, fz, 0.6, hw, Enum.Material.Metal, "FootPaw")
		end
	end
	model.PrimaryPart = model:FindFirstChild("TubFloor")
	return model
end

-- kind -> builder, used by handlers.build AND regenBuildKit (in-place rebuild).
BUILDERS = {
	cabinet = buildCabinet, table = buildTable, shelf = buildShelf, bed = buildBed, chair = buildChair,
	sofa = function(s) return buildSeating(s, math.max(2, math.floor(s.seats or 3))) end,
	armchair = function(s) return buildSeating(s, 1) end,
	desk = buildDesk, nightstand = buildNightstand, dresser = buildDresser, wardrobe = buildWardrobe,
	fridge = buildFridge, stove = buildStove, toilet = buildToilet, bathtub = buildBathtub, prop = buildProp,
	glazing = buildGlazing, arcade = buildArcade,
}

-- Rebuild a tagged piece IN PLACE from its current attributes (size/color/center from
-- live attributes, nested fields from BuildKitSpec). Geometry is first built into a
-- detached scratch Model. Only a successful build is swapped into the live model.
regenBuildKit = function(model)
	local kind = model:GetAttribute("BuildKitKind")
	local fn = BUILDERS[kind]
	if not fn or _regenBusy[model] then return end
	local spec = {}
	local json = model:GetAttribute("BuildKitSpec")
	if json then
		local ok, d = pcall(function() return HttpService:JSONDecode(json) end)
		if ok and type(d) == "table" then spec = d end
	end
	local w, h, dp = model:GetAttribute("Width"), model:GetAttribute("Height"), model:GetAttribute("Depth")
	if w and h and dp then spec.size = { w, h, dp } end
	local sc = model:GetAttribute("Scale")
	if type(sc) == "number" then spec.scale = sc end
	local col = model:GetAttribute("Color")
	if typeof(col) == "Color3" then
		spec.color = { math.floor(col.R * 255 + 0.5), math.floor(col.G * 255 + 0.5), math.floor(col.B * 255 + 0.5) }
	end
	local cf = model:GetPivot()
	spec.center = { cf.Position.X, cf.Position.Y, cf.Position.Z }
	spec.parent, spec.name = nil, model.Name
	local scratch = Instance.new("Model")
	scratch.Name = model.Name .. "__BuildKitRegenScratch"
	_regenBusy[model] = true
	local ok, regenErr = pcall(function()
		_regenTarget = scratch
		local okBuild, buildErr = pcall(fn, spec)
		_regenTarget = nil
		if not okBuild then error(buildErr, 0) end

		-- Apply the same best-effort quality pass as an initial build while geometry is
		-- still detached. Builder failures cannot touch the live model, and any guarded
		-- CSG/weather failure leaves the scratch builder geometry usable for the swap.
		applyQuality(scratch, spec)
		markGeneratedChildren(scratch)
		local scratchPrimary = scratch.PrimaryPart
		local oldPrimary = model.PrimaryPart
		local oldPrimaryName = oldPrimary and oldPrimary.Name or nil
		local oldChildren = model:GetChildren()
		local hasExplicitOwnership = false
		for _, child in ipairs(oldChildren) do
			if child:GetAttribute(GENERATED_CHILD_ATTRIBUTE) == true then
				hasExplicitOwnership = true
				break
			end
		end

		recorded("BuildKit regen " .. tostring(kind), function()
			-- Preserve builder-owned model metadata (for example a prop's serialized
			-- parts recipe) without replacing the live model's identity attributes.
			for attr, value in pairs(scratch:GetAttributes()) do
				model:SetAttribute(attr, value)
			end
			for _, child in ipairs(scratch:GetChildren()) do
				child.Parent = model
			end
			-- New builders normally select a fresh primary. If they do not, retain a
			-- custom primary or restore the generated primary by its stable name.
			if scratchPrimary and scratchPrimary:IsDescendantOf(model) then
				model.PrimaryPart = scratchPrimary
			elseif oldPrimary and oldPrimary.Parent and oldPrimary:GetAttribute(GENERATED_CHILD_ATTRIBUTE) ~= true then
				model.PrimaryPart = oldPrimary
			elseif oldPrimaryName then
				local replacement = model:FindFirstChild(oldPrimaryName, true)
				model.PrimaryPart = replacement and replacement:IsA("BasePart") and replacement or nil
			else
				model.PrimaryPart = nil
			end
			for _, child in ipairs(oldChildren) do
				-- Tagged builds have explicit ownership, preserving later custom
				-- children. Legacy untagged builds require one all-child migration swap.
				if not hasExplicitOwnership or child:GetAttribute(GENERATED_CHILD_ATTRIBUTE) == true then
					child:Destroy()
				end
			end
			scratch:Destroy()
		end)
	end)
	-- Finally-style cleanup: no builder or recording error can strand this state.
	_regenTarget = nil
	_regenBusy[model] = nil
	pcall(function() scratch:Destroy() end)
	if not ok then
		local message = "BuildKit regeneration failed for " .. model:GetFullName() .. ": " .. tostring(regenErr)
		warn(message)
		error(message, 0)
	end
end

-- ---------- GUI builder ------------------------------------------------------
-- Builds a styled ScreenGui from a component tree. Theme tokens (sent fully
-- resolved by the Node side) drive corner/stroke/gradient/padding/font/color so
-- output is never bare. Components: panel, label, button, bar, list, grid, icon,
-- input, divider, spacer. ponytail: drop shadows skipped (layout tangle) — palette
-- + stroke + gradient carry depth; add via outer/inner frame pattern if needed.
local GUI_DEFAULT_THEME = {
	palette = {
		bg = { 18, 18, 22 }, surface = { 30, 30, 38 }, surfaceAlt = { 42, 42, 52 },
		accent = { 212, 175, 55 }, accentText = { 18, 18, 22 },
		text = { 235, 235, 240 }, textMuted = { 150, 150, 165 }, stroke = { 90, 90, 105 },
		success = { 120, 190, 120 }, danger = { 200, 90, 80 }, warning = { 220, 180, 90 },
	},
	font = {
		title = "Oswald", titleSize = 30, heading = "GothamBold", headingSize = 22,
		body = "Gotham", bodySize = 16, caption = "Gotham", captionSize = 13,
	},
	shape = { corner = 4, stroke = 1, strokeTransparency = 0.2, padding = 14, gap = 10 },
	effects = { gradient = 0.1, gradientRotation = 90, shadow = true },
}

local function gmerge(base, over)
	-- The MCP schema rejects scalar token groups, but the plugin can also receive
	-- commands from another local bridge client. Keep this boundary defensive so
	-- malformed input fails before a ScreenGui is partially created.
	if type(over) ~= "table" then
		error("GUI theme override must be a table")
	end
	local out = {}
	for k, v in pairs(base) do
		local ov = over[k]
		if type(v) == "table" then
			if ov == nil then
				out[k] = v
			elseif type(ov) == "table" then
				out[k] = gmerge(v, ov)
			else
				error("GUI theme group '" .. tostring(k) .. "' must be a table")
			end
		elseif ov ~= nil then
			out[k] = ov
		else
			out[k] = v
		end
	end
	for k, v in pairs(over) do
		if out[k] == nil then
			out[k] = v
		end
	end
	return out
end

local function col(c, fallback)
	if type(c) == "table" and #c == 3 then
		return Color3.fromRGB(c[1], c[2], c[3])
	end
	return fallback
end
local function pcol(theme, key)
	return col(theme.palette[key], Color3.fromRGB(255, 0, 255))
end
local function fontOf(name, fallback)
	if name then
		local ok, f = pcall(function()
			return Enum.Font[name]
		end)
		if ok and f then
			return f
		end
	end
	return fallback or Enum.Font.Gotham
end

local function addCorner(inst, r)
	local c = Instance.new("UICorner")
	c.CornerRadius = UDim.new(0, r or 0)
	c.Parent = inst
end
local function addStroke(inst, color, thickness, transparency)
	local s = Instance.new("UIStroke")
	s.Color = color
	s.Thickness = thickness or 1
	s.Transparency = transparency or 0
	s.ApplyStrokeMode = Enum.ApplyStrokeMode.Border
	s.Parent = inst
end
local function addPadding(inst, p)
	local u = Instance.new("UIPadding")
	local d = UDim.new(0, p)
	u.PaddingTop, u.PaddingBottom, u.PaddingLeft, u.PaddingRight = d, d, d, d
	u.Parent = inst
end
local function addGradient(inst, intensity, rotation)
	if not intensity or intensity <= 0 then
		return
	end
	local lo = 1 - intensity
	local g = Instance.new("UIGradient")
	g.Color = ColorSequence.new({
		ColorSequenceKeypoint.new(0, Color3.new(1, 1, 1)),
		ColorSequenceKeypoint.new(1, Color3.new(lo, lo, lo)),
	})
	g.Rotation = rotation or 90
	g.Parent = inst
end
local function addList(container, dir, gap, align)
	local l = Instance.new("UIListLayout")
	l.FillDirection = (dir == "horizontal") and Enum.FillDirection.Horizontal or Enum.FillDirection.Vertical
	l.Padding = UDim.new(0, gap or 0)
	l.SortOrder = Enum.SortOrder.LayoutOrder
	l.HorizontalAlignment = (align == "center" and Enum.HorizontalAlignment.Center)
		or (align == "right" and Enum.HorizontalAlignment.Right)
		or Enum.HorizontalAlignment.Left
	l.VerticalAlignment = Enum.VerticalAlignment.Top
	l.Parent = container
end

local function axisDim(tok, default)
	if not tok then
		return default
	end
	tok = tostring(tok)
	if tok == "auto" then
		return UDim.new(0, 0)
	end
	local pct = string.match(tok, "^(%-?%d+%.?%d*)%%$")
	if pct then
		return UDim.new(tonumber(pct) / 100, 0)
	end
	local n = tonumber(tok)
	if n then
		return UDim.new(0, n)
	end
	return default
end
local function parseSize(size)
	if not size then
		return nil, false, false
	end
	size = tostring(size)
	if size == "fill" then
		return UDim2.new(1, 0, 1, 0), false, false
	end
	local w, h = string.match(size, "^%s*([^,]+)%s*,%s*([^,]+)%s*$")
	if not w then
		return nil, false, false
	end
	local autoX, autoY = (w == "auto"), (h == "auto")
	local wd = axisDim(w, UDim.new(0, 100))
	local hd = axisDim(h, UDim.new(0, 100))
	return UDim2.new(wd.Scale, wd.Offset, hd.Scale, hd.Offset), autoX, autoY
end

local ANCHORS = {
	center = { 0.5, 0.5 }, top = { 0.5, 0 }, bottom = { 0.5, 1 },
	left = { 0, 0.5 }, right = { 1, 0.5 },
	topleft = { 0, 0 }, topright = { 1, 0 }, bottomleft = { 0, 1 }, bottomright = { 1, 1 },
}
local function xy(str)
	local x, y = string.match(tostring(str or ""), "^%s*(%-?%d+%.?%d*)%s*,%s*(%-?%d+%.?%d*)%s*$")
	if x then
		return tonumber(x), tonumber(y)
	end
	return nil
end
local function applyPlacement(inst, node, inLayout)
	if inLayout then
		return
	end
	local px, py = xy(node.position)
	if px then
		inst.AnchorPoint = Vector2.new(0, 0)
		inst.Position = UDim2.fromOffset(px, py)
		return
	end
	local a = ANCHORS[node.anchor or "center"]
	if a then
		inst.AnchorPoint = Vector2.new(a[1], a[2])
		local ox, oy = xy(node.offset)
		inst.Position = UDim2.new(a[1], ox or 0, a[2], oy or 0)
	end
end

local buildNode

local function applyChildren(container, node, theme)
	local layoutDir = node.fill
	if node.title and not layoutDir then
		layoutDir = "vertical"
	end
	if layoutDir then
		addList(container, layoutDir, node.gap or theme.shape.gap, node.align)
	end
	if node.title then
		local t = Instance.new("TextLabel")
		t.Name = "Title"
		t.BackgroundTransparency = 1
		t.Size = UDim2.new(1, 0, 0, theme.font.headingSize + 6)
		t.Font = fontOf(theme.font.heading)
		t.TextSize = theme.font.headingSize
		t.TextColor3 = pcol(theme, "text")
		t.Text = node.title
		t.TextXAlignment = Enum.TextXAlignment.Left
		t.LayoutOrder = -1
		t.Parent = container
	end
	if node.children then
		local order = 0
		for _, child in ipairs(node.children) do
			local inst = buildNode(child, theme, layoutDir)
			if inst then
				order += 1
				inst.LayoutOrder = order
				inst.Parent = container
			end
		end
	end
end

function buildNode(node, theme, layoutDir)
	local inLayout = (layoutDir ~= nil and layoutDir ~= false)
	local t = node.type
	local inst

	if t == "label" then
		inst = Instance.new("TextLabel")
		inst.BackgroundTransparency = 1
		local variant = node.variant or "body"
		local fsize = node.textSize or theme.font[variant .. "Size"] or theme.font.bodySize
		inst.Font = fontOf(theme.font[variant] or theme.font.body)
		inst.TextSize = fsize
		inst.TextWrapped = true
		inst.RichText = true
		inst.Text = node.text or ""
		inst.TextColor3 = col(node.color, (variant == "caption") and pcol(theme, "textMuted") or pcol(theme, "text"))
		inst.TextXAlignment = (node.align == "center" and Enum.TextXAlignment.Center)
			or (node.align == "right" and Enum.TextXAlignment.Right)
			or Enum.TextXAlignment.Left
		inst.AutomaticSize = Enum.AutomaticSize.Y
		inst.Size = UDim2.new(1, 0, 0, fsize + 4)
	elseif t == "button" then
		inst = Instance.new("TextButton")
		inst.AutoButtonColor = true
		local variant = node.variant or "primary"
		local bg, txt, strokeC
		if variant == "secondary" then
			bg, txt, strokeC = pcol(theme, "surfaceAlt"), pcol(theme, "text"), pcol(theme, "stroke")
		elseif variant == "danger" then
			bg, txt, strokeC = pcol(theme, "danger"), Color3.fromRGB(255, 255, 255), pcol(theme, "danger")
		elseif variant == "ghost" then
			bg, txt, strokeC = nil, pcol(theme, "accent"), pcol(theme, "accent")
		else
			bg, txt, strokeC = pcol(theme, "accent"), pcol(theme, "accentText"), pcol(theme, "accent")
		end
		if variant == "ghost" then
			inst.BackgroundTransparency = 1
		else
			inst.BackgroundColor3 = col(node.bg, bg)
			addGradient(inst, theme.effects.gradient, theme.effects.gradientRotation)
		end
		inst.Text = node.text or "Button"
		inst.Font = fontOf(theme.font.heading)
		inst.TextSize = node.textSize or theme.font.bodySize
		inst.TextColor3 = col(node.color, txt)
		addCorner(inst, node.cornerRadius or theme.shape.corner)
		addStroke(inst, col(node.strokeColor, strokeC), node.strokeThickness or theme.shape.stroke, theme.shape.strokeTransparency)
		addPadding(inst, math.floor((node.padding or theme.shape.padding) * 0.5))
		inst.Size = UDim2.new(1, 0, 0, 40)
	elseif t == "bar" then
		inst = Instance.new("Frame")
		inst.BackgroundColor3 = col(node.bg, pcol(theme, "surfaceAlt"))
		inst.ClipsDescendants = true
		addCorner(inst, node.cornerRadius or theme.shape.corner)
		addStroke(inst, pcol(theme, "stroke"), theme.shape.stroke, theme.shape.strokeTransparency)
		inst.Size = UDim2.new(1, 0, 0, 20)
		local v = math.clamp(node.value or 0, 0, 1)
		local fillF = Instance.new("Frame")
		fillF.Name = "Fill"
		fillF.BorderSizePixel = 0
		fillF.BackgroundColor3 = col(node.color, pcol(theme, "accent"))
		fillF.Size = UDim2.new(v, 0, 1, 0)
		addCorner(fillF, node.cornerRadius or theme.shape.corner)
		addGradient(fillF, theme.effects.gradient, theme.effects.gradientRotation)
		fillF.Parent = inst
		if node.label or node.showValue then
			local lab = Instance.new("TextLabel")
			lab.BackgroundTransparency = 1
			lab.Size = UDim2.new(1, 0, 1, 0)
			lab.Font = fontOf(theme.font.caption)
			lab.TextSize = theme.font.captionSize
			lab.TextColor3 = pcol(theme, "text")
			local txt = node.label or ""
			if node.showValue then
				txt = (txt ~= "" and (txt .. "  ") or "") .. tostring(math.floor(v * 100)) .. "%"
			end
			lab.Text = txt
			lab.ZIndex = 2
			lab.Parent = inst
		end
	elseif t == "icon" then
		inst = Instance.new(node.button and "ImageButton" or "ImageLabel")
		if node.bg then
			inst.BackgroundColor3 = col(node.bg, pcol(theme, "surface"))
			addCorner(inst, node.cornerRadius or theme.shape.corner)
		else
			inst.BackgroundTransparency = 1
		end
		local img = tostring(node.image or "")
		if string.match(img, "^%d+$") then
			img = "rbxassetid://" .. img
		end
		inst.Image = img
		inst.Size = UDim2.new(0, 48, 0, 48)
	elseif t == "input" then
		inst = Instance.new("TextBox")
		inst.BackgroundColor3 = col(node.bg, pcol(theme, "surfaceAlt"))
		inst.Text = node.text or ""
		inst.PlaceholderText = node.placeholder or ""
		inst.PlaceholderColor3 = pcol(theme, "textMuted")
		inst.Font = fontOf(theme.font.body)
		inst.TextSize = node.textSize or theme.font.bodySize
		inst.TextColor3 = col(node.color, pcol(theme, "text"))
		inst.TextXAlignment = Enum.TextXAlignment.Left
		inst.ClearTextOnFocus = false
		addCorner(inst, node.cornerRadius or theme.shape.corner)
		addStroke(inst, col(node.strokeColor, pcol(theme, "stroke")), node.strokeThickness or theme.shape.stroke, theme.shape.strokeTransparency)
		addPadding(inst, math.floor((node.padding or theme.shape.padding) * 0.6))
		inst.Size = UDim2.new(1, 0, 0, 40)
	elseif t == "divider" then
		inst = Instance.new("Frame")
		inst.BackgroundColor3 = col(node.color, pcol(theme, "stroke"))
		inst.BackgroundTransparency = node.transparency or 0.3
		inst.BorderSizePixel = 0
		inst.Size = UDim2.new(1, 0, 0, node.strokeThickness or 1)
	elseif t == "spacer" then
		inst = Instance.new("Frame")
		inst.BackgroundTransparency = 1
		inst.Size = UDim2.new(1, 0, 0, node.gap or theme.shape.gap)
	else
		-- container: panel / list / grid
		inst = Instance.new("Frame")
		if t == "list" then
			if node.bg then
				inst.BackgroundColor3 = col(node.bg, pcol(theme, "surface"))
			else
				inst.BackgroundTransparency = 1
			end
		else
			inst.BackgroundColor3 = col(node.bg, pcol(theme, "surface"))
			addCorner(inst, node.cornerRadius or theme.shape.corner)
			addStroke(inst, col(node.strokeColor, pcol(theme, "stroke")), node.strokeThickness or theme.shape.stroke, theme.shape.strokeTransparency)
			addGradient(inst, theme.effects.gradient, theme.effects.gradientRotation)
		end
		addPadding(inst, node.padding or theme.shape.padding)
		inst.Size = UDim2.new(0, 300, 0, 200)
		if t == "grid" then
			local cell = UDim2.fromOffset(100, 100)
			local cw, ch = xy(node.cellSize)
			if cw then
				cell = UDim2.fromOffset(cw, ch)
			end
			local g = Instance.new("UIGridLayout")
			g.CellSize = cell
			g.CellPadding = UDim2.fromOffset(node.gap or theme.shape.gap, node.gap or theme.shape.gap)
			g.SortOrder = Enum.SortOrder.LayoutOrder
			g.Parent = inst
			if node.children then
				local order = 0
				for _, child in ipairs(node.children) do
					local ci = buildNode(child, theme, "grid")
					if ci then
						order += 1
						ci.LayoutOrder = order
						ci.Parent = inst
					end
				end
			end
		else
			applyChildren(inst, node, theme)
		end
	end

	-- common props
	inst.Name = node.name or (t:sub(1, 1):upper() .. t:sub(2))
	if inst:IsA("GuiObject") then
		inst.BorderSizePixel = 0
	end
	if node.transparency ~= nil and t ~= "divider" and t ~= "label" then
		inst.BackgroundTransparency = node.transparency
	end
	local sz, autoX, autoY = parseSize(node.size)
	if sz then
		inst.Size = sz
		inst.AutomaticSize = Enum.AutomaticSize.None
	end
	if autoX or autoY then
		inst.AutomaticSize = (autoX and autoY and Enum.AutomaticSize.XY)
			or (autoX and Enum.AutomaticSize.X)
			or Enum.AutomaticSize.Y
	end
	if node.zindex then
		inst.ZIndex = node.zindex
	end
	if node.visible == false then
		inst.Visible = false
	end
	-- vertical layout: default cross-axis width to fill unless sized explicitly
	if layoutDir == "vertical" and not node.size then
		inst.Size = UDim2.new(1, 0, inst.Size.Y.Scale, inst.Size.Y.Offset)
	end
	applyPlacement(inst, node, inLayout)
	return inst
end

-- ---------- command handlers -------------------------------------------------
local VIEW_DIRS = {
	front = Vector3.new(0, 0.15, 1),
	back = Vector3.new(0, 0.15, -1),
	left = Vector3.new(-1, 0.15, 0),
	right = Vector3.new(1, 0.15, 0),
	iso = Vector3.new(1, 0.8, 1),
	top = Vector3.new(0, 1, 0),
}

local cutStore = {}
local cutSeq = 0

-- Durable undo metadata for the temporary display mutations (cutaway / isolate hide a
-- part; contrast recolors it). cutStore alone is in-memory, so a stranded token used to
-- be unrecoverable — these attributes let handlers.restore_all rebuild the undo from the
-- DataModel, even in a later Studio session. Always written BEFORE the property changes.
-- (One table rather than three locals: this chunk is near Luau's 200-local scope limit.)
local ATTR = {
	hidden = "BuildKitHidden",
	contrastColor = "BuildKitContrastColor",
	contrastMat = "BuildKitContrastMaterial",
}

-- Hide a part, remembering its original Transparency on the part itself. Never
-- overwrite an existing stash: re-hiding an already-hidden part would record 1 and
-- make the restore a no-op (nested cutaway + isolate is a real case). Skips locked
-- parts — a part that can't be changed must never be marked "hidden" (the attribute
-- stash would stay behind forever, since restore can't write its Transparency either).
-- Returns true if the part was actually hidden.
local function hidePart(p)
	if p.Locked then
		return false
	end
	if p:GetAttribute(ATTR.hidden) == nil then
		p:SetAttribute(ATTR.hidden, p.Transparency)
	end
	p.Transparency = 1
	return true
end

-- Recolor a part for contrast mode, remembering its original Color/Material.
-- Skips locked parts for the same reason as hidePart. Returns true if recolored.
local function contrastPart(p, color)
	if p.Locked then
		return false
	end
	if p:GetAttribute(ATTR.contrastColor) == nil then
		p:SetAttribute(ATTR.contrastColor, p.Color)
		p:SetAttribute(ATTR.contrastMat, p.Material.Name)
	end
	p.Color = color
	p.Material = Enum.Material.SmoothPlastic
	return true
end

local handlers = {}

function handlers.ping()
	return { pong = true, place = game.Name }
end

-- Snapshot the user's camera so captures can leave it exactly as they found it.
-- Setting cam.CFrame from a plugin forces CameraType=Scriptable; without this the
-- camera stays frozen after a capture. Returns the viewport pixel size too, which
-- the Node side uses to crop Studio chrome (Explorer/Output) out of the screenshot.
function handlers.save_camera()
	local cam = camera()
	local c = cam.CFrame
	local f = cam.Focus
	local vp = cam.ViewportSize
	return {
		cframe = { c:GetComponents() },
		focus = { f:GetComponents() },
		cameraType = cam.CameraType.Name,
		viewport = { vp.X, vp.Y },
	}
end

function handlers.restore_camera(args)
	local cam = camera()
	if args.cframe and #args.cframe == 12 then
		cam.CFrame = CFrame.new(table.unpack(args.cframe))
	end
	if args.focus and #args.focus == 12 then
		cam.Focus = CFrame.new(table.unpack(args.focus))
	end
	if args.cameraType then
		local ok, ct = pcall(function()
			return Enum.CameraType[args.cameraType]
		end)
		if ok and ct then
			cam.CameraType = ct
		end
	end
	return { ok = true }
end

-- Fit math shared by frame (moves the camera) and frame_coords (returns only).
local function computeFrame(target, view, zoom)
	local center, size = getBBox(target)
	local cam = camera()
	view = view or "iso"
	local dir = (VIEW_DIRS[view] or VIEW_DIRS.iso).Unit
	local fov = cam.FieldOfView
	local radius = size.Magnitude / 2
	local dist = (radius / math.tan(math.rad(fov) / 2)) * (zoom or 1.1)
	local camPos = center + dir * dist
	return center, size, camPos, fov, view
end

function handlers.frame(args)
	local center, size, camPos, _, view = computeFrame(args.target, args.view, args.zoom)
	local cam = camera()
	if view == "top" then
		cam.CFrame = CFrame.lookAt(camPos, center, Vector3.new(0, 0, -1))
	else
		cam.CFrame = CFrame.lookAt(camPos, center)
	end
	cam.Focus = CFrame.new(center)
	return {
		pos = { camPos.X, camPos.Y, camPos.Z },
		look = { center.X, center.Y, center.Z },
		size = { size.X, size.Y, size.Z },
	}
end

-- Same fit math but DOESN'T move the camera — returns coords to feed the official
-- screen_capture tool (clean, no Studio chrome, no foreground requirement).
function handlers.frame_coords(args)
	local center, size, camPos, fov, view = computeFrame(args.target, args.view, args.zoom)
	return {
		camera_position = { camPos.X, camPos.Y, camPos.Z },
		look_at_position = { center.X, center.Y, center.Z },
		field_of_view = fov,
		size = { size.X, size.Y, size.Z },
		view = view,
	}
end

-- Frame from an arbitrary azimuth/elevation (degrees) for orbit/turntable shots.
-- az=0 looks down +Z (front), az=90 looks down +X (right); el lifts above horizon.
function handlers.frame_dir(args)
	local center, size = getBBox(args.target)
	local cam = camera()
	local az = math.rad(args.azimuth or 0)
	local el = math.rad(args.elevation or 20)
	local dir = Vector3.new(math.cos(el) * math.sin(az), math.sin(el), math.cos(el) * math.cos(az))
	if dir.Magnitude < 1e-4 then
		dir = Vector3.new(0, 1, 0)
	end
	dir = dir.Unit
	local fov = cam.FieldOfView
	local radius = size.Magnitude / 2
	local dist = (radius / math.tan(math.rad(fov) / 2)) * (args.zoom or 1.15)
	local camPos = center + dir * dist
	-- near-vertical views need a non-Y up vector or lookAt gimbal-flips
	if math.abs(dir.Y) > 0.98 then
		cam.CFrame = CFrame.lookAt(camPos, center, Vector3.new(0, 0, -1))
	else
		cam.CFrame = CFrame.lookAt(camPos, center)
	end
	cam.Focus = CFrame.new(center)
	return {
		pos = { camPos.X, camPos.Y, camPos.Z },
		look = { center.X, center.Y, center.Z },
		size = { size.X, size.Y, size.Z },
	}
end

-- Same arbitrary az/el fit math but DOESN'T move the camera — returns coords to feed
-- the official screen_capture (clean, works even when Studio is backgrounded). Lets the
-- agent do a turntable through the official tool: loop azimuths, capture each.
function handlers.frame_dir_coords(args)
	local center, size = getBBox(args.target)
	local cam = camera()
	local az = math.rad(args.azimuth or 0)
	local el = math.rad(args.elevation or 20)
	local dir = Vector3.new(math.cos(el) * math.sin(az), math.sin(el), math.cos(el) * math.cos(az))
	if dir.Magnitude < 1e-4 then
		dir = Vector3.new(0, 1, 0)
	end
	dir = dir.Unit
	local fov = cam.FieldOfView
	local dist = (size.Magnitude / 2 / math.tan(math.rad(fov) / 2)) * (args.zoom or 1.15)
	local camPos = center + dir * dist
	return {
		camera_position = { camPos.X, camPos.Y, camPos.Z },
		look_at_position = { center.X, center.Y, center.Z },
		field_of_view = fov,
		size = { size.X, size.Y, size.Z },
		azimuth = args.azimuth or 0,
		elevation = args.elevation or 20,
	}
end

-- Place the camera at an absolute position looking at a point (style-pack interior
-- shots: eye-level inside a room). Forces CameraType=Scriptable like frame, so the
-- caller must pair it with save_camera/restore_camera.
function handlers.set_camera(args)
	local cam = camera()
	local p = args.pos and #args.pos == 3 and Vector3.new(args.pos[1], args.pos[2], args.pos[3])
	if p then
		if args.look and #args.look == 3 then
			cam.CFrame = CFrame.lookAt(p, Vector3.new(args.look[1], args.look[2], args.look[3]))
			cam.Focus = CFrame.new(Vector3.new(args.look[1], args.look[2], args.look[3]))
		else
			cam.CFrame = CFrame.new(p)
		end
	end
	return { pos = { cam.CFrame.Position.X, cam.CFrame.Position.Y, cam.CFrame.Position.Z } }
end

-- Edit an existing target in place (so build -> see -> fix needs no raw Luau).
function handlers.edit(args)
	local inst = findInst(args.target)
	if not inst then
		error("target not found: " .. tostring(args.target))
	end
	local op = args.op
	local bC, bS
	if inst:IsA("Model") or inst:IsA("BasePart") then
		bC, bS = bboxOf(inst)
	end
	return recorded("BuildKit edit " .. tostring(op), function()
		local skipped = 0 -- locked parts a per-part op couldn't touch (recolor/material/anchor)
		if op == "delete" then
			local n = inst.Name
			inst.Parent = nil -- ponytail: Parent=nil not Destroy() so undo can restore it
			return { op = op, deleted = n }
		elseif op == "rename" then
			if not args.name then error("rename needs name") end
			inst.Name = args.name
			return { op = op, name = inst.Name }
		elseif op == "clone" then
			local c = inst:Clone()
			c.Parent = inst.Parent
			if args.name then c.Name = args.name end
			if args.offset and #args.offset == 3 then
				pivotWorld(c, CFrame.new(args.offset[1], args.offset[2], args.offset[3]))
			end
			local center, size = bboxOf(c)
			return { op = op, name = c.Name, center = { center.X, center.Y, center.Z }, size = { size.X, size.Y, size.Z } }
		elseif op == "move" then
			local center = bboxOf(inst)
			local delta
			if args.to and #args.to == 3 then
				delta = Vector3.new(args.to[1], args.to[2], args.to[3]) - center
			elseif args.delta and #args.delta == 3 then
				delta = Vector3.new(args.delta[1], args.delta[2], args.delta[3])
			else
				error("move needs delta or to ([x,y,z])")
			end
			pivotWorld(inst, CFrame.new(delta))
		elseif op == "rotate" then
			if not (args.degrees and #args.degrees == 3) then error("rotate needs degrees [x,y,z]") end
			local center = bboxOf(inst)
			local r = CFrame.Angles(math.rad(args.degrees[1]), math.rad(args.degrees[2]), math.rad(args.degrees[3]))
			pivotWorld(inst, CFrame.new(center) * r * CFrame.new(-center))
		elseif op == "scale" then
			local s = args.scale
			if inst:IsA("Model") then
				if type(s) ~= "number" then error("model scale needs a single number factor") end
				inst:ScaleTo(inst:GetScale() * s)
			elseif inst:IsA("BasePart") then
				if type(s) == "number" then
					inst.Size = inst.Size * s
				elseif type(s) == "table" and #s == 3 then
					inst.Size = Vector3.new(inst.Size.X * s[1], inst.Size.Y * s[2], inst.Size.Z * s[3])
				else
					error("scale needs a number or [x,y,z]")
				end
			else
				error("scale target must be a Model or BasePart")
			end
		elseif op == "recolor" then
			local c = colorOf(args.color, nil)
			if not c then error("recolor needs color [r,g,b]") end
			local parts = partsOf(inst)
			for _, p in ipairs(parts) do
				-- pcall each part so a locked part can't abort the rest of the loop.
				local okP = pcall(function() p.Color = c end)
				if not okP then skipped = skipped + 1 end
			end
		elseif op == "material" then
			local m = matOf(args.material, nil)
			if not m then error("material not found: " .. tostring(args.material)) end
			local parts = partsOf(inst)
			for _, p in ipairs(parts) do
				local okP = pcall(function() p.Material = m end)
				if not okP then skipped = skipped + 1 end
			end
		elseif op == "anchor" then
			local v = args.anchored
			if v == nil then v = true end
			local parts = partsOf(inst)
			for _, p in ipairs(parts) do
				local okP = pcall(function() p.Anchored = v end)
				if not okP then skipped = skipped + 1 end
			end
		else
			error("unknown edit op: " .. tostring(op))
		end
		local center, size = bboxOf(inst)
		local res = {
				op = op,
				name = inst.Name,
				center = { r1(center.X), r1(center.Y), r1(center.Z) },
				size = { r1(size.X), r1(size.Y), r1(size.Z) },
			}
			if skipped > 0 then res.skippedLocked = skipped end
			if bC then
				local d = center - bC
				res.movedBy = { r1(d.X), r1(d.Y), r1(d.Z) }
				res.sizeDelta = { r1(size.X - bS.X), r1(size.Y - bS.Y), r1(size.Z - bS.Z) }
			end
			return res
	end)
end

-- ROTATION-AWARE geometry helpers (the old QA used raw Size+Position = axis-aligned, so any
-- rotated primitive — every rot-90 cylinder — was mis-judged: phantom overlaps/z-fights AND
-- missed real floats). worldAABB projects the part's true oriented box onto world axes; for the
-- dominant case (90° rotations) it is EXACT, for oblique angles a tight over-approx that we then
-- gate against real geometry via GetPartsInPart.
local function worldAABB(p)
	local cf, s = p.CFrame, p.Size
	local hx, hy, hz = s.X / 2, s.Y / 2, s.Z / 2
	local rv, uv, lv = cf.RightVector, cf.UpVector, cf.LookVector
	local ex = math.abs(rv.X) * hx + math.abs(uv.X) * hy + math.abs(lv.X) * hz
	local ey = math.abs(rv.Y) * hx + math.abs(uv.Y) * hy + math.abs(lv.Y) * hz
	local ez = math.abs(rv.Z) * hx + math.abs(uv.Z) * hy + math.abs(lv.Z) * hz
	return p.Position, Vector3.new(ex, ey, ez) -- center, HALF-extents (world-aligned)
end

local function aabbIntersects(A, B, margin)
	margin = margin or 0
	return math.abs(A.c.X - B.c.X) <= A.h.X + B.h.X + margin
		and math.abs(A.c.Y - B.c.Y) <= A.h.Y + B.h.Y + margin
		and math.abs(A.c.Z - B.c.Z) <= A.h.Z + B.h.Z + margin
end

-- Conservative spatial broad phase.  Parts are inserted into deterministic AABB
-- buckets (with a small expansion for opt-in fit gaps); exact geometry is checked
-- only for candidate pairs below.  There is deliberately no part-count cutoff: a
-- 4,291-part target is scanned completely, while only human-readable samples cap.
local function spatialBroadPhase(parts, bounds, margin)
	local expansion = math.max(0, tonumber(margin) or 0)
	-- Keep the number of buckets per part bounded as fit-gap margins grow. A fixed
	-- 8-stud bucket makes the old nearest-gap margin degenerate into a broad O(k^2)
	-- cell; scaling with the expansion keeps candidate generation plausibly bounded.
	local bucketSize = math.max(8, expansion * 2 + 1)
	local buckets, keys, oversized = {}, {}, {}
	local function addBucket(key, index)
		local cell = buckets[key]
		if not cell then
			cell = {}
			buckets[key] = cell
			keys[#keys + 1] = key
		end
		cell[#cell + 1] = index
	end
	for i, A in ipairs(bounds) do
		local minX = math.floor((A.c.X - A.h.X - (margin or 0)) / bucketSize)
		local maxX = math.floor((A.c.X + A.h.X + (margin or 0)) / bucketSize)
		local minY = math.floor((A.c.Y - A.h.Y - (margin or 0)) / bucketSize)
		local maxY = math.floor((A.c.Y + A.h.Y + (margin or 0)) / bucketSize)
		local minZ = math.floor((A.c.Z - A.h.Z - (margin or 0)) / bucketSize)
		local maxZ = math.floor((A.c.Z + A.h.Z + (margin or 0)) / bucketSize)
		local cells = (maxX - minX + 1) * (maxY - minY + 1) * (maxZ - minZ + 1)
		-- A giant room/floor should not allocate millions of cells.  Keeping it in
		-- `oversized` makes every pair involving it a candidate, which is conservative
		-- and still complete; normal furniture remains bucketed.
		if cells > 4096 then
			oversized[#oversized + 1] = i
		else
			for x = minX, maxX do
				for y = minY, maxY do
					for z = minZ, maxZ do addBucket(x .. ":" .. y .. ":" .. z, i) end
				end
			end
		end
	end
	local seen, candidates = {}, {}
	local function addPair(i, j)
		if i == j then return end
		if i > j then i, j = j, i end
		local row = seen[i]
		if not row then row = {}; seen[i] = row end
		if row[j] then return end
		-- Mark attempted pairs in a nested table (no string allocation per rejected
		-- pair), but only materialize a candidate after the cheap AABB test.
		row[j] = true
		local A, B = bounds[i], bounds[j]
		if aabbIntersects(A, B, margin) then
			candidates[#candidates + 1] = { a = i, b = j }
		end
	end
	for _, key in ipairs(keys) do
		local cell = buckets[key]
		for i = 1, #cell do
			for j = i + 1, #cell do addPair(cell[i], cell[j]) end
		end
	end
	for _, i in ipairs(oversized) do
		for j = 1, #parts do addPair(i, j) end
	end
	-- Sorting makes candidate order stable across Lua table/hash iteration and keeps
	-- reports reproducible for the same scene.
	table.sort(candidates, function(a, b) return a.a == b.a and a.b < b.b or a.a < b.a end)
	return candidates
end

-- Exact candidate check.  The broad phase is only a conservative filter; this
-- query prevents rotated/oblique AABB corners from becoming false overlap flags.
local function exactOverlapPair(a, b)
	local op = OverlapParams.new()
	op.FilterType = Enum.RaycastFilterType.Include
	op.FilterDescendantsInstances = { b }
	op.MaxParts = 0
	op.RespectCanCollide = false
	local ok, hits = pcall(function() return workspace:GetPartsInPart(a, op) end)
	if not ok then return "failed", false, tostring(hits) end
	if not hits then return "failed", false, "GetPartsInPart returned no result" end
	for _, hit in ipairs(hits) do if hit == b then return "ok", true end end
	return "ok", false
end

-- Real geometry overlap set (rotation-correct): set[a][b]=true iff a and b actually intersect.
-- `candidates` is produced by spatialBroadPhase, so this remains complete without an
-- O(n^2) all-pairs walk even for large generated targets.
local function realOverlaps(parts, candidates)
	local set, failures, failureTotal = {}, {}, 0
	for _, p in ipairs(parts) do set[p] = {} end
	for _, pair in ipairs(candidates or {}) do
		local a, b = parts[pair.a], parts[pair.b]
		if a and b then
			local status, intersects, err = exactOverlapPair(a, b)
			if status == "failed" then
				failureTotal += 1
				if #failures < 25 then failures[#failures + 1] = { a = a:GetFullName(), b = b:GetFullName(), error = err } end
			else
				if intersects then set[a][b] = true; set[b][a] = true end
			end
		end
	end
	return set, failures, failureTotal
end

-- Translation that seats a FLOATING part F into its nearest neighbour N (~0.12 stud overlap),
-- moving only along axes that are actually gapped so a part already seated on 2 axes just slides
-- in on the third. Used by the fix pass to auto-close true gaps (single-part orphans only).
local function seatMove(F, N)
	local fc, fh = worldAABB(F)
	local nc, nh = worldAABB(N)
	local function axm(fcv, fhv, ncv, nhv)
		local gap = math.abs(fcv - ncv) - (fhv + nhv)
		if gap <= -0.1 then return 0 end -- already overlapping enough on this axis
		local dir = (ncv >= fcv) and 1 or -1
		return dir * (gap + 0.12)
	end
	return Vector3.new(axm(fc.X, fh.X, nc.X, nh.X), axm(fc.Y, fh.Y, nc.Y, nh.Y), axm(fc.Z, fh.Z, nc.Z, nh.Z))
end

local function isGeneratedPart(part)
	if not part then return false end
	if part:GetAttribute(GENERATED_CHILD_ATTRIBUTE) == true then return true end
	local parent = part.Parent
	while parent and parent ~= workspace do
		if parent:GetAttribute(GENERATED_CHILD_ATTRIBUTE) == true then return true end
		parent = parent.Parent
	end
	return false
end

local function attrRefMatches(part, other)
	if not (part and other) then return false end
	local otherName = other.Name
	local otherFull = other:GetFullName()
	for _, key in ipairs({ "BuildKitSupport", "BuildKitSupports", "BuildKitSupportId", "BuildKitJointWith", "BuildKitJoint" }) do
		local value = part:GetAttribute(key)
		if value ~= nil and tostring(value) ~= "" then
			local ref = tostring(value)
			if ref == otherName or ref == otherFull then return true end
		end
	end
	return false
end

local function sharedPairOrGroupId(a, b)
	for _, key in ipairs({ "BuildKitPairId", "BuildKitGroupId" }) do
		local av, bv = a:GetAttribute(key), b:GetAttribute(key)
		if av ~= nil and bv ~= nil and tostring(av) ~= "" and tostring(av) == tostring(bv) then
			return true
		end
	end
	return false
end

local function pairwiseRelated(a, b)
	-- A one-sided reference is not authorization: both parts must name one another,
	-- or carry the same non-empty explicit pair/group identity. Unary relation/joint/
	-- trim markers are intentionally not accepted here.
	return (attrRefMatches(a, b) and attrRefMatches(b, a)) or sharedPairOrGroupId(a, b)
end

local function explicitlyRelated(a, b)
	if not (isGeneratedPart(a) and isGeneratedPart(b)) then return false end
	return pairwiseRelated(a, b)
end

local function isSupportSurface(part)
	local role = tostring(part:GetAttribute("BuildKitRole") or ""):lower()
	return part:GetAttribute("BuildKitSupportSurface") == true
		or role == "support" or role == "surface" or role == "floor" or role == "seat-support"
		or tostring(part.Name):lower():find("support", 1, true) ~= nil
end

local function isDeclaredButtJoint(a, b)
	-- Butt/trim markers describe the kind of relation, but never authorize a
	-- unary relation by themselves; the pairwise declaration is mandatory.
	if not explicitlyRelated(a, b) then return false end
	local ar = tostring(a:GetAttribute("BuildKitRelation") or ""):lower()
	local br = tostring(b:GetAttribute("BuildKitRelation") or ""):lower()
	return a:GetAttribute("BuildKitTrimJoint") == true or b:GetAttribute("BuildKitTrimJoint") == true
		or tostring(a:GetAttribute("BuildKitJoint") or ""):lower() == "butt"
		or tostring(b:GetAttribute("BuildKitJoint") or ""):lower() == "butt"
		or ar == "butt" or br == "butt"
end

-- Geometric lint you can't eyeball: unanchored parts, double-placed duplicates,
-- deep interpenetrations (z-fight/clipping risk), part-budget warnings.
-- Within each LEAF Model (holds BaseParts but no sub-Models — a single built assembly
-- like a drawer or door), verify all its parts form ONE connected blob (REAL geometry
-- overlap, rotation-correct). A split means a piece isn't joined to the rest — a drawer
-- front off its tray, a handle floating off its panel. Scoped per-leaf-model so a drawer's
-- sliding clearance to the CARCASS (a different model) is never mistaken for a defect.
-- ov = realOverlaps set over the whole instance; seats (optional) collects {part,move} to auto-seat.
local function assemblyGaps(root, out, ov, seats, seatErrors, jointTrims)
	local function isLeaf(m)
		if not m:IsA("Model") then return false end
		local hasPart = false
		for _, d in ipairs(m:GetDescendants()) do
			if d:IsA("Model") then return false
			elseif d:IsA("BasePart") then hasPart = true end
		end
		return hasPart
	end
	local leaves, gapTotal = {}, 0
	if isLeaf(root) then table.insert(leaves, root) end
	for _, d in ipairs(root:GetDescendants()) do
		if isLeaf(d) then table.insert(leaves, d) end
	end
	for _, m in ipairs(leaves) do
		local ps = {}
		for _, d in ipairs(m:GetDescendants()) do
			if d:IsA("BasePart") then table.insert(ps, d) end
		end
		local k = #ps
		if k >= 2 then
			local par = {}
			for i = 1, k do par[i] = i end
			local function find(x)
				while par[x] ~= x do
					par[x] = par[par[x]]
					x = par[x]
				end
				return x
			end
			local AB = {} -- rotation-aware world AABB per part (computed once)
			for i = 1, k do
				local c, h = worldAABB(ps[i])
				AB[i] = { c = c, h = h }
			end
			-- adjacency = REAL geometry overlap (rotation-correct) OR a flush/near-touch within a small
			-- rotation-aware tolerance, so clean butt joints and tight multi-segment chains (frond
			-- arcs, candelabra arms) aren't mistaken for floating pieces. EPS is kept small (0.1) so an
			-- oblique part's empty AABB corner still reads as a real gap.
			local EPS = 0.1
			local function near(ia, ib)
				local A, B = AB[ia], AB[ib]
				return math.abs(A.c.X - B.c.X) <= A.h.X + B.h.X + EPS
					and math.abs(A.c.Y - B.c.Y) <= A.h.Y + B.h.Y + EPS
					and math.abs(A.c.Z - B.c.Z) <= A.h.Z + B.h.Z + EPS
			end
			local candidates = spatialBroadPhase(ps, AB, EPS)
			for _, pair in ipairs(candidates) do
				local i, j = pair.a, pair.b
				if (ov[ps[i]] and ov[ps[i]][ps[j]]) or near(i, j) then
					par[find(i)] = find(j)
				end
			end
			local comp = {}
			for i = 1, k do
				local r = find(i)
				comp[r] = comp[r] or {}
				table.insert(comp[r], i)
			end
			local ncomp, mainRoot, mainSize = 0, nil, nil
			for r, members in pairs(comp) do
				ncomp += 1
				if not mainSize or #members > mainSize then mainSize = #members; mainRoot = r end
			end
			if ncomp > 1 then
				gapTotal += 1
				-- Find the nearest component bounding boxes directly.  This keeps the
				-- nearest-gap path O(number of components), rather than expanding a
				-- 64-stud broadphase over every part in a large leaf model.
				local componentBounds, roots = {}, {}
				for r, members in pairs(comp) do
					local minX, minY, minZ = math.huge, math.huge, math.huge
					local maxX, maxY, maxZ = -math.huge, -math.huge, -math.huge
					for _, index in ipairs(members) do
						local A = AB[index]
						minX = math.min(minX, A.c.X - A.h.X); minY = math.min(minY, A.c.Y - A.h.Y); minZ = math.min(minZ, A.c.Z - A.h.Z)
						maxX = math.max(maxX, A.c.X + A.h.X); maxY = math.max(maxY, A.c.Y + A.h.Y); maxZ = math.max(maxZ, A.c.Z + A.h.Z)
					end
					componentBounds[r] = { min = Vector3.new(minX, minY, minZ), max = Vector3.new(maxX, maxY, maxZ) }
					roots[#roots + 1] = r
				end
				table.sort(roots, function(a, b) return componentBounds[a].min.X < componentBounds[b].min.X end)
				local best = math.huge
				for ai = 1, #roots do
					local A = componentBounds[roots[ai]]
					for bi = ai + 1, #roots do
						local B = componentBounds[roots[bi]]
						if B.min.X - A.max.X > best then break end
						local dx = math.max(0, math.max(A.min.X, B.min.X) - math.min(A.max.X, B.max.X))
						local dy = math.max(0, math.max(A.min.Y, B.min.Y) - math.min(A.max.Y, B.max.Y))
						local dz = math.max(0, math.max(A.min.Z, B.min.Z) - math.min(A.max.Z, B.max.Z))
						local d = math.sqrt(dx * dx + dy * dy + dz * dz)
						if d < best then best = d end
					end
				end
				if #out < 25 then
					table.insert(out, string.format("%s splits into %d unjoined groups (nearest gap %.2f)", m:GetFullName(), ncomp, best or 0))
				end
				-- auto-seat (fix pass): a lone floating piece (single-part orphan component) is nudged
				-- into the nearest part of the main blob. Multi-part orphans are only reported — moving a
				-- sub-cluster could distort it, and seating a part with >1 joint could tear the other.
				if seats then
					-- Only auto-seat ISOLATED breaks: count lone (single-part) orphans first. A detailed
					-- prop with MANY spread pieces (plant fronds, decorative greebles) is not one broken
					-- part — mass-seating would collapse it inward. >2 lone orphans => report only.
					local lone = 0
					for r, members in pairs(comp) do
						if r ~= mainRoot and #members == 1 then lone += 1 end
					end
					if lone <= 2 then
						for r, members in pairs(comp) do
							if r ~= mainRoot and #members == 1 then
								local F = ps[members[1]]
								local fc = AB[members[1]].c
								local nearest, nd
								for _, mi in ipairs(comp[mainRoot]) do
									local d = (fc - AB[mi].c).Magnitude
									if not nd or d < nd then nd = d; nearest = ps[mi] end
								end
								-- Only generated parts with an explicit support/joint relation may be
								-- moved. Existing arbitrary geometry remains lint-only. A correction is
								-- deterministic and small: one axis, <=0.6 studs, and one support.
								local mv = nearest and seatMove(F, nearest)
								local axisCount = 0
								if mv and math.abs(mv.X) > 0.001 then axisCount += 1 end
								if mv and math.abs(mv.Y) > 0.001 then axisCount += 1 end
								if mv and math.abs(mv.Z) > 0.001 then axisCount += 1 end
								if mv and isGeneratedPart(F) and nearest and isSupportSurface(nearest) and explicitlyRelated(F, nearest) and mv.Magnitude <= 0.6 and axisCount <= 1 then
									table.insert(seats, { part = F, move = mv, support = nearest })
								elseif isGeneratedPart(F) and nearest and explicitlyRelated(F, nearest) then
									if seatErrors and #seatErrors < 25 then
										table.insert(seatErrors, string.format("%s has a declared support relation to %s but needs a %.2f-stud/multi-axis correction; manual placement required", F:GetFullName(), nearest:GetFullName(), mv and mv.Magnitude or math.huge))
								end
								end
							end
						end
					end
				end
			end
			-- Declared generated butt joints may receive a tiny deterministic trim. The
			-- actual operation is queued for the undoable fix pass; untagged geometry is
			-- deliberately never changed.
			if jointTrims then
				for _, pair in ipairs(candidates) do
					local A, B = ps[pair.a], ps[pair.b]
					if (ov[A] and ov[A][B]) and isDeclaredButtJoint(A, B) then
						local aa, ah = AB[pair.a].c, AB[pair.a].h
						local ba, bh = AB[pair.b].c, AB[pair.b].h
						local ox = math.min(aa.X + ah.X, ba.X + bh.X) - math.max(aa.X - ah.X, ba.X - bh.X)
						local oy = math.min(aa.Y + ah.Y, ba.Y + bh.Y) - math.max(aa.Y - ah.Y, ba.Y - bh.Y)
						local oz = math.min(aa.Z + ah.Z, ba.Z + bh.Z) - math.max(aa.Z - ah.Z, ba.Z - bh.Z)
						local overlap = math.min(ox, oy, oz)
						if overlap > 0 and overlap <= 0.25 then
							local axis = (ox <= oy and ox <= oz) and "X" or ((oy <= oz) and "Y" or "Z")
							local mover = (A.Size.Magnitude <= B.Size.Magnitude) and A or B
							local direction = (mover.Position[axis] >= ((mover == A) and B.Position[axis] or A.Position[axis])) and 1 or -1
							jointTrims[#jointTrims + 1] = { part = mover, axis = axis, amount = math.min(overlap, 0.25), direction = direction }
						end
					end
				end
			end
		end
	end
	return gapTotal
end

local function scanGlazing(parts)
	local samples, total = {}, 0
	for _, p in ipairs(parts) do
		if p.Material == Enum.Material.Glass and p:GetAttribute("BuildKitGlazing") ~= true then
			total += 1
			if #samples < 25 then samples[#samples + 1] = p:GetFullName() .. " uses Material.Glass without a declared glazing role" end
		end
	end
	return samples, total
end

local function isProtectedCirculationNode(node)
	if not node then return false end
	local role = tostring(node:GetAttribute("BuildKitRole") or ""):lower()
	local name = tostring(node.Name):lower()
	return node:GetAttribute("BuildKitProtectedCirculation") == true
		or node:GetAttribute("BuildKitCirculationVolume") == true
		or node:GetAttribute("BuildKitCirculationRoute") ~= nil
		or role == "circulation" or role == "route" or role == "walkway"
		or name:find("circulation", 1, true) ~= nil or name:find("walkway", 1, true) ~= nil
		or name:find("corridor", 1, true) ~= nil or name:find("protectedroute", 1, true) ~= nil
end

local function protectedOwner(part)
	local node = part
	while node and node ~= workspace do
		if isProtectedCirculationNode(node) then return node end
		node = node.Parent
	end
	return nil
end

local function fixturePart(part)
	if not part or protectedOwner(part) then return false end
	local node = part
	while node and node ~= workspace do
		if node:GetAttribute("BuildKitFixture") == true then return true end
		node = node.Parent
	end
	local role = tostring(part:GetAttribute("BuildKitRole") or ""):lower()
	return part:GetAttribute("BuildKitFixture") == true or role == "fixture" or role == "arcade"
end

local function axisComponent(v, axis)
	if axis == "X" then return v.X elseif axis == "Y" then return v.Y else return v.Z end
end

local function declaredButtTrim(a, b, A, B)
	if not isDeclaredButtJoint(a, b) then return nil end
	local ox = math.min(A.c.X + A.h.X, B.c.X + B.h.X) - math.max(A.c.X - A.h.X, B.c.X - B.h.X)
	local oy = math.min(A.c.Y + A.h.Y, B.c.Y + B.h.Y) - math.max(A.c.Y - A.h.Y, B.c.Y - B.h.Y)
	local oz = math.min(A.c.Z + A.h.Z, B.c.Z + B.h.Z) - math.max(A.c.Z - A.h.Z, B.c.Z - B.h.Z)
	local overlap = math.min(ox, oy, oz)
	if overlap <= 0 or overlap > 0.25 then return nil end
	local axis = (ox <= oy and ox <= oz) and "X" or ((oy <= oz) and "Y" or "Z")
	local mover = (a.Size.Magnitude <= b.Size.Magnitude) and a or b
	local other = mover == a and b or a
	local direction = (axisComponent(mover.Position, axis) >= axisComponent(other.Position, axis)) and 1 or -1
	return { part = mover, axis = axis, amount = math.min(overlap, 0.25), direction = direction }
end

-- Core QA scan over an instance (shared by handlers.qa and the build handler's auto-QA).
-- Deliberately NOT a global: this file otherwise keeps every helper local, and a leaked
-- global here could collide with another plugin's `qaScan`.
local qaScan
local qaScanLegacy = function(inst, doFix)
	return qaScan({ target = inst.Name, fix = doFix })
end
--[[ Legacy QA implementation retained below only as migration text. The live
qaScan above/below is the sole dispatcher and uses spatialBroadPhase.
	local args = { fix = doFix }
	local parts = partsOf(inst)
	local n = #parts
	local unanchored = {}
	for _, p in ipairs(parts) do
		if not p.Anchored then
			if #unanchored < 25 then
				table.insert(unanchored, p:GetFullName())
			end
		end
	end
	local unanchoredCount = 0
	for _, p in ipairs(parts) do
		if not p.Anchored then unanchoredCount += 1 end
	end
	-- Retained only in the legacy implementation below for migration safety; the
	-- live qaScan uses spatialBroadPhase and has no part-count cutoff.
	local LEGACY_CAP = math.huge
	local duplicates, deepOverlaps, nearGaps, zFights, fitGaps = {}, {}, {}, {}, {}
	local zfFix = {} -- {part, axis, dir} pairs to nudge apart when args.fix
	local seats = {} -- {part, move} floating pieces to auto-seat when args.fix
	local ov = {}
	-- fit-gap (args.fit): a piece that should sit flush against a DIFFERENT assembly but leaves a
	-- visible slot (a leg short of the floor, a panel not meeting its frame, a drawer front not
	-- filling its opening). assemblyId groups by nearest Model so within-model disconnects (which
	-- assemblyGaps already catches) aren't double-counted; slidingModel spots an INTENDED drawer/door
	-- slide clearance so it isn't flagged as a defect.
	local function assemblyId(p)
		local a = p.Parent
		while a and a ~= workspace do if a:IsA("Model") then return a end; a = a.Parent end
		return p
	end
	local function slidingModel(p)
		local a = p.Parent
		while a and a ~= workspace do
			if a:IsA("Model") then local k = a:GetAttribute("Kind"); if k == "drawer" or k == "door" then return a end end
			a = a.Parent
		end
		return nil
	end
	if false then -- legacy all-pairs path is permanently disabled
		ov = realOverlaps(parts) -- rotation-correct real-overlap set; gates the AABB magnitude math
		local AB = {}
		for i = 1, n do
			local c, h = worldAABB(parts[i])
			AB[i] = { c = c, h = h, vol = 8 * h.X * h.Y * h.Z }
		end
		for i = 1, n do
			local a = parts[i]
			local A = AB[i]
			for j = 1, n do -- legacy path is commented out; live QA uses spatial buckets
				local b = parts[j]
				local B = AB[j]
				if args.fit and assemblyId(a) ~= assemblyId(b) then
						local sa, sb = slidingModel(a), slidingModel(b)
						local intended = (sa and not b:IsDescendantOf(sa)) or (sb and not a:IsDescendantOf(sb))
						if not intended then
							local gx = math.min(A.c.X + A.h.X, B.c.X + B.h.X) - math.max(A.c.X - A.h.X, B.c.X - B.h.X)
							local gy = math.min(A.c.Y + A.h.Y, B.c.Y + B.h.Y) - math.max(A.c.Y - A.h.Y, B.c.Y - B.h.Y)
							local gz = math.min(A.c.Z + A.h.Z, B.c.Z + B.h.Z) - math.max(A.c.Z - A.h.Z, B.c.Z - B.h.Z)
							local GMIN, GMAX, FACE = 0.03, 0.6, 0.5
							local axis, g
							if gx < -GMIN and gx >= -GMAX and gy > FACE and gz > FACE then axis, g = "X", -gx
							elseif gy < -GMIN and gy >= -GMAX and gx > FACE and gz > FACE then axis, g = "Y", -gy
							elseif gz < -GMIN and gz >= -GMAX and gx > FACE and gy > FACE then axis, g = "Z", -gz end
							if axis and #fitGaps < 25 then
								table.insert(fitGaps, string.format("%s | %s — %.2f gap on %s (faces nearly meet but don't touch; butt them or close the gap)", a:GetFullName(), b:GetFullName(), g, axis))
							end
						end
					end
					if (a.Position - b.Position).Magnitude < 0.05 and (a.Size - b.Size).Magnitude < 0.05 then
					if #duplicates < 25 then
						table.insert(duplicates, a:GetFullName() .. " == " .. b:GetFullName())
					end
				elseif ov[a] and ov[a][b] then
					-- only pairs whose REAL geometry intersects (no phantom overlaps from oblique
					-- parts). Magnitudes come from rotation-aware world AABBs.
					local ox = math.min(A.c.X + A.h.X, B.c.X + B.h.X) - math.max(A.c.X - A.h.X, B.c.X - B.h.X)
					local oy = math.min(A.c.Y + A.h.Y, B.c.Y + B.h.Y) - math.max(A.c.Y - A.h.Y, B.c.Y - B.h.Y)
					local oz = math.min(A.c.Z + A.h.Z, B.c.Z + B.h.Z) - math.max(A.c.Z - A.h.Z, B.c.Z - B.h.Z)
					if ox > 0 and oy > 0 and oz > 0 then
						local ovol = ox * oy * oz
						local minvol = math.min(A.vol, B.vol)
						if minvol > 0 and ovol > 0.25 * minvol then
							if #deepOverlaps < 25 then
								table.insert(deepOverlaps, string.format("%s overlaps %s (%d%%)", a:GetFullName(), b:GetFullName(), math.floor(100 * ovol / minvol)))
							end
						end
						-- z-fight: a SAME-direction face pair is coincident (within eps) while the
						-- parts overlap for real on the other two axes — two surfaces at the same
						-- plane fight over depth and FLICKER. (Opposite-direction coincidence = a
						-- clean butt joint, not flagged.)
						local EPS = 0.05
						local zf
						if (math.abs((A.c.X + A.h.X) - (B.c.X + B.h.X)) < EPS or math.abs((A.c.X - A.h.X) - (B.c.X - B.h.X)) < EPS) and oy > 0.15 and oz > 0.15 then
							zf = "X"
						elseif (math.abs((A.c.Y + A.h.Y) - (B.c.Y + B.h.Y)) < EPS or math.abs((A.c.Y - A.h.Y) - (B.c.Y - B.h.Y)) < EPS) and ox > 0.15 and oz > 0.15 then
							zf = "Y"
						elseif (math.abs((A.c.Z + A.h.Z) - (B.c.Z + B.h.Z)) < EPS or math.abs((A.c.Z - A.h.Z) - (B.c.Z - B.h.Z)) < EPS) and ox > 0.15 and oy > 0.15 then
							zf = "Z"
						end
						if zf then
							if #zFights < 25 then
								table.insert(zFights, string.format("%s vs %s — coplanar faces on %s (z-fight/flicker; inset ~0.05 or separate)", a:GetFullName(), b:GetFullName(), zf))
							end
							if args.fix then
								local function plane(h)
									if zf == "X" then return (2 * h.Y) * (2 * h.Z)
									elseif zf == "Y" then return (2 * h.X) * (2 * h.Z)
									else return (2 * h.X) * (2 * h.Y) end
								end
								local pa, pb = plane(A.h), plane(B.h)
								local ratio = (math.max(pa, pb) > 0) and (math.min(pa, pb) / math.max(pa, pb)) or 1
								-- skip a small detail flush on a big surface (fuller/label/trim): nudging it protrudes
								if ratio >= 0.5 then
									local mover = (pb <= pa) and b or a
									local oh = (mover == b) and A or B
									local mc = (zf == "X" and mover.Position.X) or (zf == "Y" and mover.Position.Y) or mover.Position.Z
									local oc = (zf == "X" and oh.c.X) or (zf == "Y" and oh.c.Y) or oh.c.Z
									table.insert(zfFix, { p = mover, axis = zf, dir = (mc >= oc) and 1 or -1 })
								end
							end
						end
					end
				end
			end
		end
	end
	-- disconnected pieces inside each built assembly (drawer front off its tray, handle off panel)
	assemblyGaps(inst, nearGaps, ov, args.fix and seats or nil)
	-- fix=true: nudge each z-fighting part 0.06 off the shared plane (one undo step). Capped: a model
	-- with MANY coplanar pairs is densely detailed (leaf planks, greebles) where mass-nudging does more
	-- harm than the flicker — report those instead of shoving 20+ parts around.
	local zFixed = 0
	if args.fix and #zfFix > 0 and #zfFix <= 12 then
		recorded("BuildKit qa fix z-fights", function()
			local done = {}
			for _, f in ipairs(zfFix) do
				if f.p and f.p.Parent and not done[f.p] then
					done[f.p] = true
					local off = 0.06 * f.dir
					f.p.CFrame = f.p.CFrame + Vector3.new(f.axis == "X" and off or 0, f.axis == "Y" and off or 0, f.axis == "Z" and off or 0)
					zFixed += 1
				end
			end
		end)
	end
	-- fix=true: auto-seat lone floating pieces into the main blob (one undo step).
	local seated = 0
	if args.fix and #seats > 0 then
		recorded("BuildKit qa seat floating parts", function()
			for _, s in ipairs(seats) do
				if s.part and s.part.Parent and s.move.Magnitude > 0.001 then
					s.part.CFrame = s.part.CFrame + s.move
					seated += 1
				end
			end
		end)
	end
	local center, size = bboxOf(inst)
	local warnings = {}
	-- Legacy path is not dispatched; never report a skipped overlap category.
	if n > 1000 then
		table.insert(warnings, string.format("high part count: %d", n))
	end
	if unanchoredCount > 0 then
		table.insert(warnings, string.format("%d unanchored part(s)", unanchoredCount))
	end
	if #duplicates > 0 then
		table.insert(warnings, string.format("%d duplicate-placement pair(s)", #duplicates))
	end
	if #deepOverlaps > 0 then
		table.insert(warnings, string.format("%d deep-overlap pair(s)", #deepOverlaps))
	end
	if #nearGaps > 0 then
		table.insert(warnings, string.format("%d assembly(ies) with unjoined pieces (gap inside a model)", #nearGaps))
	end
	if #zFights > 0 then
		table.insert(warnings, string.format("%d coplanar/overlapping surface pair(s) — z-fight FLICKER risk", #zFights))
	end
	if #fitGaps > 0 then
		table.insert(warnings, string.format("%d fit-gap(s) — pieces from different assemblies nearly touch but leave a slot (opt-in fit check; VERIFY vs a capture — rotated parts can false-flag)", #fitGaps))
	end
	if zFixed > 0 then
		table.insert(warnings, string.format("fix: nudged %d z-fighting part(s) 0.06 apart (re-run rbx_qa to confirm)", zFixed))
	end
	if seated > 0 then
		table.insert(warnings, string.format("fix: seated %d floating part(s) into the model (re-run rbx_qa to confirm)", seated))
	end
	return {
		target = inst.Name,
		parts = n,
		bbox = { center = { center.X, center.Y, center.Z }, size = { size.X, size.Y, size.Z } },
		unanchored = { count = unanchoredCount, sample = unanchored },
		duplicates = duplicates,
		deepOverlaps = deepOverlaps,
		nearGaps = nearGaps,
		zFights = zFights,
		fitGaps = fitGaps,
		fixed = zFixed,
		seated = seated,
		warnings = warnings,
	}
end

]]
function handlers.qa(args)
	local inst = findInst(args.target)
	if not inst then
		error("target not found: " .. tostring(args.target))
	end
	-- Preserve the full payload: qaScan consumes args.fit as well as args.fix.
	return qaScan(args)
end

-- insert a generated Open Cloud asset (from the local-gen pipeline) into the workspace,
-- scale it to a target largest-dimension, anchor + place it. Called by the rbx_gen_mesh tool.
function handlers.insertAsset(args)
	local assetId = tonumber(args.assetId)
	if not assetId then
		error("insertAsset: bad assetId " .. tostring(args.assetId))
	end
	local ok, res = pcall(function()
		return game:GetService("InsertService"):LoadAsset(assetId)
	end)
	if not ok then
		error("LoadAsset failed: " .. tostring(res))
	end
	res.Parent = workspace
	res.Name = args.name or ("GenAsset_" .. assetId)
	-- scale whole model to a target largest dimension (Hunyuan meshes import oversized)
	local target = tonumber(args.size) or 4
	local _, sz = res:GetBoundingBox()
	local maxd = math.max(sz.X, sz.Y, sz.Z)
	if maxd > 0 and target > 0 then
		pcall(function() res:ScaleTo(target / maxd) end)
	end
	for _, d in ipairs(res:GetDescendants()) do
		if d:IsA("BasePart") then d.Anchored = true end
	end
	local p = args.place
	if type(p) == "table" and #p == 3 then
		res:PivotTo(CFrame.new(tonumber(p[1]) or 0, tonumber(p[2]) or 0, tonumber(p[3]) or 0))
	end
	local parts = 0
	for _, d in ipairs(res:GetDescendants()) do
		if d:IsA("BasePart") then parts += 1 end
	end
	local _, fsz = res:GetBoundingBox()
	return { model = res.Name, assetId = assetId, parts = parts, size = { r1(fsz.X), r1(fsz.Y), r1(fsz.Z) } }
end

-- runtime open/close controller embedded in a split chest: a ProximityPrompt on the base
-- swings the Lid up about its back-bottom hinge edge (Play mode only — scripts don't run in Edit).
local CHEST_LID_SOURCE = [==[
local chest = script.Parent
local lid = chest:FindFirstChild("Lid")
local base = chest:FindFirstChild("Base")
if not (lid and base) then return end
local TweenService = game:GetService("TweenService")
local prompt = Instance.new("ProximityPrompt")
prompt.ActionText = "Open"; prompt.ObjectText = "Chest"; prompt.HoldDuration = 0
prompt.MaxActivationDistance = 14; prompt.RequiresLineOfSight = false; prompt.Parent = base
local closedCF = lid.CFrame
local sz = lid.Size
-- hinge edge: back-bottom; axis = the wider horizontal axis (runs along the back edge)
local hingePos, hingeRot
if sz.X >= sz.Z then
	hingePos = lid.Position + Vector3.new(0, -sz.Y / 2, -sz.Z / 2) -- back = -Z
	hingeRot = CFrame.new(hingePos) -- rotate about world X
else
	hingePos = lid.Position + Vector3.new(-sz.X / 2, -sz.Y / 2, 0) -- back = -X
	hingeRot = CFrame.new(hingePos) * CFrame.Angles(0, math.rad(90), 0) -- rotate about world Z->local X
end
local rel = hingeRot:Inverse() * closedCF
local openCF = hingeRot * CFrame.Angles(math.rad(-105), 0, 0) * rel
local isOpen = false
prompt.Triggered:Connect(function()
	isOpen = not isOpen
	prompt.ActionText = isOpen and "Close" or "Open"
	TweenService:Create(lid, TweenInfo.new(0.6, Enum.EasingStyle.Quad, Enum.EasingDirection.Out), { CFrame = isOpen and openCF or closedCF }):Play()
end)
]==]

-- insert a SPLIT generated asset (base + lid) as one openable chest. Loads both halves (which
-- share the source FBX coordinate frame), re-stacks the lid flush on the base, scales the whole
-- thing to a target size, and embeds the open/close controller. Called by rbx_gen_mesh split=true.
function handlers.insertChest(args)
	local IS = game:GetService("InsertService")
	local function loadMesh(id)
		local asset = IS:LoadAsset(tonumber(id))
		local mp
		for _, d in ipairs(asset:GetDescendants()) do
			if d:IsA("MeshPart") or d:IsA("BasePart") then mp = d; break end
		end
		return asset, mp
	end
	local baseAsset, baseMP = loadMesh(args.baseAssetId)
	local lidAsset, lidMP = loadMesh(args.lidAssetId)
	if not (baseMP and lidMP) then
		error("insertChest: a half is missing its mesh")
	end
	local chest = Instance.new("Model")
	chest.Name = args.name or "GenChest"
	chest.Parent = workspace
	baseMP.Name = "Base"; baseMP.Anchored = true; baseMP.Parent = chest
	lidMP.Name = "Lid"; lidMP.Anchored = true; lidMP.Parent = chest
	pcall(function() baseAsset:Destroy() end)
	pcall(function() lidAsset:Destroy() end)
	-- re-stack: lid bottom flush on base top, centered on the base footprint (robust to any drift)
	local bc, bs = baseMP.Position, baseMP.Size
	local _, ls = lidMP.Position, lidMP.Size
	lidMP.CFrame = CFrame.new(bc.X, bc.Y + bs.Y / 2 + ls.Y / 2, bc.Z)
	-- scale whole chest to target largest dimension
	local target = tonumber(args.size) or 4
	local _, csz = chest:GetBoundingBox()
	local maxd = math.max(csz.X, csz.Y, csz.Z)
	if maxd > 0 and target > 0 then
		pcall(function() chest:ScaleTo(target / maxd) end)
	end
	chest.PrimaryPart = baseMP
	local p = args.place
	if type(p) == "table" and #p == 3 then
		chest:PivotTo(CFrame.new(tonumber(p[1]) or 0, tonumber(p[2]) or 0, tonumber(p[3]) or 0))
	end
	local s = Instance.new("Script")
	s.Name = "ChestController"
	s.Source = CHEST_LID_SOURCE
	s.Parent = chest
	local _, fsz = chest:GetBoundingBox()
	return { model = chest.Name, base = args.baseAssetId, lid = args.lidAssetId, size = { r1(fsz.X), r1(fsz.Y), r1(fsz.Z) } }
end

-- Undo/redo Studio waypoints (each BuildKit mutation is one recorded step).
function handlers.undo(args)
	local steps = math.max(1, math.floor(tonumber(args.steps) or 1))
	local redo = args.redo == true
	local done = 0
	for _ = 1, steps do
		local ok = pcall(function()
			if redo then
				if not ChangeHistoryService:GetCanRedo() then error("nothing to redo") end
				ChangeHistoryService:Redo()
			else
				if not ChangeHistoryService:GetCanUndo() then error("nothing to undo") end
				ChangeHistoryService:Undo()
			end
		end)
		if not ok then break end
		done += 1
	end
	return { action = redo and "redo" or "undo", steps = done }
end

function handlers.cutaway(args)
	local root = findInst(args.target)
	if not root then
		error("target not found: " .. tostring(args.target))
	end
	local center, size = getBBox(args.target)
	local y
	if args.mode == "y" then
		-- Hide above an explicit world height (rbx_floor_plan / rbx_capture cutawayY).
		if not args.y then
			error("cutaway mode='y' requires y (world height)")
		end
		y = args.y
	elseif args.mode == "roof" then
		-- Hide the model's top slice so the interior is readable — down to ~15% below the
		-- bbox top, i.e. "cut the roof off".
		y = (center.Y + size.Y / 2) - size.Y * 0.15
	else
		-- Legacy callers (no mode): fall back to the old default (hide top 15%).
		y = (center.Y + size.Y / 2) - size.Y * 0.15
	end
	cutSeq += 1
	local token = "cut" .. cutSeq
	-- Register the token BEFORE mutating so a throw partway through the hide loop can never
	-- strand parts with no restorable token. Hidden parts that fail (locked) are simply
	-- skipped, so the recorded list always matches what actually changed.
	cutStore[token] = {}
	local hidden = cutStore[token]
	for _, d in ipairs(root:GetDescendants()) do
		if d:IsA("BasePart") and not d:IsA("Terrain") and d.Position.Y > y then
			local orig = d.Transparency
			if hidePart(d) then
				table.insert(hidden, { inst = d, transparency = orig })
			end
		end
	end
	return { token = token, hiddenCount = #hidden, y = y }
end

-- Un-hide a cutaway/isolate token: restore each part's saved Transparency.
-- Reports a miss for an unknown token instead of silently no-oping, so a stale
-- token (server/plugin state divergence) surfaces as a real error.
function handlers.restore(args)
	local hidden = cutStore[args.token]
	if not hidden then
		return { restored = false, reason = "unknown or already-restored token: " .. tostring(args.token) }
	end
	for _, e in ipairs(hidden) do
		if e.inst and e.inst.Parent then
			pcall(function()
				e.inst.Transparency = e.transparency
				e.inst:SetAttribute(ATTR.hidden, nil)
			end)
		end
	end
	cutStore[args.token] = nil
	return { restored = true }
end

-- Sweep-restore EVERY outstanding BuildKit hide/recolor, with no token needed.
--
-- The in-memory cutStore is the fast path, but it dies with the plugin session, so a
-- token stranded by a failed tool call (or a Studio restart) used to be unrecoverable —
-- the parts stayed invisible, and saving the place baked that into the .rbxl. Each
-- mutation now also writes its original value to an attribute on the part, so this can
-- rebuild the undo from the DataModel alone. Runs on plugin load and is exposed as a
-- command, so "everything went invisible" is always one call away from fixed.
function handlers.restore_all()
	local shown, recolored, skipped = 0, 0, 0
	for _, d in ipairs(workspace:GetDescendants()) do
		if d:IsA("BasePart") then
			local t = d:GetAttribute(ATTR.hidden)
			if type(t) == "number" then
				if d.Locked then
					-- Can't restore a locked part's Transparency; leave the stash so a later
					-- unlock + rbx_restore can still fix it. Don't count it as shown.
					skipped += 1
				else
					pcall(function()
						d.Transparency = t
						d:SetAttribute(ATTR.hidden, nil)
					end)
					shown += 1
				end
			end
			local c = d:GetAttribute(ATTR.contrastColor)
			local m = d:GetAttribute(ATTR.contrastMat)
			if typeof(c) == "Color3" then
				if d.Locked then
					skipped += 1
				else
					pcall(function()
						d.Color = c
						-- Enum.Material[bad] THROWS rather than returning nil, so guard the
						-- lookup separately — an unrecognized saved name must not abort the
						-- color restore or leave the attributes behind.
						if type(m) == "string" then
							local okMat, mat = pcall(function()
								return Enum.Material[m]
							end)
							if okMat and mat then
								d.Material = mat
							end
						end
						d:SetAttribute(ATTR.contrastColor, nil)
						d:SetAttribute(ATTR.contrastMat, nil)
					end)
					recolored += 1
				end
			end
		end
	end
	-- Drop the in-memory tokens too; the DataModel is now the source of truth.
	table.clear(cutStore)
	return { restored = true, shown = shown, recolored = recolored, skipped = skipped }
end

function handlers.inspect(args)
	local inst = findInst(args.target)
	if not inst then
		error("target not found: " .. tostring(args.target))
	end
	local center, size = getBBox(args.target)
	local parts = 0
	for _, d in ipairs(inst:GetDescendants()) do
		if d:IsA("BasePart") then
			parts += 1
		end
	end
	if inst:IsA("BasePart") then
		parts += 1
	end
	local kids = {}
	for _, k in ipairs(inst:GetChildren()) do
		table.insert(kids, k.Name .. " (" .. k.ClassName .. ")")
	end
	return {
		name = inst.Name,
		class = inst.ClassName,
		center = { center.X, center.Y, center.Z },
		size = { size.X, size.Y, size.Z },
		parts = parts,
		children = kids,
	}
end

-- Text "eyes": compact recursive readback so most edits need no screenshot.
function handlers.describe(args)
	local inst = findInst(args.target)
	if not inst then
		error("target not found: " .. tostring(args.target))
	end
	local depth = math.clamp(math.floor(tonumber(args.depth) or 1), 0, 4)
	return describeInst(inst, depth)
end

-- Read or set the Studio selection: operate on what the user clicked ('get'),
-- or select a target so the user SEES what you mean ('set').
function handlers.selection(args)
	local Selection = game:GetService("Selection")
	if args.mode == "set" then
		local inst = findInst(args.target)
		if not inst then
			error("target not found: " .. tostring(args.target))
		end
		Selection:Set({ inst })
		return { mode = "set", selected = inst:GetFullName() }
	end
	local out = {}
	for _, s in ipairs(Selection:Get()) do
		local entry = { name = s.Name, class = s.ClassName, path = s:GetFullName() }
		if s:IsA("Model") or s:IsA("BasePart") then
			local c, sz = bboxOf(s)
			entry.center = { r1(c.X), r1(c.Y), r1(c.Z) }
			entry.size = { r1(sz.X), r1(sz.Y), r1(sz.Z) }
		end
		table.insert(out, entry)
	end
	return { mode = "get", count = #out, selection = out }
end

-- Distance + axis delta between two points. Each of a,b is a name or [x,y,z].
function handlers.measure(args)
	local function resolve(t)
		if type(t) == "table" and #t == 3 then
			return Vector3.new(t[1], t[2], t[3])
		end
		local inst = findInst(t)
		if not inst then
			error("measure target not found: " .. tostring(t))
		end
		return (bboxOf(inst))
	end
	local pa = resolve(args.a)
	local pb = resolve(args.b)
	local d = pb - pa
	return {
		a = { r1(pa.X), r1(pa.Y), r1(pa.Z) },
		b = { r1(pb.X), r1(pb.Y), r1(pb.Z) },
		delta = { r1(d.X), r1(d.Y), r1(d.Z) },
		distance = r1(d.Magnitude),
	}
end

-- find: query the scene by name/class/tag/attribute/proximity. Unlike findInst
-- (name-only, first match) this returns ALL matches so the agent can locate things
-- it didn't pre-name. Read-only.
function handlers.find(args)
	local CS = game:GetService("CollectionService")
	local root = (args.root and findInst(args.root)) or workspace
	if not root then error("find root not found: " .. tostring(args.root)) end
	local limit = math.clamp(tonumber(args.limit) or 50, 1, 500)
	local nameQ = args.name and string.lower(tostring(args.name)) or nil
	local exact = args.exact == true
	local class = args.class
	local attrK = args.attr and args.attr.key
	local attrV = args.attr and args.attr.value
	local center, radius
	if type(args.near) == "table" then
		local n = args.near
		if n.target then local ti = findInst(n.target); if ti then center = (bboxOf(ti)) end
		elseif type(n.point) == "table" and #n.point == 3 then center = Vector3.new(n.point[1], n.point[2], n.point[3]) end
		radius = tonumber(n.radius) or 50
	end
	local candidates = args.tag and CS:GetTagged(args.tag) or root:GetDescendants()
	local out = {}
	for _, inst in ipairs(candidates) do
		local ok = true
		if args.tag and root ~= workspace and inst ~= root and not inst:IsDescendantOf(root) then ok = false end
		if ok and nameQ then
			local ln = string.lower(inst.Name)
			ok = exact and (ln == nameQ) or (not exact and string.find(ln, nameQ, 1, true) ~= nil)
		end
		if ok and class then local okc, isa = pcall(function() return inst:IsA(class) end); ok = okc and isa end
		if ok and attrK ~= nil then
			local av = inst:GetAttribute(attrK)
			if attrV == nil then ok = av ~= nil else ok = (av == attrV) or (tostring(av) == tostring(attrV)) end
		end
		local pos, size
		if ok then local okp, p, s = pcall(function() return bboxOf(inst) end); if okp then pos, size = p, s end end
		if ok and center then ok = pos ~= nil and (pos - center).Magnitude <= radius end
		if ok then
			local entry = { path = inst:GetFullName(), class = inst.ClassName }
			if pos then entry.pos = { r1(pos.X), r1(pos.Y), r1(pos.Z) } end
			if size then entry.size = { r1(size.X), r1(size.Y), r1(size.Z) } end
			out[#out + 1] = entry
			if #out >= limit then break end
		end
	end
	return { count = #out, truncated = #out >= limit, results = out }
end

-- cast: raycast (LOS/ground/wall) or box/sphere overlap (clearance/containment).
-- Read-only spatial perception so the agent stops hand-writing Luau for these.
function handlers.cast(args)
	local filter = {}
	if type(args.ignore) == "table" then
		for _, nm in ipairs(args.ignore) do local i = findInst(nm); if i then filter[#filter + 1] = i end end
	end
	local mode = args.mode or "ray"
	if mode == "ray" then
		local o, d = args.origin, args.dir
		if not (type(o) == "table" and #o == 3 and type(d) == "table" and #d == 3) then error("ray needs origin[3] + dir[3]") end
		local origin = Vector3.new(o[1], o[2], o[3])
		local dir = Vector3.new(d[1], d[2], d[3])
		if args.length then dir = dir.Unit * tonumber(args.length) end
		local rp = RaycastParams.new()
		rp.FilterType = Enum.RaycastFilterType.Exclude
		rp.FilterDescendantsInstances = filter
		rp.IgnoreWater = true
		local res = workspace:Raycast(origin, dir, rp)
		if not res then return { mode = "ray", hit = false } end
		return {
			mode = "ray", hit = true,
			part = res.Instance and res.Instance:GetFullName(),
			position = { r1(res.Position.X), r1(res.Position.Y), r1(res.Position.Z) },
			normal = { r1(res.Normal.X), r1(res.Normal.Y), r1(res.Normal.Z) },
			distance = r1((res.Position - origin).Magnitude),
			material = tostring(res.Material),
		}
	else
		local c = args.center
		if not (type(c) == "table" and #c == 3) then error("box/sphere needs center[3]") end
		local center = Vector3.new(c[1], c[2], c[3])
		local op = OverlapParams.new()
		op.FilterType = Enum.RaycastFilterType.Exclude
		op.FilterDescendantsInstances = filter
		op.MaxParts = math.clamp(tonumber(args.limit) or 50, 1, 500)
		local parts
		if mode == "sphere" then
			parts = workspace:GetPartBoundsInRadius(center, tonumber(args.radius) or 10, op)
		else
			local s = args.size
			if not (type(s) == "table" and #s == 3) then error("box needs size[3]") end
			parts = workspace:GetPartBoundsInBox(CFrame.new(center), Vector3.new(s[1], s[2], s[3]), op)
		end
		local out = {}
		for _, p in ipairs(parts) do out[#out + 1] = p:GetFullName() end
		return { mode = mode, count = #out, parts = out }
	end
end

-- script: READ Luau source (sync only writes). read one / list all / grep. Read-only.
function handlers.script(args)
	local mode = args.mode or "read"
	local function lineCount(src) return select(2, src:gsub("\n", "\n")) + 1 end
	if mode == "list" then
		local root = (args.target and findInst(args.target)) or game
		if not root then error("script list root not found: " .. tostring(args.target)) end
		local out = {}
		for _, d in ipairs(root:GetDescendants()) do
			if d:IsA("LuaSourceContainer") then
				out[#out + 1] = { path = d:GetFullName(), class = d.ClassName, lines = lineCount(d.Source) }
			end
		end
		return { mode = "list", count = #out, scripts = out }
	elseif mode == "find" then
		local q = tostring(args.query or "")
		if q == "" then error("script find needs query") end
		local root = (args.target and findInst(args.target)) or game
		if not root then error("script find root not found: " .. tostring(args.target)) end
		local limit = math.clamp(tonumber(args.limit) or 100, 1, 500)
		local matches = {}
		for _, d in ipairs(root:GetDescendants()) do
			if d:IsA("LuaSourceContainer") then
				local ln = 0
				for line in (d.Source .. "\n"):gmatch("(.-)\n") do
					ln += 1
					if string.find(line, q, 1, true) then
						matches[#matches + 1] = { path = d:GetFullName(), line = ln, text = string.sub(line, 1, 200) }
						if #matches >= limit then break end
					end
				end
			end
			if #matches >= limit then break end
		end
		return { mode = "find", count = #matches, truncated = #matches >= limit, matches = matches }
	else
		local inst = findInst(args.target)
		if not inst then error("script not found: " .. tostring(args.target)) end
		if not inst:IsA("LuaSourceContainer") then error(inst:GetFullName() .. " is a " .. inst.ClassName .. ", not a script") end
		local src = inst.Source
		local total = lineCount(src)
		local fromL, toL = tonumber(args.from), tonumber(args.to)
		if fromL or toL then
			fromL = math.max(1, fromL or 1); toL = toL or total
			local lines, ln = {}, 0
			for line in (src .. "\n"):gmatch("(.-)\n") do
				ln += 1
				if ln >= fromL and ln <= toL then lines[#lines + 1] = line end
				if ln > toL then break end
			end
			return { mode = "read", path = inst:GetFullName(), totalLines = total, from = fromL, to = math.min(toL, total), source = table.concat(lines, "\n") }
		end
		if total > 1500 then
			return { mode = "read", path = inst:GetFullName(), totalLines = total, error = "source has " .. total .. " lines; pass from/to to page it" }
		end
		return { mode = "read", path = inst:GetFullName(), totalLines = total, source = src }
	end
end

-- prop: get/set/list ANY property (not just Attributes, which handlers.attr covers). One undo step.
function handlers.prop(args)
	local inst = findInst(args.target)
	if not inst then error("prop target not found: " .. tostring(args.target)) end
	local mode = args.mode or "get"
	local function toValue(key, v)
		if type(v) == "table" and #v == 3 then
			local lk = string.lower(key)
			if lk:find("color") or lk:find("colour") then return Color3.new(v[1], v[2], v[3]) end
			return Vector3.new(v[1], v[2], v[3])
		end
		return v
	end
	local function fromValue(v)
		local t = typeof(v)
		if t == "Vector3" then return { r1(v.X), r1(v.Y), r1(v.Z) }
		elseif t == "Color3" then return { r1(v.R), r1(v.G), r1(v.B) }
		elseif t == "EnumItem" then return tostring(v)
		elseif t == "Instance" then return v:GetFullName()
		elseif t == "CFrame" then local p = v.Position; return { pos = { r1(p.X), r1(p.Y), r1(p.Z) } }
		else return v end
	end
	if mode == "set" then
		if not args.name then error("prop set needs name") end
		local ok, err = pcall(function()
			recorded("BuildKit prop set " .. tostring(args.name), function()
				local cur = inst[args.name]
				if typeof(cur) == "EnumItem" and type(args.value) == "string" then
					inst[args.name] = cur.EnumType[args.value]
				else
					inst[args.name] = toValue(args.name, args.value)
				end
			end)
		end)
		if not ok then error("set " .. tostring(args.name) .. " failed: " .. tostring(err)) end
		return { mode = "set", path = inst:GetFullName(), name = args.name, value = fromValue(inst[args.name]) }
	elseif mode == "list" then
		local names = args.names or { "Name", "ClassName", "Anchored", "CanCollide", "CanQuery", "CanTouch", "Transparency", "Reflectance", "Material", "Color", "Size", "CastShadow", "Massless", "Locked" }
		local out = {}
		for _, k in ipairs(names) do local ok, v = pcall(function() return inst[k] end); if ok then out[k] = fromValue(v) end end
		return { mode = "list", path = inst:GetFullName(), props = out }
	else
		if not args.name then error("prop get needs name") end
		local ok, v = pcall(function() return inst[args.name] end)
		if not ok then error("no property '" .. tostring(args.name) .. "' on " .. inst.ClassName) end
		return { mode = "get", path = inst:GetFullName(), name = args.name, value = fromValue(v), type = typeof(v) }
	end
end

-- group: wrap parts into a Model (with PrimaryPart) so a logical unit (e.g. one drawer) is one
-- grouped object; also ungroup and weld-into-a-rigid-assembly. One undo step each. The parametric
-- builders already group their sub-units (a drawer/door is its own Kind-tagged Model); this is for
-- hand-built or ungrouped geometry, or to regroup after edits.
function handlers.group(args)
	local mode = args.mode or "group"
	if mode == "group" then
		local items = {}
		if type(args.parts) == "table" then
			for _, nm in ipairs(args.parts) do local i = findInst(nm); if i then items[#items + 1] = i end end
		else
			for _, i in ipairs(game:GetService("Selection"):Get()) do items[#items + 1] = i end
		end
		if #items == 0 then error("group: no parts (pass `parts` names or select instances in Studio)") end
		local parent = items[1].Parent
		local result
		recorded("BuildKit group", function()
			local m = Instance.new("Model")
			m.Name = args.name or "Group"
			m.Parent = parent
			for _, i in ipairs(items) do i.Parent = m end
			local pp
			if args.primary then pp = m:FindFirstChild(args.primary, true) end
			if not (pp and pp:IsA("BasePart")) then
				for _, d in ipairs(m:GetDescendants()) do if d:IsA("BasePart") then pp = d; break end end
			end
			if pp and pp:IsA("BasePart") then m.PrimaryPart = pp end
			if args.kind then m:SetAttribute("Kind", tostring(args.kind)) end
			result = m
		end)
		local _, sz = bboxOf(result)
		return { mode = "group", path = result:GetFullName(), count = #items, primaryPart = result.PrimaryPart and result.PrimaryPart.Name, size = { r1(sz.X), r1(sz.Y), r1(sz.Z) } }
	elseif mode == "ungroup" then
		local m = findInst(args.target)
		if not m then error("ungroup target not found: " .. tostring(args.target)) end
		if not m:IsA("Model") then error(m:GetFullName() .. " is not a Model") end
		local parent, moved = m.Parent, 0
		recorded("BuildKit ungroup", function()
			for _, c in ipairs(m:GetChildren()) do c.Parent = parent; moved += 1 end
			m.Parent = nil
		end)
		return { mode = "ungroup", moved = moved }
	else
		local m = findInst(args.target)
		if not m then error("weld target not found: " .. tostring(args.target)) end
		local anchor = m.PrimaryPart or (m:IsA("BasePart") and m) or m:FindFirstChildWhichIsA("BasePart", true)
		if not anchor then error("weld: no BasePart under " .. m:GetFullName()) end
		local made = 0
		recorded("BuildKit weld", function()
			for _, d in ipairs(m:GetDescendants()) do
				if d:IsA("BasePart") and d ~= anchor then
					local w = Instance.new("WeldConstraint")
					w.Part0 = anchor; w.Part1 = d; w.Parent = anchor
					d.Anchored = false
					made += 1
				end
			end
			anchor.Anchored = args.anchored ~= false
		end)
		return { mode = "weld", weldsMade = made, anchor = anchor:GetFullName() }
	end
end

-- console: read the Studio LogService output in-channel (edit-time). For PLAY-mode logs the official
-- get_console_output is better; this keeps edit-time prints/warnings/errors in one perceive channel.
function handlers.console(args)
	local LS = game:GetService("LogService")
	local hist = LS:GetLogHistory()
	local limit = math.clamp(tonumber(args.limit) or 50, 1, 300)
	local filter = args.filter and string.lower(tostring(args.filter)) or nil
	local onlyErr = args.errorsOnly == true
	local out = {}
	for i = #hist, 1, -1 do
		local e = hist[i]
		local isErr = e.messageType == Enum.MessageType.MessageError or e.messageType == Enum.MessageType.MessageWarning
		local pass = true
		if onlyErr and not isErr then pass = false end
		if pass and filter and not string.find(string.lower(e.message), filter, 1, true) then pass = false end
		if pass then
			out[#out + 1] = { t = (tostring(e.messageType):gsub("Enum.MessageType.Message", "")), msg = string.sub(e.message, 1, 400) }
			if #out >= limit then break end
		end
	end
	local rev = {}
	for i = #out, 1, -1 do rev[#rev + 1] = out[i] end
	return { count = #rev, lines = rev }
end

-- Hard savepoint: clone target (held parentless in this Lua session); restore swaps
-- it back (one undo step). Genuinely safer than the undo stack — the clone is NOT in
-- the datamodel, so rbx_undo/Ctrl+Z can't sweep it out. Cleared on Studio restart.
local checkpoints = {}
function handlers.checkpoint(args)
	local name = args.name or "checkpoint"
	if args.mode == "restore" then
		local cp = checkpoints[name]
		if not cp then
			error("no checkpoint named " .. tostring(name))
		end
		return recorded("BuildKit restore " .. name, function()
			local cur = cp.parent and cp.parent:FindFirstChild(cp.origName)
			if cur then
				cur.Parent = nil -- ponytail: Parent=nil not Destroy() so undo of a restore works
			end
			local fresh = cp.clone:Clone()
			fresh.Name = cp.origName
			fresh.Parent = cp.parent or workspace
			return { mode = "restore", name = name, restored = fresh:GetFullName() }
		end)
	end
	local inst = findInst(args.target)
	if not inst then
		error("target not found: " .. tostring(args.target))
	end
	if checkpoints[name] and checkpoints[name].clone then
		checkpoints[name].clone:Destroy()
	end
	local clone = inst:Clone()
	clone.Parent = nil -- ponytail: parentless + held by `checkpoints` ref = undo-proof; never enters the datamodel
	checkpoints[name] = { clone = clone, parent = inst.Parent, origName = inst.Name }
	local c, sz = bboxOf(inst)
	return { mode = "save", name = name, of = inst:GetFullName(), size = { r1(sz.X), r1(sz.Y), r1(sz.Z) } }
end

-- rbx_navcheck: PathfindingService walkability report between two points (name or
-- [x,y,z]), with an optional in-editor path visualization. Fills the official gap —
-- character_navigation only DRIVES a char, it doesn't QA whether a layout is navigable.
function handlers.navcheck(args)
	local PFS = game:GetService("PathfindingService")
	local function toV3(t)
		if type(t) == "table" and #t == 3 then return Vector3.new(t[1], t[2], t[3]) end
		local inst = findInst(t)
		if not inst then error("navcheck point not found: " .. tostring(t)) end
		return (bboxOf(inst))
	end
	local from, to = toV3(args.from), toV3(args.to)
	local path = PFS:CreatePath({
		AgentRadius = args.agentRadius or 2,
		AgentHeight = args.agentHeight or 5,
		AgentCanJump = args.agentCanJump ~= false,
		WaypointSpacing = args.waypointSpacing or 4,
	})
	local ok, err = pcall(function() path:ComputeAsync(from, to) end)
	local old = workspace:FindFirstChild("BuildKitNavPath") -- clear any prior viz
	if old then old:Destroy() end
	local res = { from = { r1(from.X), r1(from.Y), r1(from.Z) }, to = { r1(to.X), r1(to.Y), r1(to.Z) } }
	if not ok then res.status = "Error"; res.error = tostring(err); return res end
	local wps = path:GetWaypoints()
	res.status = path.Status.Name
	res.reachable = (path.Status == Enum.PathStatus.Success)
	res.waypointCount = #wps
	local len, jumps = 0, 0
	for i = 2, #wps do len = len + (wps[i].Position - wps[i - 1].Position).Magnitude end
	for _, w in ipairs(wps) do if w.Action == Enum.PathWaypointAction.Jump then jumps = jumps + 1 end end
	res.pathLength, res.jumps = r1(len), jumps
	if args.visualize and #wps > 0 then
		local folder = Instance.new("Folder"); folder.Name = "BuildKitNavPath"; folder.Parent = workspace
		for _, w in ipairs(wps) do
			local m = Instance.new("Part")
			m.Shape = Enum.PartType.Ball; m.Size = Vector3.new(0.6, 0.6, 0.6); m.Position = w.Position
			m.Anchored = true; m.CanCollide = false; m.CanQuery = false; m.Material = Enum.Material.Neon
			m.Color = (w.Action == Enum.PathWaypointAction.Jump) and Color3.fromRGB(255, 170, 0) or Color3.fromRGB(80, 200, 255)
			m.Parent = folder
		end
		res.visualized = "BuildKitNavPath (delete the folder to clear)"
	end
	return res
end

-- rbx_tag: CollectionService tags (gameplay wiring). add/remove (one undo) / list a
-- target's tags / query every instance carrying a tag. Cheaper + multi-agent-safe vs execute_luau.
function handlers.tag(args)
	local CS = game:GetService("CollectionService")
	local mode = args.mode
	if mode == "query" then
		local out = {}
		for _, inst in ipairs(CS:GetTagged(args.tag)) do out[#out + 1] = inst:GetFullName() end
		return { mode = "query", tag = args.tag, count = #out, instances = out }
	end
	local inst = findInst(args.target)
	if not inst then error("tag target not found: " .. tostring(args.target)) end
	if mode == "list" then return { mode = "list", target = inst:GetFullName(), tags = CS:GetTags(inst) } end
	if not args.tag or args.tag == "" then error("tag: need a tag name") end
	return recorded("BuildKit tag " .. tostring(mode), function()
		if mode == "add" then CS:AddTag(inst, args.tag)
		elseif mode == "remove" then CS:RemoveTag(inst, args.tag)
		else error("tag: unknown mode " .. tostring(mode)) end
		return { mode = mode, target = inst:GetFullName(), tag = args.tag, tags = CS:GetTags(inst) }
	end)
end

-- rbx_attr: instance Attributes. set (one undo) / get / list. value coerces JSON
-- primitives; a [x,y,z] array becomes a Vector3. Non-JSON values come back stringified.
-- (the runtime harness's `safe` lives inside RUNTIME_SOURCE, not this scope — attrs are
-- flat scalars/Vector3/Color3, so a one-level stringify is all we need.)
local function attrVal(v)
	local t = typeof(v)
	if t == "number" or t == "string" or t == "boolean" then return v end
	return tostring(v)
end
function handlers.attr(args)
	local inst = findInst(args.target)
	if not inst then error("attr target not found: " .. tostring(args.target)) end
	local mode = args.mode
	if mode == "list" then
		local out = {}
		for k, v in pairs(inst:GetAttributes()) do out[k] = attrVal(v) end
		return { mode = "list", target = inst:GetFullName(), attributes = out }
	end
	if mode == "get" then
		if not args.name or args.name == "" then error("attr get: need a name") end
		return { mode = "get", target = inst:GetFullName(), name = args.name, value = attrVal(inst:GetAttribute(args.name)) }
	end
	if not args.name or args.name == "" then error("attr set: need a name") end
	local v = args.value
	if type(v) == "table" and #v == 3 then v = Vector3.new(v[1], v[2], v[3]) end
	return recorded("BuildKit attr set", function()
		inst:SetAttribute(args.name, v)
		return { mode = "set", target = inst:GetFullName(), name = args.name, value = attrVal(inst:GetAttribute(args.name)) }
	end)
end

-- rbx_diff: compare two trees (each = a checkpoint NAME or a live instance name) and
-- report added/removed/changed (moved/resized/recolored/material/anchored), keyed by
-- path RELATIVE to each root so the root's own name differing doesn't matter.
function handlers.diff(args)
	local function resolveRoot(nm)
		if checkpoints[nm] and checkpoints[nm].clone then return checkpoints[nm].clone, "checkpoint:" .. nm end
		local inst = findInst(nm)
		if inst then return inst, inst:GetFullName() end
		return nil
	end
	local ra, la = resolveRoot(args.a)
	local rb, lb = resolveRoot(args.b)
	if not ra then error("diff: 'a' not found (checkpoint or instance): " .. tostring(args.a)) end
	if not rb then error("diff: 'b' not found (checkpoint or instance): " .. tostring(args.b)) end
	local function sig(root)
		local map = {}
		local function rel(d)
			local parts, cur = {}, d
			while cur and cur ~= root do parts[#parts + 1] = cur.Name; cur = cur.Parent end
			local s = ""
			for i = #parts, 1, -1 do s = s .. "/" .. parts[i] end
			return s == "" and "." or s
		end
		for _, d in ipairs(root:GetDescendants()) do
			local p = { class = d.ClassName }
			if d:IsA("BasePart") then
				p.pos, p.size, p.color, p.material, p.anchored = d.Position, d.Size, d.Color, d.Material.Name, d.Anchored
			end
			map[rel(d)] = p
		end
		return map
	end
	local ma, mb = sig(ra), sig(rb)
	local added, removed, changed = {}, {}, {}
	for k in pairs(mb) do if not ma[k] then added[#added + 1] = k end end
	for k, va in pairs(ma) do
		local vb = mb[k]
		if not vb then removed[#removed + 1] = k
		else
			local f = {}
			if va.class ~= vb.class then f.class = { va.class, vb.class } end
			if va.pos and vb.pos and (va.pos - vb.pos).Magnitude > 0.05 then f.moved = r1((va.pos - vb.pos).Magnitude) end
			if va.size and vb.size and (va.size - vb.size).Magnitude > 0.05 then f.resized = true end
			if va.color and vb.color and va.color ~= vb.color then f.recolored = true end
			if va.material and vb.material and va.material ~= vb.material then f.material = { va.material, vb.material } end
			if va.anchored ~= nil and va.anchored ~= vb.anchored then f.anchored = { va.anchored, vb.anchored } end
			if next(f) then changed[#changed + 1] = { path = k, fields = f } end
		end
	end
	local CAP = 100
	local function cap(t)
		if #t <= CAP then return t end
		local r = {}
		for i = 1, CAP do r[i] = t[i] end
		r[CAP + 1] = "... +" .. (#t - CAP) .. " more"
		return r
	end
	return {
		a = la, b = lb,
		addedCount = #added, removedCount = #removed, changedCount = #changed,
		added = cap(added), removed = cap(removed), changed = cap(changed),
	}
end

-- rbx_optimize: perf/streaming audit (extends rbx_qa to runtime cost). Counts parts,
-- flags Precise-collision MeshParts, unanchored geometry, far-from-origin parts, big
-- models, StreamingEnabled. fix=true lowers Precise->Box CollisionFidelity (one undo).
function handlers.optimize(args)
	local root = findInst(args.target) or workspace
	local parts, meshParts, unanchored, decals, far = 0, 0, 0, 0, 0
	local precise, bigModels = {}, {}
	for _, d in ipairs(root:GetDescendants()) do
		if d:IsA("BasePart") then
			parts = parts + 1
			if not d.Anchored then unanchored = unanchored + 1 end
			if d.Position.Magnitude > 10000 then far = far + 1 end
			if d:IsA("MeshPart") then
				meshParts = meshParts + 1
				-- selene: allow(incorrect_standard_library_use) -- CollisionFidelity.Precise exists in Roblox; selene 0.31's bundled std is stale
				if d.CollisionFidelity == Enum.CollisionFidelity.Precise then precise[#precise + 1] = d end
			end
		elseif d:IsA("Decal") or d:IsA("Texture") then
			decals = decals + 1
		elseif d:IsA("Model") then
			local c = 0
			for _, x in ipairs(d:GetDescendants()) do if x:IsA("BasePart") then c = c + 1 end end
			if c > 500 then bigModels[#bigModels + 1] = d.Name .. " (" .. c .. " parts)" end
		end
	end
	local streaming = workspace.StreamingEnabled
	local warnings = {}
	if #precise > 0 then warnings[#warnings + 1] = #precise .. " MeshParts use Precise CollisionFidelity (expensive; Box/Default suits static props — fix=true lowers them)" end
	if unanchored > 0 then warnings[#warnings + 1] = unanchored .. " unanchored parts (physics cost; anchor static geometry via rbx_edit anchor)" end
	if far > 0 then warnings[#warnings + 1] = far .. " parts >10000 studs from origin (float jitter risk)" end
	if not streaming and parts > 1000 then warnings[#warnings + 1] = "StreamingEnabled OFF with " .. parts .. " parts (enable it for large places to cut client memory)" end
	for _, m in ipairs(bigModels) do warnings[#warnings + 1] = "large model: " .. m end
	local fixed = 0
	if args.fix and #precise > 0 then
		recorded("BuildKit optimize", function()
			for _, mp in ipairs(precise) do mp.CollisionFidelity = Enum.CollisionFidelity.Box; fixed = fixed + 1 end
		end)
	end
	return {
		target = root:GetFullName(), totalParts = parts, meshParts = meshParts, decals = decals,
		unanchored = unanchored, preciseMeshes = #precise, streamingEnabled = streaming,
		warnings = warnings, fixedCollisionFidelity = fixed,
	}
end

-- rbx_style(extract): distill a reference map into raw tallies for src/style.ts.
-- Decision 0.1/0.2: the plugin ONLY walks the scene and collapses parts into tuples
-- keyed on (color, material, shape) — no percentages, no clustering, no mode-finding.
-- All statistics live in the pure-TS layer where vitest can reach it. A 20k-part map
-- collapses to a few hundred tuples here, so the bridge payload stays small.
local function styleRound(v, d)
	return math.round(v * 10 ^ (d or 1)) / 10 ^ (d or 1)
end
function handlers.style_scan(args)
	args = args or {}
	local root
	if args.target then
		root = findInst(args.target)
		if not root then error("style_scan target not found: " .. tostring(args.target)) end
	else
		root = workspace
	end
	local allParts = {}
	for _, part in ipairs(partsOf(root)) do
		-- Terrain inherits BasePart, but its giant synthetic Size/Material are not a
		-- discrete authored part and would dominate both bounds and style weights.
		if not part:IsA("Terrain") then allParts[#allParts + 1] = part end
	end
	local partCount = #allParts
	local sampleLimit = math.clamp(math.floor(tonumber(args.sampleLimit) or 60000), 1, 60000)
	local n = partCount
	local sampled = n > sampleLimit
	local stride = sampled and math.max(1, math.ceil(n / sampleLimit)) or 1
	local collectPaths = args.collectPaths or false

	local tuples = {}
	local tupleIndex = {}
	local scannedParts = 0

	-- Slab candidates for the wall/floor heuristics (decision 0.4): Blocks whose
	-- max/min size >= 4. Cap at 4000 — the modes are stable well before that.
	local slabs = {}
	local slabCount = 0
	local SLAB_CAP = 4000
	local function maybeSlab(d)
		if slabCount >= SLAB_CAP then return end
		local s = d.Size
		local mx = math.max(s.X, s.Y, s.Z)
		local mn = math.min(s.X, s.Y, s.Z)
		if mn <= 0.001 or mx / mn < 4 then return end
		local thinAxis
		if s.X <= s.Y and s.X <= s.Z then
			thinAxis = d.CFrame.RightVector
		elseif s.Y <= s.Z then
			thinAxis = d.CFrame.UpVector
		else
			thinAxis = d.CFrame.LookVector
		end
		local footprintArea
		if s.X <= s.Y and s.X <= s.Z then
			footprintArea = s.Y * s.Z
		elseif s.Y <= s.Z then
			footprintArea = s.X * s.Z
		else
			footprintArea = s.X * s.Y
		end
		slabCount += 1
		slabs[slabCount] = {
			minDim = styleRound(mn),
			-- A wall's thin-axis normal is horizontal; a floor/ceiling normal is vertical.
			isVertical = math.abs(thinAxis.Y) < 0.5,
			centerY = styleRound(d.Position.Y),
			-- Weight by the slab face (the two non-thin local dimensions). This is
			-- rotation-invariant and avoids inflating a diagonal wall to its world AABB.
			footprintArea = styleRound(footprintArea),
		}
	end

	-- Assets: reusable kit — MeshId / texture ids / SurfaceAppearance ColorMaps.
	local meshList, meshMap = {}, {}
	local texList, texMap = {}, {}
	local surfList, surfMap = {}, {}
	local function bumpMesh(id)
		local e = meshMap[id]
		if not e then
			e = { id = id, uses = 0 }
			meshMap[id] = e
			meshList[#meshList + 1] = e
		end
		e.uses += 1
	end
	local function bumpTexture(tex, id)
		local e = texMap[id]
		if not e then
			e = { id = id, uses = 0 }
			if tex:IsA("Texture") then
				local okU, u = pcall(function() return tex.StudsPerTileU end)
				local okV, v = pcall(function() return tex.StudsPerTileV end)
				if okU and type(u) == "number" then e.studsPerTileU = styleRound(u, 2) end
				if okV and type(v) == "number" then e.studsPerTileV = styleRound(v, 2) end
			end
			texMap[id] = e
			texList[#texList + 1] = e
		end
		e.uses += 1
	end
	local function bumpSurface(id)
		local e = surfMap[id]
		if not e then
			e = { colorMap = id, uses = 0 }
			surfMap[id] = e
			surfList[#surfList + 1] = e
		end
		e.uses += 1
	end

	-- Environment: Lighting + children, serialized for VERBATIM re-apply (C.1).
	local LIGHT_PROPS = {
		"ClockTime", "Brightness", "Ambient", "OutdoorAmbient", "ExposureCompensation",
		"FogEnd", "FogColor", "GeographicLatitude", "EnvironmentDiffuseScale", "EnvironmentSpecularScale",
	}
	local ATMO_PROPS = { "Density", "Offset", "Color", "Decay", "Glare", "Haze" }
	local SKY_PROPS = {
		"SkyboxUp", "SkyboxDown", "SkyboxLeft", "SkyboxRight", "SkyboxBack", "SkyboxFront",
		"StarCount", "SunAngularSize", "MoonAngularSize", "SunTextureId", "MoonTextureId",
	}
	local EFFECT_PROPS = {
		ColorCorrectionEffect = { "Saturation", "Contrast", "Brightness", "TintColor" },
		BloomEffect = { "Intensity", "Size", "Threshold" },
		BlurEffect = { "Size" },
		SunRaysEffect = { "Intensity", "Spread" },
		DepthOfFieldEffect = { "FocusDistance", "InFocusRadius", "FarIntensity", "NearIntensity", "FarBlurRadius", "NearBlurRadius" },
	}
	local function ser(v)
		local t = typeof(v)
		if t == "number" then
			return styleRound(v, 3)
		elseif t == "boolean" or t == "string" then
			return v
		elseif t == "Color3" then
			return { math.round(v.R * 255), math.round(v.G * 255), math.round(v.B * 255) }
		elseif t == "Vector3" then
			return { styleRound(v.X, 2), styleRound(v.Y, 2), styleRound(v.Z, 2) }
		elseif t == "EnumItem" then
			return v.Name
		end
		return tostring(v)
	end
	local envWarnings = {}
	local function readProps(inst, props, label)
		local out = {}
		for _, p in ipairs(props) do
			local ok, v = pcall(function() return inst[p] end)
			if ok then
				out[p] = ser(v)
			else
				envWarnings[#envWarnings + 1] = tostring(label or inst.ClassName) .. "." .. p .. " could not be read"
			end
		end
		return out
	end
	-- Reads that failed and therefore are NOT in the profile. Returned to the server so
	-- extract can surface them, rather than letting an absent property read as "unset".
	local function serializeEnvironment()
		local env = {}
		-- Technology (Voxel/ShadowMap/Future) is the single highest-impact property in
		-- the block: Future vs Voxel changes the look more than every other lighting
		-- value combined. If the read fails we must SAY so — silently omitting it means
		-- apply never sets it, the new place keeps its default, and the agent sees a
		-- successful apply over a place that doesn't match the reference.
		local okTech, tech = pcall(function() return Lighting.Technology end)
		if okTech and tech then
			env.technology = tech.Name
		else
			envWarnings[#envWarnings + 1] = "Lighting.Technology could not be read — it is NOT in this profile and apply will leave the target's own lighting technology unchanged (Future vs Voxel is the biggest single visual difference)"
		end
		local lighting = readProps(Lighting, LIGHT_PROPS, "Lighting")
		if next(lighting) then env.lighting = lighting end
		local atmo = Lighting:FindFirstChildOfClass("Atmosphere")
		if atmo then
			local a = readProps(atmo, ATMO_PROPS, "Atmosphere")
			if next(a) then env.atmosphere = a end
		end
		local sky = Lighting:FindFirstChildOfClass("Sky")
		if sky then
			local s = readProps(sky, SKY_PROPS, "Sky")
			if next(s) then env.sky = s end
		end
		local effects = {}
		for _, e in ipairs(Lighting:GetChildren()) do
			local props = EFFECT_PROPS[e.ClassName]
			if props then
				local pr = readProps(e, props, e.ClassName)
				if next(pr) then effects[#effects + 1] = { class = e.ClassName, props = pr } end
			end
		end
		if #effects > 0 then env.effects = effects end
		return env
	end

	-- Terrain: coarse material read — sample the cell grid with a stride so a huge
	-- region never triggers a full voxel dump (GetCells on a region returns every
	-- cell in it, so sub-regions + stride keep both memory and latency bounded).
	local function serializeTerrain()
		local terrain = workspace:FindFirstChildOfClass("Terrain")
		if not terrain then return { materialsPainted = {}, hasWater = false } end
		local okR, region = pcall(function() return terrain.MaxExtents end)
		if not okR or typeof(region) ~= "Region3int16" then return { materialsPainted = {}, hasWater = false } end
		local mn, mx = region.Min, region.Max
		local sx, sy, sz = mx.X - mn.X + 1, mx.Y - mn.Y + 1, mx.Z - mn.Z + 1
		if sx <= 0 or sy <= 0 or sz <= 0 then return { materialsPainted = {}, hasWater = false } end
		local XS, YS, ZS = 8, 2, 8
		local gx = math.max(1, math.ceil(sx / 128))
		local gy = math.max(1, math.ceil(sy / 32))
		local gz = math.max(1, math.ceil(sz / 128))
		local calls = math.ceil(sx / gx) * math.ceil(sy / gy) * math.ceil(sz / gz)
		if calls > 512 then
			local f = math.sqrt(calls / 512)
			gx = math.max(1, math.ceil(gx * f))
			gz = math.max(1, math.ceil(gz * f))
		end
		local counts, hasWater = {}, false
		-- Air/Empty may not exist in every stdlib build; resolve them once, pcall-guarded.
		local skipMats = {}
		for _, matName in ipairs({ "Air", "Empty" }) do
			local okV, v = pcall(function() return Enum.CellMaterial[matName] end)
			if okV and v then skipMats[v] = true end
		end
		for x = mn.X, mx.X, gx do
			for y = mn.Y, mx.Y, gy do
				for z = mn.Z, mx.Z, gz do
					local reg = Region3int16.new(
						Vector3int16.new(x, y, z),
						Vector3int16.new(math.min(x + XS - 1, mx.X), math.min(y + YS - 1, mx.Y), math.min(z + ZS - 1, mx.Z))
					)
					local okC, cells = pcall(function() return terrain:GetCells(reg) end)
					if okC and cells then
						for _, m in ipairs(cells) do
							if not skipMats[m] then
								if m == Enum.CellMaterial.Water then
									hasWater = true
								else
									counts[m.Name] = (counts[m.Name] or 0) + 1
								end
							end
						end
					end
				end
			end
		end
		local mats = {}
		for name in pairs(counts) do mats[#mats + 1] = name end
		table.sort(mats)
		return { materialsPainted = mats, hasWater = hasWater }
	end

	-- Bounds and the population count are exact even when expensive style analysis
	-- is sampled. worldAABB correctly projects rotated part half-extents.
	local bboxMin, bboxMax
	for _, part in ipairs(allParts) do
		local center, half = worldAABB(part)
		local lo, hi = center - half, center + half
		if not bboxMin then
			bboxMin, bboxMax = lo, hi
		else
			bboxMin = Vector3.new(math.min(bboxMin.X, lo.X), math.min(bboxMin.Y, lo.Y), math.min(bboxMin.Z, lo.Z))
			bboxMax = Vector3.new(math.max(bboxMax.X, hi.X), math.max(bboxMax.Y, hi.Y), math.max(bboxMax.Z, hi.Z))
		end
	end
	local openings = {}
	for i = 1, n, stride do
		local d = allParts[i]
		if d then
			scannedParts += 1
			local shape = d.ClassName
			if shape == "Part" then shape = d.Shape.Name end
			local sz = d.Size
			local area = 2 * (sz.X * sz.Y + sz.Y * sz.Z + sz.X * sz.Z)
			local partCol = d.Color
			local r, g, b = math.round(partCol.R * 255), math.round(partCol.G * 255), math.round(partCol.B * 255)
			local mat = d.Material.Name
			local key = string.format("%d,%d,%d|%s|%s", r, g, b, mat, shape)
			local t = tupleIndex[key]
			if not t then
				t = { color = { r, g, b }, material = mat, shape = shape, count = 0, area = 0, sizes = {}, transparency = 0, reflectance = 0 }
				tupleIndex[key] = t
				tuples[#tuples + 1] = t
			end
			t.count += 1
			t.area += area
			t.transparency += d.Transparency
			local okRefl, refl = pcall(function() return d.Reflectance end)
			if okRefl then t.reflectance += refl end
			if #t.sizes < 20 then t.sizes[#t.sizes + 1] = { styleRound(sz.X), styleRound(sz.Y), styleRound(sz.Z) } end
			if collectPaths and t.paths == nil then t.paths = {} end
			if collectPaths and #t.paths < 20 then t.paths[#t.paths + 1] = d:GetFullName() end
			if shape == "Block" then maybeSlab(d) end
			if shape == "MeshPart" then
				local okM, mid = pcall(function() return d.MeshId end)
				if okM and mid and mid ~= "" then bumpMesh(mid) end
			end
			local nameLower = d.Name:lower()
			if string.find(nameLower, "door", 1, true) or string.find(nameLower, "window", 1, true)
				or string.find(nameLower, "frame", 1, true) or string.find(nameLower, "opening", 1, true) then
				openings[#openings + 1] = { name = d.Name, size = { styleRound(sz.X), styleRound(sz.Y), styleRound(sz.Z) } }
			end
			if shape == "MeshPart" or shape == "Wedge" or shape == "Block" or shape == "Ball" or shape == "Cylinder" then
				for _, ch in ipairs(d:GetChildren()) do
					if ch:IsA("Texture") or ch:IsA("Decal") then
						local okT, tid = pcall(function() return ch.Texture end)
						if okT and tid and tid ~= "" then bumpTexture(ch, tid) end
					elseif ch:IsA("SurfaceAppearance") then
						local okS, sid = pcall(function() return ch.ColorMap end)
						if okS and sid and sid ~= "" then bumpSurface(sid) end
					end
				end
			end
		end
	end
	for _, t in ipairs(tuples) do
		t.area = styleRound(t.area)
		t.transparency = styleRound(t.transparency, 3)
		t.reflectance = styleRound(t.reflectance, 3)
	end
	return {
		place = game.Name,
		target = root:GetFullName(),
		partCount = partCount,
		scannedParts = scannedParts,
		sampled = sampled,
		stride = sampled and stride or nil,
		tuples = tuples,
		slabs = slabs,
		openings = openings,
		assets = { meshes = meshList, textures = texList, surfaceAppearances = surfList },
		environment = serializeEnvironment(),
		-- nil when empty: an empty Lua table is ambiguous over JSON ({} vs []), and a
		-- missing key is unambiguous.
		warnings = #envWarnings > 0 and envWarnings or nil,
		terrain = serializeTerrain(),
		bbox = bboxMin
			and { styleRound(bboxMax.X - bboxMin.X), styleRound(bboxMax.Y - bboxMin.Y), styleRound(bboxMax.Z - bboxMin.Z) }
			or { 0, 0, 0 },
	}
end

-- rbx_building_sheet(extract/check): hierarchy-aware construction evidence. Unlike
-- style_scan, this intentionally keeps local positions and assembly ownership because
-- the server needs to infer joins, repeated modules, and construction grammar.
function handlers.building_scan(args)
	args = args or {}
	local root
	if args.target then
		root = findInst(args.target)
		if not root then error("building_scan target not found: " .. tostring(args.target)) end
	else
		root = workspace
	end
	local partLimit = args.partLimit or 5000
	local CollectionService = game:GetService("CollectionService")
	local allParts = partsOf(root)
	local sampled = #allParts > partLimit
	local stride = sampled and math.max(1, math.ceil(#allParts / partLimit)) or 1

	local assemblyInsts = {}
	local assemblySet = {}
	local function addAssembly(inst)
		if assemblySet[inst] then return end
		assemblySet[inst] = true
		assemblyInsts[#assemblyInsts + 1] = inst
	end
	addAssembly(root)
	for _, d in ipairs(root:GetDescendants()) do
		if d:IsA("Model") or d:IsA("Folder") then addAssembly(d) end
	end

	local function relativeDepth(inst)
		local depth = 0
		local cur = inst
		while cur and cur ~= root do
			depth += 1
			cur = cur.Parent
		end
		return depth
	end
	local function pivotOf(inst)
		if inst:IsA("Model") then return inst:GetPivot() end
		local center = bboxOf(inst)
		return CFrame.new(center)
	end
	local function simpleAttributes(inst)
		local out = {}
		local count = 0
		for key, value in pairs(inst:GetAttributes()) do
			local kind = typeof(value)
			if kind == "string" or kind == "number" or kind == "boolean" then
				out[key] = value
				count += 1
				if count >= 20 then break end
			end
		end
		return next(out) and out or nil
	end

	local assemblies = {}
	for _, inst in ipairs(assemblyInsts) do
		local center, size = bboxOf(inst)
		local bboxCenterLocal = pivotOf(inst):PointToObjectSpace(center)
		local partCount = #partsOf(inst)
		local children = {}
		for _, child in ipairs(inst:GetChildren()) do
			if child:IsA("Model") or child:IsA("Folder") then children[#children + 1] = child:GetFullName() end
		end
		local primary
		if inst:IsA("Model") and inst.PrimaryPart then primary = inst.PrimaryPart.Name end
		assemblies[#assemblies + 1] = {
			path = inst:GetFullName(),
			name = inst.Name,
			parent = inst ~= root and inst.Parent and inst.Parent:GetFullName() or nil,
			depth = relativeDepth(inst),
			bbox = { styleRound(size.X, 2), styleRound(size.Y, 2), styleRound(size.Z, 2) },
			bboxCenterLocal = { styleRound(bboxCenterLocal.X, 3), styleRound(bboxCenterLocal.Y, 3), styleRound(bboxCenterLocal.Z, 3) },
			partCount = partCount,
			childAssemblies = children,
			primaryPart = primary,
			attributes = simpleAttributes(inst),
		}
	end

	local samples = {}
	for index = 1, #allParts, stride do
		local part = allParts[index]
		local owner = part.Parent
		while owner and not assemblySet[owner] do owner = owner.Parent end
		owner = owner or root
		local localCf = pivotOf(owner):ToObjectSpace(part.CFrame)
		local rx, ry, rz = localCf:ToOrientation()
		local shape = part.ClassName
		if shape == "Part" then shape = part.Shape.Name end
		samples[#samples + 1] = {
			path = part:GetFullName(),
			name = part.Name,
			assembly = owner:GetFullName(),
			className = part.ClassName,
			shape = shape,
			size = { styleRound(part.Size.X, 2), styleRound(part.Size.Y, 2), styleRound(part.Size.Z, 2) },
			localPosition = { styleRound(localCf.Position.X, 3), styleRound(localCf.Position.Y, 3), styleRound(localCf.Position.Z, 3) },
			localRotation = { styleRound(math.deg(rx), 1), styleRound(math.deg(ry), 1), styleRound(math.deg(rz), 1) },
			anchored = part.Anchored,
			canCollide = part.CanCollide,
			canQuery = part.CanQuery,
			canTouch = part.CanTouch,
			tags = CollectionService:GetTags(part),
			attributes = simpleAttributes(part),
		}
		end
	local warnings = {}
	if sampled then warnings[#warnings + 1] = "part recipes sampled every " .. stride .. " parts; extract narrower targets for complete assembly recipes" end
	local authoredManifest
	local manifestValue = root:GetAttribute("BuildKitSemanticManifest") or root:GetAttribute("SemanticManifest")
	if type(manifestValue) == "string" and manifestValue ~= "" then
		local okManifest, decoded = pcall(function() return HttpService:JSONDecode(manifestValue) end)
		if okManifest and type(decoded) == "table" then authoredManifest = decoded end
	elseif type(manifestValue) == "table" then
		authoredManifest = manifestValue
	end
	local rootAttrs = root:GetAttributes()
	local constructionDefaults
	if tonumber(rootAttrs.BuildKitWallThickness) or tonumber(rootAttrs.BuildKitFloorHeight) or typeof(rootAttrs.BuildKitRoomSize) == "Vector3" then
		constructionDefaults = {}
		if tonumber(rootAttrs.BuildKitWallThickness) then constructionDefaults.wallThickness = tonumber(rootAttrs.BuildKitWallThickness) end
		if tonumber(rootAttrs.BuildKitFloorHeight) then constructionDefaults.floorHeight = tonumber(rootAttrs.BuildKitFloorHeight) end
		if typeof(rootAttrs.BuildKitRoomSize) == "Vector3" then
			local v = rootAttrs.BuildKitRoomSize
			constructionDefaults.roomSize = { v.X, v.Y, v.Z }
		end
	end
	return {
		place = game.Name,
		target = root:GetFullName(),
		partCount = #allParts,
		sampled = sampled,
		stride = sampled and stride or nil,
		assemblies = assemblies,
		parts = samples,
		semanticManifest = authoredManifest,
		constructionDefaults = constructionDefaults,
		warnings = #warnings > 0 and warnings or nil,
	}
end

-- Reconcile persisted map-plan state with what actually exists in Studio. A server
-- restart may forget an in-flight result, but tagged models remain authoritative.
function handlers.plan_scan(args)
	args = args or {}
	local planId = args.planId and tostring(args.planId) or nil
	local results = {}
	for _, inst in ipairs(workspace:GetDescendants()) do
		if inst:IsA("Model") then
			local foundPlan = inst:GetAttribute("BuildKitPlanId")
			if foundPlan and (not planId or tostring(foundPlan) == planId) then
				local center, size = bboxOf(inst)
				local count = 0
				for _, part in ipairs(inst:GetDescendants()) do if part:IsA("BasePart") then count += 1 end end
				results[#results + 1] = {
					path = inst:GetFullName(),
					model = inst.Name,
					planId = tostring(foundPlan),
					planDigest = inst:GetAttribute("BuildKitPlanDigest"),
					stageId = inst:GetAttribute("BuildKitStageId"),
					opId = inst:GetAttribute("BuildKitOpId"),
					batchComplete = inst:GetAttribute("BuildKitBatchComplete") == true,
					structureId = inst:GetAttribute("BuildKitStructureId"),
					structureRotation = {
						inst:GetAttribute("BuildKitStructureRotationX") or 0,
						inst:GetAttribute("BuildKitStructureRotationY") or 0,
						inst:GetAttribute("BuildKitStructureRotationZ") or 0,
					},
					center = { styleRound(center.X, 2), styleRound(center.Y, 2), styleRound(center.Z, 2) },
					size = { styleRound(size.X, 2), styleRound(size.Y, 2), styleRound(size.Z, 2) },
					parts = count,
				}
			end
		end
	end
	return { planId = planId, models = results, count = #results }
end

-- rbx_style(apply): push a pack's environment snapshot onto the current place,
-- VERBATIM (C.1). One undo step; find-or-create Atmosphere/Sky/effects; every
-- property assignment is pcall-guarded so a profile from a NEWER Studio that names
-- a property this client lacks is reported, never silently dropped.
local function envValueOf(propType, val)
	if propType == "Color3" and type(val) == "table" and #val == 3 then
		return Color3.fromRGB(val[1], val[2], val[3])
	elseif propType == "Vector3" and type(val) == "table" and #val == 3 then
		return Vector3.new(val[1], val[2], val[3])
	elseif propType == "number" and type(val) == "number" then
		return val
	elseif propType == "boolean" and type(val) == "boolean" then
		return val
	elseif propType == "string" and type(val) == "string" then
		return val
	end
	return nil
end
function handlers.style_apply_env(args)
	args = args or {}
	local mode = args.mode or "replace"
	if mode ~= "replace" and mode ~= "merge" then
		error("style_apply_env mode must be 'replace' or 'merge'")
	end
	local env = args.profile and args.profile.environment
	if type(env) ~= "table" then
		return { applied = 0, removed = {}, removedCount = 0, skipped = { "no environment block in profile" } }
	end
	local applied, skipped, removed = 0, {}, {}
	local supportedEffects = {
		ColorCorrectionEffect = true,
		BloomEffect = true,
		BlurEffect = true,
		SunRaysEffect = true,
		DepthOfFieldEffect = true,
	}
	local function setProp(inst, prop, val, enumName)
		local okRead, cur = pcall(function() return inst[prop] end)
		local ok = false
		if not okRead then
			skipped[#skipped + 1] = inst.ClassName .. "." .. prop .. " (unsupported/unreadable)"
			return
		end
		if enumName then
			ok = pcall(function()
				local enumValue = Enum[enumName][val]
				if not enumValue then error("unknown enum item") end
				inst[prop] = enumValue
			end)
		else
			local converted = envValueOf(typeof(cur), val)
			if converted == nil then
				ok = false
			else
				ok = pcall(function() inst[prop] = converted end)
			end
		end
		if ok then
			applied += 1
		else
			skipped[#skipped + 1] = inst.ClassName .. "." .. prop .. " (unsupported/unsettable)"
		end
	end
	local function parentToLighting(inst)
		local ok = pcall(function() inst.Parent = Lighting end)
		if not ok then
			skipped[#skipped + 1] = inst.ClassName .. " (could not parent to Lighting)"
			pcall(function() inst:Destroy() end)
			return false
		end
		return true
	end
	local function removeInst(inst)
		local label = inst.ClassName .. ":" .. inst.Name
		local ok = pcall(function() inst:Destroy() end)
		if ok then
			removed[#removed + 1] = label
		else
			skipped[#skipped + 1] = label .. " (could not remove)"
		end
	end
	recorded("BuildKit style apply", function()
		if env.technology and type(env.technology) == "string" then
			setProp(Lighting, "Technology", env.technology, "Technology")
		else
			-- Say it at the point of consumption too: the pack not carrying a Technology
			-- is not the same as the target already matching it, and this is the property
			-- whose absence is most visible in the result.
			skipped[#skipped + 1] = "Technology (not recorded in this pack — target keeps its own; re-extract if the reference was Future)"
		end
		if type(env.lighting) == "table" then
			for prop, val in pairs(env.lighting) do setProp(Lighting, prop, val) end
		end
		local keptAtmosphere, keptSky
		if type(env.atmosphere) == "table" then
			local atmo = Lighting:FindFirstChildOfClass("Atmosphere")
			if not atmo then
				atmo = Instance.new("Atmosphere")
				if not parentToLighting(atmo) then atmo = nil end
			end
			if atmo then
				keptAtmosphere = atmo
				for prop, val in pairs(env.atmosphere) do setProp(atmo, prop, val) end
			end
		end
		if type(env.sky) == "table" then
			local sky = Lighting:FindFirstChildOfClass("Sky")
			if not sky then
				sky = Instance.new("Sky")
				if not parentToLighting(sky) then sky = nil end
			end
			if sky then
				keptSky = sky
				for prop, val in pairs(env.sky) do setProp(sky, prop, val) end
			end
		end
		local effectPools, usedEffects, usedCounts = {}, {}, {}
		for _, child in ipairs(Lighting:GetChildren()) do
			if supportedEffects[child.ClassName] then
				local pool = effectPools[child.ClassName] or {}
				pool[#pool + 1] = child
				effectPools[child.ClassName] = pool
			end
		end
		if type(env.effects) == "table" then
			for _, e in ipairs(env.effects) do
				if type(e) == "table" and type(e.class) == "string" then
					local nextIndex = (usedCounts[e.class] or 0) + 1
					usedCounts[e.class] = nextIndex
					local pool = effectPools[e.class]
					local inst = pool and pool[nextIndex] or nil
					if not inst then
						local okC, created = pcall(function() return Instance.new(e.class) end)
						if not okC or not created then
							skipped[#skipped + 1] = e.class .. " (class not available)"
							continue
						end
						inst = created
						if not parentToLighting(inst) then continue end
					end
					usedEffects[inst] = true
					if type(e.props) == "table" then
						for prop, val in pairs(e.props) do setProp(inst, prop, val) end
					end
				end
			end
		end
		if mode == "replace" then
			for _, child in ipairs(Lighting:GetChildren()) do
				local absentSingleton = (child:IsA("Atmosphere") and child ~= keptAtmosphere)
					or (child:IsA("Sky") and child ~= keptSky)
				local absentEffect = supportedEffects[child.ClassName] and not usedEffects[child]
				if absentSingleton or absentEffect then removeInst(child) end
			end
		end
	end)
	return { applied = applied, mode = mode, removed = removed, removedCount = #removed, skipped = skipped }
end

-- Isolate: hide every BasePart not under `target` by Transparency=1 (NOT
-- reparent-to-nil — a lost restore must never orphan/GC a part) so a capture shows
-- only the object being built. mode='off' restores all isolates.
function handlers.isolate(args)
	if args.mode == "off" then
		local n = 0
		for token, hidden in pairs(cutStore) do
			if string.sub(token, 1, 3) == "iso" then
				for _, e in ipairs(hidden) do
					if e.inst and e.inst.Parent then
						pcall(function()
							e.inst.Transparency = e.transparency
							e.inst:SetAttribute(ATTR.hidden, nil)
						end)
					end
				end
				cutStore[token] = nil
				n += #hidden
			end
		end
		return { mode = "off", restored = n }
	end
	local keep = findInst(args.target)
	if not keep then
		error("target not found: " .. tostring(args.target))
	end
	local keepSet = { [keep] = true }
	for _, d in ipairs(keep:GetDescendants()) do
		keepSet[d] = true
	end
	local a = keep.Parent
	while a and a ~= game do
		keepSet[a] = true
		a = a.Parent
	end
	cutSeq += 1
	local token = "iso" .. cutSeq
	-- Register the token BEFORE mutating (see cutaway) so a throw can't strand parts.
	cutStore[token] = {}
	local hidden = cutStore[token]
	for _, d in ipairs(workspace:GetDescendants()) do
		if d:IsA("BasePart") and not d:IsA("Terrain") and not keepSet[d] then
			local orig = d.Transparency
			if hidePart(d) then
				table.insert(hidden, { inst = d, transparency = orig })
			end
		end
	end
	cutStore[token] = hidden
	return { mode = "on", token = token, hiddenCount = #hidden }
end

-- Annotate: overlay a bbox outline + a "W x H x D" dimension label on the target
-- so the LLM can read scale/extent off the screenshot. mode='off' clears them.
local function clearAnno()
	local doomed = {}
	for _, root in ipairs({ game:GetService("CoreGui"), workspace }) do
		for _, d in ipairs(root:GetDescendants()) do
			if d:GetAttribute("BuildKitAnno") then
				table.insert(doomed, d)
			end
		end
	end
	for _, d in ipairs(doomed) do
		d:Destroy()
	end
	return #doomed
end
function handlers.annotate(args)
	if args.mode == "off" then
		return { mode = "off", cleared = clearAnno() }
	end
	local inst = findInst(args.target)
	if not inst then
		error("target not found: " .. tostring(args.target))
	end
	clearAnno()
	local center, size = bboxOf(inst)
	local coreGui = game:GetService("CoreGui")
	local box = Instance.new("SelectionBox")
	box.Adornee = inst
	box.LineThickness = math.max(0.03, size.Magnitude / 600)
	box.Color3 = Color3.fromRGB(255, 210, 80)
	box.SurfaceTransparency = 1
	box:SetAttribute("BuildKitAnno", true)
	box.Parent = coreGui
	local anchor = Instance.new("Part")
	anchor.Anchored = true
	anchor.CanCollide = false
	anchor.Transparency = 1
	anchor.Size = Vector3.new(0.1, 0.1, 0.1)
	anchor.CFrame = CFrame.new(center + Vector3.new(0, size.Y / 2 + 1, 0))
	anchor:SetAttribute("BuildKitAnno", true)
	anchor.Parent = workspace
	local bb = Instance.new("BillboardGui")
	bb.Adornee = anchor
	bb.Size = UDim2.fromOffset(230, 44)
	bb.AlwaysOnTop = true
	bb:SetAttribute("BuildKitAnno", true)
	local lab = Instance.new("TextLabel")
	lab.Size = UDim2.fromScale(1, 1)
	lab.BackgroundColor3 = Color3.new(0, 0, 0)
	lab.BackgroundTransparency = 0.35
	lab.Font = Enum.Font.GothamBold
	lab.TextSize = 18
	lab.TextColor3 = Color3.fromRGB(255, 210, 80)
	lab.Text = string.format("%.1f x %.1f x %.1f", size.X, size.Y, size.Z)
	lab.Parent = bb
	bb.Parent = coreGui
	return { mode = "on", target = inst.Name, size = { r1(size.X), r1(size.Y), r1(size.Z) } }
end

-- Contrast: recolor a target's parts in an alternating high-contrast flat palette so
-- seams/misalignment/gaps pop in a capture (pair with isolate=true to float it on the
-- sky). Stores originals; mode='off' restores all contrast stashes. Non-destructive.
local CONTRAST_PALETTE = {
	Color3.fromRGB(255, 64, 160), Color3.fromRGB(64, 220, 255), Color3.fromRGB(255, 220, 60),
	Color3.fromRGB(120, 255, 120), Color3.fromRGB(255, 140, 40), Color3.fromRGB(180, 120, 255),
}
function handlers.contrast(args)
	if args.mode == "off" then
		local n = 0
		for token, stash in pairs(cutStore) do
			if string.sub(token, 1, 4) == "cont" then
				for _, e in ipairs(stash) do
					if e.inst and e.inst.Parent then
						pcall(function()
							e.inst.Color = e.color
							e.inst.Material = e.material
							e.inst:SetAttribute(ATTR.contrastColor, nil)
							e.inst:SetAttribute(ATTR.contrastMat, nil)
						end)
					end
				end
				cutStore[token] = nil
				n += #stash
			end
		end
		return { mode = "off", restored = n }
	end
	local inst = findInst(args.target)
	if not inst then
		error("target not found: " .. tostring(args.target))
	end
	cutSeq += 1
	local token = "cont" .. cutSeq
	-- Register the token BEFORE mutating (see cutaway) so a throw can't strand parts.
	cutStore[token] = {}
	local stash = cutStore[token]
	local i = 0
	for _, p in ipairs(partsOf(inst)) do
		local origC, origM = p.Color, p.Material
		if contrastPart(p, CONTRAST_PALETTE[(i % #CONTRAST_PALETTE) + 1]) then
			table.insert(stash, { inst = p, color = origC, material = origM })
		end
		i += 1
	end
	return { mode = "on", token = token, count = #stash }
end

-- LAST RESORT play-mode harness. Inject the Script so it runs during Play. Can't
-- set LoadStringEnabled (not script-accessible) — the user ticks it in Properties.
function handlers.runtime_install()
	local sss = game:GetService("ServerScriptService")
	local existing = sss:FindFirstChild("BuildKitRuntime")
	if existing then
		existing:Destroy()
	end
	local s = Instance.new("Script")
	s.Name = "BuildKitRuntime"
	s.Source = RUNTIME_SOURCE:gsub("__BRIDGE_TOKEN__", BRIDGE_TOKEN)
	s.Parent = sss
	local httpOk = pcall(function()
		game:GetService("HttpService").HttpEnabled = true
	end)
	return {
		installed = true,
		name = "BuildKitRuntime",
		httpEnabled = httpOk,
		hint = "LAST RESORT — prefer official execute_luau(Server/Client). Before Play: tick ServerScriptService.LoadStringEnabled in Properties"
			.. (httpOk and "" or " AND enable HttpService.HttpEnabled (the plugin couldn't set it)")
			.. ". Then start_stop_play, then rbx_run.",
	}
end

function handlers.runtime_remove()
	local sss = game:GetService("ServerScriptService")
	local s = sss:FindFirstChild("BuildKitRuntime")
	local had = s ~= nil
	if s then
		s:Destroy()
	end
	return { removed = had }
end

-- Run several build/edit ops as ONE undo step + one round trip. Each op is
-- { action = "build"|"edit", args = {...} } where args is what that handler takes.
-- Nested recorded() calls participate in the outer recording, so the required
-- outer recording owns the whole batch and any op error cancels it atomically.
local BATCHABLE = { build = true, edit = true }
local function hasMapBuildIdentity(op)
	local a = op and op.args
	return op.action == "build" and type(a) == "table"
		and a.planId ~= nil and a.planDigest ~= nil and a.stageId ~= nil and a.opId ~= nil
end

local function matchesMapBuildIdentity(model, args)
	return model:IsA("Model")
		and tostring(model:GetAttribute("BuildKitPlanId")) == tostring(args.planId)
		and tostring(model:GetAttribute("BuildKitPlanDigest")) == tostring(args.planDigest)
		and tostring(model:GetAttribute("BuildKitStageId")) == tostring(args.stageId)
		and tostring(model:GetAttribute("BuildKitOpId")) == tostring(args.opId)
end

function handlers.batch(args)
	local ops = args.ops or {}
	return requiredRecorded("BuildKit batch (" .. #ops .. ")", function()
		local results = {}
		local trackedBuilds = {}
		for _, op in ipairs(ops) do
			if hasMapBuildIdentity(op) then
				local existing = {}
				for _, inst in ipairs(workspace:GetDescendants()) do
					if matchesMapBuildIdentity(inst, op.args) then existing[inst] = true end
				end
				trackedBuilds[#trackedBuilds + 1] = { args = op.args, existing = existing }
			end
		end
		for i, op in ipairs(ops) do
			local action = op.action
			if not BATCHABLE[action] then
				error("batch op " .. i .. ": action not batchable: " .. tostring(action))
			end
			results[i] = handlers[action](op.args or {})
		end
		-- This durable attestation is part of the same required recording and is
		-- written only after every operation succeeds. A lost bridge result can then
		-- distinguish a fully completed mixed build/edit batch from build tags alone.
		for _, tracked in ipairs(trackedBuilds) do
			for _, inst in ipairs(workspace:GetDescendants()) do
				if not tracked.existing[inst] and matchesMapBuildIdentity(inst, tracked.args) then
					inst:SetAttribute("BuildKitBatchComplete", true)
				end
			end
		end
		return { count = #ops, results = results }
	end)
end

-- Insert a marketplace/toolbox asset by id (InsertService:LoadAsset) so the buildkit
-- doesn't need the official insert_model. Anchors parts, parents + positions + names
-- the result. Fails clearly if the asset isn't loadable (private/not owned).
function handlers.insert(args)
	local assetId = tonumber(args.assetId or args.id)
	if not assetId then error("insert needs a numeric assetId") end
	return recorded("BuildKit insert " .. assetId, function()
		local ok, asset = pcall(function()
			return game:GetService("InsertService"):LoadAsset(assetId)
		end)
		if not ok or not asset then
			error("LoadAsset(" .. assetId .. ") failed (asset must be free or owned by you): " .. tostring(asset))
		end
		local target = (args.parent and workspace:FindFirstChild(args.parent)) or workspace
		local inserted = {}
		for _, child in ipairs(asset:GetChildren()) do
			child.Parent = target
			inserted[#inserted + 1] = child
			if child:IsA("BasePart") then child.Anchored = (args.anchored ~= false) end
			for _, d in ipairs(child:GetDescendants()) do
				if d:IsA("BasePart") then d.Anchored = (args.anchored ~= false) end
			end
		end
		asset:Destroy()
		local first = inserted[1]
		if first then
			if args.name then first.Name = args.name end
			if args.position then
				local p = Vector3.new(args.position[1], args.position[2], args.position[3])
				if first:IsA("Model") then
					first:PivotTo(CFrame.new(p))
				elseif first:IsA("BasePart") then
					first.Position = p
				end
			end
		end
		return { inserted = #inserted, name = first and first.Name or nil }
	end)
end

-- Push disk script source into the DataModel (rbx_sync). Each item is
-- { dmPath = {Service, ...folders, LeafName}, className, source, file }.
-- Missing parent folders are created; an existing leaf of the right class has
-- its Source updated, a wrong-class leaf is replaced (children re-parented).
local SYNC_CLASSES = { Script = true, LocalScript = true, ModuleScript = true }
function handlers.sync(args)
	local items = args.items or {}
	if #items == 0 then error("sync: no items") end
	return recorded("BuildKit Sync", function()
		local Selection = game:GetService("Selection")
		local synced, results = {}, {}
		local created, updated, replaced = 0, 0, 0
		for _, item in ipairs(items) do
			local dmPath = item.dmPath
			if type(dmPath) ~= "table" or #dmPath < 2 then
				error("sync: bad dmPath (need {Service,...,Leaf})")
			end
			local cls = item.className or "ModuleScript"
			if not SYNC_CLASSES[cls] then error("sync: bad className " .. tostring(cls)) end
			local ok, root = pcall(function() return game:GetService(dmPath[1]) end)
			if not ok or not root then error("sync: unknown service '" .. tostring(dmPath[1]) .. "'") end
			-- walk/create intermediate folders
			local parent = root
			for i = 2, #dmPath - 1 do
				local name = dmPath[i]
				local child = parent:FindFirstChild(name)
				if not child then
					child = Instance.new("Folder")
					child.Name = name
					child.Parent = parent
				end
				parent = child
			end
			-- leaf
			local leafName = dmPath[#dmPath]
			local src = item.source or ""
			local existing = parent:FindFirstChild(leafName)
			local inst, action
			-- EXACT class match, NOT :IsA: LocalScript:IsA("Script") is true, so :IsA would
			-- update server source in place onto a LocalScript (wrong run context). ClassName ==
			-- forces a real replace when the script class changes (.luau<->.server<->.client).
			if existing and existing.ClassName == cls then
				existing.Source = src
				inst, action = existing, "updated"
				updated = updated + 1
			elseif existing then
				inst = Instance.new(cls)
				inst.Name = leafName
				inst.Source = src
				-- carry over manual Studio-side state that has no disk source, so a class change
				-- doesn't silently re-enable/untag a script: attributes, tags, Disabled, children.
				for k, v in pairs(existing:GetAttributes()) do inst:SetAttribute(k, v) end
				local CollectionService = game:GetService("CollectionService")
				for _, tag in ipairs(CollectionService:GetTags(existing)) do CollectionService:AddTag(inst, tag) end
				if not inst:IsA("ModuleScript") and not existing:IsA("ModuleScript") then
					pcall(function() inst.Disabled = existing.Disabled end)
				end
				for _, c in ipairs(existing:GetChildren()) do c.Parent = inst end
				inst.Parent = parent
				existing:Destroy()
				action = "replaced"
				replaced = replaced + 1
			else
				inst = Instance.new(cls)
				inst.Name = leafName
				inst.Source = src
				inst.Parent = parent
				action = "created"
				created = created + 1
			end
			synced[#synced + 1] = inst
			results[#results + 1] = { path = inst:GetFullName(), action = action, file = item.file }
		end
		if args.select ~= false and #synced > 0 then
			pcall(function() Selection:Set(synced) end)
		end
		return { items = results, created = created, updated = updated, replaced = replaced }
	end)
end

function handlers.build(spec)
	spec = spec or {}
	-- Tolerate an accidental double-wrap ({spec={kind=...}}) from a client that
	-- nested the payload one level too deep.
	if spec.spec and not spec.kind then
		spec = spec.spec
	end
	if not spec.kind then
		local keys = {}
		for k in pairs(spec) do
			keys[#keys + 1] = tostring(k)
		end
		error("build: missing 'kind' (got nil). spec keys = {" .. table.concat(keys, ", ") .. "}")
	end
	return recorded("BuildKit build " .. tostring(spec.kind), function()
		prepSpec(spec) -- apply era preset + real-proportion default size before building
		buildWarnings = {} -- reset primitive-guard warnings for this build (shared upvalue with makePart)
		local model
		if spec.kind == "room" then
			model = buildRoom(spec)
		elseif spec.kind == "stairs" then
			model = buildStairs(spec)
		elseif spec.kind == "slab" then
			model = buildSlab(spec)
		elseif spec.kind == "cabinet" then
			model = buildCabinet(spec)
		elseif spec.kind == "table" then
			model = buildTable(spec)
		elseif spec.kind == "shelf" then
			model = buildShelf(spec)
		elseif spec.kind == "bed" then
			model = buildBed(spec)
		elseif spec.kind == "chair" then
			model = buildChair(spec)
		elseif spec.kind == "sofa" then
			model = buildSeating(spec, math.max(2, math.floor(spec.seats or 3)))
		elseif spec.kind == "armchair" then
			model = buildSeating(spec, 1)
		elseif spec.kind == "desk" then
			model = buildDesk(spec)
		elseif spec.kind == "nightstand" then
			model = buildNightstand(spec)
		elseif spec.kind == "dresser" then
			model = buildDresser(spec)
		elseif spec.kind == "wardrobe" then
			model = buildWardrobe(spec)
		elseif spec.kind == "fridge" then
			model = buildFridge(spec)
		elseif spec.kind == "stove" then
			model = buildStove(spec)
		elseif spec.kind == "toilet" then
			model = buildToilet(spec)
		elseif spec.kind == "bathtub" then
			model = buildBathtub(spec)
		elseif spec.kind == "prop" then
			model = buildProp(spec)
		elseif spec.kind == "glazing" then
			model = buildGlazing(spec)
		elseif spec.kind == "arcade" then
			model = buildArcade(spec)
		else
			error("unknown build kind: " .. tostring(spec.kind))
		end
		-- opt-in quality pass (csg shell / weathering), then make it parametric
		applyQuality(model, spec)
		tagBuildKit(model, spec)
		watchBuildKit(model)
		local parts = 0
		for _, d in ipairs(model:GetDescendants()) do
			if d:IsA("BasePart") then
				parts += 1
			end
		end
		local bc, bsz = bboxOf(model)
			-- Auto-QA: unless the panel toggle is off, scan the just-built model for
			-- z-fights (auto-nudged), deep overlaps, and unjoined/floating pieces, and
			-- return a compact report so correctness issues always surface.
			local qa = nil
			local autoQA = plugin:GetSetting("bk_autoQA")
			if autoQA == nil then autoQA = true end
			if autoQA and qaScan then
				local ok, r = pcall(qaScan, model, true)
				if ok and type(r) == "table" then
					qa = {
						zfights = #r.zFights,
						fixed = r.fixed,
						seated = r.seated,
						jointTrimmed = r.jointTrimmed,
						unjoined = #r.nearGaps,
						overlaps = #r.deepOverlaps,
						totals = r.totals,
						coverage = r.coverage,
						verificationBlocked = r.verificationBlocked,
						warnings = r.warnings,
					}
				end
			end
			-- D: surface primitive guards (ball-collapse / degenerate) + prop oversize, even if auto-QA off.
			local extra = {}
			for _, w in ipairs(buildWarnings) do extra[#extra + 1] = w end
			if spec.kind == "prop" then
				local md = math.max(bsz.X, bsz.Y, bsz.Z)
				if md > 24 then
					extra[#extra + 1] = string.format("prop is %.0f studs (largest dim) — likely oversized for a prop", md)
				end
			end
			if #extra > 0 then
				qa = qa or { zfights = 0, fixed = 0, seated = 0, unjoined = 0, overlaps = 0, warnings = {} }
				qa.warnings = qa.warnings or {}
				for _, w in ipairs(extra) do
					table.insert(qa.warnings, w)
				end
			end
			return {
				model = model.Name,
				parts = parts,
				center = { r1(bc.X), r1(bc.Y), r1(bc.Z) },
				size = { r1(bsz.X), r1(bsz.Y), r1(bsz.Z) },
				qa = qa,
			}
	end)
end

-- Build a styled ScreenGui: real copy into StarterGui (shows at gameplay), an
-- edit-time preview clone into CoreGui (renders in the edit viewport). Same name
-- replaces both. CoreGui previews are tagged with a BuildKitPreview attribute.
local function clearPreview(coreGui, name)
	local n = 0
	for _, ch in ipairs(coreGui:GetChildren()) do
		local tag = ch:GetAttribute("BuildKitPreview")
		if (name == nil and tag ~= nil) or tag == name then
			ch:Destroy()
			n += 1
		end
	end
	return n
end

function handlers.build_gui(spec)
	if not spec or not spec.root then
		error("build_gui needs a root node")
	end
	-- Validate the camera BEFORE any DataModel mutation: a nil camera must fail here,
	-- not after the GUI is half-installed into StarterGui/CoreGui.
	local cam = camera()
	return recorded("BuildKit GUI " .. tostring(spec.name or "Gui"), function()
	local theme = gmerge(GUI_DEFAULT_THEME, spec.theme or {})
	local name = spec.name or "BuildKitGui"

	local sg = Instance.new("ScreenGui")
	sg.Name = name
	sg.ResetOnSpawn = false
	sg.ZIndexBehavior = Enum.ZIndexBehavior.Sibling
	sg.IgnoreGuiInset = (spec.root.ignoreInset == true)
	sg.Enabled = (spec.enabled ~= false)

	local root = buildNode(spec.root, theme, nil)
	root.Parent = sg

	local starter = game:GetService("StarterGui")
	local old = starter:FindFirstChild(name)
	if old then
		old:Destroy()
	end
	sg.Parent = starter

	local coreGui = game:GetService("CoreGui")
	clearPreview(coreGui, name)
	local preview = sg:Clone()
	preview.Name = name .. "__preview"
	preview.Enabled = true
	preview:SetAttribute("BuildKitPreview", name)
	preview.Parent = coreGui

	local vp = cam.ViewportSize
	return {
		name = name,
		enabled = sg.Enabled,
		instances = #sg:GetDescendants(),
		viewport = { vp.X, vp.Y },
	}
	end)
end

function handlers.gui_preview(args)
	local coreGui = game:GetService("CoreGui")
	local name = args.name
	if args.mode == "off" then
		return { mode = "off", cleared = clearPreview(coreGui, name) }
	end
	local starter = game:GetService("StarterGui")
	local src = starter:FindFirstChild(name)
	if not src then
		error("no ScreenGui named '" .. tostring(name) .. "' in StarterGui")
	end
	clearPreview(coreGui, name)
	local preview = src:Clone()
	preview.Name = name .. "__preview"
	preview.Enabled = true
	preview:SetAttribute("BuildKitPreview", name)
	preview.Parent = coreGui
	local vp = camera().ViewportSize
	return { mode = "on", viewport = { vp.X, vp.Y } }
end

local lightStash = {}
function handlers.set_lighting(args)
	if args.mode == "day" then
		if lightStash.ClockTime == nil then
			lightStash.ClockTime = Lighting.ClockTime
			lightStash.Brightness = Lighting.Brightness
			lightStash.Ambient = Lighting.Ambient
			lightStash.OutdoorAmbient = Lighting.OutdoorAmbient
			lightStash.ExposureCompensation = Lighting.ExposureCompensation
		end
		Lighting.ClockTime = 14
		Lighting.Brightness = 2
		Lighting.Ambient = Color3.fromRGB(120, 120, 120)
		Lighting.OutdoorAmbient = Color3.fromRGB(140, 140, 140)
		Lighting.ExposureCompensation = 0
		return { mode = "day" }
	else
		if lightStash.ClockTime ~= nil then
			Lighting.ClockTime = lightStash.ClockTime
			Lighting.Brightness = lightStash.Brightness
			Lighting.Ambient = lightStash.Ambient
			Lighting.OutdoorAmbient = lightStash.OutdoorAmbient
			Lighting.ExposureCompensation = lightStash.ExposureCompensation
			lightStash = {}
		end
		return { mode = "noir" }
	end
end

-- Restore the user's original lighting if a day-mode stash is still active when the
-- plugin is unloaded/disabled — a session that ends mid-capture otherwise leaves the
-- place stuck in bright "day" lighting with no way to flip it back.
local function restoreLightingIfStashed()
	if lightStash.ClockTime ~= nil then
		pcall(function()
			Lighting.ClockTime = lightStash.ClockTime
			Lighting.Brightness = lightStash.Brightness
			Lighting.Ambient = lightStash.Ambient
			Lighting.OutdoorAmbient = lightStash.OutdoorAmbient
			Lighting.ExposureCompensation = lightStash.ExposureCompensation
		end)
		lightStash = {}
	end
end
pcall(function()
	plugin.Unloading:Connect(restoreLightingIfStashed)
end)

-- ---------- long-poll loop ---------------------------------------------------
-- Optional shared-secret bridge auth: must match the server's BRIDGE_TOKEN (env) or
-- config "bridgeToken". Blank = legacy trust boundary (localhost, any local process).
-- When set, the plugin sends it on every request AND only auto-pushes config after a
-- poll answers X-BuildKit-Auth: ok — so secrets never go to an unverified listener.
-- (BRIDGE_TOKEN itself is declared at the top of the chunk; reqHeaders is scoped here
-- because only the poll loop + settings panel need it.)
local function reqHeaders()
	local h = { ["Content-Type"] = "application/json" }
	if BRIDGE_TOKEN ~= "" then
		h["X-BuildKit-Token"] = BRIDGE_TOKEN
	end
	return h
end

local function post(path, body)
	pcall(function()
		HttpService:RequestAsync({
			Url = BASE .. path,
			Method = "POST",
			Headers = reqHeaders(),
			Body = HttpService:JSONEncode(body),
		})
	end)
end

-- See the runtime harness check above. Missing deadlines remain valid for
-- compatibility with older bridge processes and manually submitted commands.
local function commandIsStale(cmd)
	return type(cmd.deadline) == "number"
		and cmd.deadline <= DateTime.now().UnixTimestampMillis
end

-- Config defaults so the Settings panel is pre-filled and the bridge gets seeded AUTOMATICALLY
-- on first connect — no manual Save needed. plugin:GetSetting overrides these once the user edits.
-- SECURITY: openCloudKey is intentionally BLANK here — never hardcode it. Paste it into the
-- BuildKit Settings panel (it lives only in plugin:SetSetting + the in-memory /config bridge,
-- never in this source, the .rbxmx artifact, or any place/game file).
local CONFIG_FIELDS = { "openCloudKey", "creatorId", "creatorType", "comfyUrl", "hunyuanUrl" }
local CONFIG_DEFAULTS = {
	openCloudKey = "",
	creatorId = "0",
	creatorType = "User",
	comfyUrl = "http://127.0.0.1:8000",
	hunyuanUrl = "",
}
local CONFIG_MODES = { "primitives", "officialGen", "meshRef", "localImport", "autoQA" }
local function cfgGet(k, d)
	local v = plugin:GetSetting("bk_" .. k)
	if v == nil or v == "" then return d end
	return v
end
local function readSavedConfig()
	local cfg = { modes = {} }
	for _, k in ipairs(CONFIG_FIELDS) do
		local v = cfgGet(k, CONFIG_DEFAULTS[k])
		if v ~= nil then cfg[k] = v end
	end
	for _, m in ipairs(CONFIG_MODES) do
		cfg.modes[m] = (plugin:GetSetting("bk_" .. m) ~= false)
	end
	return cfg
end
local configPushed = false
local function pushSavedConfig()
	configPushed = true
	post("/config", readSavedConfig())
end

task.spawn(function()
	local backoff = 1.0
	while true do
		if not RUNNING then
			task.wait(0.5)
			continue
		end
		local ok, res = pcall(function()
			return HttpService:RequestAsync({
				Url = BASE .. "/poll?place=" .. HttpService:UrlEncode(PLACE),
				Method = "GET",
				Headers = reqHeaders(),
			})
		end)
		if ok and res and res.Success then
			backoff = 1.0 -- server answered; reset the failure backoff
			local authed = BRIDGE_TOKEN == "" or tostring(res.Headers and res.Headers["x-buildkit-auth"]) == "ok"
			if authed and not configPushed then
				pushSavedConfig() -- seed the MCP bridge with saved/default creds once it's reachable
			end
			if res.Body and #res.Body > 0 then
				local okd, cmd = pcall(function()
					return HttpService:JSONDecode(res.Body)
				end)
				if okd and cmd and cmd.id then
					if commandIsStale(cmd) then
						post("/result", { id = cmd.id, ok = false, stale = true, error = "plugin command deadline expired before execution" })
					else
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
					end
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
			-- Server down: re-seed config the next time it answers (its in-memory config
			-- died with the process), then back off exponentially to avoid hammering.
			configPushed = false
			task.wait(backoff)
			backoff = math.min(backoff * 2, 10)
		end
	end
end)

-- ---------- toolbar toggle ---------------------------------------------------
local toolbar = plugin:CreateToolbar("BuildKit")
local btn = toolbar:CreateButton("BuildKit", "Toggle BuildKit polling", "")
btn:SetActive(RUNNING)
btn.Click:Connect(function()
	RUNNING = not RUNNING
	btn:SetActive(RUNNING)
	print("[BuildKit] polling " .. (RUNNING and "ON" or "OFF"))
end)

print("[BuildKit] plugin loaded, polling " .. BASE)

-- Self-heal on load: if a previous session died mid-capture (or a tool call failed
-- between hiding parts and restoring them), the parts are still invisible/recolored and
-- their tokens are gone. The attribute stash survives, so sweep it clean now — otherwise
-- the user finds geometry missing with no way to get it back, and saving bakes it in.
do
	local ok, res = pcall(handlers.restore_all)
	if ok and res and (res.shown > 0 or res.recolored > 0) then
		print(("[BuildKit] recovered %d hidden and %d recolored part(s) from a previous session")
			:format(res.shown, res.recolored))
	end
end

-- ---------- settings dock widget --------------------------------------------
-- A dockable panel for connection creds (Open Cloud key, Creator ID, ComfyUI URL,
-- Hunyuan endpoint) + build-mode toggles. Persists locally via plugin:SetSetting and
-- pushes config to the MCP server over the bridge (POST /config) so the server can do
-- Open Cloud mesh uploads + reach ComfyUI. The key never lands in a place file.
local function getS(k, d) local v = plugin:GetSetting("bk_" .. k); if v == nil then return d end return v end
local function setS(k, v) plugin:SetSetting("bk_" .. k, v) end

local okWidget, widget = pcall(function()
	return plugin:CreateDockWidgetPluginGui("BuildKitSettings",
		DockWidgetPluginGuiInfo.new(Enum.InitialDockState.Right, false, false, 340, 580, 300, 460))
end)
if okWidget and widget then
	widget.Title = "BuildKit Settings"
	local root = Instance.new("Frame")
	root.Size = UDim2.fromScale(1, 1); root.BackgroundColor3 = Color3.fromRGB(34, 36, 42); root.BorderSizePixel = 0; root.Parent = widget
	local scroll = Instance.new("ScrollingFrame")
	scroll.Size = UDim2.new(1, -12, 1, -52); scroll.Position = UDim2.fromOffset(6, 6); scroll.BackgroundTransparency = 1
	scroll.BorderSizePixel = 0; scroll.ScrollBarThickness = 6; scroll.CanvasSize = UDim2.new(0, 0, 0, 920); scroll.Parent = root
	local layout = Instance.new("UIListLayout"); layout.Padding = UDim.new(0, 5); layout.SortOrder = Enum.SortOrder.LayoutOrder; layout.Parent = scroll
	local ord = 0
	local function lbl(text, color, h)
		local t = Instance.new("TextLabel")
		t.Size = UDim2.new(1, 0, 0, h or 18); t.BackgroundTransparency = 1; t.Text = text
		t.TextColor3 = color or Color3.fromRGB(210, 212, 218); t.TextXAlignment = Enum.TextXAlignment.Left
		t.Font = Enum.Font.Gotham; t.TextSize = 13; ord = ord + 1; t.LayoutOrder = ord; t.Parent = scroll
		return t
	end
	local boxes = {}
	local function field(key, placeholder)
		lbl(placeholder, Color3.fromRGB(150, 152, 160), 15)
		local b = Instance.new("TextBox")
		b.Size = UDim2.new(1, 0, 0, 26); b.BackgroundColor3 = Color3.fromRGB(24, 26, 30); b.TextColor3 = Color3.fromRGB(230, 232, 238)
		b.Text = tostring(getS(key, CONFIG_DEFAULTS[key] or "")); b.ClearTextOnFocus = false; b.Font = Enum.Font.Code; b.TextSize = 13
		b.TextXAlignment = Enum.TextXAlignment.Left; b.PlaceholderText = placeholder; ord = ord + 1; b.LayoutOrder = ord; b.Parent = scroll
		local pad = Instance.new("UIPadding"); pad.PaddingLeft = UDim.new(0, 6); pad.Parent = b
		boxes[key] = b
	end
	local toggles = {}
	local function toggleBtn(key, label, default)
		local on = getS(key, default)
		local btn2 = Instance.new("TextButton")
		btn2.Size = UDim2.new(1, 0, 0, 26); btn2.Font = Enum.Font.GothamMedium; btn2.TextSize = 13; btn2.AutoButtonColor = false
		btn2.TextXAlignment = Enum.TextXAlignment.Left; ord = ord + 1; btn2.LayoutOrder = ord; btn2.Parent = scroll
		local pad = Instance.new("UIPadding"); pad.PaddingLeft = UDim.new(0, 8); pad.Parent = btn2
		local function paint()
			btn2.BackgroundColor3 = on and Color3.fromRGB(56, 132, 86) or Color3.fromRGB(46, 48, 54)
			btn2.TextColor3 = Color3.fromRGB(235, 237, 242); btn2.Text = (on and "[x]  " or "[  ]  ") .. label
		end
		paint()
		btn2.MouseButton1Click:Connect(function() on = not on; paint() end)
		toggles[key] = function() return on end
	end

	lbl("CONNECTIONS", Color3.fromRGB(120, 200, 255), 22)
	field("openCloudKey", "Open Cloud API key")
	field("creatorId", "Creator ID")
	field("creatorType", "Creator type (User/Group)")
	field("comfyUrl", "ComfyUI server URL (http://ip:8188)")
	field("hunyuanUrl", "Hunyuan3D endpoint (optional)")
	field("bridgeToken", "Bridge token (match server BRIDGE_TOKEN)")
	lbl("BUILD MODES", Color3.fromRGB(120, 200, 255), 22)
	toggleBtn("primitives", "Primitives (lightweight)", true)
	toggleBtn("officialGen", "Official AI gen (mesh/proc)", true)
	toggleBtn("meshRef", "Use meshes as reference", true)
	toggleBtn("localImport", "Local-gen import (ComfyUI+Hunyuan)", false)
	toggleBtn("autoQA", "Auto-QA every build", true)
	lbl("STATUS", Color3.fromRGB(120, 200, 255), 22)
	local statusLbl = lbl("not saved yet", Color3.fromRGB(180, 182, 190), 18)

	local bar = Instance.new("Frame")
	bar.Size = UDim2.new(1, -12, 0, 40); bar.Position = UDim2.new(0, 6, 1, -46); bar.BackgroundTransparency = 1; bar.Parent = root
	local function mkBtn(txt, col, xs)
		local b = Instance.new("TextButton"); b.Size = UDim2.new(0.5, -4, 1, 0); b.Position = UDim2.new(xs, xs > 0 and 4 or 0, 0, 0)
		b.BackgroundColor3 = col; b.TextColor3 = Color3.fromRGB(255, 255, 255); b.Font = Enum.Font.GothamBold; b.TextSize = 14; b.Text = txt; b.Parent = bar
		return b
	end
	local saveBtn = mkBtn("Save", Color3.fromRGB(70, 150, 235), 0)
	local testBtn = mkBtn("Test", Color3.fromRGB(60, 64, 72), 0.5)
	-- bridgeToken is bridge AUTH, matched between server + plugin — it must NOT be pushed
	-- to /config (that would send the secret over the very channel it protects). It lives
	-- only in plugin:SetSetting on each side.
	local LOCAL_ONLY = { bridgeToken = true }
	local function gather()
		local cfg = { modes = {} }
		for k, b in pairs(boxes) do
			if not LOCAL_ONLY[k] then cfg[k] = b.Text end
		end
		for k, getter in pairs(toggles) do cfg.modes[k] = getter() end
		return cfg
	end
	saveBtn.MouseButton1Click:Connect(function()
		for k, b in pairs(boxes) do setS(k, b.Text) end
		for k, getter in pairs(toggles) do setS(k, getter()) end
		post("/config", gather())
		statusLbl.Text = "saved -> local config file (~/.buildkit/config.json)"
		statusLbl.TextColor3 = Color3.fromRGB(120, 220, 140)
	end)
	testBtn.MouseButton1Click:Connect(function()
		post("/config", gather())
		statusLbl.Text = "config sent (check server / Test endpoints)"
		statusLbl.TextColor3 = Color3.fromRGB(220, 200, 120)
	end)

	local setBtn = toolbar:CreateButton("Settings", "BuildKit settings panel", "")
	setBtn.Click:Connect(function() widget.Enabled = not widget.Enabled end)
end

-- ---------- Mesh Cutter (EditableMesh) --------------------------------------
-- Interactive in-Studio mesh editor: drop a draggable plane on a MeshPart, click Cut, and it
-- splits into two CAPPED MeshParts (clean plane-bisect that splits crossing triangles + a flat
-- fill at the cut so the piece has an interior, not a see-through shell). Each cut is one undo
-- step (Ctrl+Z). "Make Openable" turns a two-piece cut into a hinged chest. No Blender, no
-- re-upload — all via AssetService EditableMesh on the mesh already in the place.
do -- own scope so these locals don't count against the main chunk's local budget
local AssetService = game:GetService("AssetService")
local ChangeHistoryService = game:GetService("ChangeHistoryService")
local Selection = game:GetService("Selection")

-- Split mp by a world plane (point + unit normal) into two capped MeshParts. pA = +normal side,
-- pB = -normal side. Each half is re-placed at its own world bbox-centre so the two pieces
-- reassemble exactly where the original sat (Roblox keeps a part's geometry centred on its origin).
local function bisectMeshPart(mp, planePos, planeNormal)
	local src = AssetService:CreateEditableMeshAsync(Content.fromUri(mp.MeshId))
	local emA, emB = AssetService:CreateEditableMesh(), AssetService:CreateEditableMesh()
	local cf = mp.CFrame
	local cap = {}
	local loA, hiA, loB, hiB
	local function acc(p, isA)
		if isA then
			loA = loA and Vector3.new(math.min(loA.X, p.X), math.min(loA.Y, p.Y), math.min(loA.Z, p.Z)) or p
			hiA = hiA and Vector3.new(math.max(hiA.X, p.X), math.max(hiA.Y, p.Y), math.max(hiA.Z, p.Z)) or p
		else
			loB = loB and Vector3.new(math.min(loB.X, p.X), math.min(loB.Y, p.Y), math.min(loB.Z, p.Z)) or p
			hiB = hiB and Vector3.new(math.max(hiB.X, p.X), math.max(hiB.Y, p.Y), math.max(hiB.Z, p.Z)) or p
		end
	end
	local function addTri(em, a, b, c, isA)
		em:AddTriangle(em:AddVertex(a), em:AddVertex(b), em:AddVertex(c))
		acc(a, isA); acc(b, isA); acc(c, isA)
	end
	local function sd(localPos) return (cf:PointToWorldSpace(localPos) - planePos):Dot(planeNormal) end
	for _, f in ipairs(src:GetFaces()) do
		local fv = src:GetFaceVertices(f)
		local p = { src:GetPosition(fv[1]), src:GetPosition(fv[2]), src:GetPosition(fv[3]) }
		local d = { sd(p[1]), sd(p[2]), sd(p[3]) }
		local ab, be = {}, {}
		for i = 1, 3 do if d[i] >= 0 then ab[#ab + 1] = i else be[#be + 1] = i end end
		if #ab == 3 then addTri(emA, p[1], p[2], p[3], true)
		elseif #be == 3 then addTri(emB, p[1], p[2], p[3], false)
		else
			local oneA = (#ab == 1)
			local lone = oneA and ab[1] or be[1]
			local many = oneA and be or ab
			local function it(ia, ib) local t = d[ia] / (d[ia] - d[ib]); return p[ia] + (p[ib] - p[ia]) * t end
			local i1, i2 = it(lone, many[1]), it(lone, many[2])
			cap[#cap + 1] = i1; cap[#cap + 1] = i2
			addTri(oneA and emA or emB, p[lone], i1, i2, oneA)
			addTri(oneA and emB or emA, p[many[1]], p[many[2]], i2, not oneA)
			addTri(oneA and emB or emA, p[many[1]], i2, i1, not oneA)
		end
	end
	if #cap >= 3 then -- flat cap: fan the cut boundary from its centroid (angle-sorted in-plane)
		local cen = Vector3.zero
		for _, q in ipairs(cap) do cen = cen + q end
		cen = cen / #cap
		local nL = cf:VectorToObjectSpace(planeNormal).Unit
		local up = math.abs(nL.Y) < 0.9 and Vector3.yAxis or Vector3.xAxis
		local a1 = up:Cross(nL).Unit
		local a2 = nL:Cross(a1).Unit
		table.sort(cap, function(x, y)
			local dx, dy = x - cen, y - cen
			return math.atan2(dx:Dot(a2), dx:Dot(a1)) < math.atan2(dy:Dot(a2), dy:Dot(a1))
		end)
		for i = 1, #cap do
			local a, b = cap[i], cap[(i % #cap) + 1]
			addTri(emA, cen, a, b, true)
			addTri(emB, cen, b, a, false)
		end
	end
	local pA = AssetService:CreateMeshPartAsync(Content.fromObject(emA))
	local pB = AssetService:CreateMeshPartAsync(Content.fromObject(emB))
	for _, pr in ipairs({ pA, pB }) do
		pr.Anchored = true; pr.Color = mp.Color; pr.Material = mp.Material
		pcall(function() pr.DoubleSided = true end) -- inner shell visible -> reads solid, not see-through
	end
	if loA then pA.CFrame = cf * CFrame.new((loA + hiA) / 2) end
	if loB then pB.CFrame = cf * CFrame.new((loB + hiB) / 2) end
	return pA, pB
end

-- cutter state + helpers
local cutTarget, cutterPart = nil, nil
local function clearCutter() if cutterPart then cutterPart:Destroy() end; cutterPart = nil end
local function spawnCutter(mp)
	clearCutter()
	cutTarget = mp
	local s = mp.Size
	local c = Instance.new("Part")
	c.Name = "MeshCutterPlane"; c.Anchored = true; c.CanCollide = false; c.CanQuery = false
	c.Size = Vector3.new(math.max(s.X, s.Z) * 1.5, 0.05, math.max(s.X, s.Z) * 1.5)
	c.CFrame = CFrame.new(mp.Position) -- horizontal at mesh centre; normal = UpVector (+Y)
	c.Color = Color3.fromRGB(70, 160, 255); c.Material = Enum.Material.Neon; c.Transparency = 0.5
	c.Parent = workspace
	cutterPart = c
	Selection:Set({ c }) -- ready to move/rotate with Studio's tools
end
local function doCut()
	if not (cutTarget and cutTarget.Parent and cutterPart) then return "Select a MeshPart, then Add Cutter, then Cut." end
	local mp, planePos, planeNormal = cutTarget, cutterPart.Position, cutterPart.CFrame.UpVector
	local rec = ChangeHistoryService:TryBeginRecording("BuildKit cut mesh")
	local ok, pA, pB = pcall(bisectMeshPart, mp, planePos, planeNormal)
	if not ok or not (pA and pB) then
		if rec then ChangeHistoryService:FinishRecording(rec, Enum.FinishRecordingOperation.Cancel) end
		return "Cut failed: " .. tostring(pA)
	end
	local model = Instance.new("Model")
	model.Name = mp.Name .. "_Cut"; model.Parent = mp.Parent
	if pA.Position.Y >= pB.Position.Y then pA.Name = "Lid"; pB.Name = "Base" else pA.Name = "Base"; pB.Name = "Lid" end
	pA.Parent = model; pB.Parent = model
	model.PrimaryPart = model:FindFirstChild("Base")
	mp:Destroy(); clearCutter(); cutTarget = nil
	Selection:Set({ model })
	if rec then ChangeHistoryService:FinishRecording(rec, Enum.FinishRecordingOperation.Commit) end
	return "Cut into Base + Lid. (Ctrl+Z to undo.)"
end
local function makeOpenable()
	local sel = Selection:Get()[1]
	local model = sel and (sel:IsA("Model") and sel or sel.Parent)
	if not (model and model:IsA("Model")) then return "Select a cut Model (Base+Lid) first." end
	local lid, base = model:FindFirstChild("Lid"), model:FindFirstChild("Base")
	if not (lid and base) then return "Model needs a Base + Lid — cut it first." end
	if model:FindFirstChild("ChestController") then return "Already openable." end
	local rec = ChangeHistoryService:TryBeginRecording("BuildKit make openable")
	local s = Instance.new("Script"); s.Name = "ChestController"; s.Source = CHEST_LID_SOURCE; s.Parent = model
	if rec then ChangeHistoryService:FinishRecording(rec, Enum.FinishRecordingOperation.Commit) end
	return "Added open/close controller. Press Play, walk up, use the prompt."
end

local cutBtn = toolbar:CreateButton("Mesh Cutter", "Cut a mesh into openable parts", "")
local okCW, cutWidget = pcall(function()
	return plugin:CreateDockWidgetPluginGui("BuildKitMeshCutter",
		DockWidgetPluginGuiInfo.new(Enum.InitialDockState.Right, false, false, 300, 360, 260, 320))
end)
if okCW and cutWidget then
	cutWidget.Title = "BuildKit Mesh Cutter"
	local cr = Instance.new("Frame")
	cr.Size = UDim2.fromScale(1, 1); cr.BackgroundColor3 = Color3.fromRGB(34, 36, 42); cr.BorderSizePixel = 0; cr.Parent = cutWidget
	local cl = Instance.new("UIListLayout"); cl.Padding = UDim.new(0, 8); cl.SortOrder = Enum.SortOrder.LayoutOrder
	cl.HorizontalAlignment = Enum.HorizontalAlignment.Center; cl.Parent = cr
	local cpad = Instance.new("UIPadding"); cpad.PaddingTop = UDim.new(0, 10); cpad.PaddingLeft = UDim.new(0, 10); cpad.PaddingRight = UDim.new(0, 10); cpad.Parent = cr
	local function clbl(text, color, h, sz)
		local t = Instance.new("TextLabel"); t.Size = UDim2.new(1, 0, 0, h or 16); t.BackgroundTransparency = 1
		t.Text = text; t.TextColor3 = color or Color3.fromRGB(205, 207, 214); t.TextWrapped = true
		t.TextXAlignment = Enum.TextXAlignment.Left; t.Font = Enum.Font.Gotham; t.TextSize = sz or 13; t.Parent = cr
		return t
	end
	clbl("MESH CUTTER", Color3.fromRGB(70, 160, 255), 22, 16)
	clbl("Split a generated mesh into openable parts — caps the cut so it isn't see-through.", Color3.fromRGB(160, 162, 170), 34)
	clbl("1  ·  Select a MeshPart in the viewport", Color3.fromRGB(205, 207, 214), 18)
	clbl("2  ·  Add Cutter, then drag / rotate the blue plane to where the cut goes", Color3.fromRGB(205, 207, 214), 34)
	clbl("3  ·  Cut  ·  (optional) Make Openable", Color3.fromRGB(205, 207, 214), 18)
	local cstatus = clbl("ready", Color3.fromRGB(150, 200, 140), 32)
	local function cbtn(text, color)
		local b = Instance.new("TextButton"); b.Size = UDim2.new(1, 0, 0, 34); b.BackgroundColor3 = color
		b.TextColor3 = Color3.fromRGB(255, 255, 255); b.Font = Enum.Font.GothamBold; b.TextSize = 14; b.Text = text
		b.AutoButtonColor = true; b.Parent = cr
		local cc = Instance.new("UICorner"); cc.CornerRadius = UDim.new(0, 6); cc.Parent = b
		return b
	end
	local function run(fn)
		local ok, msg = pcall(fn)
		cstatus.Text = ok and tostring(msg) or ("error: " .. tostring(msg))
		cstatus.TextColor3 = ok and Color3.fromRGB(150, 200, 140) or Color3.fromRGB(230, 130, 120)
	end
	cbtn("Add Cutter to Selected", Color3.fromRGB(60, 110, 180)).MouseButton1Click:Connect(function()
		local sel = Selection:Get()[1]
		if sel and sel:IsA("MeshPart") then spawnCutter(sel); cstatus.Text = "Cutter added — move/rotate it, then Cut."; cstatus.TextColor3 = Color3.fromRGB(150, 200, 140)
		else cstatus.Text = "Select a MeshPart first."; cstatus.TextColor3 = Color3.fromRGB(230, 130, 120) end
	end)
	cbtn("Cut", Color3.fromRGB(70, 150, 235)).MouseButton1Click:Connect(function() run(doCut) end)
	cbtn("Make Openable", Color3.fromRGB(60, 64, 72)).MouseButton1Click:Connect(function() run(makeOpenable) end)
	cbtn("Cancel / Remove Cutter", Color3.fromRGB(60, 64, 72)).MouseButton1Click:Connect(function() clearCutter(); cutTarget = nil; cstatus.Text = "cutter removed" end)
	cutBtn.Click:Connect(function() cutWidget.Enabled = not cutWidget.Enabled end)
end
end -- mesh cutter scope

-- Parametric furniture: watch existing tagged pieces + any added/duplicated later, so
-- editing their attributes (Width/Height/Depth/Color...) rebuilds them in place.
scanBuildKit()
workspace.DescendantAdded:Connect(function(d)
	if d:IsA("Model") then
		task.defer(function()
			if d.Parent and d:GetAttribute("BuildKitKind") then
				watchBuildKit(d)
			end
		end)
	end
end)
qaScan = function(input, doFix)
	-- Handlers pass the complete args table so fit=true is consumed here. The
	-- second form is kept for the build handler's legacy auto-QA call.
	local args = type(input) == "table" and input or { fix = doFix }
	if args.fix == nil then args.fix = doFix == true end
	args.fit = args.fit == true
	local target = type(input) == "table" and findInst(input.target) or input
	local parts = partsOf(target)
	local n = #parts
	local unanchored, unanchoredCount = {}, 0
	for _, p in ipairs(parts) do
		if not p.Anchored then
			unanchoredCount += 1
			if #unanchored < 25 then unanchored[#unanchored + 1] = p:GetFullName() end
		end
	end

	-- Samples stay bounded for bridge payloads; totals below are never capped.
	local SAMPLE_CAP = 25
	local duplicates, deepOverlaps, nearGaps, zFights, fitGaps = {}, {}, {}, {}, {}
	local glazingWarnings, clearanceIntersections, seatErrors = {}, {}, {}
	local zfFix, seats, jointTrims = {}, {}, {}
	local duplicateTotal, deepOverlapTotal, zFightTotal, fitGapTotal = 0, 0, 0, 0
	local AB = {}
	for i = 1, n do
		local c, h = worldAABB(parts[i])
		AB[i] = { c = c, h = h, vol = 8 * h.X * h.Y * h.Z }
	end
	-- Conservative AABB buckets are complete for ordinary overlap QA and expand
	-- only when fit=true. There is intentionally no 1,200-part cutoff.
	local candidates = spatialBroadPhase(parts, AB, args.fit and 0.6 or 0)
	local ov, overlapFailures, overlapFailureTotal = realOverlaps(parts, candidates)
	local exactChecks = #candidates
	local skipped = {}

	local function assemblyId(p)
		local a = p.Parent
		while a and a ~= workspace do
			if a:IsA("Model") then return a end
			a = a.Parent
		end
		return p
	end
	local function slidingModel(p)
		local a = p.Parent
		while a and a ~= workspace do
			if a:IsA("Model") then
				local k = a:GetAttribute("Kind")
				if k == "drawer" or k == "door" then return a end
			end
			a = a.Parent
		end
		return nil
	end

	for _, pair in ipairs(candidates) do
		local a, b = parts[pair.a], parts[pair.b]
		local A, B = AB[pair.a], AB[pair.b]
		local gx = math.min(A.c.X + A.h.X, B.c.X + B.h.X) - math.max(A.c.X - A.h.X, B.c.X - B.h.X)
		local gy = math.min(A.c.Y + A.h.Y, B.c.Y + B.h.Y) - math.max(A.c.Y - A.h.Y, B.c.Y - B.h.Y)
		local gz = math.min(A.c.Z + A.h.Z, B.c.Z + B.h.Z) - math.max(A.c.Z - A.h.Z, B.c.Z - B.h.Z)

		if (a.Position - b.Position).Magnitude < 0.05 and (a.Size - b.Size).Magnitude < 0.05 then
			duplicateTotal += 1
			if #duplicates < SAMPLE_CAP then duplicates[#duplicates + 1] = a:GetFullName() .. " == " .. b:GetFullName() end
		end

		-- fit=true changes behavior by expanding the broad phase to report near
		-- cross-assembly face gaps; false performs ordinary overlap lint only.
		if args.fit and assemblyId(a) ~= assemblyId(b) then
			local sa, sb = slidingModel(a), slidingModel(b)
			local intended = (sa and not b:IsDescendantOf(sa)) or (sb and not a:IsDescendantOf(sb))
			if not intended then
				local GMIN, GMAX, FACE = 0.03, 0.6, 0.5
				local axis, gap
				if gx < -GMIN and gx >= -GMAX and gy > FACE and gz > FACE then axis, gap = "X", -gx
				elseif gy < -GMIN and gy >= -GMAX and gx > FACE and gz > FACE then axis, gap = "Y", -gy
				elseif gz < -GMIN and gz >= -GMAX and gx > FACE and gy > FACE then axis, gap = "Z", -gz end
				if axis then
					fitGapTotal += 1
					if #fitGaps < SAMPLE_CAP then
						fitGaps[#fitGaps + 1] = string.format("%s | %s — %.2f gap on %s (faces nearly meet but don't touch; butt them or close the gap)", a:GetFullName(), b:GetFullName(), gap, axis)
					end
				end
			end
		end

		if ov[a] and ov[a][b] then
			local ox, oy, oz = gx, gy, gz
			if ox > 0 and oy > 0 and oz > 0 then
				local ovol = ox * oy * oz
				local minvol = math.min(A.vol, B.vol)
				if minvol > 0 and ovol > 0.25 * minvol then
					deepOverlapTotal += 1
					if #deepOverlaps < SAMPLE_CAP then
						deepOverlaps[#deepOverlaps + 1] = string.format("%s overlaps %s (%d%%)", a:GetFullName(), b:GetFullName(), math.floor(100 * ovol / minvol))
					end
				end
				local EPS = 0.05
				local zf
				if (math.abs((A.c.X + A.h.X) - (B.c.X + B.h.X)) < EPS or math.abs((A.c.X - A.h.X) - (B.c.X - B.h.X)) < EPS) and oy > 0.15 and oz > 0.15 then zf = "X"
				elseif (math.abs((A.c.Y + A.h.Y) - (B.c.Y + B.h.Y)) < EPS or math.abs((A.c.Y - A.h.Y) - (B.c.Y - B.h.Y)) < EPS) and ox > 0.15 and oz > 0.15 then zf = "Y"
				elseif (math.abs((A.c.Z + A.h.Z) - (B.c.Z + B.h.Z)) < EPS or math.abs((A.c.Z - A.h.Z) - (B.c.Z - B.h.Z)) < EPS) and ox > 0.15 and oy > 0.15 then zf = "Z" end
				if zf then
					zFightTotal += 1
					if #zFights < SAMPLE_CAP then
						zFights[#zFights + 1] = string.format("%s vs %s — coplanar faces on %s (z-fight/flicker; inset ~0.05 or separate)", a:GetFullName(), b:GetFullName(), zf)
					end
					-- Existing arbitrary geometry is lint-only. Only generated-owned
					-- parts can enter an undoable correction queue.
					if args.fix and isGeneratedPart(a) and isGeneratedPart(b) then
						local function plane(h)
							if zf == "X" then return (2 * h.Y) * (2 * h.Z)
							elseif zf == "Y" then return (2 * h.X) * (2 * h.Z)
							else return (2 * h.X) * (2 * h.Y) end
						end
						local pa, pb = plane(A.h), plane(B.h)
						local ratio = (math.max(pa, pb) > 0) and (math.min(pa, pb) / math.max(pa, pb)) or 1
						if ratio >= 0.5 then
							local mover = (pb <= pa) and b or a
							local oh = (mover == b) and A or B
							local mc = axisComponent(mover.Position, zf)
							local oc = axisComponent(oh.c, zf)
							zfFix[#zfFix + 1] = { p = mover, axis = zf, dir = (mc >= oc) and 1 or -1 }
						end
					end
				end
				if args.fix and isGeneratedPart(a) and isGeneratedPart(b) then
					local trim = declaredButtTrim(a, b, A, B)
					if trim then jointTrims[#jointTrims + 1] = trim end
				end
			end
		end
	end

	local gapTotal = assemblyGaps(target, nearGaps, ov, args.fix and seats or nil, seatErrors, jointTrims)
	local glazingSample, glazingTotal = scanGlazing(parts)
	for _, warning in ipairs(glazingSample) do glazingWarnings[#glazingWarnings + 1] = warning end

	-- Protected circulation volumes/routes are represented by model attributes and
	-- checked against tagged/generated fixture geometry. Any exact intersection is
	-- a staged-verification blocker, not a cosmetic warning.
	local protectedParts, protectedOwners = {}, {}
	for _, p in ipairs(parts) do
		local owner = protectedOwner(p)
		if owner then
			protectedParts[#protectedParts + 1] = p
			protectedOwners[owner] = true
		end
	end
	local clearanceTotal, clearanceFailureTotal, clearanceFailures = 0, 0, {}
	if #protectedParts > 0 then
		local protectedSet = {}
		for _, p in ipairs(protectedParts) do protectedSet[p] = true end
		for _, pair in ipairs(candidates) do
			local a, b = parts[pair.a], parts[pair.b]
			local aProtected, bProtected = protectedSet[a] == true, protectedSet[b] == true
			local fixture = (aProtected and fixturePart(b) and b) or (bProtected and fixturePart(a) and a)
			local volume = aProtected and a or (bProtected and b or nil)
			if volume and fixture then
				local status, intersects, err = exactOverlapPair(volume, fixture)
				if status == "failed" then
					clearanceFailureTotal += 1
					if #clearanceFailures < SAMPLE_CAP then
						clearanceFailures[#clearanceFailures + 1] = { volume = volume:GetFullName(), fixture = fixture:GetFullName(), error = err }
					end
				elseif intersects then
					clearanceTotal += 1
					if #clearanceIntersections < SAMPLE_CAP then
						clearanceIntersections[#clearanceIntersections + 1] = string.format("%s intersects protected circulation %s", fixture:GetFullName(), volume:GetFullName())
					end
				end
			end
		end
	end

	local zFixed, zFixSkipped = 0, false
	if args.fix and #zfFix > 0 and #zfFix <= 12 then
		recorded("BuildKit qa fix generated z-fights", function()
			local done = {}
			for _, f in ipairs(zfFix) do
				if f.p and f.p.Parent and not done[f.p] then
					done[f.p] = true
					local off = 0.06 * f.dir
					f.p.CFrame = f.p.CFrame + Vector3.new(f.axis == "X" and off or 0, f.axis == "Y" and off or 0, f.axis == "Z" and off or 0)
					zFixed += 1
				end
			end
		end)
	elseif args.fix and #zfFix > 12 then
		zFixSkipped = true
	end
	local seated = 0
	if args.fix and #seats > 0 then
		recorded("BuildKit qa seat generated parts", function()
			for _, s in ipairs(seats) do
				if s.part and s.part.Parent and s.move.Magnitude > 0.001 then
					s.part.CFrame = s.part.CFrame + s.move
					seated += 1
				end
			end
		end)
	end
	local jointTrimmed = 0
	if args.fix and #jointTrims > 0 then
		recorded("BuildKit qa trim generated butt joints", function()
			local done = {}
			for _, trim in ipairs(jointTrims) do
				local p = trim.part
				if p and p.Parent and not done[p] then
					done[p] = true
					local off = trim.amount * trim.direction
					p.CFrame = p.CFrame + Vector3.new(trim.axis == "X" and off or 0, trim.axis == "Y" and off or 0, trim.axis == "Z" and off or 0)
					jointTrimmed += 1
				end
			end
		end)
	end

	local center, size = bboxOf(target)
	local clearanceBlocked = clearanceTotal > 0
	local overlapIncomplete = overlapFailureTotal > 0
	if overlapIncomplete then
		local reason = "GetPartsInPart failed for " .. tostring(overlapFailureTotal) .. " candidate pair(s)"
		for _, category in ipairs({ "deepOverlaps", "zFights", "nearGaps" }) do
			skipped[#skipped + 1] = { category = category, count = overlapFailureTotal, reason = reason }
		end
	end
	if clearanceFailureTotal > 0 then
		skipped[#skipped + 1] = { category = "clearance", count = clearanceFailureTotal, reason = "GetPartsInPart failed while checking protected circulation intersections" }
	end
	local coverage = {
		complete = #skipped == 0,
		scannedParts = n,
		broadPhase = "conservative-aabb-buckets",
		candidatePairs = #candidates,
		exactCandidateChecks = exactChecks,
		sampleCap = SAMPLE_CAP,
		categories = {
			unanchored = { complete = true, total = unanchoredCount },
			duplicates = { complete = true, total = duplicateTotal },
			deepOverlaps = { complete = not overlapIncomplete, total = deepOverlapTotal, failures = overlapFailureTotal, skipped = overlapFailureTotal },
			nearGaps = { complete = not overlapIncomplete, total = gapTotal, failures = overlapFailureTotal, skipped = overlapFailureTotal },
			zFights = { complete = not overlapIncomplete, total = zFightTotal, failures = overlapFailureTotal, skipped = overlapFailureTotal },
			fitGaps = { enabled = args.fit, complete = true, total = fitGapTotal },
			glazing = { complete = true, total = glazingTotal },
			clearance = { complete = clearanceFailureTotal == 0, total = clearanceTotal, failures = clearanceFailureTotal, skipped = clearanceFailureTotal },
		},
		exactGeometry = { complete = overlapFailureTotal == 0 and clearanceFailureTotal == 0, failures = overlapFailureTotal + clearanceFailureTotal },
		skipped = skipped,
	}
	local totals = {
		unanchored = unanchoredCount, duplicates = duplicateTotal, deepOverlaps = deepOverlapTotal,
		nearGaps = gapTotal, zFights = zFightTotal, fitGaps = fitGapTotal,
		glazingWarnings = glazingTotal, clearanceIntersections = clearanceTotal,
		seatErrors = #seatErrors, jointTrims = #jointTrims,
		exactFailures = overlapFailureTotal + clearanceFailureTotal,
	}
	local warnings = {}
	if n > 1000 then warnings[#warnings + 1] = string.format("high part count: %d (complete spatial QA scan)", n) end
	if unanchoredCount > 0 then warnings[#warnings + 1] = string.format("%d unanchored part(s)", unanchoredCount) end
	if duplicateTotal > 0 then warnings[#warnings + 1] = string.format("%d duplicate-placement pair(s)", duplicateTotal) end
	if deepOverlapTotal > 0 then warnings[#warnings + 1] = string.format("%d deep-overlap pair(s)", deepOverlapTotal) end
	if gapTotal > 0 then warnings[#warnings + 1] = string.format("%d assembly(ies) with unjoined pieces (gap inside a model)", gapTotal) end
	if zFightTotal > 0 then warnings[#warnings + 1] = string.format("%d coplanar/overlapping surface pair(s) — z-fight FLICKER risk", zFightTotal) end
	if fitGapTotal > 0 then warnings[#warnings + 1] = string.format("%d fit-gap(s) — cross-assembly faces nearly meet but leave a slot", fitGapTotal) end
	if glazingTotal > 0 then warnings[#warnings + 1] = string.format("%d untagged Material.Glass part(s) — declare role='glazing'; collision/query/touch policy unchanged", glazingTotal) end
	if #seatErrors > 0 then warnings[#warnings + 1] = string.format("%d declared seating correction(s) exceed the safe threshold; manual placement required", #seatErrors) end
	if jointTrimmed > 0 then warnings[#warnings + 1] = string.format("fix: trimmed/separated %d generated butt-joint(s)", jointTrimmed) end
	if zFixed > 0 then warnings[#warnings + 1] = string.format("fix: nudged %d generated z-fighting part(s) 0.06 apart (re-run rbx_qa to confirm)", zFixed) end
	if seated > 0 then warnings[#warnings + 1] = string.format("fix: seated %d generated part(s) (re-run rbx_qa to confirm)", seated) end
	if zFixSkipped then warnings[#warnings + 1] = string.format("fix skipped: %d generated z-fight correction(s) exceeded the undoable batch cap of 12", #zfFix) end
	if overlapFailureTotal > 0 then warnings[#warnings + 1] = string.format("QA incomplete: %d exact overlap query(ies) failed", overlapFailureTotal) end
	if clearanceFailureTotal > 0 then warnings[#warnings + 1] = string.format("QA incomplete: %d protected-circulation exact query(ies) failed", clearanceFailureTotal) end
	if clearanceBlocked then warnings[#warnings + 1] = string.format("staged verification blocked: %d tagged/generated fixture intersection(s) in protected circulation", clearanceTotal) end
	if not coverage.complete then warnings[#warnings + 1] = "QA incomplete: one or more categories were skipped" end

	local issueTotal = unanchoredCount + duplicateTotal + deepOverlapTotal + gapTotal + zFightTotal + fitGapTotal + glazingTotal + #seatErrors + clearanceTotal
	return {
		target = target.Name, parts = n,
		bbox = { center = { center.X, center.Y, center.Z }, size = { size.X, size.Y, size.Z } },
		unanchored = { count = unanchoredCount, sample = unanchored },
		duplicates = duplicates, deepOverlaps = deepOverlaps, nearGaps = nearGaps, zFights = zFights, fitGaps = fitGaps,
		glazingWarnings = glazingWarnings, clearanceIntersections = clearanceIntersections,
		overlapFailures = overlapFailures, clearanceFailures = clearanceFailures,
		seatingErrors = seatErrors, jointTrims = jointTrims,
		fixes = { zFights = { requested = #zfFix, applied = zFixed, skipped = zFixSkipped, cap = 12 } },
		totals = totals, coverage = coverage, completeness = coverage.complete,
		verificationBlocked = clearanceBlocked, verificationBlockers = clearanceIntersections,
		fixed = zFixed, seated = seated, jointTrimmed = jointTrimmed,
		clean = issueTotal == 0 and coverage.complete,
		warnings = warnings,
	}
end
