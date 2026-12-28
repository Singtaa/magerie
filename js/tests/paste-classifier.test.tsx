// The board's paste classifier (#1090): what a clipboard snapshot could
// become, ranked. Pure (no native state), so each rule is a table row.
// Rules: docs/proposals/smart-paste.md 2.2; the table rules are from
// spreadsheet-node.md section 6.

import { describe, test, expect } from "./framework"
import { classifyPaste, pasteIntentLabel, webUrlOf, mediaKindOf, colorOf, isSvgMarkup, parseDelimited, htmlTableRows } from "../src/paste"
import type { ClipboardSnapshot, PasteIntent, SpreadsheetIntent } from "../src/paste"

function snap(partial: Partial<ClipboardSnapshot>): ClipboardSnapshot {
    return { changeCount: 1, types: [], text: "", html: "", tsv: "", urls: [], filePaths: [], hasImage: false, truncated: false, ...partial }
}

const kinds = (intents: PasteIntent[]) => intents.map(i => i.kind)
const first = (s: Partial<ClipboardSnapshot>, isPackage?: (t: string) => boolean) => classifyPaste(snap(s), { isPackage })[0]
const sheet = (s: Partial<ClipboardSnapshot>): SpreadsheetIntent | undefined =>
    classifyPaste(snap(s)).find((i): i is SpreadsheetIntent => i.kind === "spreadsheet")

