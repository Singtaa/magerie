// Test-suite shell isolation (#1444).
//
// A Terminal node session starts the person's login shell, which reads
// their start files (~/.zshrc and the rest). A test's outcome then hung on
// whatever those do: a ~/.zshrc that put another `magerie` first failed
// terminal-board-control, and the shell wrote the person's history file.
//
// Loading this module, which happens when the framework entry point loads,
// points every session at /bin/zsh with a scratch HOME whose start files
// set a plain prompt and nothing else (bash, when a test picks it, reads
// the same HOME). `_shellForTests` is wrapped: a test's own shell and env
// apply on top of the scratch ones (its HOME or ZDOTDIR wins), and the
// reset call ("" and []) comes back here, never to the person's shell. The
// runner checks after every top-level suite that the shell is back on the
// scratch one (runner.ts checkTestShell). Windows (ConPTY) has no start
// files to isolate: the binding answers false and nothing is wrapped.

export interface TestShell {
    /** The scratch HOME every session starts in. */
    home: string
    /** /bin/zsh. */
    shell: string
    /** The env changes every session gets, before a test's own. */
    env: string[]
}

type ShellForTests = (shell: string, env: string[]) => boolean

let testShell: TestShell | null = null
let leaked: string | null = null
let setNative: ShellForTests | null = null

function writeStartFiles(home: string): boolean {
    const fs = magerie.fs
    const files: Record<string, string> = {
        ".zshenv": "",
        ".zprofile": "",
        ".zshrc": "PS1='%# '\n",
        ".zlogin": "",
        ".bash_profile": "PS1='$ '\n",
    }
    for (const [name, text] of Object.entries(files)) {
        const written = fs.writeFile(fs.join(home, name), `# Magerie test shell (js/tests/framework/shell-isolation.ts)\n${text}`)
        if (!written.ok) return false
    }
    return true
}

const terminal = typeof magerie !== "undefined" ? magerie.terminal : undefined
if (terminal?._shellForTests && magerie.fs) {
    const fs = magerie.fs
    const home = fs.join(fs.tempDir, `magerie-test-shell-${Date.now()}-${Math.floor(Math.random() * 1e6)}`)
    const candidate: TestShell = { home, shell: "/bin/zsh", env: [`HOME=${home}`, "ZDOTDIR", "BASH_ENV", "ENV", "HISTFILE"] }
    const native = terminal._shellForTests.bind(terminal)
    // Windows answers false, before anything is written.
    let ready = native(candidate.shell, candidate.env)
    if (ready && !(fs.mkdir(home, true).ok && writeStartFiles(home))) {
        native("", [])
        ready = false
    }
    if (ready) {
        testShell = candidate
        setNative = native
        terminal._shellForTests = (shell: string, env: string[]) => {
            const reset = shell === "" && env.length === 0
            leaked = reset ? null : `${shell || candidate.shell} ${JSON.stringify(env)}`
            return native(shell || candidate.shell, [...candidate.env, ...env])
        }
    }
}

/** The scratch shell every Terminal session starts; null on Windows. */
export function getTestShell(): TestShell | null {
    return testShell
}

/** What a suite left `_shellForTests` on, when it is not the scratch
 *  shell; null when it was put back. */
export function leakedTestShell(): string | null {
    return leaked
}

/** Put sessions back on the scratch shell. */
export function restoreTestShell(): void {
    leaked = null
    if (testShell && setNative) setNative(testShell.shell, testShell.env)
}
