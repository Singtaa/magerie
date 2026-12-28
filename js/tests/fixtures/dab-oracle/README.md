# Dab-stream oracle goldens (#770 P0)

One `<case>.dabo` file per case in `js/tests/dab-oracle.test.tsx`: the case's input as played and the stroke-API stream today's JS engine produced for it, recorded by the native tap (`src/core/canvas/DabStreamTap.h`). `manifest.json` holds each golden's sha256 and a history entry per record run (which goldens it rewrote, and why); the sentinel test fails on any golden that does not match it.

Never edit a golden by hand. To re-record:

```sh
git rev-parse HEAD > js/tests/fixtures/dab-oracle/.record
./test.sh --filter dab-oracle          # .\test.ps1 -Filter dab-oracle
rm js/tests/fixtures/dab-oracle/.record
./test.sh --filter dab-oracle
```

A changed case input (a case edit, a `library.mage` brush edit) re-records with no further step. A changed STREAM under the same input is refused unless `.record` also has an `accept <case>` or `accept <family>/` line for it. `DAB_ORACLE_FORMAT_VERSION` in `js/tests/test-helpers/dabOracle.ts` moves only when the format does. The record run fails on purpose and prints what changed per case. Format and rules: docs/dab-oracle.md.
