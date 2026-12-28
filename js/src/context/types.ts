// context: the module's public types (#926 A8).

import type { AssetRef } from "../assets"
import type React from "react"
import type { GetBoundsFunction } from "./InternalDragContext"
import type { DocumentHandle } from "../document"

/** A paint color (channels 0..1, matches BrushSettings.color). */
export interface InternalDragColor {
    r: number
    g: number
    b: number
}

/**
 * The payload carried by an internal drag. A `color` comes from a color
 * control (the Paint toolbar swatch); a `brush` comes from the Brush picker
 * (`presetId`) or the Omni Library (`assetRef`, resolved to a preset on drop);
 * an `omni` comes from an Omni Menu item dragged onto the Board (a node, or an
 * image / subgraph asset), instantiated at the drop's world position (#259).
 *
 * Note: Omni Library *brushes* use `kind: "brush"` (with `assetRef`), not
 * `omni` — so the Action Bar's existing brush-drag reveal + slot-assign work
 * unchanged, while the Board's fallback handler still instantiates them.
 */
export type InternalDragPayload =
    | { kind: "color"; color: InternalDragColor }
    | {
        kind: "brush"
        presetId?: string
        assetRef?: AssetRef
        /** Transient cursor-ghost preview (a brush thumbnail texture id). Not
         *  persisted — drop handlers store only presetId/assetRef. */
        previewTextureId?: string
    }
    | {
        kind: "omni"
        /** The app action to run at the drop's world position. Opaque to this
         *  generic substrate (which must not depend on node-graph types); the
         *  Board drop handler in node-graph narrows it to its OmniMenuAction. */
        action: unknown
        /** Display label for the cursor ghost (node / asset name). */
        label?: string
        /** Optional thumbnail texture for the ghost (image / subgraph preview). */
        previewTextureId?: string
    }

export interface InternalDragState {
    /** Whether an internal drag is in progress. */
    isDragging: boolean
    /** Payload snapshot at drag start — read `payloadRef` for the live value. */
    payload: InternalDragPayload | null
    /** Position snapshot at drag start — read `positionRef` for the live value. */
    position: { x: number; y: number }
}

export interface InternalDropZoneBounds {
    x: number
    y: number
    width: number
    height: number
}

/**
 * A drop-zone handler. Returns `false` to DECLINE a payload it doesn't accept
 * (e.g. the Action Bar declining an `omni` node) — `notifyDrop` then keeps
 * looking, so a declined drop on a bounded zone falls through to the bounds-less
 * fallback zone (the Board). Returning `void`/`true` means "handled".
 */
export type InternalDropHandler = (payload: InternalDragPayload, x: number, y: number) => boolean | void

export interface InternalDragContextValue {
    /** Current drag state (only `isDragging` changes mid-drag). */
    state: InternalDragState
    /** Live payload — valid while dragging, null otherwise. Read on the hot path. */
    payloadRef: React.RefObject<InternalDragPayload | null>
    /** Live cursor position. Read on the hot path (ghost + hit-test). */
    positionRef: React.MutableRefObject<{ x: number; y: number }>
    /** Begin a drag with a payload at the given position. */
    startDrag: (payload: InternalDragPayload, x: number, y: number) => void
    /** Update the live cursor position. Ref-only — no re-render (hot path). */
    updateDrag: (x: number, y: number) => void
    /** End the drag with no drop (cancel / released outside any zone). */
    endDrag: () => void
    /** Register a drop zone. `getBounds` enables position hit-testing. */
    registerDropZone: (id: string, handler: InternalDropHandler, getBounds?: GetBoundsFunction) => void
    /** Unregister a drop zone. */
    unregisterDropZone: (id: string) => void
    /** Notify a drop at (x, y). Returns true if a zone handled it. */
    notifyDrop: (x: number, y: number) => boolean
    /** True if (x, y) is inside any bounded drop zone. Lets a drag source
     *  decide "am I over a target?" mid-drag without committing (e.g. the
     *  swatch suppressing Color Drop while over the Action Bar). */
    hitTest: (x: number, y: number) => boolean
    /** Subscribe to live drag-move updates (fires on each `updateDrag`, i.e.
     *  on actual pointer moves — not per frame). Returns an unsubscribe fn.
     *  A drop zone uses this to highlight the sub-target under the cursor
     *  without the provider re-rendering the tree. */
    subscribeDragMove: (fn: (x: number, y: number) => void) => () => void
}

/** The subset of a pointer event the gesture reads. */
export interface DragPointerEvent {
    x: number
    y: number
    stopPropagation?: () => void
    currentTarget?: {
        setPointerCapture?: () => void
        releasePointerCapture?: () => void
    }
}

export interface UseInternalDragSourceOptions {
    /** Pixel movement before a press becomes a drag. Default 4. */
    threshold?: number
    /** Called after a committed drop (over a zone), e.g. to close the menu. */
    onCommit?: () => void
}

export interface InternalDragSource {
    onPointerDown: (e: DragPointerEvent, payload: InternalDragPayload, onClick?: () => void) => void
    /** Returns true while driving a drag (caller should skip hover updates). */
    onPointerMove: (e: DragPointerEvent) => boolean
    onPointerUp: (e: DragPointerEvent) => void
    onLostPointerCapture: () => void
}

export interface DocumentContextValue {
    /** DocumentHandle for current document. Always non-null in production
     *  because the App stands up a tempDir-backed draft on launch and on
     *  "New Document" — see js/src/document/draft.ts. Stays nullable in
     *  the type so test harnesses (which mount components without an App)
     *  can render with no document. */
    handle: DocumentHandle | null
    /** Read asset bytes from the document's BlobStore. Use this with
     *  gpu.loadImageFromBytes — never write the bytes back out to disk
     *  just to feed a loadImageFromFile path. */
    readAsset: (assetPath: string) => ArrayBuffer | null
    /**
     * Embed an external file into the document.
     * Reads the file, writes to archive, adds to asset manifest.
     * @returns The assetRef path (e.g., "assets/import-abc123.png"). In
     *   production the always-live draft handle keeps this from being null;
     *   returns null only in test harnesses without a DocumentProvider, or
     *   when the source file can't be read.
     */
    embedFile: (externalPath: string) => string | null
    /** embedFile for a file Magerie wrote itself (a video proxy, the staged
     *  clipboard image): its scratch path is not kept as the reimport hint. */
    embedGeneratedFile: (path: string) => string | null
    /**
     * Embed an in-memory byte buffer into the document.
     * Used when the source isn't a local file (e.g., bytes fetched from R2 for
     * a chat-dropped image, or pasted from the clipboard).
     * @param extension Filename extension to give the embedded asset (e.g., "png").
     * @returns The assetRef path. In production the always-live draft handle
     *   keeps this from being null; returns null only in test harnesses
     *   without a DocumentProvider.
     */
    embedBuffer: (data: ArrayBuffer, extension: string) => string | null
}
