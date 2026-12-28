const { JSDOM } = require("jsdom")
const fs = require("fs")
const path = require("path")
const dom = new JSDOM(`<!DOCTYPE html><div id="c"></div>`, { pretendToBeVisual: true })
global.window = dom.window; global.document = dom.window.document; global.navigator = dom.window.navigator
global.requestAnimationFrame = () => 0; global.cancelAnimationFrame = () => {}
global.self = dom.window
dom.window.HTMLCanvasElement.prototype.getContext = () => ({ fillStyle: "", fillRect() {}, getImageData: () => ({ data: [0, 0, 0, 0] }), createImageData: () => ({ data: [] }), putImageData() {}, clearRect() {}, save() {}, restore() {}, setTransform() {}, drawImage() {}, beginPath() {}, moveTo() {}, lineTo() {}, bezierCurveTo() {}, closePath() {}, fill() {}, stroke() {}, canvas: {} })
const lottie = require("lottie-web/build/player/lottie.js")
const [file, outDir, ...frames] = process.argv.slice(2)
const data = JSON.parse(fs.readFileSync(file, "utf8"))
const anim = lottie.loadAnimation({ container: document.getElementById("c"), renderer: "svg", loop: false, autoplay: false, animationData: data })
fs.mkdirSync(outDir, { recursive: true })
for (const f of frames.map(Number)) {
    anim.goToAndStop(f, true)
    // Hidden layers keep their DOM; drop them from a CLONE so the SVG is what
    // is painted (pruning the live DOM removed those layers from every later
    // frame too, which is how the first happy2016 reference lost 47 paths).
    const root = document.querySelector("svg").cloneNode(true)
    for (const g of Array.from(root.querySelectorAll("[style]"))) if (/display:\s*none/.test(g.getAttribute("style") || "")) g.remove()
    const svg = root.outerHTML
    fs.writeFileSync(path.join(outDir, `f${f}.svg`), svg)
}
console.log("ok", frames.length)
