// The live flipbook frames slot (#926 A3). Execution can't import canvas/,
// which owns the paint sessions, so canvas/ installs a reader here at module
// load. With none installed no frame has a live session, and readers fall back
// to the persisted frame asset. flipbook-frame-source.test pins the install
// from the app's boot path, so dropping it fails a test instead.

import type { FlipbookFrameSource } from "./types"

let source: FlipbookFrameSource | null = null

export function setFlipbookFrameSource(next: FlipbookFrameSource | null): void {
    source = next
}

export function getFlipbookFrameSource(): FlipbookFrameSource | null {
    return source
}
