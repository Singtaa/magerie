// NodePackage asset fetch over the /v1/assets endpoints, callback-based like
// the rest of the HTTP code. The backend comes from api-target, the switch
// auth and /share read too, so one build never mixes two backends.
import { API_BASE } from "../../api-target"
import type { AssetResult } from "./types"

const LOCAL_CACHE_MAX_ENTRIES = 64
const assetCache = new Map<string, ArrayBuffer>()

export function clearAssetCache(): void {
    assetCache.clear()
}

function cacheGet(hash: string): ArrayBuffer | undefined {
    return assetCache.get(hash)
}

function cachePut(hash: string, data: ArrayBuffer): void {
    if (assetCache.size >= LOCAL_CACHE_MAX_ENTRIES) {
        // Oldest first: Maps iterate in insertion order.
        const firstKey = assetCache.keys().next().value
        if (firstKey !== undefined) assetCache.delete(firstKey)
    }
    assetCache.set(hash, data)
}

/**
 * From EITHER content-addressed store; a package does not record which:
 *   - /v1/assets/{hash}       the EPHEMERAL bucket, transport only
 *   - /v1/share/blobs/{hash}  the SHARE bucket, published content
 *
 * A shared brush's textures are in the second, so its markers 404 against the
 * first alone. The hash is the identity in both and both reads are public, so
 * falling back cannot return the wrong bytes; the cost is one extra request
 * on a miss, until the cache holds it.
 */
export function fetchAsset(
    hash: string,
    callback: (result: AssetResult<ArrayBuffer>) => void,
): void {
    const cached = cacheGet(hash)
    if (cached) {
        callback({ ok: true, data: cached })
        return
    }

    const attempt = (url: string, onMiss: (() => void) | null) => {
        magerie.http.request(
            { url, method: "GET", binaryResponse: true, timeoutSeconds: 30 },
            (response) => {
                if (!response.ok || response.error || !response.data) {
                    if (onMiss) { onMiss(); return }
                    callback({
                        ok: false,
                        error: response.error || (response.data ? "Fetch failed" : "Missing binary data"),
                        code: response.data === undefined && response.ok ? "NO_DATA" : "NETWORK_ERROR",
                    })
                    return
                }
                cachePut(hash, response.data)
                callback({ ok: true, data: response.data })
            },
        )
    }

    attempt(`${API_BASE}/assets/${hash}`, () => {
        attempt(`${API_BASE}/share/blobs/${hash}`, null)
    })
}

const BASE64_CHARS = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/"

/** RFC 4648, padded, no line breaks. Native: 6 ms/MB. A view's byteOffset is
 *  honoured. */
export function base64Encode(buffer: ArrayBuffer | Uint8Array): string {
    return magerie.crypto.base64Encode(buffer)
}

/**
 * Still JS, deliberately: native `magerie.crypto.base64Decode` is ~40x faster
 * but returns null on input it dislikes (a data-URL prefix, a stray
 * character), which would push a failure case onto every caller.
 *
 * PRE-CLEANED input only: the lookup reads any other byte as zero, so
 * whitespace, a prefix or a stray character decode to WRONG BYTES with no
 * signal. Network or user input goes through the native binding, which
 * validates. `crypto-base64.test.tsx` pins both.
 */
export function base64Decode(str: string): ArrayBuffer {
    const lookup = getBase64Lookup()

    let strippedLen = str.length
    if (strippedLen > 0 && str[strippedLen - 1] === "=") strippedLen--
    if (strippedLen > 0 && str[strippedLen - 1] === "=") strippedLen--

    const byteLen = (strippedLen * 3) >> 2
    const bytes = new Uint8Array(byteLen)

    let byteIdx = 0
    let i = 0
    while (i < strippedLen) {
        const c1 = lookup[str.charCodeAt(i++)]
        const c2 = i < strippedLen ? lookup[str.charCodeAt(i++)] : 0
        const c3 = i < strippedLen ? lookup[str.charCodeAt(i++)] : 0
        const c4 = i < strippedLen ? lookup[str.charCodeAt(i++)] : 0
        if (byteIdx < byteLen) bytes[byteIdx++] = (c1 << 2) | (c2 >> 4)
        if (byteIdx < byteLen) bytes[byteIdx++] = ((c2 & 0x0f) << 4) | (c3 >> 2)
        if (byteIdx < byteLen) bytes[byteIdx++] = ((c3 & 0x03) << 6) | c4
    }

    return bytes.buffer
}

let base64Lookup: Uint8Array | null = null
function getBase64Lookup(): Uint8Array {
    if (!base64Lookup) {
        base64Lookup = new Uint8Array(128)
        for (let i = 0; i < BASE64_CHARS.length; i++) {
            base64Lookup[BASE64_CHARS.charCodeAt(i)] = i
        }
    }
    return base64Lookup
}
