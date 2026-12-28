// Publish source resolution — what this document can publish.
//
// The Publish node's `source` select lists the current document's EXPORTED
// assets. That list is not a new concept: `buildDocumentAssetRegistry`
// (js/src/library) already surfaces exactly it, export-gated and
// subgraph-membrane-aware, for the Omni Library tab and the brush picker.
// Its own header calls it "the same 'what this document publishes' rule",
// and `LIBRARY_ASSET_TYPES` is already ["brush", "image", "subgraph"] - the
// publication kinds. So Publish consumes that registry rather than inventing
// a parallel notion of shareable.
//
// WHY A SELECT AND NOT A WIRE. The original scope (docs/archive/design/sharing-space-design.md
// §3) had the item kind derived from the cone upstream of `in-image`. That
// cannot work for brushes: `brushNode` is a SINK (`outputs: []`, taking Shape
// and Grain images IN), and its stroke preview is baked outside the pipeline
// by `getBrushThumbnail`, not produced by `execute()`. A brush can never be
// upstream of anything, so no wire can carry one. The alternatives were adding
// an output port plus a pipeline-produced preview to a shipped node, or a new
// `brush` port type; both invent machinery to re-express a fact the `exported`
// flag already records.
//
// The app registers a provider (NodeGraph owns the live registry); the node
// definition reads it through `resolveOptions` / `subscribeOptions`. Same
// module-level bridge shape as nodes/generationStatus.ts, and for the same
// reason: a node definition is a static module and cannot hold React state.

import {
    ENABLED_PUBLICATION_KINDS,
    PUBLICATION_KINDS,
    type PublicationKind,
    type PublishSource,
    type PublishTarget,
} from "./types"
import { registerSuiteGlobal } from "../utils"

/** Value stored in the `source` param when nothing is chosen. */
export const NO_SOURCE = ""

type SourceProvider = () => PublishSource[]

let provider: SourceProvider | null = null
const listeners = new Set<() => void>()

/**
 * Register the live document's publishable-asset provider. Called by the app
 * shell with a closure over the document asset registry; pass null on teardown.
 *
 * Returns an unregister function so a caller that owns the registration can
 * drop it without clobbering a newer one.
 */
export function setPublishSourceProvider(next: SourceProvider | null): () => void {
    provider = next
    notifyPublishSourcesChanged()
    return () => {
        if (provider === next) {
            provider = null
            notifyPublishSourcesChanged()
        }
    }
}

/**
 * Every publishable asset in the current document, filtered to kinds the
 * /share API accepts today. Empty when no provider is registered (tests,
 * headless), which the node renders as "Nothing to publish yet".
 */
export function listPublishSources(): PublishSource[] {
    if (!provider) return []
    let raw: PublishSource[]
    try {
        raw = provider()
    } catch {
        // A provider throwing must not take the node's param UI down with it.
        return []
    }
    return raw.filter(s => ENABLED_PUBLICATION_KINDS.has(s.kind))
}

/** Subscribe to source-list changes (drives the select's live refresh). */
export function subscribePublishSources(cb: () => void): () => void {
    listeners.add(cb)
    return () => { listeners.delete(cb) }
}

/** Tell subscribers the document's exported-asset surface changed. */
export function notifyPublishSourcesChanged(): void {
    for (const cb of [...listeners]) {
        try { cb() } catch { /* a bad listener must not block the rest */ }
    }
}

/** Map a library asset type onto a publication kind. Returns null if unknown. */
export function kindFromAssetType(assetType: string): PublicationKind | null {
    return (PUBLICATION_KINDS as readonly string[]).includes(assetType)
        ? assetType as PublicationKind
        : null
}

/** Title-case kind name for status/labels ("brush" -> "Brush"). */
function kindLabel(kind: PublicationKind): string {
    return kind.charAt(0).toUpperCase() + kind.slice(1)
}

/**
 * Options for the `source` select.
 *
 * A persisted value that no longer resolves (asset deleted, un-exported, or
 * the document was reopened before the registry mounted) is kept as a
 * "(missing)" entry rather than silently snapping to another asset - a Publish
 * node quietly re-pointing at a different brush is how the wrong thing gets
 * published under the right title.
 */
export function buildSourceOptions(
    sources: PublishSource[],
    currentValue: string,
): Array<{ label: string; value: string }> {
    const options = sources.map(s => ({
        label: `${s.label} (${kindLabel(s.kind).toLowerCase()})`,
        value: s.id,
    }))

    if (currentValue !== NO_SOURCE && !sources.some(s => s.id === currentValue)) {
        options.unshift({ label: "Missing asset", value: currentValue })
    }
    if (options.length === 0) {
        return [{ label: "Nothing exported yet", value: NO_SOURCE }]
    }
    return [{ label: "Choose an asset...", value: NO_SOURCE }, ...options]
}

/** Look up one source by id in the live document. */
export function findPublishSource(id: string): PublishSource | null {
    if (id === NO_SOURCE) return null
    return listPublishSources().find(s => s.id === id) ?? null
}

/**
 * Resolve the node's `source` param into a target plus the status line the
 * node body shows. The status is what makes the derived kind visible BEFORE
 * the user commits, which is the whole reason the derivation is allowed to be
 * implicit.
 */
export function resolvePublishTarget(sourceId: string): PublishTarget {
    if (!provider) {
        return { source: null, status: "No document", ready: false }
    }
    const available = listPublishSources()
    if (sourceId === NO_SOURCE) {
        return {
            source: null,
            status: available.length === 0
                ? "Nothing exported yet. Mark an asset for export to publish it."
                : "Choose an asset to publish",
            ready: false,
        }
    }
    const source = available.find(s => s.id === sourceId) ?? null
    if (!source) {
        return {
            source: null,
            status: "Selected asset is missing or no longer exported",
            ready: false,
        }
    }
    return {
        source,
        status: `Publishing: ${kindLabel(source.kind)} "${source.label}"`,
        ready: true,
    }
}

/** Test seam: drop all provider + listener state. */
export function _resetPublishSourcesForTests(): void {
    provider = null
    listeners.clear()
}

registerSuiteGlobal("publish sources", {
    capture: () => ({ provider: provider !== null, listeners: listeners.size }),
    restore: () => _resetPublishSourcesForTests(),
})

/**
 * Title to auto-fill when the chosen asset changes, or null to leave it alone.
 *
 * Fills, never locks - the same rule the node params already use for select
 * companions. The title follows the asset until the user types something of
 * their own, and then it stops.
 *
 * "Of their own" is decided by comparing against asset labels rather than by
 * tracking a dirty flag: if the current title is empty, or exactly equals SOME
 * publishable asset's name, it looks auto-filled and may be replaced. Anything
 * else is the user's words and is preserved. Comparing against the whole set
 * (not just the previously-selected asset) keeps this independent of whether
 * the graph has already applied the source change, which is the kind of
 * ordering assumption that breaks quietly later.
 */
export function nextAutofillTitle(currentTitle: string, newSourceId: string): string | null {
    const source = findPublishSource(newSourceId)
    if (!source) return null

    const title = currentTitle.trim()
    const looksAutofilled = title === "" || listPublishSources().some(s => s.label === title)
    if (!looksAutofilled) return null
    return source.label === title ? null : source.label
}
