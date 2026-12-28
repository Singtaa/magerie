// YouTube's paused player, clean: against the real player, the
// parts YOUTUBE_HIDDEN_PARTS hides are gone, and play, the time, the progress
// bar and fullscreen still show, on top where a press lands. It reaches
// YouTube, so it runs only with MAGERIE_LIVE_YOUTUBE=1 (a network hiccup must
// not red a full); run it before a build that touches the player, and after
// YouTube changes its player. Unreachable, it skips. A renamed hidden part
// fails here (the part shows again), not in the app.

import React from "react"
import { describe, test, expect, afterEach, skip, optIn, runState, mountTestHarness, advanceFrames, settle, wallSleep, getRect } from "./framework"
import { View } from "../src/primitives"
import { videoLinkOf, openWebVideoPlayer, closeWebVideoPlayer, clickWebVideoPlayer } from "../src/webvideo"
import type { WebVideoEvent } from "../src/webvideo"

// WKWebView and WebView2 both get YouTube's mobile-web player, so one list of hidden parts serves both.
const VIDEO = "https://www.youtube.com/watch?v=aqz-KE-bpKQ&t=60"
const LIVE = magerie.getenv?.("MAGERIE_LIVE_YOUTUBE") === "1"

interface FrameReport { labels: Array<{ label: string; top: boolean }>; times: string[]; boxes: string[] }

describe("webVideo: YouTube's paused player is clean", () => {
    let id = 0
    afterEach(() => {
        closeWebVideoPlayer(id)
        id = 0
    })

    test("paused: no copy-link button and no More videos; play, time, progress bar and fullscreen show and take presses", async () => {
        if (!LIVE) return skip(optIn("MAGERIE_LIVE_YOUTUBE", "reaches YouTube: set it to 1"))
        mountTestHarness(<View testID="yt-live" style={{ position: "absolute", left: 40, top: 40, width: 640, height: 360 }} />)
        advanceFrames(2)
        const events: WebVideoEvent[] = []
        const has = (type: string) => events.some(e => e.type === type)
        id = openWebVideoPlayer(videoLinkOf(VIDEO)!, "yt-live", "Big Buck Bunny", e => { events.push(e) })
        expect(id).toBeGreaterThan(0)
        try {
            await settle("the player up", () => has("ready") || has("error"), { pump: "wall", budgetMs: 20000 })
        } catch {
            return skip(runState("offline", "YouTube did not answer in 20 s"))
        }
        if (!has("ready")) return skip(runState("offline", `YouTube refused: ${JSON.stringify(events)}`))

        // Play and pause it as a person does: clicks on the video.
        const r = getRect("yt-live")
        expect(clickWebVideoPlayer(id, r.width / 2, r.height / 2, 1)).toBe(true)
        await settle("playing", () => has("playing"), { pump: "wall", budgetMs: 15000 })
        await wallSleep(1500)
        expect(clickWebVideoPlayer(id, r.width / 2, r.height / 2, 1)).toBe(true)
        await settle("the frame's report on pause", () => has("frameReport"), { pump: "wall", budgetMs: 8000 })
        const event = events.find(e => e.type === "frameReport") as { type: "frameReport"; message: string }
        const report = JSON.parse(event.message) as FrameReport
        const shown = (pattern: RegExp) => report.labels.filter(l => pattern.test(l.label))

        // Liveness: the player's own controls are there, on top. A miss
        // names what the frame did show.
        const onTop = (pattern: RegExp) => shown(pattern).some(l => l.top) ? "on top" : `not in ${JSON.stringify(report.labels)}`
        expect(`play ${onTop(/^Play\b/)}`).toBe("play on top")
        expect(`seek ${onTop(/^Seek slider$/)}`).toBe("seek on top")
        expect(`fullscreen ${onTop(/full ?screen/i)}`).toBe("fullscreen on top")
        // The time is two texts, elapsed and duration ("1:01", "10:35").
        const time = report.times.filter(t => /^\d+:\d\d$/.test(t)).length >= 2 ? "shown" : `not in ${JSON.stringify(report.times)}`
        expect(`time ${time}`).toBe("time shown")
        // The two that must be gone, and nothing left behind where the link was.
        expect(`${shown(/^Copy link$/).length} ${shown(/^More videos$/).length}`).toBe("0 0")
        // (its holder, action-menu-engagement-buttons-wrapper, left a grey sliver once the button went).
        expect(report.boxes.filter(b => /action-menu-engagement|icon-link|circle-buttons/.test(b))).toEqual([])
    })
})
