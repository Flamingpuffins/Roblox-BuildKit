--!nocheck
--#region imports (generated — do not hand-edit)
local plugin = require(script.Parent.Ctx).plugin
local Core = require(script.Parent.Core)
local BASE = Core.BASE
local handlers = require(script.Parent.Handlers).handlers
local watchBuildKit = require(script.Parent.Parametric).watchBuildKit
local scanBuildKit = require(script.Parent.Parametric).scanBuildKit
local Library = require(script.Parent.Library)
local Forge = require(script.Parent.Forge)
--#endregion

-- ---------- toolbar toggle ---------------------------------------------------
-- Editing stays in the browser; Forge only sends a read-only selection snapshot.
local toolbar = plugin:CreateToolbar("BuildKit")
-- Stable, namespaced IDs keep our controls distinct in Studio's saved ribbon.
local btn = toolbar:CreateButton("BuildKit.Connection", "Toggle BuildKit connection", "rbxassetid://83960267361652", "BuildKit")
btn.Name = "BuildKitConnection"
btn.Enabled = true
btn.ClickableWhenViewportHidden = true
btn:SetActive(Core.RUNNING)
btn.Click:Connect(function()
	Core.RUNNING = not Core.RUNNING
	btn:SetActive(Core.RUNNING)
	print("[BuildKit] connection " .. (Core.RUNNING and "ON" or "OFF"))
end)

local selection = game:GetService("Selection")
local photoButton = toolbar:CreateButton("BuildKit.Forge", "Copy selected models into BuildKit Forge", "rbxassetid://83960267361652", "Forge")
photoButton.Name = "BuildKitForge"
photoButton.Enabled = true
photoButton.ClickableWhenViewportHidden = true
local photo = plugin:CreateDockWidgetPluginGui("BuildKitForge", DockWidgetPluginGuiInfo.new(Enum.InitialDockState.Float, false, false, 340, 320, 260, 220))
photo.Title = "BuildKit / Forge"
local background = Instance.new("Frame")
background.Size = UDim2.fromScale(1, 1)
background.BackgroundColor3 = Color3.fromRGB(19, 23, 35)
background.BorderSizePixel = 0
background.Parent = photo
local list = Instance.new("ScrollingFrame")
list.Position = UDim2.fromOffset(12, 44)
list.Size = UDim2.new(1, -24, 1, -124)
list.BackgroundTransparency = 1
list.BorderSizePixel = 0
list.AutomaticCanvasSize = Enum.AutomaticSize.Y
list.CanvasSize = UDim2.new()
list.ScrollBarThickness = 5
list.ScrollBarImageColor3 = Color3.fromRGB(87, 119, 158)
list.Parent = background
local grid = Instance.new("UIGridLayout")
grid.CellSize = UDim2.new(0.5, -6, 0, 150)
grid.CellPadding = UDim2.fromOffset(6, 8)
grid.SortOrder = Enum.SortOrder.LayoutOrder
grid.Parent = list
local names = Instance.new("TextLabel")
names.Position = UDim2.fromOffset(12, 8)
names.Size = UDim2.new(1, -24, 0, 32)
names.BackgroundTransparency = 1
names.TextColor3 = Color3.fromRGB(201, 215, 237)
names.TextSize = 14
names.Font = Enum.Font.GothamMedium
names.TextWrapped = true
names.TextXAlignment = Enum.TextXAlignment.Left
names.TextYAlignment = Enum.TextYAlignment.Top
names.Parent = background
local send = Instance.new("TextButton")
send.Position = UDim2.new(0, 12, 1, -68)
send.Size = UDim2.new(1, -24, 0, 34)
send.Text = "Send copies to Forge"
send.BackgroundColor3 = Color3.fromRGB(43, 83, 132)
send.BorderSizePixel = 0
send.Font = Enum.Font.GothamMedium
send.TextSize = 13
send.TextColor3 = Color3.fromRGB(228, 237, 250)
send.Parent = background
local sendCorner = Instance.new("UICorner")
sendCorner.CornerRadius = UDim.new(0, 6)
sendCorner.Parent = send
local sendStroke = Instance.new("UIStroke")
sendStroke.ApplyStrokeMode = Enum.ApplyStrokeMode.Border
sendStroke.Color = Color3.fromRGB(76, 124, 183)
sendStroke.Parent = send
local message = Instance.new("TextLabel")
message.Position = UDim2.new(0, 12, 1, -30)
message.Size = UDim2.new(1, -24, 0, 26)
message.BackgroundTransparency = 1
message.TextColor3 = Color3.fromRGB(146, 165, 192)
message.Font = Enum.Font.Gotham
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
local function clearPhotoCards()
	for _, child in ipairs(list:GetChildren()) do if child:IsA("Frame") then child:Destroy() end end
end

