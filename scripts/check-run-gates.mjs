#!/usr/bin/env node
// check-run-gates.mjs: run-gates' cap, start order and build phases. A full started all its gates in one second,
// free pages fell to the kernel's floor and the memory watchdog went blind for 7 to 17 s at every full's start;
// at most a share of the cores running at once, the slow gates first, keeps the floor away at a cost of about
// 2 s. Checked here, each on plain data, no gate run:
//   - capFor: half the cores, at least 1;
//   - maxFrom: no --max is the cap, --max 0 is none, --max N is N, anything else is refused;
//   - startOrder: the gates whose entry says `first` start first, the rest in list order;
//   - schedule: never more than the cap running, each started in order as one ends, every one started, a done
//     called twice freeing one slot;
//   - lengthSetter: names a gate without `first` that waited for a slot and ended last (it set the run's
//     length, as lane did once), and nothing when that gate is `first`, never waited or is short;
//   - GATES: `first` is true where it is set, never another value.
//   - run brings js/node_modules in step once, before the first gate: one line when that reinstalled, none when
//     it was current; a failed install starts no gate and reads red with its message; --no-install skips it;
//   - ensure-js-deps never installs through a linked node_modules: out of step it stops with one line naming the
//     target, whose files stay; in step it is silent;
//   - CLI phase lists cover every gate once; the crash-dump check needs the built Windows app.
import { spawnSync } from "node:child_process"
import { createHash } from "node:crypto"
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { fileURLToPath } from "node:url"
import { GATES, capFor, maxFrom, startOrder, schedule, lengthSetter } from "./run-gates.mjs"
import { recordPreBuildReceipt, reusePreBuildReceipt } from "./gate-receipt.mjs"

const fails = []
const check = (name, ok, got) => { if (!ok) fails.push(`${name}: got ${JSON.stringify(got)}`) }

for (const [cores, want] of [[14, 7], [16, 8], [8, 4], [3, 1], [2, 1], [1, 1]]) check(`capFor(${cores}) is ${want}`, capFor(cores) === want, capFor(cores))

check("no --max is the cap", maxFrom(undefined, 14) === 7, maxFrom(undefined, 14))
check("--max 0 is no cap", maxFrom("0", 14) === Infinity, maxFrom("0", 14))
check("--max 5 is 5", maxFrom("5", 14) === 5, maxFrom("5", 14))
for (const bad of ["-1", "x", "2.5", ""]) check(`--max ${JSON.stringify(bad)} is refused`, maxFrom(bad, 14) === null, maxFrom(bad, 14))

const order = startOrder([{ key: "a" }, { key: "b", first: true }, { key: "c" }, { key: "d", first: true }, { key: "e" }]).map((g) => g.key).join("")
check("the first gates start first, then list order", order === "bdace", order)

// No clock: each started item's done waits in a list, released in start order, so the case is the same under any
// load (a gate's start is the busiest second of a full).
const sched = (items, max, twiceFor = -1) => {
    let now = 0, peak = 0
    const started = [], held = []
    schedule(items, max, (i, done) => {
        started.push(i)
        peak = Math.max(peak, ++now)
        held.push(() => { now--; done(); if (i === twiceFor) done() })
    })
    while (held.length) held.shift()()
    return { peak, started }
}
const nine = [...Array(9).keys()]
const s2 = sched(nine, 2)
check("schedule: at most 2 running under a cap of 2", s2.peak === 2, s2.peak)
check("schedule: all 9 started, in order", s2.started.join(",") === "0,1,2,3,4,5,6,7,8", s2.started)
const twice = sched([0, 1, 2, 3, 4], 2, 0)
check("schedule: a done called twice frees one slot", twice.peak === 2 && twice.started.length === 5, twice)
const sInf = sched(nine, Infinity)
check("schedule: no cap starts all 9 at once", sInf.peak === 9, sInf.peak)

const run = (gates) => ({ t0: 1000, max: 7, gates })
const slow = lengthSetter(run([{ key: "lane", first: true, start: 1000, end: 24000 }, { key: "memwatch", start: 13600, end: 29000 }, { key: "dag", start: 1000, end: 2000 }]))
check("lengthSetter names a late unmarked gate that ended last", slow?.key === "memwatch" && slow.waitedMs === 12600 && slow.ranMs === 15400 && slow.savedMs === 5000, slow)
const marked = lengthSetter(run([{ key: "lane", first: true, start: 1000, end: 24000 }, { key: "memwatch", first: true, start: 13600, end: 29000 }]))
check("lengthSetter: a first gate is not named", marked === null, marked)
const prompt = lengthSetter(run([{ key: "lane", first: true, start: 1000, end: 24000 }, { key: "memwatch", start: 1500, end: 29000 }]))
check("lengthSetter: a gate that would end the run under 1 s sooner is not named", prompt === null, prompt)
const quick = lengthSetter(run([{ key: "lane", first: true, start: 1000, end: 24000 }, { key: "zz", start: 27000, end: 27500 }]))
check("lengthSetter: a short gate that ended last after the queue is not named", quick === null, quick)
check("lengthSetter: an empty run names nothing", lengthSetter(run([])) === null, lengthSetter(run([])))

