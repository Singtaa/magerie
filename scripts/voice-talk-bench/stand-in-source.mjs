// stand-in-source.mjs <folder>: the library's source there with stand-in-mic.swift's names in place of the
// microphone, and a line in its log for each result and for each transcriber's end. Nothing else differs.
import fs from "node:fs"
import path from "node:path"

const folder = process.argv[2]
let s = ""
function swap(old, now, times) {
    const n = s.split(old).length - 1
    if (n < 1 || (times && n !== times)) throw new Error(`"${old}" is there ${n} times`)
    s = s.split(old).join(now)
}
s = fs.readFileSync(path.join(folder, "MagerieSpeech.swift"), "utf8").replace(/\bAVAudioEngine\b/g, () => "StandInEngine")
swap("AVCaptureDevice.", "StandInDevice.", 2)
swap("        let s = json(object)\n", "        StandIn.result(object)\n        let s = json(object)\n", 1)
fs.writeFileSync(path.join(folder, "MagerieSpeech.swift"), s)

s = fs.readFileSync(path.join(folder, "SpeechEar.swift"), "utf8")
swap("        await analyzer.cancelAndFinishNow()\n", "        await analyzer.cancelAndFinishNow()\n        StandIn.log(\"transcriber ended\")\n", 1)
fs.writeFileSync(path.join(folder, "SpeechEar.swift"), s)

for (const f of fs.readdirSync(folder).filter((n) => n.endsWith(".swift")))
    if (/\bAVAudioEngine\b|AVCaptureDevice/.test(fs.readFileSync(path.join(folder, f), "utf8"))) throw new Error(`${f} still names the real microphone`)
