--!nocheck
-- Carries the `plugin` handle from the entry Script to the modules. The `plugin` global
-- is only guaranteed inside the plugin's main Script, so it is passed explicitly rather
-- than assumed. Required first, before any module that touches plugin settings.
local Ctx = {}
Ctx.plugin = nil
Ctx.build = nil -- injected into the generated artifact, never read from an installed file
Ctx.sessionId = nil -- identifies this loaded plugin instance, including same-name places
return Ctx
