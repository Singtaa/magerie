// Share client — transport for the /v1/share publishing space (#566).
//
// Pure transport plus orchestration: callers hand it BYTES and metadata, it
// deals with hashing, dedup, upload, and the publication record. It never
// touches the GPU or the graph, so it unit-tests behind an injected http stub.
//
// Sequencing (each step gated on the previous):
//   sha256 cover -> /blobs/check -> PUT any missing blob -> POST /publications
//
// The dedup check is not an optimization detail. Covers are content-addressed,
// so republishing an unchanged brush re-uploads nothing, which is what makes
// the Publish button cheap to press repeatedly.

import type { PublicationKind, PublishVisibility, PublishPayload, PublishRequest, PublishedItem, ShareError, ShareHttpOptions, ShareHttpResponse, ShareResult } from "./types"

import { API_BASE } from "../api-target"
import { registerSuiteGlobal } from "../utils"
import { isSharePaused, SHARE_PAUSED_MESSAGE } from "./paused"

const REQUEST_TIMEOUT_SECONDS = 60

// Auth

// The publish flow runs outside React (a node button press), so the app pushes
// the current session token here on auth changes.
let authToken: string | undefined

export function setShareAuthToken(token: string | undefined): void {
    authToken = token
}

/** True when signed in. Checked before uploading so the failure is a clear
 *  "Sign in to publish" instead of a 401 surfaced as a network error. */
export function isShareAuthed(): boolean {
    return !!authToken
}

// HTTP seam

type HttpFn = (opts: ShareHttpOptions, cb: (res: ShareHttpResponse) => void) => void

let httpImpl: HttpFn | null = null
let allowLiveNetworkInTests = false

/** Test seam. Pass null to restore the native client. */
export function _setShareHttpForTests(fn: HttpFn | null): void {
    httpImpl = fn
}

/**
 * Opt a test INTO talking to a non-local backend. Almost nothing should.
 *
 * Exists so the guard below is a wall with a door rather than a wall someone
 * eventually tears down.
 */
export function _allowShareLiveNetworkForTests(allow: boolean): void {
    allowLiveNetworkInTests = allow
}

// A suite that installs a stub and never removes it hands every later suite
// canned responses. Each describes without its value: a token is a secret.
registerSuiteGlobal("share HTTP stub", {
    capture: () => httpImpl,
    restore: startup => { httpImpl = startup },
    describe: impl => (impl === null ? "native" : "stub"),
})
registerSuiteGlobal("share auth token", {
    capture: () => authToken,
    restore: startup => { authToken = startup },
    describe: token => (token === undefined ? "none" : "set"),
})
registerSuiteGlobal("share live network", {
    capture: () => allowLiveNetworkInTests,
    restore: startup => { allowLiveNetworkInTests = startup },
})

function isLocalTarget(url: string): boolean {
    return url.startsWith("http://localhost")
        || url.startsWith("http://127.0.0.1")
        || url.startsWith("http://[::1]")
}

/**
 * THE GUARD. A --test bundle may not talk to a non-local backend.
 *
 * Why this is structural rather than a note in a README: `build.js` resolves
 * the api target to PRODUCTION for anything that is not watch/dev, and that
 * includes `npm run build:test`. Since publishing now UPLOADS textures, a
 * single bakeBundle test that forgets to stub HTTP would write into the live
 * share bucket - and it would pass, quietly, while polluting production. The
 * protection cannot depend on every future test author remembering the stub.
 *
 * Stubbed calls are unaffected: httpImpl short-circuits before this. Local
 * backends are allowed so the real end-to-end verification still works.
 */
function http(opts: ShareHttpOptions): Promise<ShareHttpResponse> {
    return new Promise(resolve => {
        if (httpImpl) {
            httpImpl(opts, resolve)
            return
        }
        if (__TEST_BUNDLE__ && !allowLiveNetworkInTests && !isLocalTarget(opts.url)) {
            resolve({
                ok: false,
                status: 0,
                body: "",
                error: "Blocked: a test build may not reach a live backend. "
                    + "Stub with _setShareHttpForTests, point the build at --api local, "
                    + "or opt in with _allowShareLiveNetworkForTests(true).",
            })
            return
        }
        magerie.http.request(opts, res => resolve({ ...res, body: res.body ?? "" }))
    })
}

export { http as _requestShareForTests }

/** While share is paused (paused.ts), before any request. */
function pausedFailure(): { ok: false } & ShareError {
    return fail(SHARE_PAUSED_MESSAGE, "SHARE_PAUSED")
}

function fail(error: string, code: string): { ok: false } & ShareError {
    return { ok: false, error, code }
}

