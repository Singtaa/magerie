// Gaps B and C: the shot API's text entry and held modifiers.
//
// Both were listed as shot-code gaps in docs/video-demos/handbook-shot-list.md
// and both were the same shape of missing: the ENGINE already does the thing
// (`injectPointerEvent` takes modifiers, `injectType` types), and `PointerStep`
// had no way to ask for it. So what needs pinning is not "does the engine do
// it" - ../pointer-events.test.tsx and ../text-input.test.tsx own that - but
// the two seams the recorder adds:
//
//   C. a step's `mods` becomes the right bitmask, and `cmd` is the PLATFORM
//      command key, primaryModifier(), rather than literally Meta;
//   B. a `type` step's characters are PACED across its duration and arrive
//      exactly once each, in order, rather than in one burst.
//
// The recorder calls `modifierMask` and `typedCount` directly, so there is no
// twin here to drift out of sync with the take.

import { useState } from "react"
import { View, Text, TextInput } from "magerie-react"
import {
    describe,
    test,
    expect,
    flushAll,
    advanceFrames,
    getElement,
    getText,
    mountTestHarness,
    primaryModifier,
    pointerSequence,
} from "./framework"
import { modifierMask, typedCount } from "./video"
import { isWindowsPlatform } from "../src/utils"

function centreOf(testId: string): { x: number; y: number } {
    const el = getElement(testId)
    if (!el) throw new Error(`${testId} not mounted`)
    const r = el.getScreenRect()
    return { x: r.x + r.width / 2, y: r.y + r.height / 2 }
}

// Gap C - held modifiers

describe("gap C: a step's mods become an injection bitmask", () => {
    test("no mods is a bare event, not a zeroed options object", () => {
        expect(modifierMask()).toBe(0)
        expect(modifierMask({})).toBe(0)
    })

    test("each flag maps to its own bit", () => {
        const M = magerie.Modifier
        expect(modifierMask({ alt: true })).toBe(M.Alt)
        expect(modifierMask({ shift: true })).toBe(M.Shift)
        expect(modifierMask({ ctrl: true })).toBe(M.Ctrl)
    })

    test("cmd is the PLATFORM command key: Meta on the Mac, Ctrl on Windows", () => {
        // A shot says `cmd` once and presses the key a user of that
        // platform would: Meta would be the Windows key there.
        expect(modifierMask({ cmd: true })).toBe(isWindowsPlatform() ? magerie.Modifier.Ctrl : magerie.Modifier.Meta)   // bare Meta: the Mac's Cmd, pinned per platform
    })

    test("combinations OR together - Shift+Alt is one gesture, not two", () => {
        const M = magerie.Modifier
        expect(modifierMask({ shift: true, alt: true })).toBe(M.Shift | M.Alt)
        expect(modifierMask({ cmd: true, shift: true, alt: true, ctrl: true }))
            .toBe(primaryModifier() | M.Shift | M.Alt | M.Ctrl)
    })
})

function ModsHarness() {
    const [seen, setSeen] = useState("none")
    return (
        <View testID="mods-root" style={{ width: 300, height: 200, backgroundColor: "#222" }}>
            <View
                testID="mods-target"
                style={{ width: 200, height: 100, backgroundColor: "#444" }}
                onPointerDown={e => setSeen(
                    `alt=${e.altKey} shift=${e.shiftKey} meta=${e.metaKey} ctrl=${e.ctrlKey}`
                )}
            />
            <View style={{ position: "absolute", left: -9999, top: -9999 }}>
                <Text testID="mods-seen">{seen}</Text>
            </View>
        </View>
    )
}

describe("gap C: the bitmask reaches a handler as altKey / shiftKey", () => {
    test("Shift+Alt on a press arrives as both flags", () => {
        mountTestHarness(<ModsHarness />)
        flushAll()
        const { x, y } = centreOf("mods-target")

        // Exactly what the recorder injects for a step with those mods.
        pointerSequence([
            { type: "down", x, y, modifiers: modifierMask({ shift: true, alt: true }) },
            { type: "up", x, y, modifiers: modifierMask({ shift: true, alt: true }) },
        ])

        expect(getText("mods-seen"))
            .toBe("alt=true shift=true meta=false ctrl=false")
    })

    test("a step with no mods presses plain, so old shots are unchanged", () => {
        mountTestHarness(<ModsHarness />)
        flushAll()
        const { x, y } = centreOf("mods-target")

        pointerSequence([
            { type: "down", x, y },
            { type: "up", x, y },
        ])

        expect(getText("mods-seen"))
            .toBe("alt=false shift=false meta=false ctrl=false")
    })
})

