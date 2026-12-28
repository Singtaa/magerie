// Share client transport (#566 P1).
//
// The publish button is a multi-step network flow (hash -> dedup check ->
// conditional upload -> create record), and every step can fail in a way the
// user has to understand. These pin the sequencing and the error mapping
// against a stubbed http layer, so a regression shows up here rather than as a
// confusing status line in the node.
//
// The binary-body path is deliberately asserted: `magerie.http.request` used to
// accept ONLY a string body and silently sent nothing for a Uint8Array, so a
// cover upload would have produced an empty blob and a hash mismatch that reads
// like a server bug. HTTPBindings.cpp now accepts ArrayBuffer/TypedArray.

import { describe, test, expect, beforeEach } from "./framework"
import { API_TARGET, API_BASE, isProductionApi, apiTargetLabel } from "../src/api-target"
import {
    setShareAuthToken,
    isShareAuthed,
    uploadBlob,
    createPublication,
    normalizeTags,
    publish,
    type ShareHttpOptions,
    type ShareHttpResponse,
} from "../src/share"
import { _setShareHttpForTests, _setSharePausedForTests } from "../src/share/testing"

interface Call {
    url: string
    method: string
    body?: string | ArrayBuffer | Uint8Array
    headers: Record<string, string>
}

let calls: Call[] = []
let responders: Array<(opts: ShareHttpOptions) => Partial<ShareHttpResponse>> = []

function installHttp() {
    _setShareHttpForTests((opts, cb) => {
        calls.push({
            url: opts.url,
            method: opts.method ?? "GET",
            body: opts.body,
            headers: opts.headers ?? {},
        })
        const responder = responders.shift()
        const base: ShareHttpResponse = { ok: true, status: 200, body: "{}" }
        cb({ ...base, ...(responder ? responder(opts) : {}) })
    })
}

function respond(...fns: Array<(opts: ShareHttpOptions) => Partial<ShareHttpResponse>>) {
    responders = fns
}

function json(status: number, value: unknown): Partial<ShareHttpResponse> {
    return { ok: status >= 200 && status < 300, status, body: JSON.stringify(value) }
}

const COVER = new Uint8Array([137, 80, 78, 71, 13, 10, 26, 10, 1, 2, 3])

// NOTE: beforeEach only registers against the CURRENT suite. At module scope
// it is silently a no-op, which lets these tests hit the real network instead
// of the stub. Every suite below installs it explicitly.
// Share as it runs once launched: the paused state is share-paused.test.
function resetShareStub() {
    _setSharePausedForTests(false)
    calls = []
    responders = []
    installHttp()
    setShareAuthToken("tok_test")
}

describe("share auth gate", () => {
    beforeEach(resetShareStub)

    test("reports signed-in state", () => {
        expect(isShareAuthed()).toBe(true)
        setShareAuthToken(undefined)
        expect(isShareAuthed()).toBe(false)
    })

    test("publish refuses before any request when signed out", async () => {
        setShareAuthToken(undefined)
        const result = await publish({
            kind: "brush", title: "Dry Chalk", visibility: "unlisted",
            allowFork: false, cover: COVER,
        })
        expect(result.ok).toBe(false)
        if (!result.ok) expect(result.code).toBe("NOT_AUTHED")
        // The point of the client-side gate: no network traffic at all, so the
        // user gets "Sign in to publish" instead of a 401 read as a net error.
        expect(calls.length).toBe(0)
    })

    test("sends the bearer token on every call", async () => {
        respond(o => json(200, { needsUpload: [] }))
        await uploadBlob(COVER, "image/png")
        expect(calls[0].headers.Authorization).toBe("Bearer tok_test")
    })
})

