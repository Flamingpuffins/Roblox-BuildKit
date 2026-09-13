-- Self-contained client presentation for a saved BuildKit scene. No uploaded animation IDs.
local RunService=game:GetService('RunService')
assert(RunService:IsClient(),'BuildKit scene playback must run on the client')
local companions=script.Parent
local scene=companions.Parent
local project=game:GetService('HttpService'):JSONDecode(companions:WaitForChild('animation.json').Value)
local anchor=scene:WaitForChild('Actors'):WaitForChild(project.actors[1].id):WaitForChild('HumanoidRootPart',15)
assert(anchor,'Animation interaction needs an avatar root')
local prompt=Instance.new('ProximityPrompt')
prompt.Name='PlayAnimation';prompt.ActionText='Play animation';prompt.ObjectText=project.name
prompt.RequiresLineOfSight=false;prompt.MaxActivationDistance=12;prompt.HoldDuration=0
prompt.Parent=anchor
local activeStop
-- Templates stay editable in Studio, but only timed effects render during playback.
for _,item in ipairs(scene:WaitForChild('Effects'):GetDescendants()) do
	if item:IsA('BasePart') then item.LocalTransparencyModifier=1
	elseif item:IsA('ParticleEmitter') or item:IsA('Beam') or item:IsA('Trail') or item:IsA('Light') then item.Enabled=false end
end
local function play()
if activeStop then return end
prompt.Enabled=false
local actors,active,records={},{},{}
local savedParts,savedJoints={},{}
local elapsed,previous,stopped=0,-1,false
local connection,cameraStop
local live=Instance.new('Folder');live.Name='PlaybackEffects';live.Parent=scene
local function stop()
	if stopped then return end;stopped=true
	if connection then connection:Disconnect() end
	if cameraStop then cameraStop() end
	for _,handle in pairs(active) do handle.stop() end
	for joint,state in pairs(savedJoints) do if joint.Parent then joint.Transform=state.transform;if state.kinematic~=nil then joint.IsKinematic=state.kinematic end end end
	for part,state in pairs(savedParts) do if part.Parent then part.Anchored=true;part.CFrame=state.cframe;part.CanCollide=state.collide;part.Anchored=state.anchored end end
	live:Destroy();scene:SetAttribute('BuildKitPlaying',false)
	activeStop=nil;prompt.ActionText='Play animation';prompt.Enabled=true
end
activeStop=stop
local function origin(cue)
	local base=CFrame.identity
	if cue.actorId then base=assert(actors[cue.actorId]:FindFirstChild(cue.joint),'VFX joint missing').CFrame end
	return base*CFrame.new(unpack(cue.position))*CFrame.Angles(unpack(cue.rotation))
end
local ok,failure=pcall(function()
	for _,actor in ipairs(project.actors) do
		local model=scene:WaitForChild('Actors'):WaitForChild(actor.id)
		actors[actor.id]=model
		local root=assert(model:WaitForChild('HumanoidRootPart',15),'Avatar root missing')
		local joints={}
		for _,item in ipairs(model:GetDescendants()) do
			if item:IsA('Motor6D') or item:IsA('AnimationConstraint') then
				savedJoints[item]={transform=item.Transform}
				if item:IsA('AnimationConstraint') then savedJoints[item].kinematic=item.IsKinematic end
				if item.Part1 and item.Part1.Parent==model then joints[item.Part1.Name]=item end
				if item:IsA('AnimationConstraint') then item.IsKinematic=true end
			elseif item:IsA('BasePart') then savedParts[item]={cframe=item.CFrame,anchored=item.Anchored,collide=item.CanCollide};item.Anchored=item==root;item.CanCollide=false end
		end
		assert(next(joints),'Avatar has no supported animation joints')
		local name=project.name:sub(1,54)..'_'..actor.id
		local sequences=scene:WaitForChild('Sequences')
		local sequence=sequences:FindFirstChild(name)
		for _,candidate in ipairs(sequences:GetChildren()) do if candidate:GetAttribute('BuildKitActorId')==actor.id then sequence=candidate;break end end
		assert(sequence,'Animation sequence missing')
		local frames=sequence:GetKeyframes();table.sort(frames,function(a,b)return a.Time<b.Time end)
		local baked={}
		for _,frame in ipairs(frames) do
			local poses={};for _,pose in ipairs(frame:GetDescendants()) do if pose:IsA('Pose') then poses[pose.Name]=pose.CFrame end end
			table.insert(baked,{time=frame.Time,poses=poses})
		end
		table.insert(records,{model=model,root=root,base=root.CFrame,joints=joints,frames=baked,index=1})
	end
	if scene:GetAttribute('AutoPlayCamera')~=false and companions:FindFirstChild('CameraPlayer') then cameraStop=require(companions.CameraPlayer).play() end
	scene:SetAttribute('BuildKitPlaying',true)
	prompt.ActionText='Stop animation';prompt.Enabled=true
	connection=RunService.PreSimulation:Connect(function(dt)
		local success,err=pcall(function()
			if not scene:IsDescendantOf(workspace) then stop();return end
			elapsed+=dt
			local time=project.looping and elapsed%project.duration or math.min(elapsed,project.duration)
			if time<previous then for _,handle in pairs(active) do handle.stop() end;table.clear(active) end
			for _,record in ipairs(records) do
				if time<previous then record.index=1 end
				local frames=record.frames
				while record.index<#frames and frames[record.index+1].time<=time do record.index+=1 end
				local a,b=frames[record.index],frames[math.min(record.index+1,#frames)]
				local alpha=b.time==a.time and 0 or math.clamp((time-a.time)/(b.time-a.time),0,1)
				for name,joint in pairs(record.joints) do joint.Transform=(a.poses[name] or CFrame.identity):Lerp(b.poses[name] or CFrame.identity,alpha) end
				record.root.CFrame=record.base*(a.poses.HumanoidRootPart or CFrame.identity):Lerp(b.poses.HumanoidRootPart or CFrame.identity,alpha)
			end
			for _,cue in ipairs(project.vfx or {}) do
				if cue.enabled and time>=cue.time and time<cue.time+cue.effect.duration then
					if not active[cue.id] then
						local player=require(companions:FindFirstChild('Vfx_'..cue.id))
						active[cue.id]=player.play(live,cue.follow and function()return origin(cue)end or origin(cue),{looping=false,clock=function()return (project.looping and elapsed%project.duration or math.min(elapsed,project.duration))-cue.time end})
					end
				elseif active[cue.id] then active[cue.id].stop();active[cue.id]=nil end
			end
			previous=time;scene:SetAttribute('BuildKitPlaybackTime',time)
			if not project.looping and elapsed>=project.duration then stop() end
		end)
		if not success then stop();warn('BuildKit scene playback: '..tostring(err)) end
	end)
end)
if not ok then stop();warn('BuildKit scene playback: '..tostring(failure)) end
end
prompt.Triggered:Connect(function() if activeStop then activeStop() else play() end end)
script.Destroying:Connect(function() if activeStop then activeStop() end;prompt:Destroy() end)
scene:SetAttribute('BuildKitPlaying',false)
scene:SetAttribute('BuildKitPlaybackTime',0)
if scene:GetAttribute('AutoPlay')==true then play() end
