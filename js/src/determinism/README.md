# determinism

What a Record Mode take mints, the same on every run (docs/design/record-mode.md
section 3: "record the result, replay the result").

## Purpose

A replay rebuilds the board from the take's input in a window whose process did
other things first: earlier strokes, earlier ids, module counters. While a take
records or replays, every id and seed the board mints for its document comes
from the take's stream instead, numbered from the take's start and salted by the
take (its meta's `takeSalt`), so a replay mints exactly what its take minted and
a second take on the same board never mints the first one's ids again. Outside
a take, callers keep their random sources.

- `beginTake(salt)` / `endTake()`: record/ calls these at Record and Stop, and
  at a replay's Play from the take's start and its close. `newTakeSalt()` makes
  a take's salt for its meta.
- `takeGuid(purpose)`, `takeToken(purpose, length)`, `takeRandom(purpose)`: the
  take's next guid, base-36 token or [0, 1) generator for one purpose, or null
  outside a take. Each purpose (`TakePurpose`) counts on its own, so the ids one
  kind of edit mints never shift another kind's.
- `forkTake(purpose)`: a stream of its own for work that mints across
  event-loop turns (a file drop yields between files and waits on probes).
  It takes the take's next `purpose` when called; what runs inside the
  returned `fork(fn)` mints from the fork, so an edit made while the work
  waits shifts neither the work's ids nor its own.
- `jobTurn(fork, k)` / `atJobTurn(fork, k, fn)`: work on a fork (a drop, a
  fetch's fill, a probe, a bake) at its turn `k`, numbered from 0 the same
  way on every run, placed just before it reads or writes what input changes
  and with no await between. At Record each turn goes to
  `setJobTurnSink` under the fork's name (`fork.job`); in a replay
  `setJobTurnSource` holds it until the rows before it at Record have played,
  and record/ holds a row until the turns before it have passed. Outside a
  take a turn goes on at once.
- `liveReach(graph)`, `isLiveNodeType(type)`: the nodes whose content is live
  (a Webpage, a Terminal), and at one level every node they reach: a
  Subgraph holding one, its instances, every node wired after. A replay
  counts their own way as expected, not drift.
- `nextPaintVersion(nodeId)` / `forgetPaintVersion(nodeId)`: a painted node's
  paintVersion, the window's count of its paint commits (never saved). A
  replay from a take's start calls `startPaintVersions(counts)` with where the
  take's count began for each node, so its commits send the take's values.
- `setBoardClock(fn)` / `boardNow()`: the clock time-based painting and previews
  read; a replay sets the take's.

## Dependencies

None (kernel tier): graph-model, brush, nodes, video, assets and node-graph
import it.

## Usage

```ts
import { takeToken } from "../determinism"

export function generateClipId(): string {
    const take = takeToken("clip", 6)
    if (take) return `clip-take-${take}`
    return `clip-${Math.random().toString(36).slice(2, 8)}`
}
```

Sites today: `graph-model/ids.ts` (guids, node and wire ids), `brush/version.ts`
(stroke ids, which seed every random draw a stroke makes and its grain offset),
`nodes/io/image/layers/defaults.ts`, `nodes/video/flipbook/frames.ts`,
`video/timelineOps.ts`, `node-graph/penStrokes.ts`, `assets/ids.ts`,
`node-graph/hooks/useGraphFileDrop.ts` (a multi-file drop's scatter, and its
nodes on a fork), `node-graph/hooks/usePackageImport.ts` (a pasted package's
fetched assets, a fork each), the relink and proxy job in
`node-graph/video/VideoProxyNode.tsx`, and the Flipbook, timelapse and Frame
states bakes in `app/` (a turn per frame or run and one at the finish).

Tests: `js/tests/determinism-*.test.tsx`.
