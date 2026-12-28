// Share — shape file
//
// Client-side types for publishing to magerie.com/share (#566).
// Scope and phases: docs/archive/design/sharing-space-design.md.
//
// This module is the app's half of the /share contract. The server half is
// `api/src/lib/publications.ts`; the two lists below MUST stay in step with
// its `PUBLICATION_KINDS` / `ENABLED_KINDS`, or the node offers a source the
// API rejects. A share-contract test pins the pairing.

/**
 * Item kinds the /share space understands.
 *
 * Deliberately the same four names as the server's `PUBLICATION_KINDS`, and
 * the first three are exactly `LIBRARY_ASSET_TYPES` from `js/src/library` -
 * that alignment is what lets the document asset registry BE the source list
 * (see publishSource.ts).
 */
export const PUBLICATION_KINDS = ["brush", "image", "subgraph", "graph"] as const
export type PublicationKind = typeof PUBLICATION_KINDS[number]

/**
 * Kinds that can actually be published today. Mirrors the server's
 * `ENABLED_KINDS`. P1 ships brush + image; subgraph and graph land with the
 * web graph viewer (#565) as P2.
 *
 * Kinds outside this set are filtered OUT of the source picker rather than
 * offered and rejected on press - an option that always fails is worse than
 * an option that is not there yet.
 */
export const ENABLED_PUBLICATION_KINDS: ReadonlySet<PublicationKind> = new Set<PublicationKind>([
    "brush",
    "image",
])

/** Author intent. Both are reachable by URL; only `public` is index-eligible. */
export const PUBLISH_VISIBILITIES = ["unlisted", "public", "private"] as const
export type PublishVisibility = typeof PUBLISH_VISIBILITIES[number]

/** Licenses offered in the Publish node's select. Mirrors the server's LICENSES. */
export const PUBLISH_LICENSES = [
    { label: "All rights reserved", value: "all-rights-reserved" },
    { label: "CC0 (public domain)", value: "cc0" },
    { label: "CC BY", value: "cc-by" },
    { label: "CC BY-SA", value: "cc-by-sa" },
    { label: "CC BY-NC", value: "cc-by-nc" },
] as const

/**
 * One publishable thing in the current document.
 *
 * Sourced from the document asset registry, so it is EXPORT-GATED: only nodes
 * the user marked exported appear. That flag is already the document's "I
 * intend to share this" marker ("Export = deliberate publish"), which is why
 * the Publish node does not invent a second one.
 */
export interface PublishSource {
    /** Node id of the exported asset. Stored in the node's `source` param. */
    id: string
    kind: PublicationKind
    /** Display label, from the asset's node label. */
    label: string
}

/** Result of resolving the node's `source` param against the live document. */
export interface PublishTarget {
    source: PublishSource | null
    /** Human-readable status line for the node body. */
    status: string
    /** True when the target is complete enough to attempt a publish. */
    ready: boolean
}

export interface ShareHttpOptions {
    url: string
    method?: string
    headers?: Record<string, string>
    body?: string | ArrayBuffer | Uint8Array
    timeoutSeconds?: number
}

export interface ShareHttpResponse {
    ok: boolean
    status: number
    body: string
    error?: string
}

export interface ShareError {
    error: string
    code: string
}

export type ShareResult<T> = { ok: true; data: T } | { ok: false } & ShareError

export interface PublishRequest {
    kind: PublicationKind
    title: string
    slug?: string
    description?: string
    tags?: string[]
    visibility: PublishVisibility
    /** portfolio | supplies (#602). The api derives allowFork from it. */
    presentation?: string
    license?: string
    allowFork: boolean
    coverHash: string
    bundleHash?: string
}

export interface PublishedItem {
    id: string
    /** Canonical URL segment (magerie.com/s/{shortId}); the owner page is
     *  /s/{shortId}/edit. Null only for rows older than short ids. */
    shortId: string | null
    slug: string
    kind: string
    title: string
    author: string | null
    visibility: string
    /** Canonical page, magerie.com/s/{id}. Stable across renames and
     *  republishes, so the Publish node can hand it out once. */
    url: string
    updatedAt: string
}

export interface PublishPayload {
    kind: PublicationKind
    title: string
    description?: string
    /** Raw comma-separated text straight off the node param. */
    tags?: string
    visibility: PublishVisibility
    /** portfolio | supplies (#602). The api derives allowFork from it. */
    presentation?: string
    license?: string
    allowFork: boolean
    /** Cover image bytes (PNG). */
    cover: Uint8Array
    /** Serialized NodePackage. Required when allowFork is set. */
    bundle?: Uint8Array
}