describe("blob upload", () => {
    beforeEach(resetShareStub)

    test("skips the PUT when the server already has the content", async () => {
        respond(() => json(200, { needsUpload: [] }))
        const result = await uploadBlob(COVER, "image/png")

        expect(result.ok).toBe(true)
        if (result.ok) expect(result.data.deduped).toBe(true)
        expect(calls.length).toBe(1)
        expect(calls[0].url).toContain("/share/blobs/check")
    })

    test("uploads raw bytes when the content is new", async () => {
        let hash = ""
        respond(
            () => { hash = magerie.crypto.sha256(COVER); return json(200, { needsUpload: [hash] }) },
            () => json(201, { hash: "ok" }),
        )
        const result = await uploadBlob(COVER, "image/png")
        expect(result.ok).toBe(true)
        if (result.ok) expect(result.data.deduped).toBe(false)

        expect(calls.length).toBe(2)
        const put = calls[1]
        expect(put.method).toBe("PUT")
        // Content-addressed: the URL carries the hash the server re-verifies.
        expect(put.url).toContain(`/share/blobs/${hash}`)
        expect(put.headers["Content-Type"]).toBe("image/png")
    })

    test("sends the body as bytes, never a stringified buffer", async () => {
        respond(
            () => json(200, { needsUpload: [magerie.crypto.sha256(COVER)] }),
            () => json(201, { hash: "ok" }),
        )
        await uploadBlob(COVER, "image/png")

        const body = calls[1].body
        // A string body here would mean the PNG went through UTF-8 conversion
        // and the server's hash check would reject it.
        expect(typeof body === "string").toBe(false)
        expect(body instanceof Uint8Array).toBe(true)
        expect((body as Uint8Array).byteLength).toBe(COVER.byteLength)
    })

    test("refuses an empty payload without hitting the network", async () => {
        const result = await uploadBlob(new Uint8Array(0), "image/png")
        expect(result.ok).toBe(false)
        expect(calls.length).toBe(0)
    })

    test("surfaces the API's error code, not a generic failure", async () => {
        respond(() => json(403, { error: "Publishing requires a Magerie license", code: "LICENSE_REQUIRED" }))
        const result = await uploadBlob(COVER, "image/png")
        expect(result.ok).toBe(false)
        if (!result.ok) {
            expect(result.code).toBe("LICENSE_REQUIRED")
            expect(result.error).toContain("license")
        }
    })

    test("maps a transport failure to NETWORK_ERROR", async () => {
        respond(() => ({ ok: false, status: 0, body: "", error: "connection refused" }))
        const result = await uploadBlob(COVER, "image/png")
        expect(result.ok).toBe(false)
        if (!result.ok) expect(result.code).toBe("NETWORK_ERROR")
    })

    test("maps unparseable success bodies to PARSE_ERROR", async () => {
        respond(() => ({ ok: true, status: 200, body: "<html>gateway</html>" }))
        const result = await uploadBlob(COVER, "image/png")
        expect(result.ok).toBe(false)
        if (!result.ok) expect(result.code).toBe("PARSE_ERROR")
    })
})

describe("tag normalization", () => {
    beforeEach(resetShareStub)

    test("lowercases, hyphenates, and dedupes", () => {
        expect(normalizeTags("Charcoal, Dry Media, charcoal")).toEqual(["charcoal", "dry-media"])
    })

    test("drops junk instead of failing the publish", () => {
        // A stray character should not turn into a 400 the user must decode.
        expect(normalizeTags("game/ui, !!!, ok")).toEqual(["gameui", "ok"])
    })

    test("caps at ten tags", () => {
        const many = Array.from({ length: 15 }, (_, i) => `t${i}`).join(",")
        expect(normalizeTags(many).length).toBe(10)
    })

    test("empty input yields no tags", () => {
        expect(normalizeTags(undefined)).toEqual([])
        expect(normalizeTags("   ")).toEqual([])
    })
})

