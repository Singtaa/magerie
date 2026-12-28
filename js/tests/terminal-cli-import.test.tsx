// `magerie import` takes videos, so an agent can easily put them on the board,
// and sounds: what the CLI sends import_images for a picture, a video, a
// sound, --link (a video's only) and an address, and the usage errors that
// send nothing. Both launchers: the sh script here, magerie-launcher.ps1 on
// Windows. What the app does with the call: mcp-import-video.

import { describeIf, test, expect } from "./framework"
import { TEST_PORTS } from "./ports"
import { WINDOWS, AVAILABLE, mcpOf, screen, openShell, run, stageScripts, writeExec } from "./terminal-cli-harness"

/** The repo's script in a real Terminal node shell, against a stand-in
 *  server that keeps what each /cli call sent. */
function importCommand(cli: string, helper: string, args: string, tag: string): string {
    const url = `http://127.0.0.1:${TEST_PORTS.cliImport}/mcp`
    return WINDOWS
        ? `$env:MAGERIE_MCP_URL='${url}'; $env:MAGERIE_MCP_HELPER='${helper}'; & '${cli}' import ${args}; echo "${tag}=$LASTEXITCODE"`
        : `MAGERIE_MCP_URL=${url} MAGERIE_MCP_HELPER=${helper} ${cli} import ${args}; echo ${tag}=$?`
}

interface Item { filePath?: string; url?: string; place?: string; video?: string; label?: string; beside?: string }

describeIf(AVAILABLE, "magerie import: pictures, videos, sounds, --link and an address", () => {
    test("each file goes as an item; --link marks only the videos; an address goes as url; --link on an address is a usage error", { timeout: 60000 }, async () => {
        const mcp = mcpOf()!
        const sent: string[] = []
        expect(mcp.startServer(TEST_PORTS.cliImport, (req) => {
            if (req.path.startsWith("/cli")) sent.push(req.body ?? "")
            return { status: 200, contentType: "text/plain", body: "{\"imported\":1}" }
        })).toBe(true)
        const dir = stageScripts(WINDOWS ? ["magerie.cmd", "magerie-launcher.ps1"] : ["magerie"])
        const helper = magerie.fs.join(dir, WINDOWS ? "helper.cmd" : "helper")
        writeExec(helper, WINDOWS
            ? '@echo {"Authorization": "Bearer IMPORT-TOKEN"}\r\n'
            : '#!/bin/sh\nprintf \'{"Authorization": "Bearer IMPORT-TOKEN"}\'\n')
        const cli = magerie.fs.join(dir, WINDOWS ? "magerie.cmd" : "magerie")
        const still = magerie.fs.join(dir, "still.png")
        const clip = magerie.fs.join(dir, "Clip.MP4")
        const tone = magerie.fs.join(dir, "Tone.mp3")
        magerie.fs.writeFile(still, "PICTURE")
        magerie.fs.writeFile(clip, "VIDEO")
        magerie.fs.writeFile(tone, "SOUND")
        const items = (i: number): Item[] => {
            const body = JSON.parse(sent[i]) as { op: string; tool: string; args: { images: Item[] } }
            expect([body.op, body.tool]).toEqual(["call", "import_images"])
            return body.args.images
        }
        const exited = (tag: string, code: number) => new RegExp(`(^|\\n)${tag}=${code}( |$)`, "m").test(screen(id))
        const id = magerie.terminal.createSession(220, 30)
        try {
            await openShell(id)
            await run(id, importCommand(cli, helper, `'${still}' '${clip}' '${tone}'`, "both"), /(^|\n)both=\d+/m, "import all three")
            expect(exited("both", 0)).toBe(true)
            const both = items(0)
            expect(both.map(it => [it.filePath?.split(/[\\/]/).pop(), it.place, it.video])).toEqual([
                ["still.png", "view", undefined],
                ["Clip.MP4", "view", undefined],
                ["Tone.mp3", "view", undefined],
            ])

            // A sound is always copied in: --link leaves it unmarked.
            await run(id, importCommand(cli, helper, `--link '${still}' '${clip}' '${tone}'`, "link"), /(^|\n)link=\d+/m, "import --link")
            expect(exited("link", 0)).toBe(true)
            expect(items(1).map(it => it.video)).toEqual([undefined, "link", undefined])

            const address = "https://cdn.example.com/clips/dawn.mp4"
            await run(id, importCommand(cli, helper, `'${address}'`, "addr"), /(^|\n)addr=\d+/m, "import an address")
            expect(exited("addr", 0)).toBe(true)
            expect(items(2)).toEqual([{ url: address, place: "view" }])
            const soundAddress = "https://cdn.example.com/sounds/birds.mp3"
            await run(id, importCommand(cli, helper, `'${soundAddress}'`, "saddr"), /(^|\n)saddr=\d+/m, "import a sound's address")
            expect(exited("saddr", 0)).toBe(true)
            expect(items(3)).toEqual([{ url: soundAddress, place: "view" }])

            // A sound answering a voice note: beside the node it answers,
            // under the label given (Voice Notes' --beside and --label).
            await run(id, importCommand(cli, helper, `'${tone}' --beside Flowers --label 'Flowers: the hum'`, "sbeside"), /(^|\n)sbeside=\d+/m, "import a sound --beside --label")
            expect(exited("sbeside", 0)).toBe(true)
            expect(items(4).map(it => [it.filePath?.split(/[\\/]/).pop(), it.place, it.beside, it.label])).toEqual([
                ["Tone.mp3", "view", "Flowers", "Flowers: the hum"],
            ])

            // Usage errors send nothing.
            await run(id, importCommand(cli, helper, `--link '${address}'`, "badlink"), /(^|\n)badlink=\d+/m, "import --link an address")
            expect(exited("badlink", 2)).toBe(true)
            expect(screen(id).includes("can only be copied into the board")).toBe(true)
            await run(id, importCommand(cli, helper, `--copy '${clip}'`, "badopt"), /(^|\n)badopt=\d+/m, "import --copy")
            expect(exited("badopt", 2)).toBe(true)
            expect(screen(id).includes("import: unknown option --copy")).toBe(true)
            expect(sent.length).toBe(5)
        } finally {
            magerie.terminal.killSession(id)
            mcp.stopServer()
        }
    })
})
