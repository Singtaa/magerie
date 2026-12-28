// The Webpage node's proxy (src/core/webpage/WebProxy.h): it connects a page
// to public addresses only, whatever a name resolves to. Names answer from
// each test's own table and every address leads to one local origin, so
// nothing here asks a name server or reaches a network.

import { describe, test, expect, afterEach, settle } from "./framework"

const page = magerie.webpage
const PRIVATE = "Blocked: a local or private address"

const start = (names: Record<string, string[][]>) => page._proxyStartForTests!(names)
const send = (bytes: string, quietMs?: number) => page._proxyExchangeForTests!(bytes, quietMs)
const log = () => page._proxyLogForTests!()
const connects = () => log().filter(line => line.startsWith("connect "))
const connectTo = (host: string, port = 443) => `CONNECT ${host}:${port} HTTP/1.1\r\nHost: ${host}:${port}\r\n\r\n`
const status = (answer: { text: string }) => answer.text.split("\r\n")[0]

const stopAfterEach = () => afterEach(() => { page._proxyStopForTests!() })

describe("webpage proxy: which addresses are public", () => {
    const rows: Array<[string, boolean | null]> = [
        ["93.184.216.34", true],
        ["1.1.1.1", true],
        ["100.63.255.255", true],
        ["100.128.0.0", true],
        ["172.15.0.1", true],
        ["172.32.0.1", true],
        ["198.18.0.7", true],       // a tunnel app's stand-in address
        ["223.255.255.255", true],
        ["0.0.0.0", false],
        ["0.1.2.3", false],
        ["10.0.0.1", false],
        ["100.64.0.1", false],
        ["100.127.255.255", false],
        ["127.0.0.1", false],
        ["127.255.0.1", false],
        ["169.254.169.254", false],
        ["172.16.0.1", false],
        ["172.31.255.255", false],
        ["192.0.0.1", false],
        ["192.168.0.1", false],
        ["224.0.0.251", false],
        ["240.0.0.1", false],
        ["255.255.255.255", false],
        ["2606:4700::1111", true],
        ["2a00:1450:4001:81b::200e", true],
        ["::", false],
        ["::1", false],
        ["::7f00:1", false],                // v4-compatible
        ["::ffff:192.168.1.1", false],      // v4-mapped
        ["::ffff:93.184.216.34", false],
        ["64:ff9b::93.184.216.34", true],   // NAT64
        ["64:ff9b::192.168.1.1", false],
        ["64:ff9b:1::1", false],            // NAT64, local use
        ["100::1", false],
        ["2001::1", false],                 // Teredo
        ["2002:c0a8:101::1", false],        // 6to4 around 192.168.1.1
        ["2002:5db8:d822::1", true],
        ["fc00::1", false],
        ["fd12:3456::1", false],
        ["fe80::1", false],
        ["fec0::1", false],
        ["ff02::fb", false],
        ["example.com", null],
        ["1.2.3", null],
        ["", null],
    ]
    for (const [address, expected] of rows) {
        test(`${address || "(empty)"} -> ${expected === null ? "not an address" : expected ? "public" : "refused"}`, () => {
            expect(page._isPublicAddressForTests!(address)).toBe(expected)
        })
    }
})