describe("publish orchestration", () => {
    beforeEach(resetShareStub)

    test("uploads the cover, then creates the record", async () => {
        respond(
            () => json(200, { needsUpload: [] }),
            () => json(201, { id: "pub_1", slug: "dry-chalk", url: "https://magerie.com/share/alice/dry-chalk" }),
        )
        const result = await publish({
            kind: "brush", title: "Dry Chalk", tags: "Charcoal, Dry Media",
            visibility: "unlisted", allowFork: false, cover: COVER,
        })

        expect(result.ok).toBe(true)
        if (result.ok) expect(result.data.url).toContain("/share/alice/dry-chalk")

        expect(calls.map(c => c.url.split("/v1")[1])).toEqual([
            "/share/blobs/check",
            "/share/publications",
        ])
        const body = JSON.parse(calls[1].body as string)
        expect(body.tags).toEqual(["charcoal", "dry-media"])
        expect(body.coverHash.length).toBe(64)
    })

    test("uploads a package too when forking is allowed", async () => {
        respond(
            () => json(200, { needsUpload: [] }),   // cover check
            () => json(200, { needsUpload: [] }),   // bundle check
            () => json(201, { id: "pub_1", slug: "s", url: "u" }),
        )
        const result = await publish({
            kind: "brush", title: "Dry Chalk", visibility: "unlisted",
            allowFork: true, cover: COVER,
            bundle: new Uint8Array([123, 125]),
        })
        expect(result.ok).toBe(true)

        const body = JSON.parse(calls[2].body as string)
        expect(body.allowFork).toBe(true)
        expect(body.bundleHash.length).toBe(64)
        // Cover and bundle hash differently, or dedup would collapse them.
        expect(body.bundleHash).not.toBe(body.coverHash)
    })

    test("refuses allowFork with no package rather than publishing a broken promise", async () => {
        const result = await publish({
            kind: "brush", title: "Dry Chalk", visibility: "unlisted",
            allowFork: true, cover: COVER,
        })
        expect(result.ok).toBe(false)
        if (!result.ok) expect(result.code).toBe("NO_BUNDLE")
        expect(calls.length).toBe(0)
    })

    test("a failed cover upload stops before creating the record", async () => {
        respond(() => json(403, { error: "nope", code: "LICENSE_REQUIRED" }))
        const result = await publish({
            kind: "brush", title: "Dry Chalk", visibility: "unlisted",
            allowFork: false, cover: COVER,
        })
        expect(result.ok).toBe(false)
        // The publication must never be created referencing a blob that is not
        // there; the API would reject it as MISSING_BLOBS with a worse message.
        expect(calls.some(c => c.url.includes("/publications"))).toBe(false)
    })

    test("passes visibility and license through unchanged", async () => {
        respond(
            () => json(200, { needsUpload: [] }),
            () => json(201, { id: "p", slug: "s", url: "u" }),
        )
        await publish({
            kind: "image", title: "Rock Wall", visibility: "public",
            license: "cc-by", allowFork: false, cover: COVER,
        })
        const body = JSON.parse(calls[1].body as string)
        expect(body.visibility).toBe("public")
        expect(body.license).toBe("cc-by")
        expect(body.kind).toBe("image")
    })
})

describe("createPublication", () => {
    beforeEach(resetShareStub)

    test("posts the record and returns the server's view", async () => {
        respond(() => json(201, { id: "pub_1", slug: "dry-chalk", url: "https://magerie.com/share/alice/dry-chalk" }))
        const result = await createPublication({
            kind: "brush", title: "Dry Chalk", visibility: "unlisted",
            allowFork: false, coverHash: "a".repeat(64),
        })
        expect(result.ok).toBe(true)
        expect(calls[0].method).toBe("POST")
        expect(calls[0].headers["Content-Type"]).toBe("application/json")
    })
})

// Backend target. Auth and /share MUST resolve the same base: signing in
// against one backend and publishing to the other yields an invalid token and
// a 401 that reads like a server bug.
describe("api target", () => {
    test("resolves to exactly one known base", () => {
        expect(["local", "production"].includes(API_TARGET)).toBe(true)
        expect(API_BASE).toBe(API_TARGET === "local"
            ? "http://localhost:8788/v1"
            : "https://api.magerie.com/v1")
    })

    test("the base always carries the /v1 prefix", () => {
        // Every route is built as `${API_BASE}/share/...`; a missing prefix
        // would 404 every call with no obvious cause.
        expect(API_BASE.endsWith("/v1")).toBe(true)
    })

    test("isProductionApi agrees with the resolved target", () => {
        expect(isProductionApi()).toBe(API_TARGET === "production")
    })

    test("only non-production gets a label", () => {
        // Labelling the everyday case would train people to stop reading it.
        expect(apiTargetLabel()).toBe(API_TARGET === "production" ? null : "LOCAL API")
    })

    test("the share client actually uses that base", async () => {
        resetShareStub()
        respond(() => json(200, { needsUpload: [] }))
        await uploadBlob(COVER, "image/png")
        expect(calls[0].url.startsWith(`${API_BASE}/share/`)).toBe(true)
    })
})
