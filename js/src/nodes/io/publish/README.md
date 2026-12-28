# Publish

Publishes one of the document's **exported** assets to `magerie.com/share`
(#566). Scope and phases: `docs/archive/design/sharing-space-design.md`.

Client-side domain logic lives in [`js/src/share`](../../../share); this
directory is just the node definition (`definition.ts`, `paramsVersion: 1`,
308 wide for the text rows) plus `index.ts`. Category OUTPUT.

## No ports

Publish is a sink with **zero ports**. Everything it publishes is named by the
`source` param, and the cover comes from that asset's own preview.

An earlier cut had an `in-image` "Cover" input. The first person to see the node
read it as *"wire the thing you want to publish here"*, which is exactly what
the sibling **Image Exporter**'s `in-image` means. Two OUTPUT nodes, same port
name, opposite semantics. Removing the port makes the misreading impossible
rather than merely documented.

A cover input returns in P2 for the `graph` kind, where a wired input genuinely
denotes the published cone, and it can be named unambiguously then.

## Gotchas

- `category` (#602): Private is not "just you" until phase E
- `manageButton`: deep-links the owner page `/s/{shortId}/edit` (stored as `manageShortId`); `manageSlug` is only a fallback to `/account/share/{slug}` for items published before short ids

## The asset comes from a select, not a wire

`source` lists the document's exported assets, resolved live through
`resolveOptions` / `subscribeOptions` against a provider the app registers
(NodeGraph, over `buildDocumentAssetRegistry`).

It is not a wire because **`brushNode` is a sink**: `outputs: []`, taking Shape
and Grain images *in*, with its stroke preview baked outside the pipeline. A
brush can never be upstream of anything, so no wire can carry one. Full
reasoning and the rejected alternatives: [`share/README.md`](../../../share/README.md#why-a-select-not-a-wire).

**How a user makes something publishable:** click the share badge on the node's
title pill (`ExportBadge`, `node-export-badge-<id>`) to mark it `exported`. The
board scanner is export-gated on that flag, so the asset appears in the Asset
dropdown immediately. That is the only path; there is nothing to wire.

## The derived kind must stay visible

The publication kind is derived from the chosen asset's type. A derivation the
user cannot see before committing is how the wrong thing gets published under
the right title, so the **select itself** carries it: options read
`"Dry Chalk (brush)"`, and unresolvable states read `"Missing asset"` or
`"Nothing exported yet"`.

That is also why a stale `source` is never silently remapped to another asset.
It stays selected as "Missing asset" instead.

## Publishing is a button action, not executor work

`execute()` returns nothing. Uploading belongs to the `nodeButtonPress` path
(`app/useGraphPipelineSync`) because executors run on every upstream param
change, so an executor that uploaded would publish on every slider drag.

## Status

While share is paused (`share/paused.ts`, on at launch) the node is
`internal`, out of the Omni menu and wire search. A saved one shows
`SHARE_PAUSED_MESSAGE` as its body hint, its Publish, Sign in and Manage
buttons and its URL row are hidden, and `app/usePublishNode.ts` refuses a
press. Pinned in `share-paused.test.tsx`.


Shipped end to end (#566, 2026-08): the press is handled by
`app/usePublishNode.ts`, which bakes the cover and NodePackage
(`app/publishBake.ts`, textures uploaded to the SHARE bucket as
`{ $asset: hash }`) and calls `share.publish()`. The item lands at
`magerie.com/s/{id}`; visitors copy it to the clipboard and paste it on a board.
