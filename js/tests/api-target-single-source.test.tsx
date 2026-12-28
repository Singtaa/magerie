// One backend switch for every caller (architecture review 2026-10-06, R21a).
//
// js/src/api-target.ts is the ONE definition of which backend a build talks
// to, set by `--api=local|prod` (js/build.js). document/nodePackage/assets.ts
// kept its own copy keyed on NODE_ENV, so it ignored `--api`: a `--dev --prod`
// build signed in to production (auth reads api-target) and uploaded node
// package assets to localhost with that production token, the 401 api-target
// warns about. Now assets.ts imports API_BASE.
//
// The test bundle builds with NODE_ENV=production and --api prod, where the old
// copy and api-target happen to agree, so a URL check alone cannot see a
// second copy. The source scan below can: no file in js/src but api-target.ts
// may spell out a backend base URL.

import { describe, test, expect, beforeEach, repoPath, stubNative } from "./framework"
import { API_BASE } from "../src/api-target"
import { fetchAsset, clearAssetCache } from "../src/document"

type RequestFn = typeof magerie.http.request

describe("api target: one definition", () => {
    test("no js/src file but api-target.ts spells out a backend base URL", () => {
        const root = repoPath("js/src")
        const listed = magerie.fs.readDir(root, { recursive: true })
        if (!listed.ok) throw new Error(`api target: cannot list ${root}: ${listed.error.message}`)
        const sources = listed.value.filter(e => e.isFile && /\.(ts|tsx)$/.test(e.name))
        // Liveness: the walk found the tree, including the canonical file.
        expect(sources.length).toBeGreaterThan(200)
        expect(sources.some(e => e.path.replace(/\\/g, "/").endsWith("/api-target.ts"))).toBe(true)

        const BASE_URL = /https?:\/\/(api\.magerie\.com|localhost:8788)/
        const offenders: string[] = []
        for (const e of sources) {
            const path = e.path.replace(/\\/g, "/")
            if (path.endsWith("/api-target.ts")) continue
            const text = magerie.fs.readFile(e.path)
            if (text.ok && BASE_URL.test(text.value)) offenders.push(path.slice(path.indexOf("js/src/")))
        }
        expect(offenders).toEqual([])
    })
})

describe("api target: node package assets use it", () => {
    const urls: string[] = []
    beforeEach(() => {
        urls.length = 0
        clearAssetCache()
        stubNative(magerie.http, "request", ((opts: { url: string }, cb: (r: { ok: boolean; status: number; body: string; error?: string }) => void) => {
            urls.push(opts.url)
            cb({ ok: false, status: 0, body: "", error: "stubbed" })
        }) as unknown as RequestFn)
    })

    test("fetch (with its share-blob fallback) goes to API_BASE", async () => {
        fetchAsset("cd", () => {})
        expect(urls.length).toBe(2)   // /assets, then its /share/blobs fallback
        for (const url of urls) expect(url.startsWith(`${API_BASE}/`)).toBe(true)
    })
})
