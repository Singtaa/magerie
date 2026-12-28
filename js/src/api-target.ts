// Every caller (auth, /share, ...) imports this one definition: signing in
// against one backend and publishing to another gives a 401 that reads like a
// server bug. Set by `--api=local|prod` (js/build.js); by default watch/--dev
// are local and everything else, release builds included, is production.

// Replaced at build time by esbuild define.
declare const process: { env: { MAGERIE_API?: string; NODE_ENV: string } }

export type ApiTarget = "local" | "production"

const LOCAL_BASE = "http://localhost:8788/v1"
export const PRODUCTION_BASE = "https://api.magerie.com/v1"

// The website, for links to pages. Same switch as the api: a local-api build
// must not send people to the live account page, where its items don't exist.
// 8787 is the website's wrangler dev port (website/README.md).
const LOCAL_SITE = "http://localhost:8787"
const PRODUCTION_SITE = "https://magerie.com"

/** Without MAGERIE_API, NODE_ENV decides, so a host that defines neither
 *  resolves to production, not localhost. */
export const API_TARGET: ApiTarget =
    process.env.MAGERIE_API === "local" ? "local"
    : process.env.MAGERIE_API === "prod" ? "production"
    : process.env.NODE_ENV === "development" ? "local"
    : "production"

/** Includes `/v1`. */
export const API_BASE: string = API_TARGET === "local" ? LOCAL_BASE : PRODUCTION_BASE

/** No trailing slash. */
export const SITE_BASE: string = API_TARGET === "local" ? LOCAL_SITE : PRODUCTION_SITE

export function isProductionApi(): boolean {
    return API_TARGET === "production"
}

/** Null for production: a label on every message trains people to stop
 *  reading it, so only the surprising case is named. */
export function apiTargetLabel(): string | null {
    return API_TARGET === "production" ? null : "LOCAL API"
}
