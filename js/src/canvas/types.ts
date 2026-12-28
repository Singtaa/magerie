// Public types for canvas/. Canvas state lives in C++
// (`src/core/canvas/Canvas.h`); JS reaches it through opaque handles and the
// `magerie.canvas.*` binding.

import type { TimelapsePeek } from "../magerie-canvas"
import type { NativeStrokeSession } from "./nativePainting"
import type { AssetLocation } from "../document"

export type { CanvasHandle } from "../magerie"

/** A parked recording still in its document (#766 P2-5). */
export interface PendingTimelapseSource {
    /** Bring the recording's segments into the segment folder (inline) and
     *  read its manifest; undefined when the document cannot supply it.
     *  Not cached: the bytes are held only by whoever asked. */
    load(): ArrayBuffer | undefined
    /** The recording's stored bytes (manifest + segments), from the
     *  document's metadata, for the History popover's size. */
    readonly byteSize: number
    /** Its log's shape without loading it (#766 P2-7), for the Timelapse
     *  node; undefined when it cannot be read. Read off the main thread:
     *  "loading" until it lands, then `onLanded` runs. */
    info(onLanded?: () => void): TimelapsePeek | "loading" | undefined
    /** Bring it into `session` without reading it here:
     *  NativeStrokeSession.resumeTimelapse. "running" while on its way (or
     *  waiting for a save to settle it), "done" when it landed already,
     *  false when it cannot resume (load it instead). */
    resume?(session: NativeStrokeSession): "running" | "done" | false
}

/** Options for {@link TextureLRU} (`createTextureLRU`, textureLRU.ts). */
export interface TextureLRUOptions {
    /** Most entries kept. Past it, the least recently used is released. */
    limit: number
    /** Free released textures one tick later instead of at once, for
     *  textures an Image element may still be bound to this frame. */
    deferRelease?: boolean
}

/**
 * A bounded, string-keyed cache of JS-owned GPU texture ids. Every texture
 * that leaves it (evicted, superseded, deleted, cleared) is released once.
 */
export interface TextureLRU {
    /** The live texture for `key`, marked most recently used. A texture
     *  freed under the cache is forgotten and reads as a miss. */
    get(key: string): string | undefined
    /** Store `textureId` under `key`. With a `group`, the entry previously
     *  filed under that group is released: one live entry per group. */
    set(key: string, textureId: string, group?: string): void
    /** Release every entry whose key matches. Returns how many. */
    deleteWhere(match: (key: string) => boolean): number
    /** Release every entry. */
    clear(): void
    readonly size: number
}

// Paint-session directory (paintSessionDirectory.ts, #820 item 6)

/** A paint session and its JS-to-native layer map ("" aliases the first
 *  native layer). usePainting's NativeSessionEntry. */
export interface PaintSessionEntry {
    session: NativeStrokeSession
    layerMap: Map<string, string>
}

export type PaintState = "live" | "handed" | "zombie" | "evicting" | "returned"

/** What getPaintEntry returns: the entry and where it sits now. */
export interface PaintEntry extends PaintSessionEntry {
    state: PaintState
}

/** Where a session goes past the delete depth (#804). Without one (a board
 *  outside the App) it is released, and undoing that delete gives the node
 *  back without its paint. */
export interface PaintEvictionPolicy {
    /** `nodeId` is evicting: write it, then call releasePaintEntry. It may
     *  be taken back (an undo) before then: check getPaintEntry first. */
    evict(nodeId: string): void
    /** A flipbook went past the delete depth or budget: its frames' PNGs
     *  are parked for the undo (peekPendingFlipbookFrameBytes). The App's
     *  persister writes them into the document and frees the copies in
     *  memory (#844); without it they stay parked in memory. */
    flipbookEvicted?(nodeId: string, frameIds: readonly string[]): void
}

// Flipbook frame stores (flipbookSessions.ts, #469)

export interface FlipbookFrameSession {
    session: NativeStrokeSession
    /** The frame's single paint layer (Phase 4 lockstep tracks widen this). */
    layerId: string
}

/** A Flipbook node's frames: one native canvas each. */
export interface FlipbookNodeSessions {
    width: number
    height: number
    /** frameId -> live session (one native Canvas per frame). */
    frames: Map<string, FlipbookFrameSession>
    /** Sessions parked by frame delete, kept alive for undo (LRU-capped). */
    parked: Map<string, FlipbookFrameSession>
    activeFrameId: string | null
    /** In-memory content revision: bumped on every frame pixel mutation or
     *  frame-list op. Phase 3 compares against params.bakeRevision for the
     *  stale badge. */
    contentRevision: number
    /** The frame strip's re-render signal: bumped with contentRevision and
     *  when a frame's canvas is made or revived (a frame landing after an
     *  open changes no content). */
    thumbRevision: number
}

/** A flipbook's place in the paint-session directory: `live` and `handed`
 *  as an Image entry's; `zombie` after a delete; `evicting` past the
 *  delete depth or byte budget, while its frames encode to bytes off the
 *  main thread (#843), after which it is released. */
export type FlipbookState = "live" | "handed" | "zombie" | "evicting"

/** What getFlipbookEntry returns: the node's frame store and its state,
 *  read-only (the directory's own record: no copy per call, as the board
 *  asks on every render). */
export interface FlipbookEntry {
    readonly store: FlipbookNodeSessions
    readonly state: FlipbookState
}

/** A parked frame whose PNG is in the open document, not held here. */
export interface DocumentFrame {
    /** Its bytes, read from the document on the main thread. */
    read(): ArrayBuffer | null
    /** Where a worker reads it instead; null when only `read` reaches it. */
    readonly location: AssetLocation | null
}

export interface LandedFrame {
    textureId: string
    width: number
    height: number
}

export type FlipbookFrameLoadState = "none" | "loading" | "settled"

/** What carries a stroke painted on a screen canvas onto a picture
 *  (ProjectedStrokeSession; mesh-paint makes the one for a 3D model). */
export interface StrokeProjector {
    /** The screen canvas the brush paints on, pixels. */
    readonly screenWidth: number
    readonly screenHeight: number
    /** The screen stroke (a texture at the screen canvas's size) onto the
     *  picture: a texture at the picture's size, the caller's to release, and
     *  the picture's rects (x0, y0, x1, y1, ...) where `screenBox` (x0, y0,
     *  x1, y1 on the screen canvas, what changed) reaches. Null when it
     *  cannot. */
    project(screenStroke: string, screenBox: readonly number[]): { textureId: string; rects: number[] } | null
    /** The stroke is over: let go of what it made. */
    release(): void
}
