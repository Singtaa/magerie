// A brush shape or grain that fails to load, for the resolver's retry (#901).

import { settle, stubNative, repoPath } from "../framework"
import { resolveGrainTextureForNative } from "../../src/canvas"

let spelling = 0

/** A grain file under a path no other test, or repeat, has resolved: the
 *  resolver caches by path for the app's life. */
export function freshGrainPath(file: string): string {
    return `${repoPath("assets/brush-grains")}/${"./".repeat(++spelling)}${file}`
}

/** The next `times` loads of `path` fail, as an unreadable file does.
 *  `allow()` lets the rest through, for a test that holds the failure
 *  (`times` Infinity) until it has read what was drawn without the file. */
export function failImageLoads(path: string, times: number): { failed: () => number; allow: () => void } {
    const gpu = magerie.gpu
    if (!gpu) throw new Error("failImageLoads needs the GPU")
    const real = gpu.loadImageFromFile.bind(gpu)
    let failed = 0
    let limit = times
    // One failure is a whole resolve: the path itself, which the resolver
    // tries first, then every rung of its ladder (`../${path}`, the bundle's
    // copy), as a checkout nested in another finds the outer one's assets.
    let failing = false
    stubNative(gpu, "loadImageFromFile", ((p: string) => {
        if (p === path) {
            failing = failed < limit
            if (failing) {
                failed++
                return undefined
            }
        } else if (failing && p.endsWith(`/${path}`)) {
            return undefined
        }
        return real(p)
    }) as typeof gpu.loadImageFromFile)
    return { failed: () => failed, allow: () => { limit = failed } }
}

/** Until the grain at `path` resolves again after its failure. */
export function grainLoaded(path: string): Promise<void> {
    return settle("the grain loaded after its failure", () => resolveGrainTextureForNative(path) !== undefined, { budgetMs: 3000 })
}