describe("paste classifier: ranking (#1090)", () => {
    test("an empty clipboard matches nothing", () => {
        expect(classifyPaste(snap({}))).toEqual([])
    })

    test("a node package outranks everything, including the files and image beside it", () => {
        const text = "{\"magerie\":\"package\"}"
        const intents = classifyPaste(snap({ text, filePaths: ["/a.png"], hasImage: true }), { isPackage: t => t === text })
        expect(kinds(intents)).toEqual(["package", "files", "image", "text"])
    })

    test("text that starts with { but is not a package is only text", () => {
        expect(kinds(classifyPaste(snap({ text: "{ a note }" }), { isPackage: () => false }))).toEqual(["text"])
    })

    test("file paths come before the image (a Finder copy carries the icon too)", () => {
        expect(kinds(classifyPaste(snap({ filePaths: ["/x/clip.mov"], hasImage: true, text: "clip.mov" })))).toEqual(["files", "image", "text"])
    })

    test("an Excel / Numbers table (TSV flavour plus a picture of the cells) is a sheet first, the image second", () => {
        const intents = classifyPaste(snap({ tsv: "Name\tQty\nApples\t3\nPears\t5\n", html: "<table><tr><td>Name</td></tr></table>", hasImage: true, text: "Name\tQty\nApples\t3\nPears\t5" }))
        expect(kinds(intents).slice(0, 2)).toEqual(["spreadsheet", "image"])
        const s = intents[0] as SpreadsheetIntent
        expect(s.source).toBe("tsv")
        expect(s.delimiter).toBe("\t")
        expect(s.hasHeader).toBe(true)
        expect(s.sample).toEqual([["Name", "Qty"], ["Apples", "3"], ["Pears", "5"]])
        expect(s.html?.startsWith("<table>")).toBe(true)
    })

    test("a browser's Copy Image (image, <img> HTML, the page URL) stays an image", () => {
        const intents = classifyPaste(snap({ hasImage: true, html: "<img src=\"https://x.com/cat.gif\">", urls: ["https://x.com/page"] }))
        expect(kinds(intents)[0]).toBe("image")
        expect(kinds(intents)).not.toContain("spreadsheet")
    })

    test("a page URL is a webpage; text is still an alternative", () => {
        const intents = classifyPaste(snap({ text: "https://magerie.com/handbook\n" }))
        expect(kinds(intents)).toEqual(["webpage", "text"])
        expect((intents[0] as { urls: string[] }).urls).toEqual(["https://magerie.com/handbook"])
    })

    test("a URL to an image or video is media first, a webpage second", () => {
        expect(kinds(classifyPaste(snap({ text: "https://cdn.x.com/a/b.PNG?width=800#top" })))).toEqual(["mediaUrl", "webpage", "text"])
        const video = first({ text: "https://x.com/clip.mp4" })
        expect(video).toEqual({ kind: "mediaUrl", confidence: 0.9, url: "https://x.com/clip.mp4", media: "video" })
    })

    test("one YouTube or Vimeo video is a video link, then a page; a watch URL with no video id is a page", () => {
        const yt = classifyPaste(snap({ text: "https://www.youtube.com/watch?v=dQw4w9WgXcQ&t=1m5s" }))
        expect(kinds(yt)).toEqual(["videoLink", "webpage", "text"])
        expect(yt[0]).toEqual({
            kind: "videoLink", confidence: 0.97, url: "https://www.youtube.com/watch?v=dQw4w9WgXcQ&t=1m5s",
            link: { host: "youtube", id: "dQw4w9WgXcQ", startSec: 65, watchUrl: "https://www.youtube.com/watch?v=dQw4w9WgXcQ" },
        })
        expect(first({ text: "https://vimeo.com/76979871" })?.kind).toBe("videoLink")
        expect(first({ text: "https://www.youtube.com/watch?v=abc" })?.kind).toBe("webpage")
        // Two links are two pages, not a video card each.
        expect(kinds(classifyPaste(snap({ text: "https://youtu.be/dQw4w9WgXcQ\nhttps://vimeo.com/76979871" })))).toEqual(["webpage", "text"])
    })

    test("several URLs, one per line, are several pages; a URL inside a sentence is text", () => {
        const many = first({ text: "https://a.com\nhttps://b.com/x\n\nwww.c.org" })
        expect(many).toEqual({ kind: "webpage", confidence: 0.95, urls: ["https://a.com", "https://b.com/x", "https://www.c.org"] })
        expect(kinds(classifyPaste(snap({ text: "see https://a.com for more" })))).toEqual(["text"])
    })

    test("the URL flavour counts when the clipboard has no text", () => {
        expect(first({ urls: ["https://a.com/page", "file:///tmp/x"] })).toEqual({ kind: "webpage", confidence: 0.95, urls: ["https://a.com/page"] })
    })

    test("SVG markup, a colour, then text", () => {
        const svg = "<?xml version=\"1.0\"?>\n<!-- logo -->\n<svg xmlns=\"http://www.w3.org/2000/svg\"><rect/></svg>\n"
        expect(kinds(classifyPaste(snap({ text: svg })))).toEqual(["svg", "text"])
        expect(classifyPaste(snap({ text: " #FA0 " }))).toEqual([{ kind: "color", confidence: 0.9, hex: "#ffaa00" }, { kind: "text", confidence: 0.1, text: " #FA0 " }])
    })

    test("Lottie JSON is an animation, then text; other JSON objects are only text", () => {
        const lottie = JSON.stringify({ v: "5.7.4", fr: 30, ip: 0, op: 30, w: 100, h: 100, layers: [] })
        expect(kinds(classifyPaste(snap({ text: lottie }), { isPackage: () => false }))).toEqual(["lottie", "text"])
        expect(kinds(classifyPaste(snap({ text: JSON.stringify({ name: "a", layers: 3 }) }), { isPackage: () => false }))).toEqual(["text"])
    })

    test("each intent has a label for the Paste as menu", () => {
        const labels = classifyPaste(snap({ text: "https://cdn.example.com/a.png", hasImage: true, filePaths: ["/a.csv"] }))
            .map(pasteIntentLabel)
        expect(labels).toEqual(["File", "Image", "Image from Address", "Webpage", "Text"])
        expect(pasteIntentLabel({ kind: "mediaUrl", confidence: 0.9, url: "https://a.com/v.mp4", media: "video" })).toBe("Webpage")
        expect(classifyPaste(snap({ text: "#fff" })).map(pasteIntentLabel)).toEqual(["Solid Color", "Text"])
    })
})

