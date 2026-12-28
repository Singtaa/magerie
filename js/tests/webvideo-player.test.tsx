// The live video player service (magerie.webVideo, src/core/webvideo): a
// native view over the board that follows an element's window rect every
// frame, shown only when it can be seen, holding at most maxLive views and
// unloading hidden ones, closed with its runtime. A local page stands in
// for the player, so nothing here reaches the network.
// docs/proposals/webpage-video.md is the design.

import React, { useState } from "react"
import { describe, test, expect, afterEach, mountTestHarness, advanceFrames, flushAll, getRect, elementExists, wallSleep } from "./framework"
import { View } from "../src/primitives"
import { PLAYER_BASE_URL } from "../src/webvideo"
import type { WebVideoEvent } from "../src/webvideo"

const PAGE = "<!doctype html><body style=\"margin:0;background:#204060\"></body>"

const opened: number[] = []
function open(anchorTestId: string, events: WebVideoEvent[] = []): number {
    const id = magerie.webVideo.open({ anchorTestId, html: PAGE, baseUrl: PLAYER_BASE_URL }, e => { events.push(e) })
    if (id > 0) opened.push(id)
    return id
}
const live = () => magerie.webVideo._liveForTests()
const rectOf = (r: { x: number; y: number; width: number; height: number }) =>
    `${Math.round(r.x)},${Math.round(r.y)} ${Math.round(r.width)}x${Math.round(r.height)}`

let moveTo: ((left: number) => void) | null = null
let showAnchor: ((shown: boolean) => void) | null = null
function Board({ anchors, side = 240 }: { anchors: string[]; side?: number }) {
    const [left, setLeft] = useState(100)
    const [shown, setShown] = useState(true)
    moveTo = setLeft
    showAnchor = setShown
    return (
        <View testID="wv-board" style={{ width: 1280, height: 800, overflow: "hidden" }}>
            {/* A grid, never overlapping: a later anchor painted over an earlier
                one would cover its player. */}
            {shown && anchors.map((id, i) => (
                <View key={id} testID={id} style={{ position: "absolute", left: left + (i % 4) * 330, top: 120 + Math.floor(i / 4) * 260, width: side * 4 / 3, height: side }} />
            ))}
        </View>
    )
}

