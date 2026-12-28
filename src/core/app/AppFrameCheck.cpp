// App's frame checks, split out of App.cpp: the stale-frame check (#760: a
// scene that changed while nothing marked the frame) and the retain check
// (#1116: a retained layer's picture that differs from its subtree drawn).
#include "app/App.h"
#include "elements/Element.h"
#include "renderer/IRenderer.h"
#include "renderer/SceneRenderer.h"
#include <algorithm>
#include <cstdio>
#include <cstdlib>
#include <cstring>
#include <string>

namespace magerie {

namespace {

// Where two read-backs of one size differ (BGRA8 rows): the pixel count, the
// largest channel delta and the bounding box, in physical pixels.
struct FrameDiff {
    int pixels = 0, maxDelta = 0;
    int minX = 0, minY = 0, maxX = 0, maxY = 0;
};

FrameDiff DiffFrames(const std::vector<uint8_t>& a, const std::vector<uint8_t>& b, int w, int h) {
    FrameDiff d;
    int minX = w, minY = h, maxX = -1, maxY = -1;
    for (int y = 0; y < h; y++) {
        const uint8_t* ra = a.data() + static_cast<size_t>(y) * w * 4;
        const uint8_t* rb = b.data() + static_cast<size_t>(y) * w * 4;
        if (memcmp(ra, rb, static_cast<size_t>(w) * 4) == 0) continue;
        for (int x = 0; x < w; x++) {
            int m = 0;
            for (int c = 0; c < 4; c++) m = std::max(m, std::abs(int(ra[x * 4 + c]) - int(rb[x * 4 + c])));
            if (m == 0) continue;
            d.pixels++;
            d.maxDelta = std::max(d.maxDelta, m);
            minX = std::min(minX, x); minY = std::min(minY, y);
            maxX = std::max(maxX, x); maxY = std::max(maxY, y);
        }
    }
    if (d.pixels > 0) { d.minX = minX; d.minY = minY; d.maxX = maxX; d.maxY = maxY; }
    return d;
}

// MAGERIE_RETAIN_DUMP=<dir> (#1116): each retain-check difference writes
// what it was. <dir>/retain-<n>.txt names the differing pixels (the largest
// delta first), both frames' values, and every element painted there in
// paint order, marked [R] for the retained layer and [in] under it; the
// box's crops go beside it as -shown.ppm, -full.ppm and -diff.ppm (each
// channel's delta times 32). The first 40 differences only.
void DumpElementsAt(Element* e, float x, float y, bool inRetained, std::string& out) {
    if (!e || e->IsHidden()) return;
    const bool retained = e->IsRetainLayer();
    if (e->GetScreenRect().Contains(x, y)) {
        static const char* kKinds[] = { "Element", "Box", "Text", "TextInput", "Path", "Image", "Icon", "Grid", "Ruler",
            "PixelGrid", "Terminal", "Spreadsheet" };
        const Rect r = e->GetScreenRect();
        char line[256];
        snprintf(line, sizeof line, "      %s%s %s [%.1f,%.1f %.1fx%.1f]\n", retained ? "[R] " : (inRetained ? "[in] " : ""),
            kKinds[static_cast<int>(e->GetKind())], e->GetTestId().empty() ? "-" : e->GetTestId().c_str(), r.x, r.y, r.width, r.height);
        out += line;
    }
    for (const auto& c : e->GetPaintOrderedChildren()) DumpElementsAt(c.get(), x, y, inRetained || retained, out);
}

void WriteCropPPM(const std::string& path, const std::vector<uint8_t>& a, const std::vector<uint8_t>* b, int w,
                  int x0, int y0, int cw, int ch) {
    FILE* f = fopen(path.c_str(), "wb");
    if (!f) return;
    fprintf(f, "P6\n%d %d\n255\n", cw, ch);
    for (int y = y0; y < y0 + ch; y++) {
        for (int x = x0; x < x0 + cw; x++) {
            const size_t i = (static_cast<size_t>(y) * w + x) * 4;
            uint8_t rgb[3];
            for (int c = 0; c < 3; c++) {
                const int bgra = 2 - c;  // BGRA in, RGB out
                rgb[c] = b ? static_cast<uint8_t>(std::min(255, std::abs(int(a[i + bgra]) - int((*b)[i + bgra])) * 32)) : a[i + bgra];
            }
            fwrite(rgb, 1, 3, f);
        }
    }
    fclose(f);
}

void DumpRetainDiff(Element* root, float dpr, const std::vector<uint8_t>& shown, const std::vector<uint8_t>& full,
                    int w, int h, const FrameDiff& d, uint64_t n) {
    const char* dir = std::getenv("MAGERIE_RETAIN_DUMP");
    if (!dir || !*dir || n > 40) return;
    const std::string base = std::string(dir) + "/retain-" + std::to_string(n);
    std::vector<std::pair<int, int>> px;  // (delta, index): the largest first, then in scan order
    for (int y = d.minY; y <= d.maxY; y++) {
        for (int x = d.minX; x <= d.maxX; x++) {
            const size_t i = (static_cast<size_t>(y) * w + x) * 4;
            int m = 0;
            for (int c = 0; c < 4; c++) m = std::max(m, std::abs(int(shown[i + c]) - int(full[i + c])));
            if (m > 0) px.emplace_back(m, y * w + x);
        }
    }
    std::stable_sort(px.begin(), px.end(), [](const auto& a, const auto& b) { return a.first > b.first; });
    std::string out;
    char line[256];
    snprintf(line, sizeof line, "%d px differ (max delta %d) in [%d,%d]-[%d,%d] of %dx%d, dpr %.2f, eager %d\n",
        d.pixels, d.maxDelta, d.minX, d.minY, d.maxX, d.maxY, w, h, dpr, Element::s_retainEager ? 1 : 0);
    out += line;
    for (size_t k = 0; k < px.size() && k < 12; k++) {
        const int x = px[k].second % w, y = px[k].second / w;
        const size_t i = (static_cast<size_t>(y) * w + x) * 4;
        snprintf(line, sizeof line, "  px %d,%d (pt %.1f,%.1f) delta %d: shown rgba %d,%d,%d,%d full %d,%d,%d,%d\n",
            x, y, x / dpr, y / dpr, px[k].first, shown[i + 2], shown[i + 1], shown[i], shown[i + 3],
            full[i + 2], full[i + 1], full[i], full[i + 3]);
        out += line;
        DumpElementsAt(root, (x + 0.5f) / dpr, (y + 0.5f) / dpr, false, out);
    }
    if (FILE* f = fopen((base + ".txt").c_str(), "w")) { fputs(out.c_str(), f); fclose(f); }
    const int pad = 8;
    const int x0 = std::max(0, d.minX - pad), y0 = std::max(0, d.minY - pad);
    const int cw = std::min(std::min(w, d.maxX + pad + 1) - x0, 600), ch = std::min(std::min(h, d.maxY + pad + 1) - y0, 600);
    WriteCropPPM(base + "-shown.ppm", shown, nullptr, w, x0, y0, cw, ch);
    WriteCropPPM(base + "-full.ppm", full, nullptr, w, x0, y0, cw, ch);
    WriteCropPPM(base + "-diff.ppm", shown, &full, w, x0, y0, cw, ch);
}

}  // namespace

void App::SetStaleFrameCheck(bool on) {
    _staleCheck = on;
    // A frame rendered before the check went on was never read back.
    _staleBaseline = false;
    // Nor is a redraw kept from before: it is one frame, held while on only.
    std::vector<uint8_t>().swap(_staleLastRedraw);
}

bool App::PlantResidentChangeForTests(int x, int y) {
    if (_staleLastRedraw.empty() || x < 0 || y < 0 || x >= _staleLastRedrawW || y >= _staleLastRedrawH) return false;
    // BGRA8: byte 2 of the pixel is red.
    _staleLastRedraw[(static_cast<size_t>(y) * _staleLastRedrawW + x) * 4 + 2] ^= 0x08;
    return true;
}

App::StaleFrameResult App::CheckStaleFrame(bool boxPixels) {
    StaleFrameResult r;
    r.enabled = _staleCheck;
    if (!_staleCheck || !_renderer || !_sceneRenderer || !_root) return r;
    r.baseline = _staleBaseline;
    if (_layoutDirty || _renderDirty) { r.pending = true; return r; }
    if (!_staleBaseline) return r;
    std::vector<uint8_t> shown;
    int w = 0, h = 0;
    if (!_renderer->ReadbackFrame(shown, w, h)) { r.baseline = false; return r; }
    // Nothing drawn since the last check: the frame on screen is that check's
    // redraw read back a second time, so it must be the same bytes. A
    // difference is the read-back changing while nothing wrote it (#760).
    if (!_staleLastRedraw.empty() && _staleLastRedrawFrames == _framesRendered
        && _staleLastRedrawW == w && _staleLastRedrawH == h && _staleLastRedraw.size() == shown.size()) {
        const FrameDiff d = DiffFrames(_staleLastRedraw, shown, w, h);
        r.residentChecked = true;
        r.residentPixels = d.pixels;
        r.residentMaxDelta = d.maxDelta;
        r.residentMinX = d.minX; r.residentMinY = d.minY;
        r.residentMaxX = d.maxX; r.residentMaxY = d.maxY;
    }
    // The redraw below replaces what the read-back holds.
    std::vector<uint8_t>().swap(_staleLastRedraw);
    // The scene as it is now, drawn without an Update: nothing advances, so
    // any difference is a change that never marked the frame dirty.
    MarkPaintChanged();
    _inStaleCheck = true;
    Render();
    _inStaleCheck = false;
    std::vector<uint8_t> fresh;
    int w2 = 0, h2 = 0;
    if (!_renderer->ReadbackFrame(fresh, w2, h2)) return r;
    r.width = w2; r.height = h2;
    // Kept for the next check, which reads these pixels again.
    auto keepRedraw = [&] {
        _staleLastRedraw = std::move(fresh);
        _staleLastRedrawW = w2;
        _staleLastRedrawH = h2;
        _staleLastRedrawFrames = _framesRendered;
    };
    if (w != w2 || h != h2 || shown.size() != fresh.size()) {
        // A resize between the two frames: not a verdict.
        r.baseline = false;
        keepRedraw();
        return r;
    }
    const FrameDiff d = DiffFrames(shown, fresh, w, h);
    r.diffPixels = d.pixels;
    r.maxDelta = d.maxDelta;
    const int minX = d.minX, minY = d.minY, maxX = d.maxX, maxY = d.maxY;
    _staleChecksRun++;
    if (r.diffPixels > 0) {
        r.stale = true;
        r.minX = minX; r.minY = minY; r.maxX = maxX; r.maxY = maxY;
        _staleFramesFound++;
        if (boxPixels) {
            // Both frames' pixels in the box's top-left corner, BGRA in the
            // read-backs, RGBA out (the order readPixel and readbackTexture
            // give JS).
            r.boxPixelsX = minX; r.boxPixelsY = minY;
            r.boxPixelsW = std::min(maxX - minX + 1, kStaleBoxPixelsMax);
            r.boxPixelsH = std::min(maxY - minY + 1, kStaleBoxPixelsMax);
            const size_t n = static_cast<size_t>(r.boxPixelsW) * r.boxPixelsH * 4;
            r.boxShown.resize(n);
            r.boxRedraw.resize(n);
            size_t o = 0;
            for (int y = minY; y < minY + r.boxPixelsH; y++) {
                for (int x = minX; x < minX + r.boxPixelsW; x++, o += 4) {
                    const size_t i = (static_cast<size_t>(y) * w + x) * 4;
                    r.boxShown[o] = shown[i + 2]; r.boxShown[o + 1] = shown[i + 1];
                    r.boxShown[o + 2] = shown[i]; r.boxShown[o + 3] = shown[i + 3];
                    r.boxRedraw[o] = fresh[i + 2]; r.boxRedraw[o + 1] = fresh[i + 1];
                    r.boxRedraw[o + 2] = fresh[i]; r.boxRedraw[o + 3] = fresh[i + 3];
                }
            }
        }
    }
    keepRedraw();
    return r;
}

// The comparison frame and the frame itself are two draws of one scene, so
// they must be the same pixels: App renders exact while the check is on
// (IRenderer::SetExactRendering, as for the stale check). Under the Mac 4x
// MSAA a picture also held whatever edge samples the frame it was kept from
// flipped (MSAA is not bit-stable on identical input), and every later frame
// that drew it then differed at those edges; and translucent chrome over the
// board blended once per pixel over the picture against once per sample over
// the board, one step apart at its antialiased edges (#1116).
void App::RenderRetainCheck() {
    // The comparison frame: every retained layer draws its subtree, and keeps
    // its state for the frame below.
    _renderer->RequestReadback();
    Element::s_retainBypass = true;
    _sceneRenderer->Render(_root);
    Element::s_retainBypass = false;
    std::vector<uint8_t> full;
    int fw = 0, fh = 0;
    const bool haveFull = _renderer->ReadbackFrame(full, fw, fh);
    // The frame itself, presented last: what the app shows and tests read.
    const uint64_t snapshots = Element::s_retainStats.snapshotDraws;
    _renderer->RequestReadback();
    _sceneRenderer->Render(_root);
    if (!haveFull || Element::s_retainStats.snapshotDraws == snapshots) return;
    std::vector<uint8_t> shown;
    int w = 0, h = 0;
    if (!_renderer->ReadbackFrame(shown, w, h) || w != fw || h != fh || shown.size() != full.size()) return;
    const FrameDiff d = DiffFrames(full, shown, w, h);
    _retainChecksRun++;
    if (d.pixels == 0) return;
    _retainMismatches++;
    DumpRetainDiff(_root.get(), _renderer->GetDevicePixelRatio(), shown, full, w, h, d, _retainMismatches);
    fprintf(stderr, "[RETAIN-CHECK] %d px differ (max delta %d) in [%d,%d]-[%d,%d] of %dx%d\n",
        d.pixels, d.maxDelta, d.minX, d.minY, d.maxX, d.maxY, w, h);
    fflush(stderr);
}

}  // namespace magerie
