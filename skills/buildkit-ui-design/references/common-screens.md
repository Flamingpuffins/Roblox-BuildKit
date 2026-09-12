# Common Roblox screen patterns

Read only the section relevant to the requested screen. These are composition and
verification prompts, not compulsory features or fixed visual styles. Do not add
tabs, timers, currencies, monetization, or navigation simply to fill space.

## Shop

- Establish whether this is a visual prototype, a simulated purchase flow, or
  integration with an existing economy. Use explicit preview feedback for tests;
  do not imply that adding to a test bag spends currency or grants a real item.
- Use stacked rows when offers need descriptions, bundles, or benefit comparisons.
  Use a grid when equally sized items are primarily recognized by their icons.
  Preserve an explicitly requested composition even if another is familiar.
- For stacked offers, keep item artwork/benefits together and give the title,
  price, and buy control a predictable region. For grids, each card owns its
  icon, name, price, and button. Neither format permits the buy button to escape
  the card. Calculate card height from content plus real button size and insets.
- Keep the header and close control outside the scrolling offers. Keep a footer
  outside the scroll area only if persistent information/actions justify one.
  Make below-fold offers discoverable; test scrolling to and purchasing the last
  offer. A deliberately partial next row is acceptable, a clipped fixed button
  or unreachable final offer is not.
- Distinguish price/currency, quantity, benefit, and rarity. Do not invent a sale,
  scarcity claim, countdown, or Robux symbol to make an ordinary offer exciting.
- For implemented commerce, use the project's authoritative purchase path and
  existing validation. Show pending, success, cancellation, unavailable, or
  insufficient-funds states where that path requires them; cosmetic preview
  clicks are not payment validation.

## Inventory / equipment

- Use stable, independently selectable item slots. Separate item identity from
  quantity, rarity, selection, and equipped markers; color alone is insufficient.
- Show details/actions near the selection or in a clear detail pane. Preserve
  selection while browsing categories when appropriate. Add search/filtering only
  when the collection and task warrant it, and make any displayed filters work.
- Check empty inventory, long names, large stacks, scroll reachability, and the
  equip/unequip flow. Dragging is not the only usable interaction on touch or
  gamepad. Preview selection must not silently alter server inventory.

## Persistent HUD / hotbar

- Prioritize glanceable, frequently needed information. Keep the playfield clear;
  a persistent HUD should not inherit a shop's large modal composition.
- Respect safe insets and the relevant default chat, player list, health,
  backpack, and touch-control regions. A reference's scene background is not
  automatically part of the HUD to reproduce.
- Keep slot positions stable. Make selected items, cooldowns, disabled states,
  and resource changes readable without relying only on animation or color.
- Test small/large values, changing state, and input modality. Do not display
  keyboard-only instructions as the sole affordance on mobile/gamepad.

## Menus / settings

- Use clear grouping and one navigation owner. Preserve a predictable back/close
  path; opening a submenu should not accidentally remove the route back.
- Give toggles, sliders, and choices labels and visible current values. If changes
  need Apply/Cancel, define their behavior; otherwise use the project's immediate
  update pattern. Do not add both patterns without a reason.
- Check focus, touch targets, long/localized labels, and reopening with retained
  settings. Separate destructive actions from ordinary navigation.

## Quest / dialogue / reward screens

- Separate objective, progress, reward preview, and the next action. Use clear
  claimable/claimed or active/completed states rather than ambiguous decorative
  badges. Don't promise a reward through a visual-only test.
- Let long dialogue wrap or scroll without displacing choices outside the panel.
  Preserve a readable speaker/choice hierarchy and a clear continuation path.
- For reward reveals, motion should support the reveal without hiding controls or
  preventing dismissal; provide a reduced-motion result. Test repeated opening
  and claiming through the real state owner when integrated.
