--!nocheck
--#region imports (generated — do not hand-edit)
local plugin = require(script.Parent.Ctx).plugin
local Core = require(script.Parent.Core)
local BASE = Core.BASE
local handlers = require(script.Parent.Handlers).handlers
local watchBuildKit = require(script.Parent.Parametric).watchBuildKit
local scanBuildKit = require(script.Parent.Parametric).scanBuildKit
--#endregion

-- ---------- toolbar toggle ---------------------------------------------------
-- Editing stays in the browser; Photobooth only sends a read-only selection snapshot.
local toolbar = plugin:CreateToolbar("BuildKit")
local btn = toolbar:CreateButton("BuildKit", "Toggle BuildKit connection", "")
btn:SetActive(Core.RUNNING)
btn.Click:Connect(function()
	Core.RUNNING = not Core.RUNNING
	btn:SetActive(Core.RUNNING)
	print("[BuildKit] connection " .. (Core.RUNNING and "ON" or "OFF"))
end)

local selection = game:GetService("Selection")
local photoButton = toolbar:CreateButton("Photobooth", "Copy selected models into BuildKit Photobooth", "", "Photobooth")
photoButton.ClickableWhenViewportHidden = true
local photo = plugin:CreateDockWidgetPluginGui("BuildKitPhotobooth", DockWidgetPluginGuiInfo.new(Enum.InitialDockState.Float, false, false, 340, 320, 260, 220))
photo.Title = "BuildKit / Photobooth"
local background = Instance.new("Frame")
background.Size = UDim2.fromScale(1, 1)
background.BackgroundColor3 = Color3.fromRGB(19, 23, 35)
background.Parent = photo
local list = Instance.new("ScrollingFrame")
list.Position = UDim2.fromOffset(12, 12)
list.Size = UDim2.new(1, -24, 1, -92)
list.BackgroundTransparency = 1
list.BorderSizePixel = 0
list.AutomaticCanvasSize = Enum.AutomaticSize.Y
list.CanvasSize = UDim2.new()
list.ScrollBarThickness = 5
list.Parent = background
local names = Instance.new("TextLabel")
names.Size = UDim2.new(1, -10, 0, 0)
names.AutomaticSize = Enum.AutomaticSize.Y
names.BackgroundTransparency = 1
names.TextColor3 = Color3.fromRGB(201, 215, 237)
names.TextSize = 14
names.TextWrapped = true
names.TextXAlignment = Enum.TextXAlignment.Left
names.TextYAlignment = Enum.TextYAlignment.Top
names.Parent = list
local send = Instance.new("TextButton")
send.Position = UDim2.new(0, 12, 1, -68)
send.Size = UDim2.new(1, -24, 0, 34)
send.Text = "Send copies to Photobooth"
send.BackgroundColor3 = Color3.fromRGB(45, 68, 99)
send.TextColor3 = Color3.fromRGB(228, 237, 250)
send.Parent = background
local message = Instance.new("TextLabel")
message.Position = UDim2.new(0, 12, 1, -30)
message.Size = UDim2.new(1, -24, 0, 26)
message.BackgroundTransparency = 1
message.TextColor3 = names.TextColor3
message.TextSize = 12
message.TextWrapped = true
message.Text = "Originals stay untouched."
message.Parent = background
local function photoRoots()
	local selected, roots = selection:Get(), {}
	for _, item in ipairs(selected) do
		if (item:IsA("Model") or item:IsA("BasePart")) and item:IsDescendantOf(workspace) and not item:IsA("Terrain") then
			local nested = false
			for _, other in ipairs(selected) do if other ~= item and (other:IsA("Model") or other:IsA("BasePart")) and item:IsDescendantOf(other) then nested = true; break end end
			if not nested then table.insert(roots, item) end
		end
	end
	return roots
end
local busy = false
local function refreshPhoto()
	local roots, lines = photoRoots(), {}
	for _, item in ipairs(roots) do table.insert(lines, item.Name) end
	names.Text = #roots > 0 and ("Selected models (%d)\n\n%s"):format(#roots, table.concat(lines, "\n")) or "Select models or parts in Studio.\n\nEach selection becomes an isolated Photobooth model."
	send.Active = not busy and #roots > 0 and #roots <= 100
	send.AutoButtonColor = send.Active
end
photoButton.Click:Connect(function() photo.Enabled = not photo.Enabled; refreshPhoto() end)
photo:GetPropertyChangedSignal("Enabled"):Connect(function() photoButton:SetActive(photo.Enabled) end)
photoButton:SetActive(photo.Enabled)
selection.SelectionChanged:Connect(refreshPhoto)
send.Activated:Connect(function()
	local roots = photoRoots()
	if busy or #roots == 0 or #roots > 100 then return end
	busy = true; message.Text = "Sending copies..."; refreshPhoto()
	local ok, err = pcall(function()
		local models, total = {}, 0
		for _, item in ipairs(roots) do
			local dump = require(script.Parent.Geometry).sceneDump(item, 20000, nil, true)
			assert(not dump.truncated and #dump.parts > 0, "Selection is empty or exceeds 20000 parts")
			total += #dump.parts; assert(total <= 20000, "Selection exceeds 20000 parts")
			table.insert(models, { id = Core.HttpService:GenerateGUID(false), name = item.Name, pivot = { item:GetPivot():GetComponents() }, parts = dump.parts })
		end
		local headers = { ["Content-Type"] = "application/json" }
		if Core.BRIDGE_TOKEN ~= "" then headers["X-BuildKit-Token"] = Core.BRIDGE_TOKEN end
		local response = Core.HttpService:RequestAsync({ Url = BASE .. "/photobooth", Method = "POST", Headers = headers,
			Body = Core.HttpService:JSONEncode({ place = game.Name, dump = { parts = {}, models = models } }) })
		assert(response.Success, "BuildKit rejected the copy: " .. tostring(response.StatusCode))
	end)
	busy = false; message.Text = ok and "Sent. Open Photobooth in BuildKit." or tostring(err); refreshPhoto()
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

--#region exports (generated — do not hand-edit)
return { toolbar = toolbar }
--#endregion
