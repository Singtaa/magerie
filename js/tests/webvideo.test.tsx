// Web video (docs/proposals/webpage-video.md): which links are one YouTube or
// Vimeo video, the card's oEmbed poster (memory only, nothing stored), and
// the page the embedded player loads in. The player itself is not here yet.

import { describe, test, expect, stubNative, afterEach } from "./framework"
import {
    videoLinkOf, parseStartSec, posterFromOEmbed, oembedUrlFor, fetchPoster, sessionPoster, clearSessionPosters,
    embedUrlFor, playerPageHtml, PLAYER_BASE_URL, playerFrameStyle, YOUTUBE_HIDDEN_PARTS,
} from "../src/webvideo"
import type { SessionPoster, VideoLink } from "../src/webvideo"


// As YouTube and Vimeo answer (trimmed).
const YT_OEMBED = JSON.stringify({
    title: "Never Gonna Give You Up", author_name: "Rick Astley", type: "video", provider_name: "YouTube",
    thumbnail_url: "https://i.ytimg.com/vi/dQw4w9WgXcQ/hqdefault.jpg", thumbnail_width: 480, thumbnail_height: 360,
    width: 200, height: 113, html: "<iframe></iframe>",
})
const VIMEO_OEMBED = JSON.stringify({
    type: "video", provider_name: "Vimeo", title: "The New Vimeo Player", author_name: "Vimeo",
    thumbnail_url: "https://i.vimeocdn.com/video/452001751-8216e0571c251a09d7a8387550942d89f7f86f6398f8ed886e639b0dd50d3c90-d_295x166",
    thumbnail_width: 295, thumbnail_height: 166, duration: 62, width: 480, height: 270,
})

const yt = (id = "dQw4w9WgXcQ", startSec = 0): VideoLink => ({ host: "youtube", id, startSec, watchUrl: `https://www.youtube.com/watch?v=${id}` })

describe("videoLinkOf: one video on YouTube or Vimeo", () => {
    const id = "dQw4w9WgXcQ"
    const rows: Array<[string, Partial<VideoLink> | null]> = [
        [`https://www.youtube.com/watch?v=${id}`, { host: "youtube", id, startSec: 0 }],
        [`https://youtube.com/watch?feature=share&v=${id}&list=PL123`, { host: "youtube", id }],
        [`https://m.youtube.com/watch?v=${id}&t=90`, { id, startSec: 90 }],
        [`https://youtu.be/${id}?t=1m5s`, { id, startSec: 65 }],
        [`youtu.be/${id}`, { id }],
        [`https://www.youtube.com/shorts/${id}`, { id }],
        [`https://www.youtube.com/embed/${id}?start=42`, { id, startSec: 42 }],
        [`https://www.youtube-nocookie.com/embed/${id}`, { id }],
        [`https://www.youtube.com/live/${id}`, { id }],
        [`https://www.youtube.com/watch?v=${id}#t=2h`, { id, startSec: 7200 }],
        ["https://vimeo.com/76979871", { host: "vimeo", id: "76979871", watchUrl: "https://vimeo.com/76979871" }],
        ["https://vimeo.com/76979871/abc123def0#t=30s", { host: "vimeo", id: "76979871", hash: "abc123def0", startSec: 30, watchUrl: "https://vimeo.com/76979871/abc123def0" }],
        ["https://player.vimeo.com/video/76979871?h=abc123def0", { id: "76979871", hash: "abc123def0" }],
        ["https://vimeo.com/channels/staffpicks/76979871", { id: "76979871" }],
        ["https://vimeo.com/groups/motion/videos/76979871", { id: "76979871" }],
        ["https://vimeo.com/showcase/123/video/76979871", { id: "76979871" }],
        // Not one video:
        ["https://www.youtube.com/watch?v=abc", null],
        ["https://www.youtube.com/playlist?list=PL123", null],
        ["https://www.youtube.com/@RickAstleyYT", null],
        ["https://www.youtube.com/results?search_query=x", null],
        ["https://vimeo.com/staff", null],
        ["https://notyoutube.com/watch?v=dQw4w9WgXcQ", null],
        ["https://youtube.com.evil.io/watch?v=dQw4w9WgXcQ", null],
        ["https://user@youtube.com/watch?v=dQw4w9WgXcQ", null],
        ["https://magerie.com", null],
    ]
    for (const [url, want] of rows) {
        test(`${url} -> ${want ? `${want.host ?? ""} ${want.id}` : "not a video"}`, () => {
            const got = videoLinkOf(url)
            expect(got === null).toBe(want === null)
            for (const key of Object.keys(want ?? {}) as Array<keyof VideoLink>) expect(`${key}=${got?.[key]}`).toBe(`${key}=${want![key]}`)
        })
    }

    test("start times: seconds, h/m/s, and nonsense as the start", () => {
        expect(["90", "90s", "1m30s", "1h", "1h2m3s", "", "abc", "-5", "1x", "999999"].map(parseStartSec))
            .toEqual([90, 90, 90, 3600, 3723, 0, 0, 0, 0, 0])
    })
})

