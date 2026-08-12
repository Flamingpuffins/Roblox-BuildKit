# BuildKit V2 patch notes

Released: August 11, 2026

This update separates visual styling from construction authority, adds schema-migrated building and map workflows, and strengthens large-scene QA and staged verification.

## Highlights

- Style profiles are now visual-only. Building sheets own high-confidence construction defaults, while explicit build values always take precedence.
- Building sheets can persist optional generic semantic manifests, construction defaults, and advisory reference-performance metrics.
- Generated glazing receives consistent safe defaults for transparency, collision, querying, and touch behavior without overwriting explicit values.
- Map plans and execution states now use deterministic V2 schemas with V1 read migration and V2-only saves.
- Stage verification uses typed evidence tied to the exact plan digest, stage, target, timestamp, result, and metrics. Stale, failed, wrong-stage, and incomplete evidence is rejected.
- Navigation, protected-clearance, and raycast visibility checks provide geometry validation for declared routes and destinations. These checks are proxies, not live playtesting.
- Reference part-density and capacity budgets are advisory and never block execution by themselves.
- QA now scans complete large targets through a rotation-aware spatial broad phase instead of skipping targets above a part-count cap.
- Generated support seating and butt-joint trimming require explicit pairwise relationships. Protected circulation intersections block staged verification.

## Fixes

- Forwarded the cross-assembly `fit` option through the full QA path.
- Prevented frame captures and unbudgeted performance audits from creating automatically passing verification evidence.
- Preserved recorded V1 plan digests during execution-state migration so stale verification cannot become current.
- Migrated recognizable V1 free-text evidence requirements into satisfiable structured requirements.
- Corrected negative evidence polarity: `failed:false`, `dirty:false`, and `blocked:false` are neutral, while their `true` forms fail validation.
- Removed the unused thickness requirement from slab builds.
- Included per-part attributes in building scans so attribute-authored roles and capacities are available to extraction and validation.
- Applied semantic and circulation attributes to all generated build kinds, including rooms, slabs, and stairs.
- Aligned TypeScript and Luau glazing defaults and corrected room-size attribute detection.
- Tracked spatial-query failures as incomplete QA coverage instead of reporting a clean result.
- Improved large-model nearest-gap analysis to avoid the former quadratic string-key path.
- Required clearance results for protected routes even when no explicit volume is attached.

## Compatibility

- V1 style profiles, building sheets, map plans, and execution states remain readable and are saved as V2 after migration.
- V1 execution states without a recorded plan digest migrate conservatively as stale and require explicit re-verification.
- Semantic manifests and reference metrics remain optional; missing optional data produces warnings rather than hard failures.

## Verification

- 246 automated tests pass.
- TypeScript checking and the production build pass.
- The generated `BuildKitPlugin.rbxmx` embeds the same Luau source as `plugin/BuildKitPlugin.luau`.
- Roblox Studio smoke testing and Selene linting were unavailable in the verification environment.