describe("webVideo: a live player follows its node", () => {
    afterEach(() => {
        for (const id of opened.splice(0)) magerie.webVideo.close(id)
    })

    test("it sits on its anchor's window rect, and follows it when the anchor moves", () => {
        expect(magerie.webVideo.maxLive()).toBe(6)
        mountTestHarness(<Board anchors={["wv-a"]} />)
        advanceFrames(2)
        const id = open("wv-a")
        expect(id).toBeGreaterThan(0)
        advanceFrames(1)
        expect(live().map(p => `${p.id === id} ${p.anchorTestId} ${rectOf(p)} ${p.shown}`))
            .toEqual([`true wv-a ${rectOf(getRect("wv-a"))} true`])
        moveTo!(400)
        flushAll()
        advanceFrames(2)
        expect(rectOf(getRect("wv-a"))).toBe("400,120 320x240")
        expect(rectOf(live()[0])).toBe("400,120 320x240")
    })

    test("when its anchor unmounts it hides; when the anchor comes back it shows again", () => {
        mountTestHarness(<Board anchors={["wv-a"]} />)
        advanceFrames(2)
        open("wv-a")
        advanceFrames(1)
        expect(live()[0].shown).toBe(true)
        showAnchor!(false)
        flushAll()
        advanceFrames(2)
        expect(live()[0].shown).toBe(false)
        showAnchor!(true)
        flushAll()
        advanceFrames(2)
        expect(live()[0].shown).toBe(true)
    })

    test("setShown hides and shows it without closing it", () => {
        mountTestHarness(<Board anchors={["wv-a"]} />)
        advanceFrames(2)
        const id = open("wv-a")
        magerie.webVideo.setShown(id, false)
        advanceFrames(1)
        expect(live().map(p => p.shown)).toEqual([false])
        magerie.webVideo.setShown(id, true)
        advanceFrames(1)
        expect(live().map(p => p.shown)).toEqual([true])
    })

    test("at most maxLive hold a view; the next waits unloaded and takes a place when one frees", () => {
        const max = magerie.webVideo.maxLive()
        const anchors = Array.from({ length: max + 1 }, (_, i) => `wv-${i}`)
        mountTestHarness(<Board anchors={anchors} />)
        advanceFrames(2)
        const ids = anchors.map(a => open(a))
        expect(ids.every(id => id > 0)).toBe(true)
        advanceFrames(1)
        expect(live().map(p => `${p.loaded ? "L" : "-"}${p.shown ? "S" : "-"}`).join(" "))
            .toBe([...Array(max).fill("LS"), "--"].join(" "))
        magerie.webVideo.close(ids[0])
        opened.splice(opened.indexOf(ids[0]), 1)
        advanceFrames(1)
        expect(live().filter(p => p.loaded).length).toBe(max)
        expect(live()[max - 1].anchorTestId).toBe(anchors[max])
        expect(live()[max - 1].shown).toBe(true)
    })

    test("a node that can show takes a hidden one's view at once, without the 10 s wait", () => {
        const max = magerie.webVideo.maxLive()
        const anchors = Array.from({ length: max + 1 }, (_, i) => `wv-${i}`)
        mountTestHarness(<Board anchors={anchors} />)
        advanceFrames(2)
        const ids = anchors.slice(0, max).map(a => open(a))
        advanceFrames(1)
        magerie.webVideo.setShown(ids[2], false)
        expect(live()[2].loaded).toBe(true)
        const late = open(anchors[max])
        advanceFrames(1)
        const byId = new Map(live().map(p => [p.id, p]))
        expect(`${byId.get(ids[2])!.loaded} ${byId.get(late)!.loaded} ${byId.get(late)!.shown}`).toBe("false true true")
    })

    test("under 200 x 200 on screen it does not show and holds no view (YouTube's minimum)", () => {
        mountTestHarness(<Board anchors={["wv-a"]} side={150} />)
        advanceFrames(2)
        expect(open("wv-a")).toBeGreaterThan(0)
        advanceFrames(1)
        expect(live().map(p => `${p.loaded} ${p.shown} ${rectOf(p)}`)).toEqual(["false false 100,120 200x150"])
    })

    test("hidden 10 s, its view unloads; when it can show again it loads again", () => {
        mountTestHarness(<Board anchors={["wv-a"]} />)
        advanceFrames(2)
        open("wv-a")
        advanceFrames(1)
        expect(live()[0].loaded).toBe(true)
        showAnchor!(false)
        flushAll()
        advanceFrames(1)
        magerie.advanceTime(9000)
        advanceFrames(1)
        expect(`${live()[0].shown} ${live()[0].loaded}`).toBe("false true")
        magerie.advanceTime(1500)
        advanceFrames(1)
        expect(`${live()[0].shown} ${live()[0].loaded}`).toBe("false false")
        showAnchor!(true)
        flushAll()
        advanceFrames(1)
        expect(`${live()[0].shown} ${live()[0].loaded}`).toBe("true true")
    })

    test("no anchor, no page: refused", () => {
        mountTestHarness(<Board anchors={["wv-a"]} />)
        advanceFrames(2)
        expect(magerie.webVideo.open({ anchorTestId: "wv-nowhere", html: PAGE, baseUrl: PLAYER_BASE_URL }, () => {})).toBe(0)
        expect(magerie.webVideo.open({ anchorTestId: "wv-a", html: "", baseUrl: PLAYER_BASE_URL }, () => {})).toBe(0)
        expect(open("wv-a")).toBeGreaterThan(0)
    })

    test("anything of ours painted over it hides it (and pauses it); moved away, it shows again", () => {
        let setOver: (o: { left: number; none?: boolean } | null) => void = () => {}
        function Covered() {
            const [over, set] = useState<{ left: number; none?: boolean } | null>(null)
            setOver = set
            return (
                <View testID="wv-board" style={{ width: 1280, height: 800, overflow: "hidden" }}>
                    <View testID="wv-owner" style={{ position: "absolute", left: 100, top: 100, width: 360, height: 300 }}>
                        <View testID="wv-a" style={{ position: "absolute", left: 20, top: 20, width: 320, height: 240 }} />
                        {/* The node's own resize handle, over the player's corner. */}
                        <View testID="wv-handle" style={{ position: "absolute", left: 330, top: 250, width: 16, height: 16, backgroundColor: "#ffffff" }} />
                    </View>
                    {over && <View testID="wv-menu" style={{ position: "absolute", left: over.left, top: 150, width: 200, height: 200, backgroundColor: "#202020", pointerEvents: over.none ? "none" : "auto" }} />}
                </View>
            )
        }
        mountTestHarness(<Covered />)
        advanceFrames(2)
        const id = magerie.webVideo.open({ anchorTestId: "wv-a", html: PAGE, baseUrl: PLAYER_BASE_URL, ownerTestId: "wv-owner" }, () => {})
        opened.push(id)
        advanceFrames(1)
        const state = () => `${live()[0].shown}`
        expect(state()).toBe("true")   // its own handle lies over a corner: still shown
        setOver({ left: 200 })
        flushAll()
        advanceFrames(1)
        expect(state()).toBe("false")  // a menu over its middle
        setOver({ left: 900 })
        flushAll()
        advanceFrames(1)
        expect(state()).toBe("true")   // the menu elsewhere
        setOver({ left: 200, none: true })
        flushAll()
        advanceFrames(1)
        expect(state()).toBe("true")   // a pointerEvents "none" layer offers nothing to use
    })

    test("an open menu hides only the players its panel overlaps: its click-catcher and see-through layers draw nothing", () => {
        let setMenu: (m: { panelLeft: number; ghost?: boolean } | null) => void = () => {}
        function Menu() {
            const [menu, set] = useState<{ panelLeft: number; ghost?: boolean } | null>(null)
            setMenu = set
            return (
                <View testID="wv-board" style={{ width: 1280, height: 800, overflow: "hidden" }}>
                    <View testID="wv-a" style={{ position: "absolute", left: 40, top: 120, width: 320, height: 240 }} />
                    <View testID="wv-b" style={{ position: "absolute", left: 700, top: 120, width: 320, height: 240 }} />
                    {menu && (
                        // A full-window click-catcher, as a menu's backdrop: no fill.
                        <View testID="wv-catcher" style={{ position: "absolute", left: 0, top: 0, width: 1280, height: 800 }}>
                            <View testID="wv-panel" style={{ position: "absolute", left: menu.panelLeft, top: 150, width: 220, height: 180, backgroundColor: "#202020", opacity: menu.ghost ? 0 : 1 }} />
                            <View testID="wv-clear" style={{ position: "absolute", left: 40, top: 120, width: 320, height: 240, backgroundColor: "rgba(0,0,0,0)", borderWidth: 2, borderColor: "rgba(0,0,0,0)" }} />
                        </View>
                    )}
                </View>
            )
        }
        mountTestHarness(<Menu />)
        advanceFrames(2)
        for (const anchor of ["wv-a", "wv-b"]) opened.push(magerie.webVideo.open({ anchorTestId: anchor, html: PAGE, baseUrl: PLAYER_BASE_URL }, () => {}))
        const state = () => live().map(p => `${p.anchorTestId}=${p.shown}`).join(" ")
        advanceFrames(1)
        expect(state()).toBe("wv-a=true wv-b=true")
        setMenu({ panelLeft: 760 })
        flushAll()
        advanceFrames(1)
        expect(elementExists("wv-catcher")).toBe(true)
        expect(state()).toBe("wv-a=true wv-b=false")   // only b lies under the panel
        setMenu({ panelLeft: 760, ghost: true })
        flushAll()
        advanceFrames(1)
        expect(state()).toBe("wv-a=true wv-b=true")    // an opacity 0 panel draws nothing
        setMenu(null)
        flushAll()
        advanceFrames(1)
        expect(state()).toBe("wv-a=true wv-b=true")
    })

    test("paused by cover while playing, it plays again when uncovered; out of view, or paused already, it waits for a press", () => {
        let setOver: (o: boolean) => void = () => {}
        let setLeft: (l: number) => void = () => {}
        function Cover() {
            const [over, so] = useState(false)
            const [left, sl] = useState(40)
            setOver = so
            setLeft = sl
            return (
                <View testID="wv-board" style={{ width: 1280, height: 800, overflow: "hidden" }}>
                    <View testID="wv-a" style={{ position: "absolute", left, top: 120, width: 320, height: 240 }} />
                    {over && <View testID="wv-menu" style={{ position: "absolute", left: 100, top: 150, width: 200, height: 160, backgroundColor: "#202020" }} />}
                </View>
            )
        }
        mountTestHarness(<Cover />)
        advanceFrames(2)
        const id = magerie.webVideo.open({ anchorTestId: "wv-a", html: PAGE, baseUrl: PLAYER_BASE_URL }, () => {})
        opened.push(id)
        advanceFrames(1)
        const state = () => `${live()[0].shown} ${live()[0].resumes}`
        const step = (fn: () => void) => { fn(); flushAll(); advanceFrames(1) }
        expect(state()).toBe("true 0")
        magerie.webVideo._eventForTests(id, "playing")
        step(() => setOver(true))
        expect(state()).toBe("false 0")
        magerie.webVideo._eventForTests(id, "paused")   // the hide's pause lands
        step(() => setOver(false))
        expect(state()).toBe("true 1")                  // it was playing: plays again
        // Paused by the person, then covered: stays paused.
        step(() => setOver(true))
        step(() => setOver(false))
        expect(state()).toBe("true 1")
        // Playing, covered, then scrolled out of view while covered: no resume.
        magerie.webVideo._eventForTests(id, "playing")
        step(() => setOver(true))
        magerie.webVideo._eventForTests(id, "paused")
        step(() => setLeft(2000))
        step(() => setOver(false))
        step(() => setLeft(40))
        expect(state()).toBe("true 1")
    })

    test("the board takes every press on a player; while a strip is set, the player takes presses in it", () => {
        mountTestHarness(<Board anchors={["wv-a"]} />)
        advanceFrames(2)
        const id = open("wv-a")
        advanceFrames(1)
        const p = live()[0]
        expect(`${p.shown} ${rectOf(p)}`).toBe("true 100,120 320x240")
        const cx = p.x + p.width / 2
        const bottom = p.y + p.height
        // The middle, inside a 48 pt strip, just above it.
        const takes = () => [p.y + p.height / 2, bottom - 10, bottom - 60].map(y => magerie.webVideo._takesPressAtForTests(cx, y))
        expect(takes()).toEqual([false, false, false])
        magerie.webVideo.setPassthroughBottom(id, 48)
        expect(live()[0].passthroughBottom).toBe(48)
        expect(takes()).toEqual([false, true, false])
        magerie.webVideo.setShown(id, false)
        advanceFrames(1)
        expect(takes()).toEqual([false, false, false])   // hidden: nothing to press
        magerie.webVideo.setShown(id, true)
        advanceFrames(1)
        expect(takes()).toEqual([false, true, false])
        magerie.webVideo.setPassthroughBottom(id, 0)
        expect(takes()).toEqual([false, false, false])
    })

    test("a click handed on lands where the board took it, zoom included, as the person's own", async () => {
        // One link over the whole page: a click on it reports its point,
        // count and trust in the URL it tries to open (openExternal).
        const page = "<!doctype html><body style=\"margin:0\"><a href=\"https://example.com/\" style=\"display:block;width:100vw;height:100vh\" "
            + "onclick=\"this.href='https://example.com/'+event.clientX+'x'+event.clientY+'x'+event.detail+'x'+event.isTrusted\"></a></body>"
        function Zoomed() {
            return (
                <View testID="wv-board" style={{ width: 1280, height: 800, overflow: "hidden" }}>
                    <View testID="wv-a" style={{ position: "absolute", left: 300, top: 200, width: 320, height: 240, transform: [{ scale: 1.5 }] }} />
                </View>
            )
        }
        mountTestHarness(<Zoomed />)
        advanceFrames(2)
        const events: WebVideoEvent[] = []
        const id = magerie.webVideo.open({ anchorTestId: "wv-a", html: page, baseUrl: PLAYER_BASE_URL }, e => { events.push(e) })
        opened.push(id)
        advanceFrames(1)
        expect(`${live()[0].width}x${live()[0].height}`).toBe("480x360")
        const external = () => events.find(e => e.type === "openExternal") as { url: string } | undefined
        // The page loads in its own process: click until it answers.
        for (let i = 0; i < 20 && !external(); i++) {
            expect(magerie.webVideo.click(id, 160, 100, 1)).toBe(true)
            // Retries spaced past the Windows double-click time (500 ms by default), or Chromium counts them as one multi-click and event.detail climbs.
            for (let j = 0; j < 12 && !external(); j++) {
                advanceFrames(1)
                await wallSleep(50)
            }
        }
        expect(external()?.url).toBe("https://example.com/240x150x1xtrue")
        expect(live()[0].clicks).toBeGreaterThan(0)
        magerie.webVideo.setShown(id, false)
        advanceFrames(1)
        expect(magerie.webVideo.click(id, 160, 100, 1)).toBe(false)   // hidden: no click
    })

    test("close removes it; closing twice or an unknown id is harmless", () => {
        mountTestHarness(<Board anchors={["wv-a"]} />)
        advanceFrames(2)
        const id = open("wv-a")
        expect(live().length).toBe(1)
        magerie.webVideo.close(id)
        magerie.webVideo.close(id)
        magerie.webVideo.close(987654)
        expect(live()).toEqual([])
    })
})