describe("the poster from oEmbed", () => {
    test("the oEmbed endpoints take the canonical page", () => {
        expect(oembedUrlFor(yt())).toBe("https://www.youtube.com/oembed?format=json&url=https%3A%2F%2Fwww.youtube.com%2Fwatch%3Fv%3DdQw4w9WgXcQ")
        expect(oembedUrlFor(videoLinkOf("https://vimeo.com/76979871")!)).toBe("https://vimeo.com/api/oembed.json?url=https%3A%2F%2Fvimeo.com%2F76979871")
    })

    test("YouTube gives title, channel and thumbnail; Vimeo adds the length", () => {
        expect(posterFromOEmbed(YT_OEMBED)).toEqual({
            title: "Never Gonna Give You Up", author: "Rick Astley",
            thumbnailUrl: "https://i.ytimg.com/vi/dQw4w9WgXcQ/hqdefault.jpg", width: 480, height: 360,
        })
        expect(posterFromOEmbed(VIMEO_OEMBED)?.durationSec).toBe(62)
    })

    test("not one video, no title, a thumbnail off the host's image server, or not JSON: no poster", () => {
        const yt0 = JSON.parse(YT_OEMBED) as Record<string, unknown>
        expect(posterFromOEmbed(JSON.stringify({ ...yt0, type: "rich" }))).toBe(null)
        expect(posterFromOEmbed(JSON.stringify({ ...yt0, title: " " }))).toBe(null)
        expect(posterFromOEmbed(JSON.stringify({ ...yt0, thumbnail_url: "https://tracker.example.com/x.jpg" }))).toBe(null)
        expect(posterFromOEmbed(JSON.stringify({ ...yt0, thumbnail_url: "http://i.ytimg.com/vi/x/hq.jpg" }))).toBe(null)
        expect(posterFromOEmbed("<html>")).toBe(null)
        expect(posterFromOEmbed("null")).toBe(null)
    })
})

