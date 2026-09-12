-- Native observation probe, intentionally NOT run by Node tests or in a live place.
-- Call the returned function with the decoded primitive-translation-v1.json fixture
-- in a disposable Studio test environment. It creates only unparented temporary
-- parts, destroys each one, and returns versioned measurements for an evidence file.
return function(fixture)
	assert(fixture.schemaVersion == 1 and fixture.normalizationVersion == 1)
	local observations = { schemaVersion = 1, normalizationVersion = 1, studioVersion = version(), capturedAt = DateTime.now():ToIsoDate(), cases = {} }
	local shapes = { box = Enum.PartType.Block, cylinder = Enum.PartType.Cylinder, ball = Enum.PartType.Ball }
	for _, case in ipairs(fixture.cases) do
		for _, normalized in ipairs(case.scales) do
			local source = case.part
			local part = Instance.new(source.shape == "wedge" and "WedgePart" or "Part")
			local ok, result = pcall(function()
				if part:IsA("Part") then part.Shape = shapes[source.shape] end
				part.Size = Vector3.new(table.unpack(normalized.size))
				local position, rotation = source.pos, source.rot
				part.CFrame = CFrame.new(position[1] * normalized.scale, position[2] * normalized.scale, position[3] * normalized.scale)
					* CFrame.Angles(math.rad(rotation[1]), math.rad(rotation[2]), math.rad(rotation[3]))
				part.Color = Color3.fromRGB(table.unpack(source.color))
				local x, y, z = part.CFrame:ToOrientation()
				return { id = case.id, scale = normalized.scale, authored = source,
					assignedSize = normalized.size, nativeSize = { part.Size.X, part.Size.Y, part.Size.Z },
					colorNormalized = { part.Color.R, part.Color.G, part.Color.B },
					color = { math.floor(part.Color.R * 255 + 0.5), math.floor(part.Color.G * 255 + 0.5), math.floor(part.Color.B * 255 + 0.5) },
					cframe = { part.CFrame:GetComponents() }, rot = { x, y, z } }
			end)
			part:Destroy()
			if not ok then error(result) end
			table.insert(observations.cases, result)
		end
	end
	return observations
end