const odd = GATES.filter((g) => "first" in g && g.first !== true).map((g) => g.key)
check("GATES: `first` is true wherever it is set", odd.length === 0, odd)
check("GATES: some gate starts first", GATES.some((g) => g.first === true), GATES.filter((g) => g.first).map((g) => g.key))

const listGates = (...args) => {
    const cli = fileURLToPath(new URL("./run-gates.mjs", import.meta.url))
    const run = spawnSync(process.execPath, [cli, "list", ...args], { encoding: "utf8", windowsHide: true })
    check(`list ${args.join(" ")} exits green`, run.status === 0, run.stderr)
    return (run.stdout ?? "").trim().split(/\s+/).filter(Boolean)
}
const allGates = listGates()
const preBuild = listGates("--phase", "pre-build")
const postBuild = listGates("--phase", "post-build")
const combined = [...preBuild, ...postBuild].sort()
check("build phases partition this platform's gates", combined.join(",") === allGates.sort().join(","), combined)
check("harness identity runs after the build", postBuild.includes("harnessid"), postBuild)
check("the macOS minimum runs after the Mac build only", postBuild.includes("macminimum") === (process.platform === "darwin"), postBuild)
if (process.platform === "win32") check("the crash-dump gate runs after the build", postBuild.includes("crashdump"), postBuild)

// The install step, through the real CLI over a stub installer and a stub gate, each logging that it ran.
const stubs = mkdtempSync(join(tmpdir(), "magerie-gate-deps-"))
try {
    const scripts = join(stubs, "scripts"), log = join(stubs, "log"), dir = join(stubs, "out")
    mkdirSync(scripts)
    const copyWithImports = (f) => {
        if (existsSync(join(scripts, f))) return
        copyFileSync(fileURLToPath(new URL(`./${f}`, import.meta.url)), join(scripts, f))
        for (const [, next] of readFileSync(join(scripts, f), "utf8").matchAll(/from "\.\/([\w-]+\.mjs)"/g)) copyWithImports(next)
    }
    copyWithImports("run-gates.mjs")
    const logs = (name) => `import { appendFileSync } from "node:fs"\nappendFileSync(${JSON.stringify(log)}, "${name} ")\n`
    writeFileSync(join(scripts, "tsc-buildinfo.mjs"), logs("gate"))
    writeFileSync(join(scripts, "test-file-order.mjs"), logs("gate"))
    const cli = (...args) => spawnSync(process.execPath, [join(scripts, "run-gates.mjs"), ...args, "--dir", dir, "--only", "tscinfo,testorder"], { encoding: "utf8", windowsHide: true })
    const runWith = (installer, ...args) => {
        writeFileSync(log, "")
        writeFileSync(join(scripts, "ensure-js-deps.mjs"), logs("deps") + installer)
        const r = cli("run", ...args)
        return { status: r.status, ran: readFileSync(log, "utf8").trim(), said: (r.stdout + r.stderr).trim() }
    }
    const current = runWith("")
    check("a current install: checked once, before the gates, nothing said", current.status === 0 && current.ran === "deps gate gate" && current.said === "", current)
    const fresh = runWith(`console.log("ensure-js-deps: no stamp; running npm ci...\\nadded 1 package")\nconsole.error("npm warn old")\n`)
    check("a reinstall: one line, before the gates", fresh.status === 0 && fresh.ran === "deps gate gate" && fresh.said.split("\n").length === 1 && fresh.said.includes("no stamp; running npm ci"), fresh)
    const skipped = runWith("", "--no-install")
    check("--no-install starts the gates alone", skipped.status === 0 && skipped.ran === "gate gate", skipped)
    const failed = runWith(`console.error("npm error offline")\nprocess.exit(1)\n`)
    check("a failed install: no gate starts, its message shows", failed.status === 1 && failed.ran === "deps" && failed.said.includes("npm error offline"), failed)
    const reported = cli("report")
    check("a failed install reads red over an older green run, with its message", reported.status === 1 && reported.stdout.includes("npm error offline"), reported.stdout)

    // Drive this platform's test runner with no node_modules and no selected
    // files. The selector needs TypeScript even when only the gates will run.
    const win = process.platform === "win32"
    const runner = win ? "test.ps1" : "test.sh"
    copyFileSync(fileURLToPath(new URL("../" + runner, import.meta.url)), join(stubs, runner))
    if (win) for (const f of ["quiet-error-mode.ps1", "shard-waves.ps1"]) copyWithImports(f)
    copyWithImports("run-verdict.mjs")
    writeFileSync(join(scripts, "affected-tests.mjs"), logs("select") + `console.log("AFFECTED_MODE=none")\n`)
    writeFileSync(join(scripts, "run-gates.mjs"), `
        import { appendFileSync } from "node:fs"
        const mode = process.argv[2]
        const install = mode === "run" && !process.argv.includes("--no-install")
        appendFileSync(${JSON.stringify(log)}, (install ? "deps " : "") + mode + " ")
    `)
    const affected = (installer) => {
        writeFileSync(log, "")
        writeFileSync(join(scripts, "ensure-js-deps.mjs"), logs("deps") + installer)
        const args = win ? ["-NoProfile", "-File", runner, "-Affected"] : [runner, "--affected"]
        const r = spawnSync(win ? "pwsh" : "bash", args, {
            cwd: stubs, encoding: "utf8", windowsHide: true, env: { ...process.env, MAGERIE_TEST_PORT_OFFSET: "0" },
        })
        const verdict = JSON.parse(readFileSync(join(stubs, "build/test-verdict.json"), "utf8"))
        return { status: r.status, ran: readFileSync(log, "utf8").trim(), reasons: verdict.reasons, stderr: r.stderr }
    }
    const ready = affected("")
    check("affected checks deps once before selection", ready.status === 0 && ready.ran === "deps select run report", ready)
    const offline = affected("process.exit(1)\n")
    check("failed setup stops before selection", offline.status === 1 && offline.ran === "deps" && offline.reasons.some(r => r.kind === "setup"), offline)
} finally {
    rmSync(stubs, { recursive: true, force: true })
}