describe("paste classifier: URLs", () => {
    const rows: Array<[string, string | null]> = [
        ["https://example.com", "https://example.com"],
        ["  http://example.com/a?b=c#d  ", "http://example.com/a?b=c#d"],
        ["www.example.com/path", "https://www.example.com/path"],
        ["HTTPS://EXAMPLE.COM", "HTTPS://EXAMPLE.COM"],
        ["https://localhost:8080/x", "https://localhost:8080/x"],
        ["javascript:alert(1)", null],
        ["file:///Users/me/a.png", null],
        ["data:text/html,hi", null],
        ["https://user:pass@example.com", null],
        ["example.com", null],
        ["https://exa mple.com", null],
        ["ftp://example.com", null],
    ]
    for (const [input, out] of rows) {
        test(`${JSON.stringify(input)} -> ${out ?? "not a web URL"}`, () => {
            expect(webUrlOf(input)).toBe(out)
        })
    }

    test("media by extension, ignoring query and fragment; a dot in a folder is not an extension", () => {
        expect(mediaKindOf("https://x.com/a.webp?x=1")).toBe("image")
        expect(mediaKindOf("https://x.com/a.MOV#t=3")).toBe("video")
        expect(mediaKindOf("https://x.com/song.flac")).toBe("audio")
        expect(mediaKindOf("https://x.com/v1.2/page")).toBe(null)
        expect(mediaKindOf("https://x.com/")).toBe(null)
        expect(mediaKindOf("https://x.com/index.html")).toBe(null)
    })
})

describe("paste classifier: colours and SVG", () => {
    const rows: Array<[string, string | null]> = [
        ["#fff", "#ffffff"],
        ["#FFAA0080", "#ffaa0080"],
        ["#12345", null],
        ["rgb(255, 0, 128)", "#ff0080"],
        ["rgba(0 0 0 / 0.5)", "#00000080"],
        ["hsl(120, 100%, 50%)", "#00ff00"],
        ["red", null],
        ["#fff and more", null],
    ]
    for (const [input, out] of rows) {
        test(`${input} -> ${out ?? "not a colour"}`, () => {
            expect(colorOf(input)).toBe(out)
        })
    }

    test("SVG markup needs <svg first and </svg> last", () => {
        expect(isSvgMarkup("<svg viewBox=\"0 0 1 1\"></svg>")).toBe(true)
        expect(isSvgMarkup("<!DOCTYPE svg><svg></svg>")).toBe(true)
        expect(isSvgMarkup("<div><svg></svg></div>")).toBe(false)
        expect(isSvgMarkup("<svg> unfinished")).toBe(false)
    })
})