describe("webpage proxy: a name is judged by what it resolves to", () => {
    stopAfterEach()

    test("a public name is connected at the address that was checked, and the bytes pass both ways", () => {
        start({ "site.test": [["203.0.113.5"]] })
        const answer = send(connectTo("site.test") + "!hello.")
        expect(answer.text).toBe("HTTP/1.1 200 Connection established\r\n\r\n!hello.")
        expect(log()).toEqual(["resolve site.test", "connect 203.0.113.5 443", "origin echoes"])
        expect(page._proxyFailureForTests!("https://site.test/")).toBe("")
    })

    for (const address of ["192.168.1.1", "127.0.0.1", "169.254.169.254", "::1", "fd00::1", "::ffff:10.0.0.1"]) {
        test(`a name that answers ${address} is refused, nothing connects`, () => {
            start({ "rebind.test": [[address]] })
            const answer = send(connectTo("rebind.test"))
            expect(status(answer)).toBe("HTTP/1.1 403 Forbidden")
            expect(answer.closed).toBe(true)
            expect(log()).toEqual(["resolve rebind.test"])
            expect(page._proxyFailureForTests!("https://REBIND.test:8443/path")).toBe(PRIVATE)
        })
    }

    test("one private address among public ones refuses the name", () => {
        start({ "mixed.test": [["203.0.113.5", "2606:4700::1", "10.0.0.8"]] })
        expect(status(send(connectTo("mixed.test")))).toBe("HTTP/1.1 403 Forbidden")
        expect(connects()).toEqual([])
    })

    test("a name that turns private: one lookup a connection, and the next connection is refused", () => {
        start({ "turns.test": [["203.0.113.5"], ["192.168.1.1"]] })
        expect(status(send(connectTo("turns.test") + "!a."))).toBe("HTTP/1.1 200 Connection established")
        expect(status(send(connectTo("turns.test") + "!a."))).toBe("HTTP/1.1 403 Forbidden")
        expect(log().filter(line => line.startsWith("resolve"))).toEqual(["resolve turns.test", "resolve turns.test"])
        expect(connects()).toEqual(["connect 203.0.113.5 443"])
    })

    test("private hosts written out are refused with no lookup", () => {
        start({})
        for (const host of ["127.0.0.1", "192.168.1.1", "[::1]", "[::ffff:127.0.0.1]", "localhost", "printer.local", "router", "2130706433", "0x7f.1"]) {
            expect(`${host}: ${status(send(connectTo(host)))}`).toBe(`${host}: HTTP/1.1 403 Forbidden`)
        }
        expect(log()).toEqual([])
    })

    test("an address that refuses gives way to the name's next one", () => {
        start({ "two.test": [["2001:db8::dead", "203.0.113.5"]] })
        expect(status(send(connectTo("two.test") + "!a."))).toBe("HTTP/1.1 200 Connection established")
        expect(connects()).toEqual(["connect 2001:db8::dead 443", "connect 203.0.113.5 443"])
    })

    test("no such name and no answer at all say which", () => {
        start({ "down.test": [["2001:db8::dead"]] })
        expect(status(send(connectTo("nowhere.test")))).toBe("HTTP/1.1 502 Bad Gateway")
        expect(page._proxyFailureForTests!("https://nowhere.test/")).toBe("The server could not be found")
        expect(status(send(connectTo("down.test")))).toBe("HTTP/1.1 504 Gateway Timeout")
        expect(page._proxyFailureForTests!("https://down.test/")).toBe("The server could not be reached")
    })
})

describe("webpage proxy: requests", () => {
    stopAfterEach()

    test("a plain http request goes on in origin form, one a connection", () => {
        start({ "site.test": [["203.0.113.5"], ["192.168.1.1"]] })
        const request = "GET http://site.test:8080/a?b=1 HTTP/1.1\r\nHost: evil.test\r\nProxy-Connection: keep-alive\r\nConnection: keep-alive\r\nAccept: */*\r\n\r\n"
        const answer = send(request + request)
        expect(status(answer)).toBe("HTTP/1.1 200 OK")
        expect(answer.text.endsWith("\r\n\r\norigin")).toBe(true)
        expect(answer.closed).toBe(true)
        expect(log()).toEqual([
            "resolve site.test",
            "connect 203.0.113.5 8080",
            "origin got GET /a?b=1 HTTP/1.1\r\nHost: site.test:8080\r\nAccept: */*\r\nConnection: close",
        ])
        expect(status(send(request))).toBe("HTTP/1.1 403 Forbidden")
        expect(connects().length).toBe(1)
    })

    test("an address with no path still asks for one", () => {
        start({ "site.test": [["203.0.113.5"]] })
        send("GET http://site.test HTTP/1.1\r\n\r\n")
        send("GET http://site.test?q HTTP/1.0\r\n\r\n")
        expect(log().filter(line => line.startsWith("origin")).map(line => line.split("\r\n")[0])).toEqual(["origin got GET / HTTP/1.1", "origin got GET /?q HTTP/1.1"])
    })

    test("garbage is answered or dropped, and the proxy goes on", () => {
        start({ "site.test": [["203.0.113.5"]], "a": [["203.0.113.5"]] })
        const bad = [
            "\r\n\r\n",
            "GET\r\n\r\n",
            " \r\n\r\n",
            "GET / HTTP/1.1\r\nHost: site.test\r\n\r\n",
            "GET https://site.test/ HTTP/1.1\r\n\r\n",
            "GET http:// HTTP/1.1\r\n\r\n",
            "GET http://user@site.test/ HTTP/1.1\r\n\r\n",
            "GET http://site.test/ FTP/1.1\r\n\r\n",
            "CONNECT site.test HTTP/1.1\r\n\r\n",
            "CONNECT site.test: HTTP/1.1\r\n\r\n",
            "CONNECT site.test:0 HTTP/1.1\r\n\r\n",
            "CONNECT site.test:65536 HTTP/1.1\r\n\r\n",
            "CONNECT site.test:99999999999 HTTP/1.1\r\n\r\n",
            "CONNECT site.test:4x3 HTTP/1.1\r\n\r\n",
            "CONNECT :443 HTTP/1.1\r\n\r\n",
            "CONNECT [::1:443 HTTP/1.1\r\n\r\n",
            "CONNECT [site.test]:443 HTTP/1.1\r\n\r\n",
            "CONNECT site.test\0.local:443 HTTP/1.1\r\n\r\n",
            `CONNECT ${"a".repeat(300)}.test:443 HTTP/1.1\r\n\r\n`,
            "\u00ff\u00fe\u0001\u0016\r\n\r\n",
        ]
        for (const bytes of bad) expect(`${JSON.stringify(bytes.slice(0, 60))}: ${status(send(bytes))}`).toBe(`${JSON.stringify(bytes.slice(0, 60))}: HTTP/1.1 400 Bad Request`)
        expect(status(send("GET http://site.test/ HTTP/1.1\r\nX: " + "x".repeat(70000)))).toBe("HTTP/1.1 431 Request Header Fields Too Large")
        expect(log()).toEqual([])
        expect(status(send(connectTo("site.test") + "!a."))).toBe("HTTP/1.1 200 Connection established")
    })

    test("more than it buffers passes whole", () => {
        start({ "site.test": [["203.0.113.5"]] })
        const body = "!" + "0123456789abcdef".repeat(40000) + "."
        const head = "HTTP/1.1 200 Connection established\r\n\r\n"
        const answer = send(connectTo("site.test") + body)
        expect(answer.text.length).toBe(head.length + body.length)
        expect(answer.text === head + body).toBe(true)
    })
})