// The real installer on a node_modules linked to another checkout's.
const linked = mkdtempSync(join(tmpdir(), "magerie-linked-deps-"))
try {
    const target = join(linked, "other", "node_modules"), kept = join(target, "pkg", "index.js")
    for (const dir of [join(linked, "scripts"), join(linked, "js"), join(target, "pkg")]) mkdirSync(dir, { recursive: true })
    copyFileSync(fileURLToPath(new URL("./ensure-js-deps.mjs", import.meta.url)), join(linked, "scripts", "ensure-js-deps.mjs"))
    const lock = JSON.stringify({ name: "x", version: "1.0.0", lockfileVersion: 3, packages: { "": { name: "x", version: "1.0.0" } } })
    writeFileSync(join(linked, "js", "package.json"), JSON.stringify({ name: "x", version: "1.0.0" }))
    writeFileSync(join(linked, "js", "package-lock.json"), lock)
    writeFileSync(kept, "kept")
    symlinkSync(target, join(linked, "js", "node_modules"), process.platform === "win32" ? "junction" : "dir")
    const ensure = (...args) => {
        const r = spawnSync(process.execPath, [join(linked, "scripts", "ensure-js-deps.mjs"), ...args], { encoding: "utf8", windowsHide: true })
        return { status: r.status, said: (r.stdout + r.stderr).trim(), kept: existsSync(kept) }
    }
    const names = (r) => r.status === 1 && r.kept && r.said.split("\n").length === 1 && r.said.includes(join(linked, "other"))
    for (const [stamp, what] of [[null, "with no stamp"], ["old", "with another lockfile's stamp"]]) {
        if (stamp) writeFileSync(join(target, ".magerie-lock-sha256"), stamp)
        const only = ensure("--check")
        check(`a linked node_modules ${what}: --check names the target`, names(only), only)
        const r = ensure()
        check(`a linked node_modules ${what}: no install, one line names the target`, names(r), r)
        mkdirSync(join(target, "pkg"), { recursive: true })
        writeFileSync(kept, "kept")
    }
    writeFileSync(join(target, ".magerie-lock-sha256"), createHash("sha256").update(lock).digest("hex"))
    const inStep = ensure()
    check("a linked node_modules in step: silent", inStep.status === 0 && inStep.said === "" && inStep.kept, inStep)
} finally {
    rmSync(linked, { recursive: true, force: true })
}

