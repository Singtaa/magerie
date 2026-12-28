// `magerie run --help` and the short help, on both launchers (the sh script
// and magerie-launcher.ps1). A fresh agent reads `magerie help` first: before
// it named picture checks, all three cold runs of a picture check went to
// the 1300-line .d.ts and looped over pixels.
// Both launchers print the one recipe file beside them, so the two cannot
// drift; script-picture-checks.test.tsx runs that recipe's example as printed.

import { describeIf, test, expect, repoPath } from "./framework"
import { WINDOWS, AVAILABLE, screen, openShell, run, stageScripts } from "./terminal-cli-harness"

const exitOf = (tag: string, id: string) => {
    const m = new RegExp(`(^|\\n)${tag}=(\\d+)`, "m").exec(screen(id))
    return m ? Number(m[2]) : -1
}

describeIf(AVAILABLE, "magerie run --help: the picture-check recipe, from either launcher", () => {
    test("run --help and -h print the recipe file and exit 0; the short help names picture checks", { timeout: 60000 }, async () => {
        const dir = stageScripts(WINDOWS
            ? ["magerie.cmd", "magerie-launcher.ps1", "magerie-run-recipe.txt"]
            : ["magerie", "magerie-run-recipe.txt"])
        const cli = magerie.fs.join(dir, WINDOWS ? "magerie.cmd" : "magerie")
        const recipe = magerie.fs.readFile(repoPath("assets/terminal/bin/magerie-run-recipe.txt"))
        expect(recipe.ok).toBe(true)
        const id = magerie.terminal.createSession(220, 30)
        try {
            await openShell(id)
            const out = (tag: string) => magerie.fs.join(dir, `${tag}.txt`)
            const cases = [
                { tag: "RH", args: "run --help" },
                { tag: "RS", args: "run -h" },
                { tag: "HS", args: "help" },
            ]
            for (const c of cases) {
                const line = WINDOWS
                    ? `& '${cli}' ${c.args} > '${out(c.tag)}' 2>&1; echo "${c.tag}=$LASTEXITCODE"`
                    : `'${cli}' ${c.args} > '${out(c.tag)}' 2>&1; echo ${c.tag}=$?`
                await run(id, line, new RegExp(`(^|\\n)${c.tag}=\\d+`, "m"), `${c.args}: the exit`)
                expect(`${c.args}: exit ${exitOf(c.tag, id)}`).toBe(`${c.args}: exit 0`)
            }
            const text = (tag: string) => {
                const r = magerie.fs.readFile(out(tag))
                return (r.ok ? r.value : "").replace(/\r\n/g, "\n")
            }
            const want = (recipe.ok ? recipe.value : "").replace(/\r\n/g, "\n")
            expect(text("RH").trimEnd()).toBe(want.trimEnd())
            expect(text("RS").trimEnd()).toBe(want.trimEnd())
            const help = text("HS")
            // One line: the short help is capped at 40 (terminal-cli-names).
            expect(help.split("\n").filter(l => l.includes("magerie run ")).length).toBe(1)
            expect(help.includes("picture checks, no app (run --help)")).toBe(true)
        } finally {
            magerie.terminal.killSession(id)
        }
    })
})
