# HTTP contract

Run `node scripts/http-contract.mjs` after installing locked dependencies. The fast verifier checks local fixture and schema digests and regenerates the TypeScript declarations in memory. It needs no backend checkout or network access.

To update, fetch a reviewed Clip-Insights/backend revision and run the following from this repository root.

```sh
node scripts/http-contract.mjs /path/to/backend FULL_40_CHARACTER_COMMIT_SHA
./scripts/verify
```

Review the revision against the trusted backend release, inspect the fixture and schema changes, and commit this directory together. A matching digest only detects local drift. The backend fixtures also cover behaviors outside the modeled OpenAPI operations.
