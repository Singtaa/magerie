const { JSDOM } = require("jsdom")
const fs = require("fs")
const dom = new JSDOM(`<!DOCTYPE html><div id="c"></div>`, { pretendToBeVisual: true })
global.window = dom.window; global.document = dom.window.document; global.navigator = dom.window.navigator
global.requestAnimationFrame = () => 0; global.cancelAnimationFrame = () => {}
global.self = dom.window
dom.window.HTMLCanvasElement.prototype.getContext = () => ({ fillStyle: "", fillRect() {}, getImageData: () => ({ data: [0, 0, 0, 0] }), createImageData: () => ({ data: [] }), putImageData() {}, clearRect() {}, save() {}, restore() {}, setTransform() {}, drawImage() {}, beginPath() {}, moveTo() {}, lineTo() {}, bezierCurveTo() {}, closePath() {}, fill() {}, stroke() {}, canvas: {} })
const lottie = require("lottie-web/build/player/lottie.js")
const file = process.argv[2], frames = process.argv.slice(3).map(Number)
const data = JSON.parse(fs.readFileSync(file, "utf8"))
const anim = lottie.loadAnimation({ container: document.getElementById("c"), renderer: "svg", loop: false, autoplay: false, animationData: data })
const out = {}
for (const f of frames) {
    anim.goToAndStop(f, true)
    for (const el of anim.renderer.elements) {
        if (!el || !el.data) continue
        const nm = el.data.nm + "#" + el.data.ind
        const m = el.finalTransform && el.finalTransform.mat ? Array.from(el.finalTransform.mat.props) : null
        const o = el.finalTransform ? el.finalTransform.mProp && el.finalTransform.mProp.o ? el.finalTransform.mProp.o.v : null : null
        ;(out[nm] = out[nm] || {})[f] = { mat: m && [m[0], m[1], m[4], m[5], m[12], m[13]].map(v => +v.toFixed(3)), inRange: el.isInRange, hidden: el.hidden, opacity: o }
    }
}
console.log(JSON.stringify(out))
