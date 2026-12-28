// An unresolvable Video Proxy is EMPTY, not an error.
//
// The rule on sharing: the recipient gets EMPTY proxies, and every node
// downstream of an empty proxy must fail gracefully, meaning it is empty too,
// not an error.
//
// Before this, the executor built a perfectly valid descriptor around a
// `sourcePath` that does not exist on this machine and handed it downstream.
// Its own comment said so: "the descriptor stays valid so downstream consumers
// fail softly at decode time, not at graph level". That is the behaviour the
// ruling overturns - a dead path is now empty AT the graph level, so the whole
// chain below it goes quiet instead of each consumer discovering the decode
// failure for itself.
//
// The embedded proxy is the one exception, and it is not a loophole: if the
// user hit Optimize before sharing, the 540p bytes are IN the document, so the
// recipient genuinely has something to play and emptiness would be a lie.

import { describe, test, expect } from "./framework"
import type { ExecutionContext } from "../src/pipeline"
import { createMockContext } from "./test-helpers"
import { videoProxyNode, videoMonitorNode, videoExporterNode } from "../src/nodes"
import type { VideoProxyParams } from "../src/video"

/** These executors only read `getInput` and `readAsset`; everything else comes
 *  from the shared mock. */
function ctx(
    getInput: ExecutionContext["getInput"] = () => null,
    readAsset: ExecutionContext["readAsset"] = () => null,
): ExecutionContext {
    return createMockContext({ getInput, readAsset })
}

/** A fully probed proxy pointing at `path`. Everything except the path is the
 *  shape a real drop produces, so the ONLY reason to go empty is the path. */
function probedParams(path: string, over: Partial<VideoProxyParams> = {}): VideoProxyParams {
    return {
        sourcePath: path,
        sourceGuid: "guid-1",
        duration: 2,
        fps: 30,
        width: 640,
        height: 360,
        rotation: 0,
        hasAudio: false,
        codec: "h264",
        proxyKey: "",
        proxyRef: "",
        proxyEnabled: true,
        proxyHeight: 540,
        ...over,
    }
}

/** A path that certainly does not exist - what a foreign document's
 *  `sourcePath` looks like on the recipient's machine. */
const FOREIGN_PATH = "/Users/someone-else/Footage/never-existed-here.mp4"

/** A path that certainly DOES exist, for the control. */
function realPath(): string {
    return magerie.fs.join(magerie.fs.tempDir, "empty-proxy-control.txt")
}

describe("video proxy: an unresolvable source is EMPTY", () => {
    test("a foreign sourcePath yields an empty output, not a descriptor", async () => {
        expect(magerie.fs.exists(FOREIGN_PATH)).toBe(false)   // liveness: really absent
        const out = await videoProxyNode.execute(probedParams(FOREIGN_PATH), ctx())
        expect(out[0].output.type).toBe("empty")
    })

    test("THE CONTROL: a resolvable sourcePath still yields a real descriptor", async () => {
        // Without this the case above passes if the executor went empty for
        // every input - which would break every working document instead.
        const p = realPath()
        const w = magerie.fs.writeFile(p, "control")
        expect(w.ok).toBe(true)
        expect(magerie.fs.exists(p)).toBe(true)

        const out = await videoProxyNode.execute(probedParams(p), ctx())
        expect(out[0].output.type).toBe("video")
        if (out[0].output.type !== "video") return
        expect(out[0].output.descriptor.tracks[0].clips[0].sourceRef.guid).toBe("guid-1")
    })

    test("a missing original with an EMBEDDED proxy still plays: the bytes are in the document", async () => {
        // The Optimize badge embeds a 540p encode as proxyRef. A document
        // shared after optimizing is self-contained for playback, so calling it
        // empty would be wrong.
        const readAsset = (ref: string) =>
            ref === "assets/proxy-1" ? new Uint8Array([0, 0, 0, 1]).buffer : null
        const out = await videoProxyNode.execute(
            probedParams(FOREIGN_PATH, { proxyRef: "assets/proxy-1" }),
            ctx(() => null, readAsset),
        )
        expect(out[0].output.type).toBe("video")
    })

    test("a missing original with an embedded proxy the store cannot return is empty", async () => {
        // proxyRef set but the asset is gone: nothing to play, so empty rather
        // than a descriptor over a temp path that was never written.
        const out = await videoProxyNode.execute(
            probedParams(FOREIGN_PATH, { proxyRef: "assets/missing" }),
            ctx(() => null, () => null),
        )
        expect(out[0].output.type).toBe("empty")
    })

    test("an unprobed proxy (no path at all) is empty, as before", async () => {
        const out = await videoProxyNode.execute(probedParams("", { duration: 0 }), ctx())
        expect(out[0].output.type).toBe("empty")
    })

    test("going empty NEVER throws, whatever the params", async () => {
        // The ruling's second half. A recipient opening a foreign board must
        // not see an error, so the executor has to be total over junk params.
        for (const params of [
            probedParams(FOREIGN_PATH),
            probedParams(FOREIGN_PATH, { proxyRef: "assets/x", proxyEnabled: false }),
            probedParams("", { duration: -1, width: -1 }),
        ]) {
            const out = await videoProxyNode.execute(params, ctx())
            expect(Array.isArray(out)).toBe(true)
            expect(out[0].portId).toBe("out-video")
        }
    })
})

describe("video proxy: the chain below an empty proxy is empty too", () => {
    /** Feed a consumer exactly what an empty proxy emits. */
    const emptyUpstream: ExecutionContext["getInput"] = () => ({ type: "empty" })

    test("Video Monitor passes empty through and does not throw", async () => {
        const out = await videoMonitorNode.execute({} as never, ctx(emptyUpstream))
        expect(out[0].output.type).toBe("empty")
    })

    test("Video Exporter passes empty through and does not throw", async () => {
        const out = await videoExporterNode.execute({} as never, ctx(emptyUpstream))
        expect(out[0].output.type).toBe("empty")
    })

    test("end to end: an unresolvable proxy leaves a wired Monitor empty", async () => {
        // The two halves wired together, which is the thing the ruling is
        // actually about: open a shared board, nothing errors, nothing plays.
        const proxyOut = await videoProxyNode.execute(probedParams(FOREIGN_PATH), ctx())
        const monitorOut = await videoMonitorNode.execute(
            {} as never,
            ctx(() => proxyOut[0].output),
        )
        expect(proxyOut[0].output.type).toBe("empty")
        expect(monitorOut[0].output.type).toBe("empty")
    })
})