/** Map a raw response onto ShareResult, decoding the API's {error, code} shape. */
function decode<T>(res: ShareHttpResponse): ShareResult<T> {
    if (res.error) return fail(res.error, "NETWORK_ERROR")
    if (!res.ok) {
        try {
            const parsed = JSON.parse(res.body) as Partial<ShareError>
            return fail(parsed.error || `Request failed (${res.status})`, parsed.code || "HTTP_ERROR")
        } catch {
            return fail(`Request failed (${res.status})`, "HTTP_ERROR")
        }
    }
    try {
        return { ok: true, data: JSON.parse(res.body) as T }
    } catch {
        return fail("Invalid response from server", "PARSE_ERROR")
    }
}

function authHeaders(extra: Record<string, string> = {}): Record<string, string> {
    return { Authorization: `Bearer ${authToken}`, ...extra }
}

// Blobs

/**
 * Upload `bytes` unless the server already has that content.
 *
 * Hashing is native (`magerie.crypto.sha256`); a pure-JS digest costs ~5 ms/MB
 * in QuickJS, which a multi-megabyte image cover would pay on the main thread.
 */
export async function uploadBlob(
    bytes: Uint8Array,
    mimeType: string,
): Promise<ShareResult<{ hash: string; deduped: boolean }>> {
    if (isSharePaused()) return pausedFailure()
    if (bytes.byteLength === 0) return fail("Nothing to upload", "EMPTY")

    const hash = magerie.crypto.sha256(bytes)

    const checked = decode<{ needsUpload: string[] }>(await http({
        url: `${API_BASE}/share/blobs/check`,
        method: "POST",
        headers: authHeaders({ "Content-Type": "application/json" }),
        body: JSON.stringify({ hashes: [hash] }),
        timeoutSeconds: REQUEST_TIMEOUT_SECONDS,
    }))
    if (!checked.ok) return checked

    if (!checked.data.needsUpload.includes(hash)) {
        return { ok: true, data: { hash, deduped: true } }
    }

    // Raw bytes, not base64: the server verifies the content hash, and a
    // base64 JSON envelope would add 33% on the wire plus a multi-megabyte
    // QuickJS string for full-resolution image covers.
    const uploaded = await http({
        url: `${API_BASE}/share/blobs/${hash}`,
        method: "PUT",
        headers: authHeaders({ "Content-Type": mimeType }),
        body: bytes,
        timeoutSeconds: REQUEST_TIMEOUT_SECONDS,
    })
    const result = decode<{ hash: string }>(uploaded)
    if (!result.ok) return result

    return { ok: true, data: { hash, deduped: false } }
}

// Publications

export async function createPublication(
    req: PublishRequest,
): Promise<ShareResult<PublishedItem>> {
    if (isSharePaused()) return pausedFailure()
    return decode<PublishedItem>(await http({
        url: `${API_BASE}/share/publications`,
        method: "POST",
        headers: authHeaders({ "Content-Type": "application/json" }),
        body: JSON.stringify(req),
        timeoutSeconds: REQUEST_TIMEOUT_SECONDS,
    }))
}

// Orchestration

/**
 * Normalize the node's free-text tags row into what the API accepts.
 *
 * Done here rather than server-side-only so a stray "Dry Media" becomes
 * "dry-media" instead of a 400 the user has to decode. Invalid leftovers are
 * dropped rather than rejected: a bad tag should not block a publish.
 */
export function normalizeTags(raw: string | undefined): string[] {
    if (!raw) return []
    const seen = new Set<string>()
    const out: string[] = []
    for (const piece of raw.split(",")) {
        const tag = piece.trim().toLowerCase().replace(/\s+/g, "-").replace(/[^a-z0-9-]/g, "")
            .replace(/-+/g, "-").replace(/^-+|-+$/g, "")
        if (!tag || seen.has(tag) || tag.length > 30) continue
        seen.add(tag)
        out.push(tag)
        if (out.length === 10) break
    }
    return out
}

/**
 * Full publish: upload the cover (and package, when forking is allowed), then
 * create the publication record.
 *
 * Uploads run before the record is created so a publication never references a
 * blob the server does not have; the API rejects that case anyway, and failing
 * here gives a better message than MISSING_BLOBS.
 */
export async function publish(payload: PublishPayload): Promise<ShareResult<PublishedItem>> {
    if (isSharePaused()) return pausedFailure()
    if (!isShareAuthed()) {
        return fail("Sign in to publish", "NOT_AUTHED")
    }
    if (payload.allowFork && !payload.bundle) {
        return fail("Allow fork needs a package to upload", "NO_BUNDLE")
    }

    const cover = await uploadBlob(payload.cover, "image/png")
    if (!cover.ok) return cover

    let bundleHash: string | undefined
    if (payload.bundle) {
        const bundle = await uploadBlob(payload.bundle, "application/json")
        if (!bundle.ok) return bundle
        bundleHash = bundle.data.hash
    }

    return createPublication({
        kind: payload.kind,
        title: payload.title,
        description: payload.description,
        tags: normalizeTags(payload.tags),
        visibility: payload.visibility,
        presentation: payload.presentation,
        license: payload.license,
        allowFork: payload.allowFork,
        coverHash: cover.data.hash,
        bundleHash,
    })
}
