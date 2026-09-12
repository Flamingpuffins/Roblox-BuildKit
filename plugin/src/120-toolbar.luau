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
-- The Studio side of BuildKit is only this connection switch. All settings and
-- editing UI live on the localhost website; the plugin just polls the bridge.
local toolbar = plugin:CreateToolbar("BuildKit")
local btn = toolbar:CreateButton("BuildKit", "Toggle BuildKit connection", "")
btn:SetActive(Core.RUNNING)
btn.Click:Connect(function()
	Core.RUNNING = not Core.RUNNING
	btn:SetActive(Core.RUNNING)
	print("[BuildKit] connection " .. (Core.RUNNING and "ON" or "OFF"))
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
