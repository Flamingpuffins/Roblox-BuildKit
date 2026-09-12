-- Deliberately idealized assignment/transform stub for Luau contract tests.
-- It does not simulate Roblox's native Color3 or Part.Size quantization.
local Vector3 = {}
function Vector3.new(x, y, z)
	return setmetatable({ X = x or 0, Y = y or 0, Z = z or 0 }, { __unm = function(v) return Vector3.new(-v.X, -v.Y, -v.Z) end })
end
local CFrame = {}
local frameMethods = {}
local frameMeta = { __index = frameMethods }
local function frame(position, rotation)
	return setmetatable({ Position = position, rotation = rotation, _type = "CFrame" }, frameMeta)
end
local function transform(rotation, v)
	return Vector3.new(rotation[1]*v.X+rotation[2]*v.Y+rotation[3]*v.Z, rotation[4]*v.X+rotation[5]*v.Y+rotation[6]*v.Z, rotation[7]*v.X+rotation[8]*v.Y+rotation[9]*v.Z)
end
function CFrame.new(x, y, z)
	return frame(type(x) == "table" and x or Vector3.new(x, y, z), { 1,0,0,0,1,0,0,0,1 })
end
function CFrame.Angles(x, y, z)
	local a,b,c,d,e,f = math.cos(x),math.sin(x),math.cos(y),math.sin(y),math.cos(z),math.sin(z)
	return frame(Vector3.new(), { c*e,-c*f,d, a*f+b*d*e,a*e-b*d*f,-b*c, b*f-a*d*e,b*e+a*d*f,a*c })
end
function frameMeta.__mul(a, b)
	local rotation = {}
	for i=0,2 do for j=0,2 do
		rotation[i*3+j+1] = 0
		for k=0,2 do rotation[i*3+j+1] += a.rotation[i*3+k+1]*b.rotation[k*3+j+1] end
	end end
	local delta = transform(a.rotation, b.Position)
	return frame(Vector3.new(a.Position.X+delta.X,a.Position.Y+delta.Y,a.Position.Z+delta.Z),rotation)
end
function frameMethods:Inverse()
	local r = self.rotation
	local inverse = {r[1],r[4],r[7],r[2],r[5],r[8],r[3],r[6],r[9]}
	return frame(transform(inverse, -self.Position), inverse)
end
function frameMethods:ToObjectSpace(other) return self:Inverse()*other end
function frameMethods:GetComponents() return self.Position.X,self.Position.Y,self.Position.Z,table.unpack(self.rotation) end
function frameMethods:ToOrientation()
	local r=self.rotation
	return math.asin(-r[6]),math.atan2(r[3],r[9]),math.atan2(r[4],r[5])
end
local Color3 = { fromRGB = function(r,g,b) return {R=r/255,G=g/255,B=b/255,_type="Color3"} end }
local function typeof(value) return type(value)=="table" and value._type or type(value) end
local Enum = { PartType={Block={Name="Block"},Cylinder={Name="Cylinder"},Ball={Name="Ball"}}, Material={SmoothPlastic={Name="SmoothPlastic"},Neon={Name="Neon"}}, SurfaceType={Smooth=0} }
local Instance = {}
function Instance.new(className)
	local attributes = {}
	local part = { ClassName=className,Name=className,CanCollide=true,CanQuery=true,CanTouch=true,Transparency=0,Material=Enum.Material.SmoothPlastic }
	function part:SetAttribute(key,value) attributes[key]=value end
	function part:GetAttribute(key) return attributes[key] end
	function part:IsA(name) return name==className or name=="BasePart" end
	function part:IsDescendantOf() return false end
	function part:GetDescendants() return {} end
	function part:GetChildren() return self.children or {} end
	function part:FindFirstChildWhichIsA(name)
		for _, child in ipairs(self:GetChildren()) do if child:IsA(name) then return child end end
		return nil
	end
	function part:Destroy() self.destroyed=true end
	return setmetatable(part,{__index=function(self,key) if key=="Position" then return self.CFrame.Position end end})
end
local workspace = {}
