// process-list.mjs: the processes the OS lists now, each with its start time and command line,
// for a caller that must prove a pid is still the process it recorded before it signals it.
// A pid is only a number the OS hands on: Windows gives an exited process's pid to the next at
// once, and the Mac wraps its pids in hours (#1133). The lane's job identity (lane/core.mjs,
// #1285) and golden-path's stop of an app it did not spawn (golden-world.mjs, #1286) read it.
import { execFile, execFileSync } from "node:child_process"

// Windows: one CIM query; a pid list, if given, comes in PROCESS_LIST_PIDS. CreationDate goes
// out as Unix milliseconds, so the recorded and the listed start are one number from one clock.
const WIN_PROCS = [
    "$q = @{ ClassName = 'Win32_Process' }",
    "if ($env:PROCESS_LIST_PIDS) { $q.Filter = (($env:PROCESS_LIST_PIDS -split ',') | ForEach-Object { \"ProcessId=$_\" }) -join ' OR ' }",
    "Get-CimInstance @q | ForEach-Object { if ($_.CreationDate) { '{0} {1} {2} {3}' -f $_.ProcessId, $_.ParentProcessId, ([DateTimeOffset]$_.CreationDate).ToUnixTimeMilliseconds(), $_.CommandLine } }",
].join("\n")
const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"]

/**
 * The processes the OS lists now, as a Map of pid to { ppid, start, cmd }; `pids`: only those.
 * `start` is one number per platform from the OS's own record: POSIX ps's lstart (to the
 * second, read under LC_ALL=C), Windows CIM's CreationDate (to the millisecond). A start the
 * caller recorded from this listing equals a later listing of the same process, and no
 * other process's. Null when the OS could not be read: then no pid is proven.
 */
export function listProcesses(pids) {
    const [file, args, opts, only] = query(pids)
    let out = ""
    try {
        out = execFileSync(file, args, opts)
    } catch (e) {
        out = answer(e, only)
        if (out === null) return null
    }
    return parse(out)
}

/** listProcesses without blocking: a Promise of the same Map, or of null. The lane worker reads
 *  its own identity this way while it waits, so the PC's CIM query (about a second) is not paid in
 *  front of a job (#1287). */
export function listProcessesAsync(pids) {
    const [file, args, opts, only] = query(pids)
    return new Promise((resolve) => {
        execFile(file, args, opts, (e, stdout) => {
            if (!e) return resolve(parse(stdout))
            // execFile names the exit code `code` (execFileSync: `status`).
            const out = answer({ status: typeof e.code === "number" ? e.code : null, stdout }, only)
            resolve(out === null ? null : parse(out))
        })
    })
}

// The OS's process list as one command: [file, args, options, pids].
function query(pids) {
    const only = pids?.length ? pids.map(Number).filter(Boolean) : null
    if (process.platform === "win32") {
        return ["powershell.exe", ["-NoProfile", "-NonInteractive", "-EncodedCommand", Buffer.from(WIN_PROCS, "utf16le").toString("base64")],
            { encoding: "utf8", env: { ...process.env, PROCESS_LIST_PIDS: only ? only.join(",") : "" }, maxBuffer: 64 * 1024 * 1024, timeout: 30000, windowsHide: true, stdio: ["ignore", "pipe", "ignore"] }, only]
    }
    return ["ps", [...(only ? ["-p", only.join(",")] : ["-A"]), "-ww", "-o", "pid=,ppid=,lstart=,command="],
        { encoding: "utf8", env: { ...process.env, LC_ALL: "C" }, maxBuffer: 64 * 1024 * 1024, timeout: 10000, stdio: ["ignore", "pipe", "ignore"] }, only]
}

// A failed query's output when the failure is an answer, else null. ps exits 1 when none of the
// pids it was given is running: an answer, not a failure.
function answer(e, only) {
    return only && process.platform !== "win32" && e.status === 1 && typeof e.stdout === "string" ? e.stdout : null
}

function parse(out) {
    const list = new Map()
    for (const line of out.split(/\r?\n/)) {
        if (process.platform === "win32") {
            const m = /^(\d+) (\d+) (\d+) ?(.*)$/.exec(line.trim())
            if (m) list.set(Number(m[1]), { ppid: Number(m[2]), start: Number(m[3]), cmd: m[4] })
            continue
        }
        // "  123   1 Wed Nov 18 15:00:44 2026     /bin/zsh -c ..."
        const m = /^\s*(\d+)\s+(\d+)\s+\w{3} (\w{3})\s+(\d+) (\d\d):(\d\d):(\d\d) (\d{4})\s+(.*)$/.exec(line)
        if (!m || !MONTHS.includes(m[3])) continue
        const start = new Date(Number(m[8]), MONTHS.indexOf(m[3]), Number(m[4]), Number(m[5]), Number(m[6]), Number(m[7])).getTime()
        list.set(Number(m[1]), { ppid: Number(m[2]), start, cmd: m[9] })
    }
    return list
}
