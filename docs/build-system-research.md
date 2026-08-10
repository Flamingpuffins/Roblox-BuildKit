# Research notes: construction-aware map generation

This feature was hardened in waves after the initial implementation. The research was
used as design evidence, not copied as an algorithm wholesale.

## Sources and resulting decisions

- Müller et al., *Procedural Modeling of Buildings* introduced a shape grammar that
  moves from mass models into facade detail through context-sensitive production rules.
  BuildKit therefore records parent-to-child assembly productions separately from visual
  style, preserves normalized recipes, and executes macro planning before detail.
  Source: [ACM DOI](https://doi.org/10.1145/1141911.1141931).
- Karth and Smith characterize WaveFunctionCollapse as a constraint-solving method.
  BuildKit uses explicit validation gates rather than unconstrained sampling: sheet and
  template resolution, connectivity, bounds, spacing, dependencies, budgets, and live
  reconciliation must pass before execution advances.
  Source: [UC open-access paper](https://escholarship.org/uc/item/1f29235t).
- Summerville et al.'s PCGML survey highlights representation, small-data, style transfer,
  repair, and critique as central issues when learning from existing game content.
  BuildKit keeps source provenance and weights, normalizes every source before blending,
  separates style from construction, and exposes checks rather than treating examples as
  a black-box generator.
  Source: [arXiv 1702.00539](https://arxiv.org/abs/1702.00539).
- BuildingNet reports that adjacency and containment relations between semantic building
  parts materially improve structural understanding. BuildKit therefore aggregates
  semantic part relations and hierarchy production rules into an explicit graph grammar.
  Source: [ICCV 2021 paper](https://openaccess.thecvf.com/content/ICCV2021/html/Selvaraju_BuildingNet_Learning_To_Label_3D_Buildings_ICCV_2021_paper.html).

## Applied waves

1. Multi-reference visual and construction sheets, durable stores, and plan-first staged
   execution.
2. Weighted graph grammar, explicit zone connectivity, rotated footprint validation, and
   synced atomic persistence.
3. Learned template compilation, source-pivot normalization, real planned rotations,
   per-part style inheritance, plan-revision recovery, and live geometry verification.

## Deliberate limits

BuildKit is a transparent, example-driven grammar and constraint workflow. It does not
claim to train a neural generator from a handful of models. Lower-confidence learned
rules remain optional, visual judgment stays with the agent, and generated stages remain
locked behind real captures, QA, navigation, and performance evidence.