// The receipt has to survive a new lane job, but not a new base or dirty cut.
const root = mkdtempSync(join(tmpdir(), "magerie-gate-receipt-"))
const source = join(root, "before")
const destination = join(root, "after")
const preload = join(source, "loopback hook.cjs")
const inheritedOptions = process.env.NODE_OPTIONS
const keys = ["lint", "teststsc"]
const git = (...args) => {
    const run = spawnSync("git", args, { cwd: root, encoding: "utf8", windowsHide: true })
    if (run.status !== 0) throw new Error(run.stderr)
    return run.stdout.trim()
}
try {
    for (const dir of [source, destination, join(root, "js/node_modules")]) mkdirSync(dir, { recursive: true })
    git("init", "-q")
    // `made-by-test`: the machine's cleaner may delete this repo if a killed run leaves it.
    writeFileSync(join(root, ".git", "made-by-test"), "")
    writeFileSync(join(root, ".gitignore"), "/before/\n/after/\n/js/node_modules/\n")
    const lock = "{}\n"
    writeFileSync(join(root, "js/package-lock.json"), lock)
    writeFileSync(join(root, "js/node_modules/.magerie-lock-sha256"), createHash("sha256").update(lock).digest("hex"))
    git("add", ".gitignore", "js/package-lock.json")
    git("-c", "user.name=Gate Test", "-c", "user.email=gate@example.invalid", "commit", "-qm", "Base")
    const base = git("rev-parse", "HEAD")
    git("update-ref", "refs/remotes/origin/main", base)
    git("-c", "user.name=Gate Test", "-c", "user.email=gate@example.invalid", "commit", "-qm", "Cut", "--allow-empty")
    // The simulated gate job opts into one known preload. Ambient Node flags
    // can make a real receipt ineligible and are tested separately below.
    writeFileSync(preload, "// Test preload\n")
    const options = `--require="${preload}"`
    process.env.NODE_OPTIONS = options
    const use = () => reusePreBuildReceipt(root, source, destination, keys)
    check("missing receipt is refused", !use())
    const record = recordPreBuildReceipt(root, source, keys)
    for (const key of keys) {
        writeFileSync(join(source, key + ".exit"), "0\n")
        writeFileSync(join(source, key + ".out"), key + " passed\n")
    }
    record?.()
    check("green receipts are copied", use())
    process.env.NODE_OPTIONS = `${options} ${options}`
    check("multiple Node preloads refuse reuse", !use())
    check("multiple Node preloads refuse recording", !recordPreBuildReceipt(root, destination, keys))
    process.env.NODE_OPTIONS = options
    writeFileSync(preload, "// Changed preload\n")
    check("a changed preload refuses reuse", !use())
    writeFileSync(preload, "// Test preload\n")
    const portOffset = process.env.MAGERIE_TEST_PORT_OFFSET
    process.env.MAGERIE_TEST_PORT_OFFSET = portOffset === "10000" ? "20000" : "10000"
    check("a different test port slot keeps static receipts valid", use())
    if (portOffset === undefined) delete process.env.MAGERIE_TEST_PORT_OFFSET
    else process.env.MAGERIE_TEST_PORT_OFFSET = portOffset
    const copy = join(destination, "lint.out")
    check("receipt preserves runner output", existsSync(copy) && readFileSync(copy, "utf8") === "lint passed\n")
    writeFileSync(join(source, "lint.out"), "replacement output\n")
    check("altered output is refused", !use())
    writeFileSync(join(source, "lint.out"), "lint passed\n")
    rmSync(join(source, "teststsc.exit"))
    check("missing gate is refused", !use())
    writeFileSync(join(source, "teststsc.exit"), "1\n")
    check("red gate is refused", !use())
    writeFileSync(join(source, "teststsc.exit"), "0\n")
    writeFileSync(join(root, "plant.txt"), "changed\n")
    check("a dirty cut is refused", !use())
    rmSync(join(root, "plant.txt"))
    git("update-ref", "refs/remotes/origin/main", "HEAD")
    check("a moved comparison base is refused", !use())
    git("update-ref", "refs/remotes/origin/main", base)
    check("restored receipt and inputs are accepted", use())
} finally {
    if (inheritedOptions === undefined) delete process.env.NODE_OPTIONS
    else process.env.NODE_OPTIONS = inheritedOptions
    rmSync(root, { recursive: true, force: true })
}

if (fails.length) {
    for (const f of fails) console.log(`FAIL ${f}`)
    process.exit(1)
}
console.log("run-gates: the cap, start order, length setter, install step and build phases hold")