local function createPhotoCard(item, order)
	local card = Instance.new("Frame")
	card.Name = "SelectionCard"
	card.LayoutOrder = order
	card.BackgroundColor3 = Color3.fromRGB(26, 33, 47)
	card.BorderSizePixel = 0
	card.Parent = list
	local corner = Instance.new("UICorner")
	corner.CornerRadius = UDim.new(0, 6)
	corner.Parent = card
	local stroke = Instance.new("UIStroke")
	stroke.Color = Color3.fromRGB(65, 90, 122)
	stroke.Parent = card
	local label = Instance.new("TextLabel")
	label.Name = "ModelName"
	label.Position = UDim2.new(0, 6, 1, -32)
	label.Size = UDim2.new(1, -12, 0, 28)
	label.BackgroundTransparency = 1
	label.TextColor3 = Color3.fromRGB(201, 215, 237)
	label.Font = Enum.Font.GothamMedium
	label.TextSize = 12
	label.TextWrapped = true
	label.TextTruncate = Enum.TextTruncate.AtEnd
	label.Text = item.Name
	label.Parent = card
	local viewport = Instance.new("ViewportFrame")
	viewport.Name = "Preview"
	viewport.Position = UDim2.fromOffset(6, 6)
	viewport.Size = UDim2.new(1, -12, 1, -44)
	viewport.BackgroundTransparency = 1
	viewport.Ambient = Color3.fromRGB(170, 180, 200)
	viewport.LightColor = Color3.fromRGB(255, 242, 222)
	viewport.LightDirection = Vector3.new(-1, -1, -1)
	viewport.Parent = card
	local world = Instance.new("WorldModel")
	world.Parent = viewport
	local ok = pcall(function()
		local copy = item:Clone()
		assert(copy, "Not archivable")
		-- Only preview copies are modified; scripts never enter the viewport.
		for _, child in ipairs(copy:GetDescendants()) do
			if child:IsA("LuaSourceContainer") then child:Destroy()
			elseif child:IsA("BasePart") then child.Anchored = true end
		end
		if copy:IsA("BasePart") then copy.Anchored = true end
		copy.Parent = world
		assert(copy:IsA("BasePart") or copy:FindFirstChildWhichIsA("BasePart", true), "Empty model")
		local center, size
		if copy:IsA("Model") then center, size = copy:GetBoundingBox() else center, size = copy.CFrame, copy.Size end
		copy:PivotTo(CFrame.new(-center.Position) * copy:GetPivot())
		local camera = Instance.new("Camera")
		camera.FieldOfView = 35
		camera.Parent = viewport
		viewport.CurrentCamera = camera
		local function frame()
			local pixels = viewport.AbsoluteSize
			local aspect = pixels.Y > 0 and math.max(0.1, pixels.X / pixels.Y) or 1
			local halfFov = math.atan(math.tan(math.rad(camera.FieldOfView / 2)) * math.min(1, aspect))
			local distance = math.max(size.Magnitude / 2, 0.1) / math.sin(halfFov) * 1.1
			camera.CFrame = CFrame.lookAt(Vector3.new(1, 0.65, 1).Unit * distance, Vector3.zero)
		end
		viewport:GetPropertyChangedSignal("AbsoluteSize"):Connect(frame)
		frame()
	end)
	if not ok then
		viewport:Destroy()
		label.Size = UDim2.new(1, -12, 1, -12)
		label.Position = UDim2.fromOffset(6, 6)
		label.Text = item.Name .. "\nPreview unavailable"
	end
	return card
end

local function refreshPhoto()
	clearPhotoCards()
	local roots = photoRoots()
	names.Text = #roots > 0 and ("Selected models (%d)"):format(#roots) or "Select models or parts in Studio."
	if photo.Enabled and #roots <= 100 then
		for order, item in ipairs(roots) do createPhotoCard(item, order) end
	elseif #roots > 100 then names.Text = "Select at most 100 models or parts." end
	send.Active = not busy and #roots > 0 and #roots <= 100
	send.AutoButtonColor = send.Active
	send.BackgroundColor3 = send.Active and Color3.fromRGB(43, 83, 132) or Color3.fromRGB(32, 42, 58)
	send.TextColor3 = send.Active and Color3.fromRGB(228, 237, 250) or Color3.fromRGB(126, 145, 171)
end
photoButton.Click:Connect(function() photo.Enabled = not photo.Enabled end)
photo:GetPropertyChangedSignal("Enabled"):Connect(function() photoButton:SetActive(photo.Enabled); refreshPhoto() end)
photoButton:SetActive(photo.Enabled)
local selectionConnection = selection.SelectionChanged:Connect(refreshPhoto)
plugin.Unloading:Connect(function() selectionConnection:Disconnect(); clearPhotoCards(); photo:Destroy() end)
refreshPhoto()
send.Activated:Connect(function()
	local roots = photoRoots()
	if busy or #roots == 0 or #roots > 100 then return end
	busy = true; message.Text = "Sending copies..."; refreshPhoto()
	local ok, err = pcall(function()
		local models = Forge.capture(roots).models
		local headers = { ["Content-Type"] = "application/json" }
		if Core.BRIDGE_TOKEN ~= "" then headers["X-BuildKit-Token"] = Core.BRIDGE_TOKEN end
		local response = Core.HttpService:RequestAsync({ Url = BASE .. "/forge", Method = "POST", Headers = headers,
			Body = Core.HttpService:JSONEncode({ place = Core.PLACE(), dump = { parts = {}, models = models } }) })
		assert(response.Success, "BuildKit rejected the copy: " .. tostring(response.StatusCode))
	end)
	busy = false; message.Text = ok and "Sent. Open Forge in BuildKit." or tostring(err); refreshPhoto()
end)

-- A Library UI failure must not prevent the already-created Forge button from
-- getting its click handler. Keep cleanup even when optional panel mounting fails.
local libraryOk, libraryError = pcall(Library.mount, toolbar)
if not libraryOk then warn("[BuildKit] Library panel failed to load: " .. tostring(libraryError)) end
plugin.Unloading:Connect(function() toolbar:Destroy() end)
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
