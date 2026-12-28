#include "elements/KeyBandElement.h"
#include "animation/AnimatedValueRegistry.h"
#include "renderer/IRenderer.h"
#include "renderer/RenderProfile.h"
#include <algorithm>
#include <cmath>
#include <cstdio>

namespace magerie {

std::function<void(Element*, bool)> KeyBandElement::s_captureHook;
std::function<void()> KeyBandElement::s_repaintHook;

namespace {

// A press that moves less than this is a click.
constexpr float kDragPx = 3.0f;
// Two keys within this many frames are one union mark.
constexpr float kSameFrame = 1e-3f;

void AppendJsonString(std::string& out, const std::string& s) {
    out += '"';
    for (const char ch : s) {
        const unsigned char c = static_cast<unsigned char>(ch);
        if (c == '"' || c == '\\') { out += '\\'; out += ch; }
        else if (c < 0x20) {
            char buf[8];
            std::snprintf(buf, sizeof buf, "\\u%04x", c);
            out += buf;
        } else out += ch;
    }
    out += '"';
}

std::string Num(double v) {
    char buf[32];
    std::snprintf(buf, sizeof buf, "%.6g", v);
    return buf;
}

// Marks of one colour, drawn in one call.
struct Batch {
    std::vector<float> verts;
    std::vector<uint32_t> indices;
    // A fan of `n` points around (cx, cy).
    void Fan(const float* xy, int n) {
        const uint32_t base = static_cast<uint32_t>(verts.size() / 2);
        verts.insert(verts.end(), xy, xy + n * 2);
        for (int i = 1; i + 1 < n; ++i) {
            indices.push_back(base);
            indices.push_back(base + i);
            indices.push_back(base + i + 1);
        }
    }
    // Linear: a diamond; smooth: a round mark; hold: a square.
    void Shape(float cx, float cy, float k, uint8_t ease) {
        if (k <= 0.0f) return;
        if (ease == 1) {
            float p[16];
            for (int i = 0; i < 8; ++i) {
                const float a = static_cast<float>(i) * 0.785398163f + 0.392699082f;
                p[i * 2] = cx + std::cos(a) * k * 0.92f;
                p[i * 2 + 1] = cy + std::sin(a) * k * 0.92f;
            }
            Fan(p, 8);
        } else if (ease == 2) {
            const float s = k * 0.78f;
            const float p[8] = { cx - s, cy - s, cx + s, cy - s, cx + s, cy + s, cx - s, cy + s };
            Fan(p, 4);
        } else {
            const float p[8] = { cx, cy - k, cx + k, cy, cx, cy + k, cx - k, cy };
            Fan(p, 4);
        }
    }
    void Draw(IRenderer& r, const Color& c) const {
        if (indices.empty()) return;
        r.DrawTriangles(verts.data(), verts.size() / 2, indices.data(), indices.size(), c);
    }
};

}  // namespace

KeyBandElement::KeyBandElement() {
    SetOnPointerDown([this](PointerEvent& e) { HandleDown(e); });
    SetOnPointerMove([this](PointerEvent& e) { HandleMove(e); });
    SetOnPointerUp([this](PointerEvent& e) { HandleUp(e); });
    SetOnPointerCancel([this](PointerEvent&) {
        if (_drag == Drag::Move || _drag == Drag::Scale) EndDrag();
        _drag = Drag::None;
        Repaint();
    });
}

void KeyBandElement::SetRows(std::vector<RowSpec> specs) {
    // A drag's refs index rows by place: they hold while the ids and their
    // order do (an adapter re-sending its rows after a select, a label or a
    // key mark changed), and go stale otherwise.
    bool sameRows = specs.size() == _rows.size();
    for (size_t i = 0; sameRows && i < specs.size(); i++) sameRows = specs[i].id == _rows[i].spec.id;
    std::vector<Row> rows;
    rows.reserve(specs.size());
    for (RowSpec& spec : specs) {
        Row row;
        for (Row& old : _rows) {
            if (old.spec.id == spec.id) {
                row.frames = std::move(old.frames);
                row.eases = std::move(old.eases);
                row.flags = std::move(old.flags);
                row.moving = std::move(old.moving);
                break;
            }
        }
        row.spec = std::move(spec);
        rows.push_back(std::move(row));
    }
    _rows = std::move(rows);
    if (_drag != Drag::None && !sameRows) {
        _drag = Drag::None;
        _dragRefs.clear();
        _clickRefs.clear();
        for (Row& r : _rows) std::fill(r.moving.begin(), r.moving.end(), 0);
    }
    _layoutDirty = true;
    MarkRenderDirty();
}

bool KeyBandElement::SetKeys(const std::string& rowId, const float* frames, const uint8_t* eases, const uint8_t* flags, size_t count) {
    for (Row& row : _rows) {
        if (row.spec.id != rowId) continue;
        row.frames.assign(frames, frames + count);
        row.eases.assign(eases, eases + count);
        row.flags.assign(flags, flags + count);
        // The same keys re-flagged mid-press keep their live marks.
        if (row.moving.size() != count) row.moving.assign(count, 0);
        MarkRenderDirty();
        return true;
    }
    return false;
}

float KeyBandElement::First() const {
    const AnimatedValueRegistry* reg = GetSharedValueRegistry();
    return reg && _firstId >= 0 ? reg->GetValue(static_cast<uint64_t>(_firstId)) : _first;
}

float KeyBandElement::Last() const {
    const AnimatedValueRegistry* reg = GetSharedValueRegistry();
    return reg && _lastId >= 0 ? reg->GetValue(static_cast<uint64_t>(_lastId)) : _last;
}

float KeyBandElement::Playhead() const {
    const AnimatedValueRegistry* reg = GetSharedValueRegistry();
    return reg && _playheadId >= 0 ? reg->GetValue(static_cast<uint64_t>(_playheadId)) : _playhead;
}

float KeyBandElement::FrameX(float frame) const {
    const float first = First(), last = Last();
    const float span = last - first;
    if (!(std::fabs(span) > 1e-6f)) return 0.0f;
    return _padX + (frame - first) / span * std::max(1.0f, GetLayoutRect().width - 2.0f * _padX);
}

float KeyBandElement::XFrame(float x) const {
    const float width = std::max(1.0f, GetLayoutRect().width - 2.0f * _padX);
    return First() + (x - _padX) / width * (Last() - First());
}

void KeyBandElement::Layout() const {
    if (!_layoutDirty) return;
    _layoutDirty = false;
    _visible.clear();
    int foldDepth = -1;
    for (size_t i = 0; i < _rows.size(); ++i) {
        const RowSpec& s = _rows[i].spec;
        if (foldDepth >= 0 && s.depth > foldDepth) continue;
        foldDepth = -1;
        _visible.push_back(static_cast<int>(i));
        if (s.kind == RowKind::Group && s.folded) foldDepth = s.depth;
    }
}

float KeyBandElement::RowCenterY(const std::string& rowId) const {
    Layout();
    for (size_t v = 0; v < _visible.size(); ++v) {
        if (_rows[_visible[v]].spec.id == rowId) return (static_cast<float>(v) + 0.5f) * _rowHeight - _scrollY;
    }
    return -1.0f;
}

float KeyBandElement::Displayed(int row, int index) const {
    const Row& r = _rows[row];
    const float f = r.frames[index];
    if (index >= static_cast<int>(r.moving.size()) || !r.moving[index]) return f;
    if (_drag == Drag::Move) return f + static_cast<float>(_by);
    if (_drag == Drag::Scale) return std::round(_about + (f - _about) * _factor);
    return f;
}

void KeyBandElement::UnionMarks(int group, std::vector<Mark>& out) const {
    out.clear();
    struct Item { float frame; int row; int index; };
    std::vector<Item> items;
    const int depth = _rows[group].spec.depth;
    for (size_t i = static_cast<size_t>(group) + 1; i < _rows.size() && _rows[i].spec.depth > depth; ++i) {
        const Row& r = _rows[i];
        if (r.spec.kind != RowKind::Track) continue;
        for (size_t k = 0; k < r.frames.size(); ++k) items.push_back({ Displayed(static_cast<int>(i), static_cast<int>(k)), static_cast<int>(i), static_cast<int>(k) });
    }
    std::sort(items.begin(), items.end(), [](const Item& a, const Item& b) { return a.frame < b.frame; });
    for (const Item& it : items) {
        const uint8_t flags = _rows[it.row].flags[it.index];
        const uint8_t ease = _rows[it.row].eases[it.index];
        if (out.empty() || it.frame - out.back().frame > kSameFrame) {
            out.push_back({ it.frame, ease, static_cast<uint8_t>(kDerived), {} });
        }
        Mark& m = out.back();
        if (m.ease != ease) m.ease = 0;  // mixed eases draw as a diamond
        if (flags & kSelected) m.flags |= kSelected;
        if (!(flags & kDerived)) {
            m.flags &= static_cast<uint8_t>(~kDerived);
            m.refs.push_back({ it.row, it.index });
        }
    }
}

bool KeyBandElement::Hit(float lx, float ly, int& rowOut, Mark& mark) const {
    Layout();
    if (_rowHeight <= 0.0f || ly < 0.0f || ly > GetLayoutRect().height) return false;
    const int v = static_cast<int>(std::floor((ly + _scrollY) / _rowHeight));
    if (v < 0 || v >= static_cast<int>(_visible.size())) return false;
    const int row = _visible[v];
    const Row& r = _rows[row];
    const float radius = std::max(6.0f, std::min(_rowHeight * 0.28f, 6.0f) + 3.0f);
    float best = radius;
    bool found = false;
    if (r.spec.kind == RowKind::Track) {
        for (size_t k = 0; k < r.frames.size(); ++k) {
            if (r.flags[k] & kDerived) continue;
            const float d = std::fabs(FrameX(Displayed(row, static_cast<int>(k))) - lx);
            if (d <= best) {
                best = d;
                found = true;
                mark = { r.frames[k], r.eases[k], r.flags[k], { { row, static_cast<int>(k) } } };
            }
        }
    } else if (r.spec.kind == RowKind::Group) {
        std::vector<Mark> marks;
        UnionMarks(row, marks);
        for (Mark& m : marks) {
            if (m.refs.empty()) continue;
            const float d = std::fabs(FrameX(m.frame) - lx);
            if (d <= best) {
                best = d;
                found = true;
                mark = m;
            }
        }
    }
    rowOut = row;
    return found;
}

std::string KeyBandElement::RefsJson(const std::vector<Ref>& refs) const {
    std::string out = "[";
    for (size_t i = 0; i < refs.size(); ++i) {
        if (i) out += ',';
        out += "{\"row\":";
        AppendJsonString(out, _rows[refs[i].row].spec.id);
        out += ",\"index\":" + std::to_string(refs[i].index) + "}";
    }
    return out + "]";
}

void KeyBandElement::Emit(const std::string& json) {
    InvokeHandler(_onAction, [&](const auto& h) { h(json); });
}

void KeyBandElement::Repaint() {
    MarkRenderDirty();
    if (s_repaintHook) s_repaintHook();
}

void KeyBandElement::Local(float x, float y, float& lx, float& ly) const {
    const Point p = GetWorldTransform().Inverse().Transform(Point(x, y));
    lx = p.x - GetLayoutRect().x;
    ly = p.y - GetLayoutRect().y;
}

void KeyBandElement::BeginDrag(std::vector<Ref> refs) {
    // By value: the caller passes _dragRefs itself.
    _dragRefs.clear();
    for (const Ref& ref : refs) {
        Row& r = _rows[ref.row];
        if (ref.index >= static_cast<int>(r.flags.size()) || (r.flags[ref.index] & (kLocked | kDerived))) continue;
        r.moving.resize(r.frames.size(), 0);
        r.moving[ref.index] = 1;
        _dragRefs.push_back(ref);
    }
}

void KeyBandElement::EndDrag() {
    for (Row& r : _rows) std::fill(r.moving.begin(), r.moving.end(), 0);
}

void KeyBandElement::HandleDown(PointerEvent& e) {
    if (e.button == 2 && _drag == Drag::None) {
        HandleMenu(e);
        return;
    }
    if (e.button != 0 || _drag != Drag::None) return;
    float lx, ly;
    Local(e.x, e.y, lx, ly);
    _downX = _curX = lx;
    _downY = _curY = ly;
    _downShift = (e.modifiers & Modifier::Shift) != 0;
    _downAlt = e.AltKey();
    _by = 0;
    _factor = 1.0f;
    _clickRefs.clear();
    _dragRefs.clear();
    int row = -1;
    Mark mark;
    if (Hit(lx, ly, row, mark)) {
        if (_downShift) {
            Emit("{\"type\":\"select\",\"keys\":" + RefsJson(mark.refs) + ",\"mode\":\"toggle\"}");
            e.propagationStopped = true;
            return;
        }
        std::vector<Ref> refs;
        if (mark.flags & kSelected) {
            // Drag the whole selection; a plain click collapses to this one on up.
            for (size_t i = 0; i < _rows.size(); ++i) {
                const Row& r = _rows[i];
                if (r.spec.kind != RowKind::Track) continue;
                for (size_t k = 0; k < r.flags.size(); ++k)
                    if ((r.flags[k] & kSelected) && !(r.flags[k] & kDerived)) refs.push_back({ static_cast<int>(i), static_cast<int>(k) });
            }
            _clickRefs = mark.refs;
        } else {
            refs = mark.refs;
            Emit("{\"type\":\"select\",\"keys\":" + RefsJson(mark.refs) + ",\"mode\":\"set\"}");
        }
        _dragRefs = refs;
        _drag = Drag::Pending;
    } else {
        _drag = Drag::Box;
    }
    if (s_captureHook) s_captureHook(this, true);
    e.propagationStopped = true;
    Repaint();
}

void KeyBandElement::HandleMenu(PointerEvent& e) {
    float lx, ly;
    Local(e.x, e.y, lx, ly);
    int row = -1;
    Mark mark;
    if (!Hit(lx, ly, row, mark)) return;
    // A picked key's menu is the selection's; another key is picked first.
    std::vector<Ref> refs;
    if (mark.flags & kSelected) {
        for (size_t i = 0; i < _rows.size(); ++i) {
            const Row& r = _rows[i];
            if (r.spec.kind != RowKind::Track) continue;
            for (size_t k = 0; k < r.flags.size(); ++k)
                if ((r.flags[k] & kSelected) && !(r.flags[k] & kDerived)) refs.push_back({ static_cast<int>(i), static_cast<int>(k) });
        }
    } else {
        refs = mark.refs;
        Emit("{\"type\":\"select\",\"keys\":" + RefsJson(refs) + ",\"mode\":\"set\"}");
    }
    Emit("{\"type\":\"menu\",\"keys\":" + RefsJson(refs) + ",\"x\":" + Num(e.x) + ",\"y\":" + Num(e.y) + "}");
    e.propagationStopped = true;
}

void KeyBandElement::HandleMove(PointerEvent& e) {
    if (_drag == Drag::None) return;
    Local(e.x, e.y, _curX, _curY);
    if (_drag == Drag::Pending) {
        if (std::fabs(_curX - _downX) < kDragPx && std::fabs(_curY - _downY) < kDragPx) return;
        _about = std::round(Playhead());
        _drag = _downAlt ? Drag::Scale : Drag::Move;
        BeginDrag(_dragRefs);
    }
    if (_drag == Drag::Move) {
        const float frames = XFrame(_curX) - XFrame(_downX);
        const int by = static_cast<int>(std::lround(frames));
        if (by != _by) {
            _by = by;
            Emit("{\"type\":\"move\",\"keys\":" + RefsJson(_dragRefs) + ",\"by\":" + std::to_string(_by) + ",\"phase\":\"live\"}");
        }
    } else if (_drag == Drag::Scale) {
        const float ax = FrameX(_about);
        float factor = std::fabs(_downX - ax) > 2.0f ? (_curX - ax) / (_downX - ax) : 1.0f;
        factor = std::round(factor * 100.0f) / 100.0f;
        if (factor != _factor) {
            _factor = factor;
            Emit("{\"type\":\"scale\",\"keys\":" + RefsJson(_dragRefs) + ",\"about\":" + Num(_about) + ",\"factor\":" + Num(_factor) + ",\"phase\":\"live\"}");
        }
    }
    e.propagationStopped = true;
    Repaint();
}

void KeyBandElement::HandleUp(PointerEvent& e) {
    if (_drag == Drag::None) return;
    const Drag drag = _drag;
    _drag = Drag::None;
    if (s_captureHook) s_captureHook(this, false);
    if (drag == Drag::Pending) {
        if (!_clickRefs.empty()) Emit("{\"type\":\"select\",\"keys\":" + RefsJson(_clickRefs) + ",\"mode\":\"set\"}");
    } else if (drag == Drag::Move || drag == Drag::Scale) {
        // Back to the handed-in frames before the adapter re-uploads.
        EndDrag();
        const std::string keys = RefsJson(_dragRefs);
        if (drag == Drag::Move) {
            if (_by != 0) Emit("{\"type\":\"move\",\"keys\":" + keys + ",\"by\":" + std::to_string(_by) + ",\"phase\":\"commit\"}");
        } else if (_factor != 1.0f) {
            Emit("{\"type\":\"scale\",\"keys\":" + keys + ",\"about\":" + Num(_about) + ",\"factor\":" + Num(_factor) + ",\"phase\":\"commit\"}");
        }
    } else if (drag == Drag::Box) {
        std::vector<Ref> refs;
        const bool moved = std::fabs(_curX - _downX) >= kDragPx || std::fabs(_curY - _downY) >= kDragPx;
        if (moved) {
            Layout();
            const float x0 = std::min(_downX, _curX), x1 = std::max(_downX, _curX);
            const float y0 = std::min(_downY, _curY), y1 = std::max(_downY, _curY);
            std::vector<Mark> marks;
            for (size_t v = 0; v < _visible.size(); ++v) {
                const float cy = (static_cast<float>(v) + 0.5f) * _rowHeight - _scrollY;
                if (cy < y0 || cy > y1) continue;
                const int row = _visible[v];
                const Row& r = _rows[row];
                if (r.spec.kind == RowKind::Track) {
                    for (size_t k = 0; k < r.frames.size(); ++k) {
                        const float x = FrameX(r.frames[k]);
                        if (!(r.flags[k] & kDerived) && x >= x0 && x <= x1) refs.push_back({ row, static_cast<int>(k) });
                    }
                } else if (r.spec.kind == RowKind::Group) {
                    UnionMarks(row, marks);
                    for (const Mark& m : marks) {
                        const float x = FrameX(m.frame);
                        if (x >= x0 && x <= x1) refs.insert(refs.end(), m.refs.begin(), m.refs.end());
                    }
                }
            }
            std::sort(refs.begin(), refs.end(), [](const Ref& a, const Ref& b) { return a.row != b.row ? a.row < b.row : a.index < b.index; });
            refs.erase(std::unique(refs.begin(), refs.end(), [](const Ref& a, const Ref& b) { return a.row == b.row && a.index == b.index; }), refs.end());
        }
        Emit("{\"type\":\"select\",\"keys\":" + RefsJson(refs) + ",\"mode\":\"" + (moved && _downShift ? "add" : "set") + "\"}");
    }
    _dragRefs.clear();
    _clickRefs.clear();
    e.propagationStopped = true;
    Repaint();
}

void KeyBandElement::Render(IRenderer& renderer, ITextEngine&) {
    renderprofile::Scope profileScope(renderprofile::Kind::Other);
    if (_hidden) return;
    const Rect& rect = GetLayoutRect();
    if (rect.width <= 0.0f || rect.height <= 0.0f) return;
    Layout();

    renderer.PushOpacity(_opacity);
    renderer.PushTransform(_transform, rect);
    renderer.PushClip(rect);

    const float k = std::min(_rowHeight * 0.28f, 6.0f);
    // A picked key draws larger, in the accent, inside a ring of the key colour,
    // so a selection reads at a glance.
    const float picked = k + 2.0f, ring = k + 3.5f;
    Batch keys, groups, rings, selected, holes;
    std::vector<Mark> marks;
    const int firstRow = std::max(0, static_cast<int>(std::floor(_scrollY / _rowHeight)));
    for (int v = firstRow; v < static_cast<int>(_visible.size()); ++v) {
        const float top = static_cast<float>(v) * _rowHeight - _scrollY;
        if (top > rect.height) break;
        renderer.FillRect(Rect(rect.x, rect.y + top + _rowHeight - 1.0f, rect.width, 1.0f), _colors.rowLine);
        const int row = _visible[v];
        const Row& r = _rows[row];
        const float cy = rect.y + top + _rowHeight * 0.5f;
        auto draw = [&](float frame, uint8_t ease, uint8_t flags, Batch& normal) {
            const float x = FrameX(frame);
            if (x < -k * 2.0f || x > rect.width + k * 2.0f) return;
            const float cx = rect.x + x;
            if (flags & kDerived) {
                normal.Shape(cx, cy, k, ease);
                holes.Shape(cx, cy, k - 1.6f, ease);
            } else if (flags & kSelected) {
                rings.Shape(cx, cy, ring, ease);
                selected.Shape(cx, cy, picked, ease);
            } else {
                normal.Shape(cx, cy, k, ease);
            }
        };
        if (r.spec.kind == RowKind::Track) {
            for (size_t i = 0; i < r.frames.size(); ++i) draw(Displayed(row, static_cast<int>(i)), r.eases[i], r.flags[i], keys);
        } else if (r.spec.kind == RowKind::Group) {
            UnionMarks(row, marks);
            for (const Mark& m : marks) draw(m.frame, m.ease, m.flags, groups);
        }
    }

    const float px = FrameX(Playhead());
    // Two px wide, centred on the frame (the mock's playhead).
    if (px >= -1.0f && px <= rect.width + 1.0f) renderer.FillRect(Rect(rect.x + std::round(px) - 1.0f, rect.y, 2.0f, rect.height), _colors.playhead);

    keys.Draw(renderer, _colors.key);
    groups.Draw(renderer, _colors.group);
    rings.Draw(renderer, _colors.key);
    selected.Draw(renderer, _colors.selected);
    holes.Draw(renderer, _colors.background);

    if (_drag == Drag::Box) {
        const float x0 = std::min(_downX, _curX), y0 = std::min(_downY, _curY);
        const Rect box(rect.x + x0, rect.y + y0, std::fabs(_curX - _downX), std::fabs(_curY - _downY));
        renderer.FillRect(box, _colors.box);
        Color edge = _colors.box;
        edge.a = std::min(1.0f, edge.a * 4.0f);
        renderer.StrokeRect(box, 1.0f, edge);
    }

    renderer.PopClip();
    renderer.PopTransform();
    renderer.PopOpacity();
}

} // namespace magerie
