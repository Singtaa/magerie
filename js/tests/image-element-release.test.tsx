// Image elements and the textures they own, released at unmount (#1274).
// At 4 GB of a one-process full, 324 MB in 514 allocations came from the
// Image element prototype's checkerboard generator (gone since: the checker is
// drawn, image-transparency-checker.test.tsx). An Image element owns a
// generated texture (here a gradient) outside the texture registry and frees
// it when it is destroyed, so the registry's counts cannot see it:
// magerie._imageElementCountsForTests counts Image elements until they are
// destroyed (the element map drops one at unmount) and the textures they own.
//
// Unmounted elements wait in the bindings' graveyard for the next App::Update,
// so each count back to its baseline is waited for over rendered frames.
//
// One Image element, the latest unmounted, outlives its unmount until the next
// one goes (one after 1, 4 or 10 cycles of 20, plain or checkerboard), so the
// count after three more mounts is held to the count after the first: the
// claim is that unmounts do not accumulate, the leak #1274 suspected.

import React from "react"
import { View, Image } from "../src/components"
import { describe, test, expect, mountTestHarness, settle, skip, missing } from "./framework"

const N = 20
// eslint-disable-next-line magerie/no-raw-hex-colors -- test data: the generated texture's pixels, not UI colour
const GRADIENT = { type: "linear" as const, width: 128, height: 128, startColor: "#ffffff", endColor: "#000000" }

function Generated({ tag }: { tag: string }) {
    return (
        <View testID={`generated-${tag}`}>
            {Array.from({ length: N }, (_, i) => (
                <Image key={i} gradient={GRADIENT} style={{ width: 32, height: 32 }} />
            ))}
        </View>
    )
}

describe("Image elements release their textures at unmount (#1274)", () => {
    test("unmounted Images do not accumulate, nor the textures they generated", async () => {
        const counts = magerie._imageElementCountsForTests
        if (!counts || !magerie.gpu) return skip(missing("gpu"))
        const back = async (what: string, to: { elements: number; ownedTextures: number }) => {
            await settle(what, () => {
                const now = counts()
                return now.elements <= to.elements && now.ownedTextures <= to.ownedTextures
            }, { pump: "frames", diagnose: () => JSON.stringify({ to, now: counts() }) })
        }
        mountTestHarness(<View testID="generated-probe-a" />)
        const start = counts()

        mountTestHarness(<Generated tag="a" />)
        // Liveness: the Images are counted, each with its gradient. The one
        // element held from an earlier unmount may go meanwhile, hence N - 1.
        const mounted = counts()
        expect(mounted.elements - start.elements >= N - 1).toBe(true)
        expect(mounted.ownedTextures - start.ownedTextures >= N - 1).toBe(true)

        mountTestHarness(<View testID="generated-probe-b" />)
        await back("the first mount's Images destroyed, but for the one held", { elements: start.elements + 1, ownedTextures: start.ownedTextures + 1 })
        const afterOne = counts()

        // Three more mounts of N, each unmounted by the next, through removeChild.
        mountTestHarness(<Generated tag="b" />)
        mountTestHarness(<Generated tag="c" />)
        mountTestHarness(<Generated tag="d" />)
        mountTestHarness(<View testID="generated-probe-c" />)
        await back("no growth over three more mounts and unmounts", afterOne)
        expect(counts().ownedTextures <= afterOne.ownedTextures).toBe(true)
    })
})