describe("webpage proxy: bounded", () => {
    stopAfterEach()

    test("stopping ends a lookup, an open tunnel and a silent client at once", async () => {
        start({ "site.test": [["203.0.113.5"]] })
        page._proxyHoldForTests!("")
        page._proxyHoldForTests!("CONNECT half")
        page._proxyHoldForTests!(connectTo("hangs.test"))
        page._proxyHoldForTests!(connectTo("site.test"))
        await settle("the lookup and the tunnel are under way", () => log().includes("resolve hangs.test") && connects().length === 1)
        const ms = page._proxyStopForTests!()
        if (ms > 1000) throw new Error(`the proxy took ${Math.round(ms)} ms to join`)
    })

    test("40 at once; the next waits, and takes the place of one gone quiet", { timeout: 30000 }, () => {
        start({ "site.test": [["203.0.113.5"]] })
        for (let i = 0; i < 40; i++) expect(page._proxyHoldForTests!("CONNECT half")).toBe(true)
        // Quiet for less than two seconds, none of the 40 gives way.
        expect(send(connectTo("site.test") + "!a.", 500).text).toBe("")
        expect(status(send(connectTo("site.test") + "!a.", 8000))).toBe("HTTP/1.1 200 Connection established")
    })
})

describe("webpage proxy: the web view goes through it", () => {
    stopAfterEach()

    const render = async (options: { url: string; html?: string }) => {
        const outPath = magerie.fs.join(magerie.fs.tempDir, "webpage-proxy-test.png")
        const result = await new Promise<{ ok: boolean; error?: string }>(resolve => {
            magerie.webpage.render({ width: 300, height: 200, scale: 1, outPath, timeoutMs: 8000, ...options }, resolve)
        })
        if (magerie.fs.exists(outPath)) magerie.fs.delete(outPath)
        return result
    }

    test("a page whose name answers a private address says so", { timeout: 20000 }, async () => {
        start({ "inside.test": [["192.168.1.1"]] })
        const result = await render({ url: "https://inside.test/admin" })
        expect([result.ok, result.error]).toEqual([false, PRIVATE])
        expect(log()).toContain("resolve inside.test")
        expect(connects()).toEqual([])
    })

    test("a page's requests, sockets, beacons and frames all go through it", { timeout: 20000 }, async () => {
        const hosts = ["fetch", "image", "socket", "beacon", "keepalive", "frame"]
        const names: Record<string, string[][]> = { "outside.test": [["203.0.113.5"]] }
        for (const host of hosts) names[`${host}.test`] = [["192.168.1.1"]]
        start(names)
        const html = "<!doctype html><body><img src=\"https://image.test/x.png\"><iframe src=\"https://frame.test/\"></iframe><script>"
            + "fetch('https://outside.test/').catch(() => {});"
            + "fetch('https://fetch.test/').catch(() => {});"
            + "fetch('https://keepalive.test/', { method: 'POST', body: 'x', keepalive: true, mode: 'no-cors' }).catch(() => {});"
            + "navigator.sendBeacon('https://beacon.test/', 'x');"
            + "new WebSocket('wss://socket.test/');"
            + "</script></body>"
        const result = await render({ url: "https://page.test/", html })
        expect([result.ok, result.error ?? ""]).toEqual([true, ""])
        await settle("every host was asked for", () => ["outside", ...hosts].every(host => log().includes(`resolve ${host}.test`)))
        expect([...new Set(connects())]).toEqual(["connect 203.0.113.5 443"])
    })

    // The origin listens on 127.0.0.1, so whatever goes around the proxy to
    // this machine shows in the log.
    test("a page that spells out this machine does not reach it, by request, socket, worker or WebRTC", { timeout: 20000 }, async () => {
        const port = start({ "outside.test": [["203.0.113.5"]], "last.test": [["192.168.1.1"]] })
        const hosts = ["127.0.0.1", "localhost", "localhost.", "a.localhost", "2130706433", "127.1", "u:p@127.0.0.1", "0.0.0.0", "[::1]", "[::ffff:127.0.0.1]"]
        const html = "<!doctype html><body>" + hosts.map(host => `<img src="http://${host}:${port}/image">`).join("")
            + `<link rel="preconnect" href="http://127.0.0.1:${port}"><iframe src="http://127.0.0.1:${port}/frame"></iframe><script>`
            + `const port = ${port}, hosts = ${JSON.stringify(hosts)};`
            + `const attempt = f => { try { const p = f(); if (p && p.catch) p.catch(() => {}) } catch (e) {} };`
            + "for (const host of hosts) {"
            + "  attempt(() => fetch(`http://${host}:${port}/fetch`, { mode: 'no-cors' }));"
            + "  attempt(() => new WebSocket(`ws://${host}:${port}/socket`));"
            + "  attempt(() => navigator.sendBeacon(`http://${host}:${port}/beacon`, 'x'));"
            + "}"
            + "attempt(() => new Worker(URL.createObjectURL(new Blob([`fetch('http://127.0.0.1:${port}/worker')`]))));"
            + "attempt(async () => {"
            + "  const peer = new RTCPeerConnection({ iceServers: [{ urls: `turn:127.0.0.1:${port}?transport=tcp`, username: 'u', credential: 'p' }] });"
            + "  peer.createDataChannel('x');"
            + "  await peer.setLocalDescription(await peer.createOffer());"
            + "});"
            + "setTimeout(() => attempt(() => fetch('https://last.test/')), 1500);"
            + "</script></body>"
        const result = await render({ url: "https://page.test/", html })
        expect([result.ok, result.error ?? ""]).toEqual([true, ""])
        await settle("the page's last request", () => log().includes("resolve last.test"), { budgetMs: 8000 })
        expect(log().filter(line => line.startsWith("origin"))).toEqual([])
    })

    // WebRTC's UDP goes around the proxy, where the log cannot see it, so the
    // test asks for what a page would need to send any.
    test("no page and no frame has WebRTC", { timeout: 20000 }, async () => {
        start({ "last.test": [["192.168.1.1"]] })
        // On macOS a frame that never loads a document of its own can keep it
        // (src/core/webpage/README.md).
        const frames = magerie.platform === "windows" ? ["page", "written", "blank", "script"] : ["page", "written"]
        const html = "<!doctype html><body><script>"
            + "window.tell = (name, w) => fetch(`https://${name}-${w.RTCPeerConnection || w.webkitRTCPeerConnection ? 'has' : 'none'}.test/`).catch(() => {});"
            + "const frame = set => { const f = document.createElement('iframe'); set(f); document.body.append(f); return f };"
            + "tell('page', window);"
            + "frame(f => { f.srcdoc = '<script>parent.tell(\"written\", window)<\\/script>' });"
            + "tell('blank', frame(() => {}).contentWindow);"
            + "frame(f => { f.src = 'javascript:parent.tell(\"script\", window)' });"
            + "setTimeout(() => fetch('https://last.test/').catch(() => {}), 1000);"
            + "</script></body>"
        const result = await render({ url: "https://page.test/", html })
        expect([result.ok, result.error ?? ""]).toEqual([true, ""])
        await settle("the page's last request", () => log().includes("resolve last.test"), { budgetMs: 8000 })
        // WebKit asks again after a failed request, so a frame can answer more than once: every answer counts.
        const told = [...new Set(log().filter(line => /^resolve \w+-(has|none)\.test$/.test(line)))]
        for (const name of frames) expect(told.filter(line => line.startsWith(`resolve ${name}-`))).toEqual([`resolve ${name}-none.test`])
    })
})
