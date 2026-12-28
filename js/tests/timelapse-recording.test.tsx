// Timelapse recording log (#458 Phase 2 / #461) — native contract.
//
// Pins the CanvasRecorder surface through the canvas bindings: arming +
// lazy Base capture at the first mutation's entry, per-event bbox patches
// for strokes / undo / redo / layer ops, read-only replay (pixel-checked),
// staleness on mutate-while-stopped, purge, byteSize, and the
// serialize/load round-trip that Phase 2B persists into the .mage.

import { describe, test, expect } from "./framework"
import { createNativeStrokeSession, registerPaintSession, unregisterPaintSession, clearPendingTimelapses, hasPendingTimelapse, getPendingTimelapse, discardPendingTimelapse, hasDiscardedTimelapse } from "../src/canvas"
import { createDocument } from "../src/document"
import { createGraphNode, graphToDocumentGraph } from "../src/node-graph"
import { bakeTimelapseRecordings, restoreTimelapseRecordings } from "../src/app"
import type { CanvasStrokeOpts } from "../src/magerie"
import { parkRecordingsFromDocument, timelapseResumesLanded } from "./test-helpers"

describe("canvas timelapse recording (#461)", () => {
    const opts = (color: { r: number; g: number; b: number; a: number },
                  extras: Partial<CanvasStrokeOpts> = {}): CanvasStrokeOpts => ({
        size: 12, opacity: 1, flow: 1, spacing: 0.1,
        blendMode: "normal",
        color,
        ...extras,
    })

    type Handle = NonNullable<ReturnType<NonNullable<typeof magerie.canvas>["create"]>>

    const stroke = (handle: Handle, layer: string,
                    color: { r: number; g: number; b: number; a: number },
                    x: number, y: number,
                    extras: Partial<CanvasStrokeOpts> = {}) => {
        handle.beginStroke(layer, opts(color, extras))
        handle.dab(x, y, 4, 1, 0)
        handle.commitStroke()
    }

    /** Run frames until `landed()`, for up to `ms` of wall time. A frame's
     *  drain only READS a patch and hands it to an encoder thread; its bytes
     *  land when the encode finishes, which is wall time, not a frame count.
     *  A fixed 64 frames lost that race on Windows: a 512x512 encode took
     *  ~14 ms while 64 frames took 8. */
    const renderUntil = (landed: () => boolean, ms = 5000): void => {
        const t0 = Date.now()
        while (!landed() && Date.now() - t0 < ms) magerie.forceRender()
    }

    const pixelAt = (texId: string, x: number, y: number) => {
        const rb = magerie.gpu!.readbackTexture(texId)!
        const i = (y * rb.width + x) * 4
        return [rb.data[i], rb.data[i + 1], rb.data[i + 2], rb.data[i + 3]]
    }

    test("records base + per-stroke patches; replay reconstructs each state", () => {
        const handle = magerie.canvas!.create(32, 32)!
        const layer = handle.addLayer()
        expect(handle.timelapseFrameCount()).toBe(0)
        handle.startTimelapseRecording()
        expect(handle.isTimelapseRecording()).toBe(true)
        // Arming does NOT capture — the Base lands at the first
        // mutation's entry, when bootstrap pixels are guaranteed real.
        expect(handle.timelapseFrameCount()).toBe(0)

        stroke(handle, layer, { r: 1, g: 0, b: 0, a: 1 }, 8, 8)     // -> Base + Stroke
        expect(handle.timelapseFrameCount()).toBe(2)
        stroke(handle, layer, { r: 0, g: 1, b: 0, a: 1 }, 24, 24)   // -> +Stroke
        expect(handle.timelapseFrameCount()).toBe(3)
        expect(handle.timelapseByteSize()).toBeGreaterThan(0)

        // Frame 0 = Base (pre-first-stroke): both spots blank.
        const f0 = handle.renderTimelapseFrame(0)
        expect(f0.length).toBeGreaterThan(0)
        expect(pixelAt(f0, 8, 8)[3]).toBe(0)
        expect(pixelAt(f0, 24, 24)[3]).toBe(0)
        // Frame 1 = after stroke 1 (monotonic fast path from frame 0).
        const f1 = handle.renderTimelapseFrame(1)
        expect(pixelAt(f1, 8, 8)[0]).toBeGreaterThan(200)
        expect(pixelAt(f1, 24, 24)[3]).toBe(0)
        // Frame 2 = both strokes.
        const f2 = handle.renderTimelapseFrame(2)
        expect(pixelAt(f2, 8, 8)[0]).toBeGreaterThan(200)
        expect(pixelAt(f2, 24, 24)[1]).toBeGreaterThan(200)
        // Backward seek rebuilds from Base correctly.
        const f1again = handle.renderTimelapseFrame(1)
        expect(pixelAt(f1again, 24, 24)[3]).toBe(0)
        handle.release()
    })

    test("endTimelapseReplay frees the replay scratch; the next replay rebuilds (#845)", () => {
        const gpu = magerie.gpu!
        const handle = magerie.canvas!.create(32, 32)!
        const layer = handle.addLayer()
        handle.startTimelapseRecording()
        stroke(handle, layer, { r: 1, g: 0, b: 0, a: 1 }, 8, 8)
        stroke(handle, layer, { r: 0, g: 1, b: 0, a: 1 }, 24, 24)
        // Queued captures hold staging textures: let them land first.
        renderUntil(() => !magerie.canvas!.timelapseCaptureStats().pendingWork)
        const before = gpu.getTextureCount()
        for (let k = 0; k < handle.timelapseFrameCount(); k++) expect(handle.renderTimelapseFrame(k).length).toBeGreaterThan(0)
        expect(gpu.getTextureCount()).toBeGreaterThan(before)   // the walk held a scratch
        handle.endTimelapseReplay()
        expect(gpu.getTextureCount()).toBe(before)
        // A later walk still replays right, from the Base.
        const f2 = handle.renderTimelapseFrame(2)
        expect(pixelAt(f2, 8, 8)[0]).toBeGreaterThan(200)
        expect(pixelAt(f2, 24, 24)[1]).toBeGreaterThan(200)
        handle.endTimelapseReplay()
        expect(gpu.getTextureCount()).toBe(before)
        handle.release()
    })

    test("undo and redo are recorded as replayable events (as-drawn)", () => {
        const handle = magerie.canvas!.create(32, 32)!
        const layer = handle.addLayer()
        handle.startTimelapseRecording()
        stroke(handle, layer, { r: 1, g: 0, b: 0, a: 1 }, 8, 8)
        handle.undo()      // -> +Undo event
        handle.redo()      // -> +Redo event
        expect(handle.timelapseFrameCount()).toBe(4)   // Base, Stroke, Undo, Redo
        // Frame 2 (after undo): stroke gone. Frame 3 (after redo): back.
        const f2 = handle.renderTimelapseFrame(2)
        expect(pixelAt(f2, 8, 8)[3]).toBe(0)
        const f3 = handle.renderTimelapseFrame(3)
        expect(pixelAt(f3, 8, 8)[0]).toBeGreaterThan(200)
        handle.release()
    })

    test("layer-prop changes record only on real visual change", () => {
        const handle = magerie.canvas!.create(16, 16)!
        const layer = handle.addLayer()
        handle.startTimelapseRecording()
        stroke(handle, layer, { r: 1, g: 0, b: 0, a: 1 }, 8, 8)
        const before = handle.timelapseFrameCount()
        // Idempotent re-set (what syncNativeLayersForNode does every
        // reconcile) must NOT append a full-canvas patch.
        const props = handle.getLayerProps(layer)!
        handle.setLayerProps(layer, props)
        expect(handle.timelapseFrameCount()).toBe(before)
        // A real opacity change records one LayerOp event.
        handle.setLayerProps(layer, { ...props, opacity: 0.5 })
        expect(handle.timelapseFrameCount()).toBe(before + 1)
        handle.release()
    })

    test("mutating while stopped marks the log stale; restart BRIDGES the gap", () => {
        const handle = magerie.canvas!.create(16, 16)!
        const layer = handle.addLayer()
        handle.startTimelapseRecording()
        stroke(handle, layer, { r: 1, g: 0, b: 0, a: 1 }, 4, 4)
        expect(handle.timelapseFrameCount()).toBe(2)
        handle.stopTimelapseRecording()
        stroke(handle, layer, { r: 0, g: 1, b: 0, a: 1 }, 12, 12)   // missed
        expect(handle.timelapseFrameCount()).toBe(2)                 // frozen
        expect(handle.timelapseIsStale()).toBe(true)
        // Restart NEVER destroys the log (an accidental toggle must not
        // cost hours of recording): a full-canvas Bridge jump-cuts the gap.
        handle.startTimelapseRecording()
        expect(handle.timelapseIsStale()).toBe(false)
        expect(handle.timelapseFrameCount()).toBe(3)                 // + Bridge
        // Frame 1 still replays the pre-pause state; frame 2 (the bridge)
        // carries BOTH strokes.
        const f1 = handle.renderTimelapseFrame(1)
        expect(pixelAt(f1, 4, 4)[0]).toBeGreaterThan(200)
        expect(pixelAt(f1, 12, 12)[3]).toBe(0)
        const f2 = handle.renderTimelapseFrame(2)
        expect(pixelAt(f2, 4, 4)[0]).toBeGreaterThan(200)
        expect(pixelAt(f2, 12, 12)[1]).toBeGreaterThan(200)
        handle.release()
    })

    test("layer-op captures defer + coalesce; a drag costs one event (#461 review)", () => {
        const handle = magerie.canvas!.create(16, 16)!
        const layer = handle.addLayer()
        handle.startTimelapseRecording()
        stroke(handle, layer, { r: 1, g: 0, b: 0, a: 1 }, 8, 8)
        expect(handle.timelapseFrameCount()).toBe(2)
        const bytesBefore = handle.timelapseByteSize()
        const props = handle.getLayerProps(layer)!
        // Simulate an opacity DRAG: many interim prop commits. Each must
        // only set the pending flag — no per-tick capture (byteSize flat).
        for (let i = 1; i <= 10; i++) {
            handle.setLayerProps(layer, { ...props, opacity: 1 - i * 0.05 })
        }
        expect(handle.timelapseFrameCount()).toBe(3)   // pending counts once
        expect(handle.timelapseByteSize()).toBe(bytesBefore)   // nothing captured yet
        // The next boundary (a stroke) materializes ONE coalesced patch at
        // the gesture's settled opacity, then records the stroke.
        stroke(handle, layer, { r: 0, g: 1, b: 0, a: 1 }, 4, 4)
        expect(handle.timelapseFrameCount()).toBe(4)
        expect(handle.timelapseByteSize()).toBeGreaterThan(bytesBefore)
        // Frame 2 = the settled layer-op state: the red stroke at 50%.
        const f2 = handle.renderTimelapseFrame(2)
        const red = pixelAt(f2, 8, 8)
        expect(red[3]).toBeGreaterThan(100)
        expect(red[3]).toBeLessThan(200)   // ~50% opacity, not full
        handle.release()
    })

    test("renderTimelapseFrame materializes a pending layer op on demand", () => {
        const handle = magerie.canvas!.create(16, 16)!
        const layer = handle.addLayer()
        handle.startTimelapseRecording()
        stroke(handle, layer, { r: 1, g: 0, b: 0, a: 1 }, 8, 8)
        const props = handle.getLayerProps(layer)!
        handle.setLayerProps(layer, { ...props, opacity: 0.5 })
        expect(handle.timelapseFrameCount()).toBe(3)
        // No stroke followed — replay itself must materialize the patch.
        const f2 = handle.renderTimelapseFrame(2)
        expect(f2.length).toBeGreaterThan(0)
        expect(pixelAt(f2, 8, 8)[3]).toBeLessThan(200)
        handle.release()
    })

    test("stopping the recording lands a pending layer op, so the last frame renders (#766)", () => {
        // Found on Windows: Stop() left a deferred layer-op patch
        // pending while FrameCount still counted it, and a stopped recorder
        // never materializes it, so a layer change followed by a Record
        // toggle-off made the last frame fail to render.
        const handle = magerie.canvas!.create(16, 16)!
        const layer = handle.addLayer()
        handle.startTimelapseRecording()
        stroke(handle, layer, { r: 1, g: 0, b: 0, a: 1 }, 8, 8)
        const props = handle.getLayerProps(layer)!
        handle.setLayerProps(layer, { ...props, opacity: 0.5 })
        handle.stopTimelapseRecording()
        expect(handle.isTimelapseRecording()).toBe(false)
        expect(handle.timelapseFrameCount()).toBe(3)
        const f2 = handle.renderTimelapseFrame(2)
        expect(f2.length).toBeGreaterThan(0)
        expect(pixelAt(f2, 8, 8)[3]).toBeLessThan(200)   // the half-opacity layer
        // The saved log carries it too.
        const bytes = handle.serializeTimelapse()!
        const reload = magerie.canvas!.create(16, 16)!
        expect(reload.loadTimelapse(bytes)).toBe(true)
        expect(reload.timelapseFrameCount()).toBe(3)
        reload.release()
        handle.release()
    })

    test("seekHistory's fast path records a Bridge event (#461 review)", () => {
        const handle = magerie.canvas!.create(16, 16)!
        const layer = handle.addLayer()
        handle.startTimelapseRecording()
        // wetBlur strokes force FULL-CANVAS snapshots, which is what the
        // fast pointer-shift seek requires (cropped entries take the
        // serial fallback, which records per-step via Undo/Redo).
        stroke(handle, layer, { r: 1, g: 0, b: 0, a: 1 }, 4, 4, { wetBlur: 0.5 })
        stroke(handle, layer, { r: 0, g: 1, b: 0, a: 1 }, 12, 12, { wetBlur: 0.5 })
        expect(handle.timelapseFrameCount()).toBe(3)
        expect(handle.seekHistory(0)).toBe(true)
        // The multi-entry jump landed as ONE Bridge event showing the
        // post-seek (blank) state.
        expect(handle.timelapseFrameCount()).toBe(4)
        const f3 = handle.renderTimelapseFrame(3)
        expect(pixelAt(f3, 4, 4)[3]).toBe(0)
        expect(pixelAt(f3, 12, 12)[3]).toBe(0)
        handle.release()
    })

    test("corrupt event count fails Load cleanly instead of allocating (#461 review)", () => {
        const handle = magerie.canvas!.create(16, 16)!
        // Valid magic + version + flags, then count = 0xFFFFFFFF with no
        // event payload: must return false (plausibility check), not throw
        // from a ~250GB vector reserve.
        const bytes = new Uint8Array(16)
        const dv = new DataView(bytes.buffer)
        dv.setUint32(0, 0x434c5254, true)   // 'TLRC' magic (LE)
        dv.setUint32(4, 1, true)            // version
        dv.setUint32(8, 0, true)            // flags
        dv.setUint32(12, 0xffffffff, true)  // absurd event count
        expect(handle.loadTimelapse(bytes)).toBe(false)
        expect(handle.timelapseFrameCount()).toBe(0)
        handle.release()
    })

    test("serialize/load round-trips the log; replay works after load", () => {
        const handle = magerie.canvas!.create(32, 32)!
        const layer = handle.addLayer()
        handle.startTimelapseRecording()
        stroke(handle, layer, { r: 1, g: 0, b: 0, a: 1 }, 8, 8)
        stroke(handle, layer, { r: 0, g: 1, b: 0, a: 1 }, 24, 24)
        const bytes = handle.serializeTimelapse()
        expect(bytes).toBeDefined()
        expect(bytes!.byteLength).toBeGreaterThan(0)

        // Load into a FRESH canvas (the doc-open path) and replay.
        const fresh = magerie.canvas!.create(32, 32)!
        expect(fresh.loadTimelapse(bytes!)).toBe(true)
        expect(fresh.timelapseFrameCount()).toBe(3)
        const f2 = fresh.renderTimelapseFrame(2)
        expect(pixelAt(f2, 8, 8)[0]).toBeGreaterThan(200)
        expect(pixelAt(f2, 24, 24)[1]).toBeGreaterThan(200)
        // Malformed input fails cleanly and leaves the log purged.
        expect(fresh.loadTimelapse(new Uint8Array([1, 2, 3]))).toBe(false)
        expect(fresh.timelapseFrameCount()).toBe(0)
        handle.release()
        fresh.release()
    })

    test("purge drops the log; recording continues with a fresh base", () => {
        const handle = magerie.canvas!.create(16, 16)!
        const layer = handle.addLayer()
        handle.startTimelapseRecording()
        stroke(handle, layer, { r: 1, g: 0, b: 0, a: 1 }, 8, 8)
        expect(handle.timelapseFrameCount()).toBe(2)
        handle.purgeTimelapse()
        expect(handle.timelapseFrameCount()).toBe(0)
        expect(handle.timelapseByteSize()).toBe(0)
        stroke(handle, layer, { r: 0, g: 1, b: 0, a: 1 }, 4, 4)
        expect(handle.timelapseFrameCount()).toBe(2)
        handle.release()
    })

    test("pending .mage bytes apply once the session registers (#461 Phase 2B)", async () => {
        // The doc-open path parks recording bytes BEFORE any session
        // exists; registerPaintSession brings them in (off the main thread
        // too) so the loaded log replays and resumes appending.
        const donor = magerie.canvas!.create(16, 16)!
        const donorLayer = donor.addLayer()
        donor.startTimelapseRecording()
        stroke(donor, donorLayer, { r: 1, g: 0, b: 0, a: 1 }, 8, 8)
        const bytes = donor.serializeTimelapse()!
        donor.release()
        const buf = bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength) as ArrayBuffer

        const parked = parkRecordingsFromDocument({ imgP: buf })
        const session = createNativeStrokeSession(16, 16)!
        registerPaintSession("imgP", session)
        expect(await timelapseResumesLanded(["imgP"])).toBe(true)
        expect(session.timelapseFrameCount()).toBe(2)
        const f1 = session.renderTimelapseFrame(1)
        expect(pixelAt(f1, 8, 8)[0]).toBeGreaterThan(200)
        unregisterPaintSession("imgP")
        session.release()
        clearPendingTimelapses()
        parked.dispose()
    })

    test("unappliable pending bytes stay parked (older build must not destroy them)", () => {
        const parked = parkRecordingsFromDocument({ imgBad: new Uint8Array([9, 9, 9, 9]) })
        const session = createNativeStrokeSession(16, 16)!
        registerPaintSession("imgBad", session)
        // Load failed -> bytes remain parked, so the save flow's delete
        // guard keeps the on-disk asset intact.
        expect(hasPendingTimelapse("imgBad")).toBe(true)
        expect(session.timelapseFrameCount()).toBe(0)
        unregisterPaintSession("imgBad")
        clearPendingTimelapses()
        session.release()
        parked.dispose()
    })

    test("persistence survives the save's orphan-GC sweep and restores (#461 review)", async () => {
        // The REAL save flow: bake -> gcOrphanAssets -> reload. Before the
        // reachability pin, gcOrphanAssets deleted the freshly-written
        // timelapse asset in the same save (the ordering comment protected
        // nothing) and persistence silently never worked.
        clearPendingTimelapses()
        const session = createNativeStrokeSession(32, 32)!
        const layer = session.addLayer()
        session.startTimelapseRecording()
        session.begin(layer, opts({ r: 1, g: 0, b: 0, a: 1 }))
        session.dab(8, 8, 4, 1, 0)
        session.commit()
        registerPaintSession("imgGC", session)

        const dir = magerie.fs.join(magerie.fs.tempDir, "magerie-tl-gc-test")
        magerie.fs.mkdir(dir, true)
        const docPath = magerie.fs.join(dir, `gc-${Date.now()}.mage`)
        const created = createDocument(docPath, "gc-test")
        expect(created.ok).toBe(true)
        if (!created.ok) return
        const handle = created.value
        const img = createGraphNode({ type: "image", id: "imgGC", x: 0, y: 0 })
        handle.updateGraph(graphToDocumentGraph({ nodes: [img], connections: [] }))
        bakeTimelapseRecordings({ nodes: [img], connections: [] } as never, handle)
        handle.gcOrphanAssets()
        expect(handle.save().ok).toBe(true)
        // Asset survived the sweep...
        expect(handle.readAsset("timelapse-imgGC")).not.toBe(null)
        // ...and the restore side parks it for the next session, which
        // resumes the full log.
        restoreTimelapseRecordings(handle.document, handle)
        expect(hasPendingTimelapse("imgGC")).toBe(true)
        const fresh = createNativeStrokeSession(32, 32)!
        registerPaintSession("imgGC", fresh)
        expect(await timelapseResumesLanded(["imgGC"])).toBe(true)
        expect(fresh.timelapseFrameCount()).toBe(2)
        unregisterPaintSession("imgGC")
        clearPendingTimelapses()
        handle.close()
        session.release()
        fresh.release()
    })

    test("getPendingTimelapse is a non-consuming read (bake-fallback contract)", () => {
        // The Timelapse bake and the History popover's size label read the
        // parked recording WITHOUT a live session; the bytes must stay
        // parked so registerPaintSession can still resume the log later.
        const parked = parkRecordingsFromDocument({ imgR: new Uint8Array([5, 5, 5]) })
        const read = getPendingTimelapse("imgR")
        expect(read ? Array.from(new Uint8Array(read)) : null).toEqual([5, 5, 5])
        expect(hasPendingTimelapse("imgR")).toBe(true)   // still parked
        clearPendingTimelapses()
        expect(getPendingTimelapse("imgR")).toBeUndefined()
        parked.dispose()
    })

    test("sessionless purge tombstones: bytes drop now, the asset dies at the next save", () => {
        // Doc reopened, user purges from the History popover BEFORE
        // painting: no live session exists, so the save flow's
        // empty-live-log delete branch can never fire. The tombstone
        // carries the intent to the next save.
        const parked = parkRecordingsFromDocument({ imgD: new Uint8Array([1, 2, 3]) })
        discardPendingTimelapse("imgD")
        expect(hasPendingTimelapse("imgD")).toBe(false)
        expect(hasDiscardedTimelapse("imgD")).toBe(true)

        const dir = magerie.fs.join(magerie.fs.tempDir, "magerie-tl-discard-test")
        magerie.fs.mkdir(dir, true)
        const docPath = magerie.fs.join(dir, `discard-${Date.now()}.mage`)
        const created = createDocument(docPath, "discard-test")
        expect(created.ok).toBe(true)
        if (!created.ok) return
        const handle = created.value
        const img = createGraphNode({ type: "image", id: "imgD", x: 0, y: 0 })
        handle.updateGraph(graphToDocumentGraph({ nodes: [img], connections: [] }))
        handle.writeAsset("timelapse-imgD", "timelapse", new Uint8Array([9, 9]).buffer as ArrayBuffer)
        bakeTimelapseRecordings({ nodes: [img], connections: [] } as never, handle)
        expect(handle.readAsset("timelapse-imgD")).toBe(null)
        // NOT consumed by the save: the user save and the autosave sidecar
        // both need to see it (deleteAsset is idempotent across handles).
        expect(hasDiscardedTimelapse("imgD")).toBe(true)
        // A registering session supersedes the tombstone — live-session
        // rules own the asset from here.
        const session = createNativeStrokeSession(16, 16)!
        registerPaintSession("imgD", session)
        expect(hasDiscardedTimelapse("imgD")).toBe(false)
        unregisterPaintSession("imgD")
        session.release()
        clearPendingTimelapses()
        handle.close()
        parked.dispose()
    })

    test("unarmed canvases never record (scratch canvases stay free)", () => {
        const handle = magerie.canvas!.create(16, 16)!
        const layer = handle.addLayer()
        stroke(handle, layer, { r: 1, g: 0, b: 0, a: 1 }, 8, 8)
        expect(handle.timelapseFrameCount()).toBe(0)
        expect(handle.isTimelapseRecording()).toBe(false)
        expect(handle.renderTimelapseFrame(0)).toBe("")
        expect(handle.serializeTimelapse()).toBeUndefined()
        handle.release()
    })

    // #488 P2b: captures defer off the stroke-commit path
    // Mutation time only CROPS (GPU blit); readback + PNG encode run one
    // per frame from App::Update, never while a stroke is in flight.
    // timelapseByteSize counts MATERIALIZED bytes and never flushes, so it
    // observes the deferral; timelapseFrameCount / renderTimelapseFrame /
    // serializeTimelapse flush first, so their contracts are unchanged.

    test("commit defers readback+encode; the App::Update drain materializes at idle (#488 P2b)", () => {
        // The synchronous readback path, whose crops wait for the per-frame
        // drain: an async readback that completes within the commit (D3D11)
        // can land a capture at the next one (#766).
        magerie.canvas!.setTimelapseAsyncReadback(false)
        const handle = magerie.canvas!.create(32, 32)!
        const layer = handle.addLayer()
        handle.startTimelapseRecording()

        stroke(handle, layer, { r: 1, g: 0, b: 0, a: 1 }, 8, 8)
        stroke(handle, layer, { r: 0, g: 1, b: 0, a: 1 }, 24, 24)
        // The two commits above must not have paid readback/encode inline.
        expect(handle.timelapseByteSize()).toBe(0)

        // forceRender runs App::Update -> registry drain (one patch per
        // frame across ALL canvases), and the encode lands off the frame.
        renderUntil(() => handle.timelapseByteSize() > 0)
        expect(handle.timelapseByteSize()).toBeGreaterThan(0)

        // frameCount flushes the remainder; replay parity survives the
        // deferred pipeline (frame 1 = first stroke only, frame 2 = both).
        expect(handle.timelapseFrameCount()).toBe(3)
        const f1 = handle.renderTimelapseFrame(1)
        expect(pixelAt(f1, 8, 8)[3]).toBeGreaterThan(0)
        expect(pixelAt(f1, 24, 24)[3]).toBe(0)
        const f2 = handle.renderTimelapseFrame(2)
        expect(pixelAt(f2, 24, 24)[3]).toBeGreaterThan(0)
        handle.release()
        magerie.canvas!.setTimelapseAsyncReadback(true)
    })

    test("mid-stroke drain: SMALL patches materialize, LARGE ones wait for pen-up (#488 P2b / #554 D5)", () => {
        // #554 D5 revised the #488 contract: dab recording queues ~1 crop
        // per frame DURING a stroke, so the queue must drain then too —
        // but only for small patches (sub-ms readback; encode on the
        // worker). A large front patch still blocks until pen-up, and
        // FIFO means everything behind it waits with it. The area budget
        // governs SYNCHRONOUS reads (an async one costs the frame nothing,
        // #766), so this runs on the synchronous readback path.
        magerie.canvas!.setTimelapseAsyncReadback(false)
        const a = magerie.canvas!.create(32, 32)!          // Base = 1024 px: small
        const aLayer = a.addLayer()
        a.startTimelapseRecording()
        stroke(a, aLayer, { r: 1, g: 0, b: 0, a: 1 }, 8, 8)   // pending on A
        expect(a.timelapseByteSize()).toBe(0)

        const big = magerie.canvas!.create(512, 512)!      // Base = 262144 px: large
        const bigLayer = big.addLayer()
        big.startTimelapseRecording()
        stroke(big, bigLayer, { r: 0, g: 1, b: 0, a: 1 }, 100, 100)   // pending: Base(large) then stroke(small)
        expect(big.timelapseByteSize()).toBe(0)

        const b = magerie.canvas!.create(32, 32)!
        const bLayer = b.addLayer()
        b.beginStroke(bLayer, opts({ r: 0, g: 0, b: 1, a: 1 }))
        b.dab(16, 16, 4, 1, 0)
        // B mid-stroke: A's small patches drain; BIG's queue stays frozen
        // behind its large Base (FIFO: the small stroke patch behind it
        // must not jump the queue). Held means its crops are still queued
        // for readback (pendingCropBytes), not merely that no bytes landed
        // yet: an encode in flight shows no bytes either.
        const bigBase = 512 * 512 * 4
        renderUntil(() => a.timelapseByteSize() > 0)
        expect(a.timelapseByteSize()).toBeGreaterThan(0)
        for (let i = 0; i < 8; i++) magerie.forceRender()
        expect(big.timelapseStorage().pendingCropBytes).toBeGreaterThan(bigBase)
        expect(big.timelapseByteSize()).toBe(0)

        // Pen-up: the per-frame drain reads BIG's queue within frames, and
        // its bytes land when the encoder finishes.
        b.commitStroke()
        let frames = 0
        while (big.timelapseStorage().pendingCropBytes > 0 && frames < 64) { magerie.forceRender(); frames++ }
        expect(big.timelapseStorage().pendingCropBytes).toBe(0)
        renderUntil(() => big.timelapseByteSize() > 0)
        expect(big.timelapseByteSize()).toBeGreaterThan(0)
        b.release()
        big.release()
        a.release()
        magerie.canvas!.setTimelapseAsyncReadback(true)
    })

    test("serialize flushes pending captures - a save right after commit carries the full log (#488 P2b)", () => {
        const src = magerie.canvas!.create(32, 32)!
        const layer = src.addLayer()
        src.startTimelapseRecording()
        stroke(src, layer, { r: 1, g: 0, b: 0, a: 1 }, 8, 8)
        // No frame tick, no count read: serialize must materialize itself.
        const bytes = src.serializeTimelapse()
        expect(bytes !== undefined && bytes!.length > 0).toBe(true)

        const dst = magerie.canvas!.create(32, 32)!
        expect(dst.loadTimelapse(bytes!)).toBe(true)
        expect(dst.timelapseFrameCount()).toBe(2)   // Base + Stroke
        const f1 = dst.renderTimelapseFrame(1)
        expect(pixelAt(f1, 8, 8)[3]).toBeGreaterThan(0)
        dst.release()
        src.release()
    })

    test("purge with pending captures drops them cleanly; recording stays armed (#488 P2b)", () => {
        // The synchronous readback path, as the drain tests above: an async
        // readback that completes within the commit (D3D11) hands the Base
        // to an encoder at once, and the Stroke's capture lands it, so
        // "still queued" would not hold (#1288: 2 of 191 Windows fulls).
        // The landed case is the next test.
        magerie.canvas!.setTimelapseAsyncReadback(false)
        const handle = magerie.canvas!.create(32, 32)!
        const layer = handle.addLayer()
        handle.startTimelapseRecording()
        stroke(handle, layer, { r: 1, g: 0, b: 0, a: 1 }, 8, 8)
        const before = handle.timelapseByteSize()
        expect(before === 0 ? "still queued" : `${before} bytes landed before the purge`).toBe("still queued")
        handle.purgeTimelapse()
        expect(handle.timelapseFrameCount()).toBe(0)
        expect(handle.timelapseByteSize()).toBe(0)
        // Next mutation re-seeds a Base + Stroke.
        stroke(handle, layer, { r: 0, g: 1, b: 0, a: 1 }, 24, 24)
        expect(handle.timelapseFrameCount()).toBe(2)
        handle.release()
        magerie.canvas!.setTimelapseAsyncReadback(true)
    })

    test("purge with a capture already landed drops it too; recording re-seeds (#1288)", () => {
        // The state two Windows fulls reached by chance: the Base landed and
        // the Stroke still on its way. Landed on purpose here: frames
        // mid-stroke drain a small front patch (#554 D5; a count read does
        // not flush mid-stroke), so the Base lands, and the commit queues
        // the Stroke behind it. The shipped async readback path.
        const handle = magerie.canvas!.create(32, 32)!
        const layer = handle.addLayer()
        handle.startTimelapseRecording()
        handle.beginStroke(layer, opts({ r: 1, g: 0, b: 0, a: 1 }))
        handle.dab(8, 8, 4, 1, 0)
        renderUntil(() => handle.timelapseByteSize() > 0)
        const base = handle.timelapseByteSize()   // the Base, landed
        expect(handle.timelapseQueuedFrameCount()).toBe(1)
        handle.commitStroke()
        // Something to purge, of both kinds: the Base's bytes, and the
        // Stroke on its way. A capture never lands in its own commit: the
        // first landing step it can reach is the next capture's, a frame's
        // or a flushing read's.
        expect(base).toBeGreaterThan(0)
        expect(handle.timelapseByteSize()).toBe(base)
        expect(handle.timelapseQueuedFrameCount()).toBe(2)
        handle.purgeTimelapse()
        expect(handle.timelapseQueuedFrameCount()).toBe(0)
        expect(handle.timelapseFrameCount()).toBe(0)
        expect(handle.timelapseByteSize()).toBe(0)
        // Frames after the purge: nothing it dropped lands late.
        for (let i = 0; i < 8; i++) magerie.forceRender()
        expect(handle.timelapseByteSize()).toBe(0)
        expect(handle.timelapseFrameCount()).toBe(0)
        // The next mutation re-seeds a Base and a Stroke, and only those: the
        // new Base holds the canvas as it is (the purged stroke stays
        // painted), the Stroke adds the new dab.
        stroke(handle, layer, { r: 0, g: 1, b: 0, a: 1 }, 24, 24)
        expect(handle.timelapseFrameCount()).toBe(2)
        const f0 = handle.renderTimelapseFrame(0)
        expect(pixelAt(f0, 8, 8)[3]).toBeGreaterThan(0)
        expect(pixelAt(f0, 24, 24)[3]).toBe(0)
        const f1 = handle.renderTimelapseFrame(1)
        expect(pixelAt(f1, 24, 24)[3]).toBeGreaterThan(0)
        handle.release()
    })

    // Off-thread PNG encode (#492 item 2)
    // The encode runs on a TaskQueue worker while the readback stays on the
    // main thread. Only ONE encode is in flight at a time, which is what
    // keeps `_events` ordered by construction. These pin the properties an
    // async encode could plausibly break: order, completeness, and the
    // teardown paths that can race a worker.

    test("async encode preserves log order across many captures (#492)", () => {
        const handle = magerie.canvas!.create(64, 64)!
        const layer = handle.addLayer()
        handle.startTimelapseRecording()

        // Distinct dab per step, walking the diagonal, so a reordered or
        // dropped patch shows up as a wrong pixel at a known frame index.
        const steps = 12
        for (let i = 0; i < steps; i++) {
            stroke(handle, layer, { r: 1, g: 0, b: 0, a: 1 }, 4 + i * 5, 4 + i * 5)
        }

        // Flush boundary: the count read materializes the whole queue,
        // including whatever is still on the worker.
        expect(handle.timelapseFrameCount()).toBe(steps + 1)   // Base + steps

        // Frame i (i >= 1) must contain every dab up to i and NONE after.
        for (let i = 1; i <= steps; i++) {
            const tex = handle.renderTimelapseFrame(i)
            expect(tex.length).toBeGreaterThan(0)
            const own = pixelAt(tex, 4 + (i - 1) * 5, 4 + (i - 1) * 5)
            expect(own[3]).toBeGreaterThan(0)
            if (i < steps) {
                const next = pixelAt(tex, 4 + i * 5, 4 + i * 5)
                expect(next[3]).toBe(0)
            }
        }
        handle.release()
    })

    test("serialize round-trips a log written under async encode (#492)", () => {
        const src = magerie.canvas!.create(64, 64)!
        const layer = src.addLayer()
        src.startTimelapseRecording()
        for (let i = 0; i < 6; i++) {
            stroke(src, layer, { r: 0, g: 1, b: 0, a: 1 }, 6 + i * 9, 30)
        }
        // No count read first: serialize must wait for the in-flight encode
        // itself, or the blob loses its last patch.
        const bytes = src.serializeTimelapse()
        expect(bytes !== undefined && bytes!.length > 0).toBe(true)

        const dst = magerie.canvas!.create(64, 64)!
        expect(dst.loadTimelapse(bytes!)).toBe(true)
        expect(dst.timelapseFrameCount()).toBe(7)   // Base + 6
        const last = dst.renderTimelapseFrame(6)
        expect(pixelAt(last, 6 + 5 * 9, 30)[3]).toBeGreaterThan(0)
        dst.release()
        src.release()
    })

    test("release with an encode still in flight is clean (#492)", () => {
        // The queued completion captures the recorder; dropping the canvas
        // without a flush must cancel it rather than land on freed memory.
        // A surviving second canvas keeps recording afterwards, so a
        // mis-cancelled completion would corrupt THIS log.
        const doomed = magerie.canvas!.create(64, 64)!
        const dLayer = doomed.addLayer()
        doomed.startTimelapseRecording()
        stroke(doomed, dLayer, { r: 1, g: 0, b: 0, a: 1 }, 20, 20)
        doomed.release()   // no flush: encode may still be on the worker

        const survivor = magerie.canvas!.create(64, 64)!
        const sLayer = survivor.addLayer()
        survivor.startTimelapseRecording()
        stroke(survivor, sLayer, { r: 0, g: 0, b: 1, a: 1 }, 40, 40)
        expect(survivor.timelapseFrameCount()).toBe(2)   // Base + Stroke only
        const f1 = survivor.renderTimelapseFrame(1)
        expect(pixelAt(f1, 40, 40)[3]).toBeGreaterThan(0)
        expect(pixelAt(f1, 20, 20)[3]).toBe(0)           // no cross-canvas bleed
        survivor.release()
    })
})
