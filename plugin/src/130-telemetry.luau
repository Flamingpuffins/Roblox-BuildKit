--!nocheck
-- Test-session telemetry. Settings persist in Studio, but collection is only
-- enabled while Studio is actually running a Play/Run test session.
local plugin = require(script.Parent.Ctx).plugin
local Core = require(script.Parent.Core)
local handlers = require(script.Parent.Handlers).handlers
local HttpService = Core.HttpService
local RunService = game:GetService("RunService")
local Stats = game:GetService("Stats")

local Telemetry = {}
local running, sessionId, count = false, nil, 0
local interval, maxSamples = 2, 1800
local timings, eventConnection, eventObject = {}, nil, nil
local generation, exhausted, wasRuntime = 0, false, false

local function inTestRuntime() return RunService:IsStudio() and RunService:IsRunning() end
local function headers()
	local h = { ["Content-Type"] = "application/json" }
	if Core.BRIDGE_TOKEN ~= "" then h["X-BuildKit-Token"] = Core.BRIDGE_TOKEN end
	return h
end
local function post(record)
	return pcall(function() HttpService:RequestAsync({ Url = Core.BASE .. "/telemetry/ingest", Method = "POST", Headers = headers(), Body = HttpService:JSONEncode(record) }) end)
end
local function number(name)
	local ok, value = pcall(function() return Stats[name] end)
	return ok and type(value) == "number" and value == value and value < math.huge and value > -math.huge and value or nil
end
local function totalMemory()
	local ok, value = pcall(function() return Stats:GetTotalMemoryUsageMb() end)
	return ok and type(value) == "number" and value == value and value < math.huge and value > -math.huge and value or nil
end
local function memoryCategories()
	local ok, enabled = pcall(function() return Stats.MemoryTrackingEnabled end)
	if not ok or not enabled then return nil end
	local okRaw, raw = pcall(function() return Stats:GetMemoryUsageMbAllCategories() end)
	if not okRaw or type(raw) ~= "table" then return nil end
	local result = {}
	for key, value in pairs(raw) do if type(key) == "string" and type(value) == "number" and value == value and value < math.huge and value > -math.huge then result[key] = value end end
	return next(result) and result or nil
end
local function clampInterval(value) return math.clamp(tonumber(value) or 2, 0.25, 60) end
local function clampSamples(value) return math.clamp(math.floor(tonumber(value) or 1800), 1, 100000) end
local function sample()
	if not running or not inTestRuntime() then return end
	local record = { kind = "perf", sessionId = sessionId, testSession = true, ts = DateTime.now():ToIsoDate(), stats = {
		FrameTime = number("FrameTime"), HeartbeatTime = number("HeartbeatTime"), PhysicsStepTime = number("PhysicsStepTime"),
		RenderCPUFrameTime = number("RenderCPUFrameTime"), RenderGPUFrameTime = number("RenderGPUFrameTime"), InstanceCount = number("InstanceCount"), totalMemoryMb = totalMemory(),
		DataReceiveKbps = number("DataReceiveKbps"), DataSendKbps = number("DataSendKbps"), PhysicsReceiveKbps = number("PhysicsReceiveKbps"), PhysicsSendKbps = number("PhysicsSendKbps"),
	}, memoryCategories = memoryCategories() }
	if next(timings) then record.timings = timings; timings = {} end
	post(record); count += 1
	if count >= maxSamples then exhausted, running = true, false end
end
local function status()
	return { enabled = plugin:GetSetting("bk_telemetryEnabled") == true, intervalSeconds = interval, maxSamples = maxSamples, running = running, sessionId = sessionId, samples = count, testRuntime = inTestRuntime() }
