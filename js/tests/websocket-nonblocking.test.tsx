// magerie.ws.connect must not block the JS thread (#402).
//
// The Windows WinHTTP client used to run the full TCP+TLS+upgrade handshake
// synchronously inside Connect(), so an unreachable host froze the UI for the
// whole timeout (~60s). The contract (core/websocket/WebSocketClient.h) is
// that Connect returns immediately and reports via onOpen / onError.
//
// This pins the contract with a wall-clock bound: connect() to a
// non-routable TEST-NET-1 address (RFC 5737, guaranteed unassigned - the TCP
// connect can only time out, never succeed) must return in far less time
// than any network timeout. close() immediately afterwards exercises the
// mid-handshake abort path (teardown must not wait out the timeout either).

import { skip, describe, test, expect, missing } from "./framework"

describe("websocket connect is non-blocking (#402)", () => {
    test("connect() to an unreachable host returns immediately; close() aborts mid-handshake", () => {
        if (typeof magerie === "undefined" || !magerie.ws) return skip(missing("ws"))

        const start = Date.now()
        magerie.ws.connect("ws://192.0.2.1:9/", {})
        const afterConnect = Date.now()

        // Abort while the worker is still inside the handshake. This must
        // also return without waiting for the network.
        magerie.ws.close()
        const afterClose = Date.now()

        // Generous bounds: the old synchronous path blocked for tens of
        // seconds; the async path is a thread spawn + handle teardown.
        expect(afterConnect - start).toBeLessThan(2000)
        expect(afterClose - afterConnect).toBeLessThan(2000)
    })

    // #747 sweep: on the Mac a URL NSURL rejects reported its error from a
    // main-queue block that read the url through a reference to the binding's
    // local string, freed when connect() returned. The message must name the
    // URL that was asked for, intact.
    test("an invalid URL's error arrives later and names that URL", async () => {
        if (typeof magerie === "undefined" || !magerie.ws) return skip(missing("ws"))
        const url = "ws://[bad-host-for-747"
        let error: string | null = null
        magerie.ws.connect(url, { onError: (info) => { error = info.error } })
        const start = Date.now()
        while (error === null && Date.now() - start < 3000) {
            await new Promise<void>((r) => setTimeout(r, 10))
        }
        magerie.ws.close()
        expect(`error reported: ${error !== null}`).toBe("error reported: true")
        expect(`names the url: ${(error ?? "").endsWith(url)}`).toBe("names the url: true")
    })
})