// Gap B - paced text entry

describe("gap B: typedCount paces a word across its step", () => {
    test("nothing is typed at the start of the step", () => {
        expect(typedCount(5, 0)).toBe(0)
    })

    test("the whole word is typed by the end, which u never reaches", () => {
        // A step is active for at <= t < at + dur, so u stops just short of 1.
        // An i/length schedule would drop the last character there; this is
        // the reason for the +1 in typedCount.
        expect(typedCount(5, 0.999)).toBe(5)
        expect(typedCount(5, 1)).toBe(5)
    })

    test("characters are evenly spaced and strictly inside the step", () => {
        // length 3 -> boundaries at 1/4, 2/4, 3/4.
        expect(typedCount(3, 0.24)).toBe(0)
        expect(typedCount(3, 0.26)).toBe(1)
        expect(typedCount(3, 0.51)).toBe(2)
        expect(typedCount(3, 0.76)).toBe(3)
    })

    test("monotonic, never negative, never past the end", () => {
        let prev = 0
        for (let i = 0; i <= 100; i++) {
            const n = typedCount(7, i / 100)
            expect(n).toBeGreaterThanOrEqual(prev)
            expect(n).toBeLessThanOrEqual(7)
            prev = n
        }
        expect(prev).toBe(7)
        expect(typedCount(7, -0.5)).toBe(0)
        expect(typedCount(0, 0.5)).toBe(0)
    })
})

function TypeHarness() {
    const [value, setValue] = useState("")
    return (
        <View testID="type-root" style={{ width: 320, height: 120, backgroundColor: "#222", padding: 12 }}>
            <TextInput
                testID="type-input"
                value={value}
                onChangeText={setValue}
                style={{ width: 280, paddingHorizontal: 8, paddingVertical: 6, textColor: "#ffffff" }}
            />
        </View>
    )
}

describe("gap B: a type step lands the word, paced, exactly once", () => {
    test("the recorder's frame loop types the whole word in order", () => {
        mountTestHarness(<TypeHarness />)
        flushAll()
        // The recorder focuses on step entry when the step names a target.
        magerie.setFocusByTestId("type-input")
        flushAll()

        const TEXT = "image"
        const FPS = 60
        const DUR = 1.2
        const frames = Math.round(DUR * FPS)
        let sent = 0
        // How many frames actually emitted something. A burst would be 1.
        let emittingFrames = 0
        const growth: number[] = []

        for (let f = 0; f < frames; f++) {
            const u = f / frames
            const want = typedCount(TEXT.length, u)
            if (want > sent) {
                magerie.injectType(TEXT.slice(sent, want))
                sent = want
                emittingFrames++
            }
            advanceFrames(1)
            growth.push(getText("type-input").length)
        }

        expect(getText("type-input")).toBe(TEXT)
        // Paced, not pasted: one character per emitting frame, five of them.
        expect(emittingFrames).toBe(TEXT.length)
        // And the field really did grow over the step rather than jumping.
        expect(growth[0]).toBeLessThan(TEXT.length)
        expect(growth[growth.length - 1]).toBe(TEXT.length)
    })

    test("a frame that spans several characters emits all of them, in order", () => {
        mountTestHarness(<TypeHarness />)
        flushAll()
        magerie.setFocusByTestId("type-input")
        flushAll()

        // One coarse frame covering the middle of the step, then the tail:
        // the recorder types the DELTA, so nothing is dropped or repeated.
        const TEXT = "circle"
        let sent = 0
        for (const u of [0.5, 0.99]) {
            const want = typedCount(TEXT.length, u)
            if (want > sent) {
                magerie.injectType(TEXT.slice(sent, want))
                sent = want
            }
            advanceFrames(2)
        }

        expect(sent).toBe(TEXT.length)
        expect(getText("type-input")).toBe(TEXT)
    })
})
