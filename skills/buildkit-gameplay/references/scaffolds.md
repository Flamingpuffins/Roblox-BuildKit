# BuildKit player-data, purchase, and economy contracts

## Shared schema

Both tools accept the same `schema`. Currency/item values are nonnegative integer
defaults. Products and passes use real numeric IDs and grants referencing declared
currency/item keys. Drop weights must be positive. This minimal schema needs no
paid product IDs and is suitable for generation/simulation, not live persistence:

```json
{
  "version": 1,
  "storeName": "BuildKitExampleOnly",
  "currencies": {"coins": 0},
  "items": {"potion": 0},
  "dropTables": {"daily": {"entries": [{"item":"potion","weight":1,"quantity":1}]}},
  "products": {},
  "gamepasses": {}
}
```

`products` maps names to `{id,grant}`; `gamepasses` maps names to `{id,grant?}`.
A grant is `{currency,amount}` and/or `{item,quantity}` with positive integers.
Do not fabricate product IDs or treat grant metadata as installed entitlement logic.

## Generate and integrate

`rbx_game_scaffold({kind:"datastore",schema})` generates a module with Load,
Update, Save, Renew, Release, and StartAutosave operations. `kind:"monetization"`
returns separate server/client source. Outputs are saved for review; neither tool
automatically syncs source, starts scripts, or enables API services.

The generated purchase source expects the generated data module named `ProfileStore`
beside it. That is a BuildKit module contract, not an interchangeable third-party
library API. Adapt require paths and lifecycle to the existing project. Returning a
table does not cause a ModuleScript to execute; explicitly wire the intended entrypoint.

Before using generated persistence:

- Choose isolated store names and actual destinations for tests. Never infer safety
  from a place named Test or turn on production API writes incidentally.
- Wire load-before-gameplay, bounded autosave/renewal, final save/release, shutdown,
  and session-loss handling. The scaffold does not finish this orchestration for you.
- A failed/locked load must not become a fresh default profile that overwrites data.
  Reuse the existing profile owner; do not run two save loops against one key.
- Versions above one contain deliberately failing migration stubs. Implement and
  test each migration before enabling that schema; newer stored versions must not
  be downgraded. Test malformed/old nested values, not only a new empty profile.
- Review Save/Update semantics and cached snapshots before mixing direct profile
  mutations with durable updates. Test concurrent updates, retries, renew failure,
  and leave/shutdown; generated session fields alone are not a concurrency proof.

Developer-product grants belong in one server receipt owner and become acknowledged
only after durable success. The scaffold records PurchaseId with the grant through
the data module. Test redelivery, player absence, unknown products, lock loss,
failure-before-acknowledgment, and server handoff. Prompt completion is UI feedback,
not proof of a durable grant. Do not overwrite an existing ProcessReceipt callback.

Gamepass flow checks ownership and exposes grant metadata/events; it does not
automatically apply all pass benefits or implement durable one-time grants. Wire
and recheck entitlements server-side on join and after purchase. Clean up prompt
listeners on cancellation/destruction as well as successful completion.

## Economy simulation

`rbx_economy_simulate` takes `schema` and optional `options` containing `days`,
`players`, `seed`, `startingCurrency`, `dailySources`, `dailySpending`, and
`dropsPerPlayer` keyed by drop-table name. Counts are bounded nonnegative integers.
For a repeatable probe use 7 days, 10 players, seed 1, coins source 20/spending 10,
and one daily drop per player. Compare alternate configurations with the same seed.

Simulation starting balances come from `options.startingCurrency`, not the schema's
currency defaults. It applies aggregate fixed sources/spending and weighted item
drops; balances floor at zero. Read daily/final values and heuristics, not only flags.
It is not a player-behavior forecast, production analytics, affordability model,
purchase test, or proof of policy compliance. Changing a simulator input does not
change the live economy. Paid randomness needs a separate current platform-policy
review before implementation; the simulator cannot provide that approval.
