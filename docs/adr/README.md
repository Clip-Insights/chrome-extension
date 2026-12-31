# Architecture Decision Records

Short records of decisions that are easy to misread from the code alone. Each one states the context, the decision, and what follows from it. When a rule in [ENGINEERING.md](../../ENGINEERING.md) or [ARCHITECTURE.md](../../ARCHITECTURE.md) points here, the ADR is the authority on what the rule means.

| # | Title | Status |
|---|---|---|
| [0001](0001-indexeddb-schema-compatibility.md) | IndexedDB schema compatibility: what is frozen and what may change | Accepted |
| [0002](0002-extension-origin-storage-frame.md) | Sync storage lives in the extension origin, reached through a storage frame | Accepted |

## Adding an ADR

1. Copy the newest ADR, give it the next number and a short kebab-case title.
2. Fill in Status, Context, Decision, Consequences. Keep it to one decision.
3. Add a row to the table above, and link it from any rule it explains.
4. Never rewrite an accepted ADR's decision. To change it, write a new ADR and set the old one's status to "Superseded by NNNN".
