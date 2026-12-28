import { execFileSync } from "node:child_process"
import { createHash } from "node:crypto"
import { readFileSync, realpathSync, renameSync, rmSync, writeFileSync } from "node:fs"
import { join } from "node:path"

const receipt = "pre-build-receipt.json"
const sha = bytes => createHash("sha256").update(bytes).digest("hex")
const launchEnv = new Set([
    "_", "PWD", "OLDPWD", "SHLVL", "LANE_JOB_ID", "LANE_JOB_NEEDS",
    "MAGERIE_PRECHECK_GATES", "MAGERIE_TEST_TIMEOUT", "MAGERIE_TEST_PORT_OFFSET",
])

// Gate prechecks and the affected lane are separate processes in the same
// checkout. Bind the result to the clean cut, comparison base and tools.
function context(root) {
    const git = (...args) => execFileSync("git", args, { cwd: root, encoding: "utf8" }).trim()
    if (git("status", "--porcelain")) return null
    const lock = sha(readFileSync(join(root, "js/package-lock.json")))
    if (readFileSync(join(root, "js/node_modules/.magerie-lock-sha256"), "utf8").trim() !== lock) return null
    const options = process.env.NODE_OPTIONS ?? ""
    const preload = /^--require=(?:"([^"]+)"|([^\s"]+))$/.exec(options)
    if (options && !preload) return null
    const env = Object.keys(process.env).filter(key => !launchEnv.has(key)).sort()
        .map(key => [key, process.env[key]])
    return sha(JSON.stringify([
        realpathSync(root), process.platform, process.arch, process.execPath, process.version,
        git("rev-parse", "HEAD"), git("rev-parse", "origin/main"), lock, env,
        preload ? sha(readFileSync(preload[1] ?? preload[2])) : "",
    ]))
}

function outcomes(dir, keys) {
    return keys.flatMap(key => {
        const exit = readFileSync(join(dir, key + ".exit"))
        if (exit.toString().trim() !== "0") throw new Error("nongreen pre-build gate " + key)
        return [[key + ".exit", exit], [key + ".out", readFileSync(join(dir, key + ".out"))]]
    })
}

const fingerprint = files => sha(JSON.stringify(files.map(([name, bytes]) => [name, sha(bytes)])))

export function recordPreBuildReceipt(root, dir, keys) {
    const file = join(dir, receipt)
    const temp = file + "." + process.pid
    try {
        rmSync(file, { force: true })
        const input = context(root)
        if (!input) return
        return () => {
            try {
                const files = outcomes(dir, keys)
                if (context(root) !== input) return
                writeFileSync(temp, JSON.stringify({ input, results: fingerprint(files) }) + "\n")
                renameSync(temp, file)
            } catch {
                rmSync(temp, { force: true })
            }
        }
    } catch {
        // Receipts are optional. The normal gate report still judges this run.
    }
}

export function reusePreBuildReceipt(root, from, to, keys) {
    try {
        const prior = JSON.parse(readFileSync(join(from, receipt), "utf8"))
        const input = context(root)
        if (!input || prior.input !== input) return false
        const files = outcomes(from, keys)
        if (prior.results !== fingerprint(files) || context(root) !== input) return false
        for (const [name, bytes] of files) writeFileSync(join(to, name), bytes)
        return true
    } catch {
        // A missing, red or stale receipt takes the regular gate path.
        return false
    }
}
