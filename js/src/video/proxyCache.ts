// Video proxies in the OS cache (#1086). A proxy is derived from a source the
// document points at, so it is not a document asset: native files it under a
// key of the source (src/core/video/ProxyCache.h), and the node keeps only the
// key (`VideoProxyParams.proxyKey`). A missing or stale entry is rebuilt from
// the source; while it builds, playback reads the original.
//
// One job per source and height: an Optimize, a rebuild and a second node on
// the same footage all join it. A finished job announces its key, so the app
// can re-run the nodes that play it (the key in their params did not change).

import type { VideoProxyParams } from "../node-types"

/** The cache's default size, least-recently-used proxies going first. */
const PROXY_CACHE_CAP_BYTES = 20 * 1024 * 1024 * 1024

interface ProxyJob {
    jobId: number
    progress: number
    done: Array<(path: string, key: string) => void>
}

const jobs = new Map<string, ProxyJob>()
const changeListeners = new Set<() => void>()
const readyListeners = new Set<(key: string, path: string) => void>()

function jobName(sourcePath: string, height: number): string {
    return `${height}|${sourcePath}`
}

function notifyChange(): void {
    for (const fn of [...changeListeners]) fn()
}

function videoBinding(): typeof magerie.video | undefined {
    return typeof magerie !== "undefined" ? magerie.video : undefined
}

/** The cached proxy for `key`, or "": none, or stale for `sourcePath` (a source
 *  changed in place, or a proxy of an older recipe). With the source gone, the
 *  cache still plays. */
export function findCachedProxy(key: string, sourcePath: string): string {
    if (!key) return ""
    return videoBinding()?.findProxyByKey?.(key, sourcePath) ?? ""
}

/** Whether a proxy a document carries inside it may play beside its source: not
 *  once proxies are made another way (#1536). */
export function embeddedProxyIsCurrent(): boolean {
    return (videoBinding()?.proxyRecipe?.() ?? 1) <= 1
}

/** Build (or join the build of) the proxy of `sourcePath` at `height`. `onDone`
 *  gets the cache path and key, or "" for both on failure or cancel. False when
 *  no job could start (no proxy support). */
export function startProxyJob(
    sourcePath: string,
    height: number,
    onDone?: (path: string, key: string) => void,
): boolean {
    const video = videoBinding()
    if (!sourcePath || !video?.createProxy) return false
    const name = jobName(sourcePath, height)
    const running = jobs.get(name)
    if (running) {
        if (onDone) running.done.push(onDone)
        return true
    }
    const job: ProxyJob = { jobId: 0, progress: 0, done: onDone ? [onDone] : [] }
    jobs.set(name, job)
    job.jobId = video.createProxy(
        sourcePath,
        height,
        (fraction) => {
            job.progress = fraction
            notifyChange()
        },
        (path, key) => {
            if (jobs.get(name) === job) jobs.delete(name)
            const k = path ? key ?? "" : ""
            notifyChange()
            if (path && k) for (const fn of [...readyListeners]) fn(k, path)
            for (const fn of job.done) fn(path, k)
        },
    )
    if (job.jobId === 0 && jobs.get(name) === job) {
        // Failed to start: onDone still fires, async, and clears the entry.
        notifyChange()
        return true
    }
    notifyChange()
    return true
}

/** 0..1 while a job for this source and height runs, else null. */
export function proxyJobProgress(sourcePath: string, height: number): number | null {
    const job = jobs.get(jobName(sourcePath, height))
    return job ? job.progress : null
}

/** Stop the job (every joined caller gets "" when it unwinds). */
export function cancelProxyJob(sourcePath: string, height: number): void {
    const job = jobs.get(jobName(sourcePath, height))
    if (job && job.jobId) videoBinding()?.cancelProxy(job.jobId)
}

/** Any job started, moved or ended. */
export function subscribeProxyJobs(fn: () => void): () => void {
    changeListeners.add(fn)
    return () => { changeListeners.delete(fn) }
}

/** A proxy landed in the cache under `key`. */
export function onProxyReady(fn: (key: string, path: string) => void): () => void {
    readyListeners.add(fn)
    return () => { readyListeners.delete(fn) }
}

/** Every proxy key a set of Video Proxy params names. */
export function proxyKeysOf(params: Iterable<Partial<VideoProxyParams> | undefined>): string[] {
    const keys = new Set<string>()
    for (const p of params) {
        if (p && typeof p.proxyKey === "string" && p.proxyKey) keys.add(p.proxyKey)
    }
    return [...keys]
}

/** Trim the cache to its cap, keeping every key in `keep` (the open
 *  documents' proxies and held videos). */
export function trimProxyCache(keep: string[], capBytes: number = PROXY_CACHE_CAP_BYTES): void {
    videoBinding()?.trimProxyCache?.(capBytes, keep)
}
