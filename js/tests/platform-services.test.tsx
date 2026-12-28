// #926 A13: the platform services are installed once, before any App, and a
// lookup before that fails loudly. The one probe that may ask first is the
// update-feed token (Sparkle asks for it while the updater is built, before
// install), and it answers tokenless there, as before the move.

import { describe, test, expect, afterEach } from "./framework"

const TOKEN = "a13feedtoken0123456789abcdef"

describe("platform services (#926 A13)", () => {
    let saved: string | undefined

    afterEach(() => {
        if (saved === undefined) magerie.settings!.remove("authToken")
        else magerie.settings!.set("authToken", saved)
        saved = undefined
    })

    test("the feed token is tokenless before install, the signed-in token after", () => {
        saved = magerie.settings!.get("authToken")
        magerie.settings!.set("authToken", JSON.stringify(TOKEN))
        // Liveness: installed, the delegate reads the signed-in token, so an
        // empty answer below is the probe's fallback, not a missing setting.
        expect(magerie.updater._feedTokenForTests!(false)).toBe(TOKEN)
        expect(magerie.updater._feedTokenForTests!(true)).toBe("")
        // The hide is one call long: the next read is the real token again.
        expect(magerie.updater._feedTokenForTests!(false)).toBe(TOKEN)
    })

    test("bleeding edge builds: their own feed while the setting is on, and only signed in", () => {
        saved = magerie.settings!.get("authToken")
        const edge = magerie.settings!.get("bleedingEdgeBuilds")
        try {
            magerie.settings!.set("authToken", JSON.stringify(TOKEN))
            magerie.settings!.remove("bleedingEdgeBuilds")
            const url = () => magerie.updater._feedUrlForTests!()
            expect(url()).toBe(`https://dl.magerie.com/t/${TOKEN}/paid/mac/appcast.xml`)
            magerie.settings!.set("bleedingEdgeBuilds", "true")
            expect(url()).toBe(`https://dl.magerie.com/t/${TOKEN}/edge/mac/appcast.xml`)
            magerie.settings!.set("bleedingEdgeBuilds", "false")
            expect(url()).toBe(`https://dl.magerie.com/t/${TOKEN}/paid/mac/appcast.xml`)
            magerie.settings!.set("bleedingEdgeBuilds", "true")
            magerie.settings!.remove("authToken")
            expect(url()).toBe("")
        } finally {
            if (edge === undefined) magerie.settings!.remove("bleedingEdgeBuilds")
            else magerie.settings!.set("bleedingEdgeBuilds", edge)
        }
    })

    test("an update error is logged without the sign-in its URL holds", () => {
        const logged = magerie.updater._withoutFeedTokenForTests!
        expect(logged(`GET https://dl.magerie.com/t/${TOKEN}/paid/windows/RELEASES: 403, then https://dl.magerie.com/t/${TOKEN}`))
            .toBe("GET https://dl.magerie.com/t/.../paid/windows/RELEASES: 403, then https://dl.magerie.com/t/...")
        expect(logged("no such host: dl.magerie.com")).toBe("no such host: dl.magerie.com")
    })

    test("a service lookup before install throws, and never answers a default", () => {
        const error = magerie.updater._lookupBeforeInstallForTests!()
        expect(error).toContain("Platform() before InstallPlatformServices")
        // Installed again on this thread: the real updater answers.
        expect(["idle", "downloading", "ready"]).toContain(magerie.updater.state)
    })
})
