// Clipboard image source URL (#922 M2), the rule both readers share. Paste
// re-fetches it: browsers put a flattened first frame on the clipboard.
// Test mode's clipboard is process-local, so the rule is driven directly:
// html + base = Mac flavours, cfHtml = Windows "HTML Format".

import { describe, test, expect } from "./framework"

const url = (input: { html?: string; base?: string; cfHtml?: string }) =>
    magerie._clipboardImageSourceURLForTests(input)

// CF_HTML offsets count bytes; QuickJS has no TextEncoder.
function utf8Length(s: string): number {
    let n = 0
    for (const ch of s) {
        const cp = ch.codePointAt(0)!
        n += cp < 0x80 ? 1 : cp < 0x800 ? 2 : cp < 0x10000 ? 3 : 4
    }
    return n
}

// CF_HTML as Chromium writes it. startHtml -1: Firefox-style, no HTML offsets.
function cfHtml(fragment: string, opts: { sourceUrl?: string; before?: string; startHtml?: -1 } = {}): string {
    const pad = (n: number) => String(n).padStart(10, "0")
    const pre = `<html>\r\n<body>\r\n${opts.before ?? ""}<!--StartFragment-->`
    const post = "<!--EndFragment-->\r\n</body>\r\n</html>"
    const header = (sh: string, eh: string, sf: number, ef: number) =>
        `Version:0.9\r\nStartHTML:${sh}\r\nEndHTML:${eh}\r\nStartFragment:${pad(sf)}\r\nEndFragment:${pad(ef)}\r\n` +
        (opts.sourceUrl ? `SourceURL:${opts.sourceUrl}\r\n` : "")
    // Offsets depend on the header's length, which is fixed-width, so measure once with zeros.
    const headerLen = utf8Length(header(pad(0), pad(0), 0, 0))
    const startFragment = headerLen + utf8Length(pre)
    const endFragment = startFragment + utf8Length(fragment)
    const endHtml = endFragment + utf8Length(post)
    const sh = opts.startHtml === -1 ? "-000000001" : pad(headerLen)
    const eh = opts.startHtml === -1 ? "-000000001" : pad(endHtml)
    return header(sh, eh, startFragment, endFragment) + pre + fragment + post
}

const PAGE = "https://example.com/gallery/sub/page.html?id=7"

describe("clipboard image source URL: html + base (the Mac reader's flavours)", () => {
    test("the <img src> wins over the page URL", () => {
        expect(url({ html: `<img src="https://cdn.example.net/cat.gif">`, base: PAGE })).toBe("https://cdn.example.net/cat.gif")
    })

    test("relative srcs resolve against the page (RFC 3986 section 5.2)", () => {
        const at = (src: string) => url({ html: `<meta charset="utf-8"><img alt="x" src="${src}">`, base: PAGE })
        expect(at("cat.gif")).toBe("https://example.com/gallery/sub/cat.gif")
        expect(at("/cat.gif")).toBe("https://example.com/cat.gif")
        expect(at("//cdn.example.net/cat.gif")).toBe("https://cdn.example.net/cat.gif")
        expect(at("../up/./cat.gif")).toBe("https://example.com/gallery/up/cat.gif")
        expect(at("../../../../cat.gif")).toBe("https://example.com/cat.gif")
        expect(at("?v=2")).toBe("https://example.com/gallery/sub/page.html?v=2")
        expect(at("#frag")).toBe("https://example.com/gallery/sub/page.html?id=7#frag")
    })

    test("&amp; in the attribute decodes; data: and absolute srcs pass through", () => {
        expect(url({ html: `<img src="/i.gif?w=1&amp;h=2">`, base: PAGE })).toBe("https://example.com/i.gif?w=1&h=2")
        const data = "data:image/gif;base64,R0lGODlhAQABAAAAACw="
        expect(url({ html: `<img src="${data}">`, base: PAGE })).toBe(data)
    })

    test("tag and attribute case, and single quotes, do not matter", () => {
        expect(url({ html: `<IMG ALT="a" SRC='Cat.GIF'>`, base: PAGE })).toBe("https://example.com/gallery/sub/Cat.GIF")
    })

    test("no <img>: the page URL; nothing at all: empty", () => {
        expect(url({ html: `<p>just text</p>`, base: PAGE })).toBe(PAGE)
        expect(url({ html: "", base: "" })).toBe("")
        expect(url({})).toBe("")
    })

    test("no base: a relative src comes back as written", () => {
        expect(url({ html: `<img src="cat.gif">` })).toBe("cat.gif")
    })
})

describe("clipboard image source URL: CF_HTML (the Windows reader's payload)", () => {
    test("Chromium layout: the fragment's src resolves against SourceURL", () => {
        const payload = cfHtml(`<img src="images/cat.gif" alt="cat"/>`, { sourceUrl: PAGE })
        expect(url({ cfHtml: payload })).toBe("https://example.com/gallery/sub/images/cat.gif")
    })

    test("offsets count UTF-8 bytes, not characters", () => {
        // Multi-byte text before the fragment shifts every byte offset past it.
        const payload = cfHtml(`<img src="/café/ünï.gif">`, { sourceUrl: PAGE, before: "<p>naïve café 🐈</p>" })
        expect(url({ cfHtml: payload })).toBe("https://example.com/café/ünï.gif")
    })

    test("the copied fragment, not an <img> elsewhere in the document", () => {
        const payload = cfHtml(`<img src="/copied.gif">`, { sourceUrl: PAGE, before: `<img src="/page-logo.png">` })
        expect(url({ cfHtml: payload })).toBe("https://example.com/copied.gif")
    })

    test("StartHTML / EndHTML of -1 (optional offsets) still read the fragment", () => {
        const payload = cfHtml(`<img src="cat.gif">`, { sourceUrl: PAGE, startHtml: -1 })
        expect(url({ cfHtml: payload })).toBe("https://example.com/gallery/sub/cat.gif")
    })

    test("no SourceURL: the shell URL flavour stands in as the base", () => {
        const payload = cfHtml(`<img src="cat.gif">`)
        expect(url({ cfHtml: payload, base: "https://example.org/a/b.html" })).toBe("https://example.org/a/cat.gif")
    })

    test("no <img> in the fragment: SourceURL; an empty payload: empty", () => {
        expect(url({ cfHtml: cfHtml(`<b>text</b>`, { sourceUrl: PAGE }) })).toBe(PAGE)
        expect(url({ cfHtml: "" })).toBe("")
    })
})