end
local function ensureAnalyticsEvent()
	if not inTestRuntime() or plugin:GetSetting("bk_telemetryEnabled") ~= true or not running then
		if eventConnection then eventConnection:Disconnect(); eventConnection = nil end
		eventObject = nil
		return nil
	end
	local server = game:GetService("ServerScriptService")
	local found = server:FindFirstChild("BuildKitAnalytics")
	if found and not found:IsA("BindableEvent") then return nil end
	if not found then found = Instance.new("BindableEvent"); found.Name = "BuildKitAnalytics"; found.Parent = server end
	if eventObject ~= found then
		if eventConnection then eventConnection:Disconnect() end
		eventObject = found
		eventConnection = found.Event:Connect(function(kind, data) if running and type(kind) == "string" then Telemetry.event(kind, data) end end)
	end
	return found
end
function Telemetry.start(options)
	options = options or {}
	if options.enabled ~= true or running or not inTestRuntime() then return false end
	interval, maxSamples = clampInterval(options.intervalSeconds or interval), clampSamples(options.maxSamples or maxSamples)
	sessionId, count, running, exhausted, generation = tostring(options.sessionId or HttpService:GenerateGUID(false)), 0, true, false, generation + 1
	ensureAnalyticsEvent()
	local myGeneration = generation
	task.spawn(function()
		local elapsed = 0
		while running and generation == myGeneration do elapsed += RunService.Heartbeat:Wait(); if elapsed >= interval then elapsed -= interval; sample() end end
	end)
	return sessionId
end
function Telemetry.stop() running = false; generation += 1; return sessionId, count end
function Telemetry.event(name, data)
	if not running or not inTestRuntime() or type(name) ~= "string" or #name == 0 or #name > 128 then return false end
	post({ kind = "event", sessionId = sessionId, testSession = true, ts = DateTime.now():ToIsoDate(), name = name, data = data }); return true
end
function Telemetry.profile(name, callback)
	if type(callback) ~= "function" then error("Telemetry.profile needs a callback") end
	debug.profilebegin(tostring(name))
	local started = os.clock()
	local packed = table.pack(pcall(callback))
	debug.profileend()
	if running and type(name) == "string" then timings[name] = (timings[name] or 0) + (os.clock() - started) * 1000 end
	if not packed[1] then error(packed[2]) end
	return table.unpack(packed, 2, packed.n)
end
local function configure(args)
	args = args or {}
	if args.enabled ~= nil and type(args.enabled) ~= "boolean" then error("telemetry enabled must be boolean") end
	local wasEnabled = plugin:GetSetting("bk_telemetryEnabled") == true
	if args.intervalSeconds ~= nil then interval = clampInterval(args.intervalSeconds); plugin:SetSetting("bk_telemetryIntervalSeconds", interval) end
	if args.maxSamples ~= nil then maxSamples = clampSamples(args.maxSamples); plugin:SetSetting("bk_telemetryMaxSamples", maxSamples) end
	if args.enabled ~= nil then plugin:SetSetting("bk_telemetryEnabled", args.enabled); if args.enabled and not wasEnabled then exhausted = false end end
	if plugin:GetSetting("bk_telemetryEnabled") ~= true and running then Telemetry.stop() end
	return status()
end
interval, maxSamples = clampInterval(plugin:GetSetting("bk_telemetryIntervalSeconds")), clampSamples(plugin:GetSetting("bk_telemetryMaxSamples"))
handlers.telemetry = function(args)
	args = args or {}; local action = tostring(args.action or args.mode or ((args.enabled ~= nil or args.intervalSeconds ~= nil or args.maxSamples ~= nil) and "configure" or "status"))
	if action == "status" or args.readOnly == true then return status() end
	if action == "configure" or action == "set" then return configure(args) end
	error("unknown telemetry action: " .. action)
end
task.spawn(function()
	while true do
		local runtime = inTestRuntime()
		if runtime then
			if plugin:GetSetting("bk_telemetryEnabled") == true and not running and not exhausted then Telemetry.start({ enabled = true, intervalSeconds = interval, maxSamples = maxSamples })
			elseif plugin:GetSetting("bk_telemetryEnabled") ~= true and running then Telemetry.stop() end
		elseif wasRuntime then
			if running then Telemetry.stop() end
			exhausted = false
		end
		wasRuntime = runtime
		RunService.Heartbeat:Wait()
	end
end)
return Telemetry