describe("paste classifier: tables in text", () => {
    test("one copied row of tab-separated cells is a sheet", () => {
        const s = sheet({ text: "Apples\t3\t1.20" })
        expect(s?.source).toBe("csv-text")
        expect(s?.delimiter).toBe("\t")
        expect(s?.sample).toEqual([["Apples", "3", "1.20"]])
    })

    test("leading tabs alone are code indentation, not a sheet", () => {
        expect(sheet({ text: "function f() {\n\treturn 1\n}\n" })).toBe(undefined)
    })

    test("a CSV with a numeric column is a sheet with a header", () => {
        const s = sheet({ text: "name,qty,price\napples,3,1.20\npears,5,0.90\n" })
        expect(s?.delimiter).toBe(",")
        expect(s?.hasHeader).toBe(true)
        expect(s?.confidence).toBe(0.85)
    })

    test("RFC 4180 quotes: delimiters, doubled quotes and newlines inside a field", () => {
        expect(parseDelimited("a,\"b, \"\"c\"\"\nd\",e\r\nf,g,h", ",")).toEqual([["a", "b, \"c\"\nd", "e"], ["f", "g", "h"]])
        const s = sheet({ text: "id,note,amount\n1,\"hello, world\",3\n2,\"multi\nline\",4\n" })
        expect(s?.sample.length).toBe(3)
    })

    test("prose with commas is not a sheet", () => {
        const prose = "Well, I went to the shop, and then I came home, tired.\nThen, after dinner, we talked, laughed, and slept.\nIn the morning, it rained, so we stayed in, reading.\n"
        expect(sheet({ text: prose })).toBe(undefined)
    })

    test("two lines of words with no numbers are not enough; three are", () => {
        expect(sheet({ text: "red,green\nblue,yellow\n" })).toBe(undefined)
        expect(sheet({ text: "red,green\nblue,yellow\ncyan,magenta\n" })?.confidence).toBe(0.7)
    })

    test("a European CSV with decimal commas is split on semicolons", () => {
        const s = sheet({ text: "Produkt;Preis;Menge\nÄpfel;1,20;3\nBirnen;0,90;5\n" })
        expect(s?.delimiter).toBe(";")
        expect(s?.sample[1]).toEqual(["Äpfel", "1,20", "3"])
    })

    test("a ragged last line is allowed", () => {
        expect(sheet({ text: "a,1\nb,2\nc,3\nd" })?.delimiter).toBe(",")
    })

    test("a Markdown table", () => {
        const s = sheet({ text: "| Name | Qty |\n|---|:---:|\n| Apples | 3 |\n| Pears | 5 |\n" })
        expect(s?.source).toBe("markdown")
        expect(s?.sample).toEqual([["Name", "Qty"], ["Apples", "3"], ["Pears", "5"]])
    })

    test("JSON: an array of flat objects (keys become the header) and an array of rows", () => {
        const objects = sheet({ text: "[{\"name\":\"a\",\"qty\":1},{\"name\":\"b\",\"qty\":2,\"x\":null}]" })
        expect(objects?.source).toBe("json")
        expect(objects?.sample).toEqual([["name", "qty", "x"], ["a", "1", ""], ["b", "2", ""]])
        expect(sheet({ text: "[[1,2],[3,4]]" })?.sample).toEqual([["1", "2"], ["3", "4"]])
        expect(sheet({ text: "[{\"a\":{\"nested\":1}},{\"a\":2}]" })).toBe(undefined)
    })

    test("text that was URLs is never also a sheet", () => {
        expect(kinds(classifyPaste(snap({ text: "https://a.com\nhttps://b.com\nhttps://c.com" })))).toEqual(["webpage", "text"])
    })

    test("only a sample is split: a 200,000-line paste hands over at most 50 rows and all the text", () => {
        const text = "id,value\n" + Array.from({ length: 200000 }, (_, i) => `${i},${i * 2}`).join("\n")
        const s = sheet({ text })
        expect(s?.sample.length).toBe(50)
        expect(s?.text.length).toBe(text.length)
    })
})

describe("paste classifier: HTML tables (a Sheets copy with no TSV flavour)", () => {
    test("rows and cells, entities decoded, tags stripped", () => {
        const html = "<meta charset=utf-8><table><tbody><tr><th>Item</th><td>Cost</td></tr><tr><td><b>Tea &amp; cake</b></td><td>&#36;4</td></tr></tbody></table>"
        expect(htmlTableRows(html)).toEqual([["Item", "Cost"], ["Tea & cake", "$4"]])
        const s = sheet({ html, text: "Item\tCost\nTea & cake\t$4" })
        expect(s?.source).toBe("html-table")
        expect(s?.text).toBe("Item\tCost\nTea & cake\t$4")
    })

    test("a one-cell table is not a sheet", () => {
        expect(sheet({ html: "<table><tr><td>only</td></tr></table>" })).toBe(undefined)
    })
})
