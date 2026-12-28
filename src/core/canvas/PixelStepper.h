#pragma once

// The Pixel brush's dab path (docs/brush-pixel.md): turns a stroke's dabs
// into whole-pixel dabs, one per pixel the stroke steps through.
//
// Each dab snaps to the canvas grid at a whole-pixel diameter
// d = max(1, round(2 * radius)): an odd d centres on a pixel centre, an even
// one on a pixel corner. Between consecutive dabs the stepper walks a
// Bresenham line over those grid points, so the spacing upstream does not
// matter, and drops a repeat of the point it holds. One pixel is held back:
// when the newest three points make an L (the first and last diagonal, the
// middle beside both), the middle one is dropped, so a slow diagonal never
// doubles a pixel (Aseprite's pixel-perfect rule). Flush() stamps the held
// point at lift; Reset() forgets it (cancel, a cleared stroke layer).
//
// Header-only and platform-free: Canvas::Dab and Canvas::RenderDabs run the
// same stepper, so a preview lays exactly the live stroke's pixels.

#include <algorithm>
#include <cmath>
#include <cstdlib>
#include <vector>

#include "canvas/Canvas.h"

namespace magerie {

class PixelStepper {
public:
    void Reset() { _hasPending = false; _hasStamped = false; }

    // Feeds one stroke dab; `emit(const DabOpts&)` receives each snapped dab
    // to stamp, in stroke order.
    template <class Emit>
    void Step(const DabOpts& in, Emit&& emit) {
        if (!(in.radius > 0.0f)) return;
        const int d = std::max(1, static_cast<int>(std::lround(in.radius * 2.0f)));
        const bool odd = (d & 1) != 0;
        const int gx = odd ? static_cast<int>(std::floor(in.worldX)) : static_cast<int>(std::floor(in.worldX + 0.5f));
        const int gy = odd ? static_cast<int>(std::floor(in.worldY)) : static_cast<int>(std::floor(in.worldY + 0.5f));
        DabOpts snapped = in;
        snapped.radius = static_cast<float>(d) * 0.5f;
        if (!_hasPending) {
            Push(gx, gy, odd, snapped, emit);
            return;
        }
        // Bresenham from the held point to this one, the held point excluded.
        int x = _px, y = _py;
        const int dx = std::abs(gx - x), sx = x < gx ? 1 : -1;
        const int dy = -std::abs(gy - y), sy = y < gy ? 1 : -1;
        int err = dx + dy;
        while (x != gx || y != gy) {
            const int e2 = 2 * err;
            if (e2 >= dy) { err += dy; x += sx; }
            if (e2 <= dx) { err += dx; y += sy; }
            Push(x, y, odd, snapped, emit);
        }
        // Same point as the held one: the newer dab's size and flow win.
        if (dx == 0 && dy == 0) Push(gx, gy, odd, snapped, emit);
    }

    // Stamps the held point (lift).
    template <class Emit>
    void Flush(Emit&& emit) {
        if (_hasPending) emit(_pending);
        _hasPending = false;
        _hasStamped = false;
    }

    // A whole stroke's dabs, stepped and flushed (Canvas::RenderDabs).
    static std::vector<DabOpts> StepStroke(const std::vector<DabOpts>& dabs) {
        PixelStepper stepper;
        std::vector<DabOpts> pixels;
        auto keep = [&pixels](const DabOpts& d) { pixels.push_back(d); };
        for (const DabOpts& d : dabs) stepper.Step(d, keep);
        stepper.Flush(keep);
        return pixels;
    }

private:
    template <class Emit>
    void Push(int x, int y, bool odd, const DabOpts& dab, Emit& emit) {
        DabOpts at = dab;
        at.worldX = static_cast<float>(x) + (odd ? 0.5f : 0.0f);
        at.worldY = static_cast<float>(y) + (odd ? 0.5f : 0.0f);
        if (_hasPending && x == _px && y == _py) { _pending = at; return; }
        if (_hasPending) {
            const bool corner = _hasStamped
                && std::abs(x - _sx) == 1 && std::abs(y - _sy) == 1
                && std::abs(_px - _sx) + std::abs(_py - _sy) == 1
                && std::abs(_px - x) + std::abs(_py - y) == 1;
            if (!corner) {
                emit(_pending);
                _sx = _px; _sy = _py; _hasStamped = true;
            }
        }
        _pending = at; _px = x; _py = y; _hasPending = true;
    }

    DabOpts _pending;
    int _px = 0, _py = 0;   // the held point
    int _sx = 0, _sy = 0;   // the last stamped point
    bool _hasPending = false;
    bool _hasStamped = false;
};

}  // namespace magerie
