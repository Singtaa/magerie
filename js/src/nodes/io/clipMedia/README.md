# clipMedia: the clip's own media, as a subgraph input

`clipMedia` is an **exportable primitive**: a node whose definition declares
`getExportablePortInfo`, which is what makes it usable as a subgraph's port
(`js/src/nodes/exportedPrimitives.ts`, and the Export badge on its title pill).

It is the INPUT side of a clip signal subgraph (docs/signal-design.md). Toggle
Export on it and the wrapper gains a `video` input; a Video Timeline then feeds
it that clip's own media, windowed to the clip and starting at zero, and runs
the interior through `runSignalChildGraph`. That is the whole of v2: the
subgraph never sees the timeline, so trimming, splitting, moving or deleting
the clip needs no correction.

## Why it is its own node type

The alternative was letting a plain `video` primitive stand in. It cannot: the
timeline has to know WHICH interior receives the clip's media, and that is what
the exported `clipMedia` slot names. It also reads better on the board - "Clip
Audio" says what arrives, where a bare Video input would invite someone to wire
a file into it.

## Extending

This folder and `../signal` are the extension point named in
`exportedPrimitives.ts`: a future domain adds its own primitive here, declares
`getExportablePortInfo`, and gets the Export badge and the subgraph port with no
change to `node-graph` or `board`.
