#!/usr/bin/env node
// hint-check.mjs: each launch hint appleeventsd got for an app since a time, and whether the hinted
// pid checked in under it (README.md here, "Checking in"). A hint no check-in matches stays in
// appleeventsd and refuses the next app launched with that pid its first Apple event (#1036).
//
//   node scripts/runner-app/hint-check.mjs --since "YYYY-MM-DD HH:MM:SS" [--bundle com.magerie.runner]
//
// Exits 0 when there was at least one hint and every one checked in; 1 otherwise.
import { execFileSync } from "node:child_process"

const argv = process.argv.slice(2)
const opt = (name, fallback) => { const i = argv.indexOf(name); return i >= 0 && argv[i + 1] ? argv[i + 1] : fallback }
const since = opt("--since", null)
const bundle = opt("--bundle", "com.magerie.runner")
if (!since) {
    console.error("hint-check: --since \"YYYY-MM-DD HH:MM:SS\" (local time) is required")
    process.exit(2)
}

const log = execFileSync("/usr/bin/log", ["show", "--start", since, "--style", "compact", "--info", "--predicate",
    `process == "appleeventsd" AND (eventMessage CONTAINS "kAEHintApp" OR eventMessage CONTAINS "kAECheckinApp" OR eventMessage CONTAINS "Attempted to hint")`],
{ encoding: "utf8", timeout: 120000, maxBuffer: 256 * 1024 * 1024, stdio: ["ignore", "pipe", "pipe"] })

const hints = [], checkins = new Set(), refused = []
for (const line of log.split("\n")) {
    let m
    if ((m = line.match(/command=kAEHintApp.*bundleID="([^"]+)", pid=(\d+), asn=(0x0-0x[0-9a-f]+)/)) && m[1] === bundle) {
        hints.push({ at: line.slice(0, 23), pid: m[2], asn: m[3] })
    } else if ((m = line.match(/peer-pid=(\d+) got event \{.*command=kAECheckinApp.*asn=(0x0-0x[0-9a-f]+)/))) {
        checkins.add(`${m[1]} ${m[2]}`)
    } else if ((m = line.match(/Attempted to hint .*pid=(\d+) asn=(\S+) vs (\S+)/))) {
        refused.push(`${line.slice(0, 23)}  pid ${m[1]}: appleeventsd still held ${m[2]}, refused ${m[3]}`)
    }
}
let stale = 0
for (const h of hints) {
    const ok = checkins.has(`${h.pid} ${h.asn}`)
    if (!ok) stale++
    console.log(`${h.at}  ${bundle} hinted pid ${h.pid} (${h.asn}): ${ok ? "checked in under it" : "never checked in under it (a stale hint)"}`)
}
for (const r of refused) console.log(`refused launch: ${r}`)
console.log(`hint-check: ${hints.length} launch hint(s) for ${bundle} since ${since}, ${stale} stale`)
process.exit(hints.length > 0 && stale === 0 ? 0 : 1)