describe("the card's poster: live, in memory for the session", () => {
    const JPEG = new Uint8Array([0xff, 0xd8, 0xff, 0xe0, 1, 2, 3, 0xff, 0xd9]).buffer
    /** The host answers: oEmbed body (or a failure), then the thumbnail. */
    function stubHosts(oembed: string | null, thumb: ArrayBuffer | null) {
        const asked: string[] = []
        stubNative(magerie.http, "request", (opts, cb) => {
            asked.push(opts.url)
            if (opts.binaryResponse) cb(thumb ? { ok: true, status: 200, data: thumb } : { ok: false, status: 404 })
            else cb(oembed ? { ok: true, status: 200, body: oembed } : { ok: false, status: 0, error: "offline" })
        })
        return asked
    }
    afterEach(() => { clearSessionPosters() })

    test("a fetch asks oEmbed then the thumbnail, and the session keeps it: a second node asks nothing", () => {
        const asked = stubHosts(YT_OEMBED, JPEG)
        let got: SessionPoster | null = null
        fetchPoster(yt(), (p) => { got = p })
        expect(asked).toEqual([oembedUrlFor(yt()), "https://i.ytimg.com/vi/dQw4w9WgXcQ/hqdefault.jpg"])
        expect(got!.poster.title).toBe("Never Gonna Give You Up")
        expect(got!.thumbnail!.byteLength).toBe(9)
        expect(sessionPoster(yt())).toBe(got)
        fetchPoster(yt(), () => {})
        expect(asked.length).toBe(2)
    })

    test("a closed board forgets it: the next open fetches live again", () => {
        const asked = stubHosts(YT_OEMBED, JPEG)
        fetchPoster(yt(), () => {})
        expect(sessionPoster(yt())).not.toBe(null)
        clearSessionPosters()
        expect(sessionPoster(yt())).toBe(null)
        fetchPoster(yt(), () => {})
        expect(asked.length).toBe(4)
    })

    test("offline, or a private video: no poster, and nothing remembered, so the next ask tries again", () => {
        const asked = stubHosts(null, JPEG)
        let got: unknown = "not called"
        fetchPoster(yt(), (p) => { got = p })
        expect(got).toBe(null)
        expect(sessionPoster(yt())).toBe(null)
        fetchPoster(yt(), () => {})
        expect(asked.length).toBe(2)
    })

    test("no thumbnail: the poster keeps its title and the card draws without a picture", () => {
        stubHosts(YT_OEMBED, null)
        let got: SessionPoster | null = null
        fetchPoster(yt(), (p) => { got = p })
        expect(got!.thumbnail).toBe(null)
        expect(got!.poster.author).toBe("Rick Astley")
    })

    test("two nodes of one video waiting on a fetch share one request", () => {
        const asked: string[] = []
        const answers: Array<() => void> = []
        stubNative(magerie.http, "request", (opts, cb) => {
            asked.push(opts.url)
            answers.push(() => cb(opts.binaryResponse ? { ok: true, status: 200, data: JPEG } : { ok: true, status: 200, body: YT_OEMBED }))
        })
        const got: string[] = []
        fetchPoster(yt(), (p) => got.push(`a ${p?.poster.title}`))
        fetchPoster(yt(), (p) => got.push(`b ${p?.poster.title}`))
        expect(asked.length).toBe(1)
        answers.shift()!()
        answers.shift()!()
        expect(got).toEqual(["a Never Gonna Give You Up", "b Never Gonna Give You Up"])
    })
})

describe("the player page", () => {
    test("YouTube: youtube-nocookie with the app as origin, cued at the start time, never autoplaying", () => {
        expect(embedUrlFor(yt("dQw4w9WgXcQ", 65))).toBe(
            "https://www.youtube-nocookie.com/embed/dQw4w9WgXcQ?playsinline=1&enablejsapi=1&rel=0&origin=https%3A%2F%2Fcom.magerie.app&start=65")
        expect(PLAYER_BASE_URL).toBe("https://com.magerie.app/")
    })

    test("Vimeo: the unlisted hash and the start time", () => {
        expect(embedUrlFor(videoLinkOf("https://vimeo.com/76979871/abc123def0#t=30s")!))
            .toBe("https://player.vimeo.com/video/76979871?h=abc123def0&dnt=1#t=30s")
    })

    test("the page frames only the two players, keeps the Referer, and escapes the title", () => {
        const html = playerPageHtml(yt(), `"><script>alert(1)</script>`)
        expect(html.includes("frame-src https://www.youtube-nocookie.com https://player.vimeo.com;")).toBe(true)
        expect(html.includes("default-src 'none'")).toBe(true)
        expect(html.includes("no-referrer")).toBe(false)
        expect(html.includes("<script")).toBe(false)
        expect(html.includes(`title="&quot;&gt;&lt;script&gt;alert(1)&lt;/script&gt;"`)).toBe(true)
        expect(html.includes(`src="https://www.youtube-nocookie.com/embed/dQw4w9WgXcQ?playsinline=1&amp;enablejsapi=1`)).toBe(true)
    })
})

describe("webvideo: the YouTube player's clean view", () => {
    test("a YouTube player gets a style hiding the copy-link button and More videos; a Vimeo one gets none", () => {
        const yt = playerFrameStyle(videoLinkOf("https://youtu.be/dQw4w9WgXcQ")!)
        expect([yt.includes("ytm-button-renderer.icon-link"), yt.includes("ytm-fullscreen-related-videos-entry-point-view-model"), yt.includes(".action-menu-engagement-buttons-wrapper"), yt.endsWith("{ display: none !important; }")])
            .toEqual([true, true, true, true])
        expect(YOUTUBE_HIDDEN_PARTS.every(p => yt.includes(p))).toBe(true)
        expect(playerFrameStyle(videoLinkOf("https://vimeo.com/76979871")!)).toBe("")
    })
})
