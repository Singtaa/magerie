# signal: a subgraph's signal output, and the channel's name

`signal` is an **exportable primitive**: a node whose definition declares
`getExportablePortInfo`, which is what makes it usable as a subgraph's port
(`js/src/nodes/exportedPrimitives.ts`, and the Export badge on its title pill).

It is the OUTPUT side of a clip signal subgraph (docs/signal-design.md). Toggle
Export on it and the wrapper gains a `signal` output whose LABEL is the channel
name, so **naming a channel is renaming the node**. Since main `2bf595ba` that
is literally one name: a port's label is derived from the inner node's label on
every commit, and renaming the port writes through to the node.

## The name is the identity

Clip bindings key on the channel NAME, not on this node's id. That is
deliberate: two clips whose subgraphs publish the same name are ONE channel,
merged by max, which is what lets three split pieces of a narration drive one
graphic. An id could not express that. The cost is that a rename is a
document-wide edit - see docs/signal-design.md, "Renaming a channel".

A new Signal's channel takes the node's own name, "Signal": deliberately generic. "Narration" belongs
to the Speech Gate preset (`SPEECH_GATE_CHANNEL_NAME` in
`node-graph/signalPresets.ts`), so the first brightness or LFO subgraph someone
builds does not default to publishing a channel called Narration.

## Extending

This folder and `../clipMedia` are the extension point named in
`exportedPrimitives.ts`: a future domain adds its own primitive here, declares
`getExportablePortInfo`, and gets the Export badge and the subgraph port with no
change to `node-graph` or `board`.
