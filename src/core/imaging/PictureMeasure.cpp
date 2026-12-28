#include "imaging/PictureMeasure.h"
#include "json/Json.h"

#include <algorithm>
#include <cctype>
#include <cmath>
#include <cstdlib>
#include <cstring>
#include <utility>

// The edge measures follow a game's judge, hfedge.py (scipy.ndimage),
// boundary for boundary: "reflect" extension (d c b a | a b c d | d c b a),
// gaussian radius int(4 sigma + 0.5), a size-n max or min filter over
// [i - n/2, i - n/2 + n - 1], ndi.zoom's output size (round half to even) and
// sample grid, and numpy's linear percentile. Plain doubles throughout, no
// fast-math: the same answer on both platforms.

namespace magerie {

namespace {

using json::Value;
using Obj = std::vector<std::pair<std::string, Value>>;

constexpr double kR = 0.299, kG = 0.587, kB = 0.114;
constexpr double kPi = 3.14159265358979323846;

double Round(double v, double places) {
    const double k = std::pow(10.0, places);
    return std::round(v * k) / k;
}
Value Num(double v, double places = 6) { return Value::MakeNumber(Round(v, places)); }

// ---- selections ----------------------------------------------------------

// A channel rule compiled to clauses sum(k_c * channel_c) + k0 (cmp) 0.
struct RuleClause {
    double k[8] = {0, 0, 0, 0, 0, 0, 0, 0};  // r g b a l h s v
    double k0 = 0;
    int cmp = 0;  // 0 <, 1 <=, 2 >, 3 >=
};

class RuleParser {
public:
    explicit RuleParser(const std::string& text) : _s(text) {}

    bool Parse(std::vector<RuleClause>& out, std::string& error) {
        for (;;) {
            RuleClause c;
            double lk[9] = {0}, rk[9] = {0};
            if (!Sum(lk)) return Fail(error);
            if (!Cmp(c.cmp)) return Fail(error);
            if (!Sum(rk)) return Fail(error);
            for (int i = 0; i < 8; i++) c.k[i] = lk[i] - rk[i];
            c.k0 = lk[8] - rk[8];
            out.push_back(c);
            Skip();
            if (_i >= _s.size()) return true;
            if (_s.compare(_i, 2, "&&") == 0) { _i += 2; continue; }
            if (_s.compare(_i, 3, "and") == 0 && (_i + 3 >= _s.size() || !std::isalnum((unsigned char)_s[_i + 3]))) { _i += 3; continue; }
            _why = "expected `and` or the end";
            return Fail(error);
        }
    }

private:
    const std::string& _s;
    size_t _i = 0;
    std::string _why;

    bool Fail(std::string& error) {
        error = "mask rule \"" + _s + "\": " + (_why.empty() ? "it does not read as a rule" : _why) +
                " at character " + std::to_string(_i + 1) +
                ". A rule is clauses like `r > 1.25*g` joined by `and`; channels r g b a l h s v.";
        return false;
    }
    void Skip() { while (_i < _s.size() && std::isspace((unsigned char)_s[_i])) _i++; }
    bool Number(double& v) {
        Skip();
        size_t j = _i;
        while (j < _s.size() && (std::isdigit((unsigned char)_s[j]) || _s[j] == '.')) j++;
        if (j == _i) return false;
        const std::string t = _s.substr(_i, j - _i);
        char* end = nullptr;
        v = std::strtod(t.c_str(), &end);
        if (!end || *end != '\0') { _why = "`" + t + "` is not a number"; return false; }
        _i = j;
        return true;
    }
    int Channel() {
        Skip();
        if (_i >= _s.size()) return -1;
        static const char kNames[] = "rgbalhsv";
        const char* at = std::strchr(kNames, _s[_i]);
        if (!at || _s[_i] == '\0') return -1;
        if (_i + 1 < _s.size() && std::isalnum((unsigned char)_s[_i + 1])) return -1;
        _i++;
        return int(at - kNames);
    }
    bool Term(double k[9], double sign) {
        Skip();
        double n = 1;
        const bool had = Number(n);
        if (!_why.empty()) return false;
        Skip();
        if (had && _i < _s.size() && _s[_i] == '*') _i++;
        const size_t at = _i;
        const int ch = Channel();
        if (ch >= 0) { k[ch] += sign * n; return true; }
        _i = at;
        if (had) { k[8] += sign * n; return true; }
        Skip();
        if (_why.empty()) _why = _i < _s.size() ? "`" + std::string(1, _s[_i]) + "` is not a channel or a number" : "a term is missing";
        return false;
    }
    bool Sum(double k[9]) {
        Skip();
        double sign = 1;
        if (_i < _s.size() && _s[_i] == '-') { sign = -1; _i++; }
        if (!Term(k, sign)) return false;
        for (;;) {
            Skip();
            if (_i < _s.size() && (_s[_i] == '+' || _s[_i] == '-')) {
                const double s = _s[_i] == '+' ? 1 : -1;
                _i++;
                if (!Term(k, s)) return false;
            } else {
                return true;
            }
        }
    }
    bool Cmp(int& c) {
        Skip();
        if (_i >= _s.size() || (_s[_i] != '<' && _s[_i] != '>')) { _why = "expected <, <=, > or >="; return false; }
        const bool lt = _s[_i] == '<';
        _i++;
        const bool eq = _i < _s.size() && _s[_i] == '=';
        if (eq) _i++;
        c = (lt ? 0 : 2) + (eq ? 1 : 0);
        return true;
    }
};

void Channels(const uint8_t* p, double ch[8]) {
    const double r = p[0] / 255.0, g = p[1] / 255.0, b = p[2] / 255.0;
    const double mx = std::max(r, std::max(g, b)), mn = std::min(r, std::min(g, b)), c = mx - mn;
    double h = 0;
    if (c > 0) {
        if (mx == r) h = std::fmod((g - b) / c + 6.0, 6.0);
        else if (mx == g) h = (b - r) / c + 2.0;
        else h = (r - g) / c + 4.0;
        h *= 60.0;
    }
    ch[0] = r; ch[1] = g; ch[2] = b; ch[3] = p[3] / 255.0;
    ch[4] = kR * r + kG * g + kB * b;
    ch[5] = h; ch[6] = mx > 0 ? c / mx : 0; ch[7] = mx;
}

struct Context {
    const std::vector<MeasuredPicture>& pictures;
    int w, h;
};

// One selection object (picture / box / rule, intersected) into `sel`.
bool ApplySelection(const Value& spec, const Context& cx, std::vector<uint8_t>& sel, std::string& error) {
    const size_t n = size_t(cx.w) * cx.h;
    if (!spec.IsObject()) { error = "a selection is { picture, box, rule }."; return false; }
    if (const Value* p = spec.Find("picture")) {
        const double i = p->IsNumber() ? p->AsNumber() : -1;
        if (i < 2 || i >= double(cx.pictures.size()) || i != std::floor(i)) { error = "a mask picture is missing."; return false; }
        const MeasuredPicture& m = cx.pictures[size_t(i)];
        if (m.width != cx.w || m.height != cx.h) {
            error = "the mask is " + std::to_string(m.width) + "x" + std::to_string(m.height) + " and the picture " +
                    std::to_string(cx.w) + "x" + std::to_string(cx.h) + ": a mask is the picture's size.";
            return false;
        }
        for (size_t k = 0; k < n; k++) {
            const uint8_t* q = m.rgba + k * 4;
            if ((kR * q[0] + kG * q[1] + kB * q[2]) * q[3] < 0.5 * 255.0 * 255.0) sel[k] = 0;
        }
    }
    if (const Value* b = spec.Find("box")) {
        const auto& a = b->IsArray() ? b->AsArray() : std::vector<Value>{};
        if (a.size() != 4 || !std::all_of(a.begin(), a.end(), [](const Value& v) { return v.IsNumber(); })) {
            error = "a box is { x, y, width, height } in pixels.";
            return false;
        }
        const long x0 = std::lround(a[0].AsNumber()), y0 = std::lround(a[1].AsNumber());
        const long x1 = x0 + std::lround(a[2].AsNumber()), y1 = y0 + std::lround(a[3].AsNumber());
        for (int y = 0; y < cx.h; y++)
            for (int x = 0; x < cx.w; x++)
                if (x < x0 || x >= x1 || y < y0 || y >= y1) sel[size_t(y) * cx.w + x] = 0;
    }
    if (const Value* r = spec.Find("rule")) {
        if (!r->IsString()) { error = "a mask rule is a string, like \"r > 1.25*g\"."; return false; }
        std::vector<RuleClause> clauses;
        RuleParser parser(r->AsString());
        if (!parser.Parse(clauses, error)) return false;
        const uint8_t* src = cx.pictures[0].rgba;
        double ch[8];
        for (size_t k = 0; k < n; k++) {
            if (!sel[k]) continue;
            Channels(src + k * 4, ch);
            for (const RuleClause& c : clauses) {
                double v = c.k0;
                for (int j = 0; j < 8; j++) v += c.k[j] * ch[j];
                const bool ok = c.cmp == 0 ? v < 0 : c.cmp == 1 ? v <= 0 : c.cmp == 2 ? v > 0 : v >= 0;
                if (!ok) { sel[k] = 0; break; }
            }
        }
    }
    return true;
}

// ---- scipy.ndimage twins ----------------------------------------------------

using Grid = std::vector<double>;

inline int Reflect(int i, int n) {
    if (n == 1) return 0;
    const int p = 2 * n;
    i %= p;
    if (i < 0) i += p;
    return i < n ? i : p - 1 - i;
}

// correlate1d along x (axis 1) or y (axis 0), weights centred (odd count).
Grid Correlate(const Grid& in, int w, int h, const std::vector<double>& k, bool alongX) {
    Grid out(in.size());
    const int r = int(k.size() / 2);
    for (int y = 0; y < h; y++)
        for (int x = 0; x < w; x++) {
            double s = 0;
            for (int j = -r; j <= r; j++) {
                const int xx = alongX ? Reflect(x + j, w) : x, yy = alongX ? y : Reflect(y + j, h);
                s += k[size_t(j + r)] * in[size_t(yy) * w + xx];
            }
            out[size_t(y) * w + x] = s;
        }
    return out;
}

Grid Gaussian(const Grid& in, int w, int h, double sigma) {
    const int r = int(4.0 * sigma + 0.5);
    std::vector<double> k(size_t(2 * r + 1));
    double sum = 0;
    for (int i = -r; i <= r; i++) { k[size_t(i + r)] = std::exp(-0.5 / (sigma * sigma) * double(i) * double(i)); sum += k[size_t(i + r)]; }
    for (double& v : k) v /= sum;
    return Correlate(Correlate(in, w, h, k, false), w, h, k, true);
}

Grid MinMax(const Grid& in, int w, int h, int size, bool isMax) {
    const int lo = size / 2;
    auto pass = [&](const Grid& g, bool alongX) {
        Grid out(g.size());
        for (int y = 0; y < h; y++)
            for (int x = 0; x < w; x++) {
                double m = isMax ? -1e300 : 1e300;
                for (int j = -lo; j < size - lo; j++) {
                    const double v = alongX ? g[size_t(y) * w + Reflect(x + j, w)] : g[size_t(Reflect(y + j, h)) * w + x];
                    m = isMax ? std::max(m, v) : std::min(m, v);
                }
                out[size_t(y) * w + x] = m;
            }
        return out;
    };
    return pass(pass(in, false), true);
}

Grid Uniform(const Grid& in, int w, int h, int size) {
    std::vector<double> k(size_t(size), 1.0 / size);
    return Correlate(Correlate(in, w, h, k, false), w, h, k, true);
}

std::vector<uint8_t> Erode(const std::vector<uint8_t>& m, int w, int h, int steps) {
    std::vector<uint8_t> cur = m;
    for (int s = 0; s < steps; s++) {
        std::vector<uint8_t> next(cur.size(), 0);
        for (int y = 0; y < h; y++)
            for (int x = 0; x < w; x++) {
                const size_t i = size_t(y) * w + x;
                next[i] = cur[i] && x > 0 && cur[i - 1] && x + 1 < w && cur[i + 1] &&
                          y > 0 && cur[i - size_t(w)] && y + 1 < h && cur[i + size_t(w)];
            }
        cur.swap(next);
    }
    return cur;
}

// numpy.percentile, linear (sorts `v`).
double Percentile(std::vector<double>& v, double q) {
    if (v.empty()) return 0;
    std::sort(v.begin(), v.end());
    const double at = q / 100.0 * double(v.size() - 1);
    const size_t i = size_t(std::floor(at));
    const double f = at - double(i);
    return i + 1 < v.size() ? v[i] + (v[i + 1] - v[i]) * f : v[i];
}

double MeanOf(const std::vector<double>& v) { double s = 0; for (double x : v) s += x; return v.empty() ? 0 : s / double(v.size()); }
double VarOf(const std::vector<double>& v) {
    const double m = MeanOf(v);
    double s = 0;
    for (double x : v) s += (x - m) * (x - m);
    return v.empty() ? 0 : s / double(v.size());
}

// ---- stats ------------------------------------------------------------------

Value Stats(const MeasuredPicture& p, const std::vector<uint8_t>& sel, bool seam) {
    const size_t n = size_t(p.width) * p.height;
    double sum[3] = {0, 0, 0}, alpha = 0, hx = 0, hy = 0;
    size_t selected = 0, covered = 0;
    std::vector<double> values, sats;
    for (size_t k = 0; k < n; k++) {
        if (!sel[k]) continue;
        selected++;
        const uint8_t* q = p.rgba + k * 4;
        alpha += q[3];
        if (q[3] == 0) continue;
        sum[0] += q[0]; sum[1] += q[1]; sum[2] += q[2];
        if (q[3] >= 128) covered++;
        values.push_back((kR * q[0] + kG * q[1] + kB * q[2]) / 255.0);
        double ch[8];
        Channels(q, ch);
        sats.push_back(ch[6]);
        const double chroma = ch[7] - std::min(ch[0], std::min(ch[1], ch[2]));
        const double rad = ch[5] * kPi / 180.0;
        hx += chroma * std::cos(rad);
        hy += chroma * std::sin(rad);
    }
    const size_t m = values.size();
    Obj o;
    o.emplace_back("n", Value::MakeNumber(double(selected)));
    o.emplace_back("cover", Num(selected ? double(covered) / double(selected) : 0, 3));
    o.emplace_back("alpha", Num(selected ? alpha / 255.0 / double(selected) : 0, 3));
    if (m == 0) {
        for (const char* k : {"mean", "rgb", "value", "hue", "sat"}) o.emplace_back(k, Value::MakeNull());
    } else {
        auto hex = [](double v) {
            static const char d[] = "0123456789abcdef";
            const int i = int(std::lround(v));
            return std::string{d[(i >> 4) & 15], d[i & 15]};
        };
        o.emplace_back("mean", Value::MakeString("#" + hex(sum[0] / m) + hex(sum[1] / m) + hex(sum[2] / m)));
        o.emplace_back("rgb", Value::MakeArray({Num(sum[0] / m / 255.0, 3), Num(sum[1] / m / 255.0, 3), Num(sum[2] / m / 255.0, 3)}));
        std::sort(values.begin(), values.end());
        std::sort(sats.begin(), sats.end());
        auto at = [m](const std::vector<double>& v, double q) { return Num(v[std::min(m - 1, size_t(std::floor(q * double(m))))], 3); };
        o.emplace_back("value", Value::MakeObject({{"min", at(values, 0)}, {"p10", at(values, 0.1)}, {"p50", at(values, 0.5)},
                                                   {"p90", at(values, 0.9)}, {"max", Num(values[m - 1], 3)}}));
        const bool hue = std::hypot(hx, hy) > 1e-9;
        o.emplace_back("hue", hue ? Num(std::fmod(std::atan2(hy, hx) * 180.0 / kPi + 360.0, 360.0), 1) : Value::MakeNull());
        o.emplace_back("sat", Value::MakeObject({{"mean", Num(MeanOf(sats), 3)}, {"p10", at(sats, 0.1)}, {"p50", at(sats, 0.5)}, {"p90", at(sats, 0.9)}}));
    }
    if (seam) {
        const int w = p.width, h = p.height;
        double edge = 0;
        for (int y = 0; y < h; y++)
            for (int c = 0; c < 4; c++) edge += std::abs(int(p.rgba[size_t(y * w) * 4 + c]) - int(p.rgba[size_t(y * w + w - 1) * 4 + c]));
        for (int x = 0; x < w; x++)
            for (int c = 0; c < 4; c++) edge += std::abs(int(p.rgba[size_t(x) * 4 + c]) - int(p.rgba[size_t((h - 1) * w + x) * 4 + c]));
        o.emplace_back("seam", Num(edge / (4.0 * 255.0 * double(w + h)), 3));
    }
    return Value::MakeObject(std::move(o));
}

// ---- compare ----------------------------------------------------------------

Value Compare(const MeasuredPicture& a, const MeasuredPicture& b, const std::vector<uint8_t>& sel, double threshold) {
    const int w = a.width, h = a.height;
    size_t n = 0, changed = 0;
    double sumD = 0, maxD = 0, shift = 0;
    double sumC[4] = {0, 0, 0, 0};   // each channel's steps, 0-255
    int x0 = w, y0 = h, x1 = -1, y1 = -1;
    for (int y = 0; y < h; y++)
        for (int x = 0; x < w; x++) {
            const size_t k = size_t(y) * w + x;
            if (!sel[k]) continue;
            n++;
            const uint8_t *p = a.rgba + k * 4, *q = b.rgba + k * 4;
            int d = 0;
            for (int c = 0; c < 4; c++) {
                const int step = std::abs(int(p[c]) - int(q[c]));
                sumC[c] += step;
                d = std::max(d, step);
            }
            const double dd = d / 255.0;
            sumD += dd;
            maxD = std::max(maxD, dd);
            shift += (kR * (q[0] - p[0]) + kG * (q[1] - p[1]) + kB * (q[2] - p[2])) / 255.0;
            if (dd > threshold) {
                changed++;
                x0 = std::min(x0, x); y0 = std::min(y0, y); x1 = std::max(x1, x); y1 = std::max(y1, y);
            }
        }
    Obj o;
    o.emplace_back("n", Value::MakeNumber(double(n)));
    o.emplace_back("changed", Num(n ? double(changed) / double(n) : 0, 6));
    // meanDiff is what the name says: the mean step of R, G and B (numpy's
    // np.abs(a - b)[..., :3].mean() / 255). meanMaxStep is each pixel's
    // largest channel step, averaged: the number meanDiff was, which agents
    // read as a per-channel mean.
    const double per = n ? 255.0 * double(n) : 1;
    o.emplace_back("meanDiff", Num((sumC[0] + sumC[1] + sumC[2]) / (3.0 * per), 6));
    o.emplace_back("channels", Value::MakeObject({{"r", Num(sumC[0] / per, 6)}, {"g", Num(sumC[1] / per, 6)},
                                                  {"b", Num(sumC[2] / per, 6)}, {"a", Num(sumC[3] / per, 6)}}));
    o.emplace_back("meanMaxStep", Num(n ? sumD / double(n) : 0, 6));
    o.emplace_back("maxDiff", Num(maxD, 6));
    o.emplace_back("valueShift", Num(n ? shift / double(n) : 0, 6));
    o.emplace_back("box", changed ? Value::MakeObject({{"x", Value::MakeNumber(x0)}, {"y", Value::MakeNumber(y0)},
                                                       {"width", Value::MakeNumber(x1 - x0 + 1)}, {"height", Value::MakeNumber(y1 - y0 + 1)}})
                                  : Value::MakeNull());
    return Value::MakeObject(std::move(o));
}

// ---- edges (hfedge.py) -----------------------------------------------------

struct EdgeOptions {
    int erode = 0;
    double stretch = 1;
    double hard = -1;           // 0-1, or < 0 for none
    double contrast = 12.0;     // in L (0-255)
    double flatStd = 1.2;       // in L
};

struct EdgeMaps {
    Grid sob, span, step3, std5, H, b, bL;
};

EdgeMaps Maps(const Grid& L, int w, int h) {
    EdgeMaps M;
    const Grid sx = Correlate(Correlate(L, w, h, {-1, 0, 1}, true), w, h, {1, 2, 1}, false);
    const Grid sy = Correlate(Correlate(L, w, h, {-1, 0, 1}, false), w, h, {1, 2, 1}, true);
    M.sob.resize(L.size());
    for (size_t i = 0; i < L.size(); i++) M.sob[i] = std::hypot(sx[i], sy[i]) / 4.0;
    const Grid mx = MinMax(L, w, h, 4, true), mn = MinMax(L, w, h, 4, false);
    M.span.resize(L.size());
    for (size_t i = 0; i < L.size(); i++) M.span[i] = mx[i] - mn[i];
    Grid st(L.size(), 0.0);
    for (int y = 0; y < h; y++)
        for (int x = 0; x < w; x++) {
            const size_t i = size_t(y) * w + x;
            const double dx = x > 0 ? std::abs(L[i] - L[i - 1]) : 0, dy = y > 0 ? std::abs(L[i] - L[i - size_t(w)]) : 0;
            st[i] = std::max(dx, dy);
        }
    M.step3 = MinMax(st, w, h, 3, true);
    Grid sq(L.size());
    for (size_t i = 0; i < L.size(); i++) sq[i] = L[i] * L[i];
    const Grid m5 = Uniform(L, w, h, 5), s5 = Uniform(sq, w, h, 5);
    M.std5.resize(L.size());
    for (size_t i = 0; i < L.size(); i++) M.std5[i] = std::sqrt(std::max(s5[i] - m5[i] * m5[i], 0.0));
    const Grid g6 = Gaussian(L, w, h, 6), g15 = Gaussian(L, w, h, 1.5), g5 = Gaussian(L, w, h, 5),
               g25 = Gaussian(L, w, h, 2.5), g8 = Gaussian(L, w, h, 8);
    M.H.resize(L.size()); M.b.resize(L.size()); M.bL.resize(L.size());
    for (size_t i = 0; i < L.size(); i++) { M.H[i] = L[i] - g6[i]; M.b[i] = g15[i] - g5[i]; M.bL[i] = g25[i] - g8[i]; }
    return M;
}

double Streak(const Grid& H, const std::vector<uint8_t>& m, int w, int h, bool rows) {
    const int lines = rows ? h : w, along = rows ? w : h;
    std::vector<double> means, cnts, inside;
    for (int a = 0; a < lines; a++) {
        double s = 0;
        int c = 0;
        for (int b = 0; b < along; b++) {
            const size_t i = rows ? size_t(a) * w + b : size_t(b) * w + a;
            if (m[i]) { s += H[i]; c++; }
        }
        if (c >= 6) { means.push_back(s / c); cnts.push_back(c); }
    }
    if (means.size() < 4) return 0.0;
    for (size_t i = 0; i < H.size(); i++) if (m[i]) inside.push_back(H[i]);
    return VarOf(means) / std::max(VarOf(inside), 1e-9) - 1.0 / MeanOf(cnts);
}

struct EdgeNumbers {
    size_t n = 0;
    double hard = 0, sharp = 1, su = 0, sv = 0, flat = 0, blotch = 0, blotchL = 0;
    std::vector<double> sobel;
};

EdgeNumbers MeasureEdges(const Grid& L, const std::vector<uint8_t>& m, int w, int h, const EdgeOptions& o) {
    const EdgeMaps M = Maps(L, w, h);
    EdgeNumbers r;
    double sharpSum = 0;
    size_t sharpN = 0, hardN = 0, flatN = 0;
    std::vector<double> b, bL;
    for (size_t i = 0; i < L.size(); i++) {
        if (!m[i]) continue;
        r.n++;
        r.sobel.push_back(M.sob[i]);
        if (o.hard >= 0 && M.sob[i] > o.hard * 255.0) hardN++;
        if (M.span[i] > o.contrast) { sharpSum += M.step3[i] / (M.span[i] / 3.0); sharpN++; }
        if (M.std5[i] < o.flatStd) flatN++;
        b.push_back(M.b[i]);
        bL.push_back(M.bL[i]);
    }
    if (r.n == 0) return r;
    r.hard = double(hardN) / double(r.n);
    r.sharp = sharpN ? sharpSum / double(sharpN) : 1.0;
    r.su = Streak(M.H, m, w, h, true);
    r.sv = Streak(M.H, m, w, h, false);
    r.flat = double(flatN) / double(r.n);
    r.blotch = std::sqrt(VarOf(b));
    r.blotchL = std::sqrt(VarOf(bL));
    return r;
}

// ndi.zoom along rows: order 1 for the luma, order 0 for the mask.
void StretchRows(const Grid& L, const std::vector<uint8_t>& m, int w, int h, double ratio,
                 Grid& Lz, std::vector<uint8_t>& mz, int& hz) {
    hz = int(std::nearbyint(double(h) * ratio));
    hz = std::max(hz, 1);
    Lz.assign(size_t(w) * hz, 0.0);
    mz.assign(size_t(w) * hz, 0);
    const double step = hz > 1 ? double(h - 1) / double(hz - 1) : 0.0;
    for (int y = 0; y < hz; y++) {
        const double c = double(y) * step;
        const int y0 = std::min(int(std::floor(c)), h - 1), y1 = std::min(y0 + 1, h - 1);
        const double f = c - std::floor(c);
        const int yn = std::min(std::max(int(std::floor(c + 0.5)), 0), h - 1);
        for (int x = 0; x < w; x++) {
            Lz[size_t(y) * w + x] = L[size_t(y0) * w + x] * (1.0 - f) + L[size_t(y1) * w + x] * f;
            mz[size_t(y) * w + x] = m[size_t(yn) * w + x];
        }
    }
}

Value Edges(const MeasuredPicture& p, const std::vector<uint8_t>& sel, const EdgeOptions& o) {
    const int w = p.width, h = p.height;
    Grid L(size_t(w) * h);
    for (size_t i = 0; i < L.size(); i++) {
        const uint8_t* q = p.rgba + i * 4;
        L[i] = q[0] * kR + q[1] * kG + q[2] * kB;
    }
    EdgeNumbers r = MeasureEdges(L, Erode(sel, w, h, o.erode), w, h, o);
    if (o.stretch != 1 && r.n > 0) {
        int x0 = w, y0 = h, x1 = -1, y1 = -1;
        for (int y = 0; y < h; y++)
            for (int x = 0; x < w; x++)
                if (sel[size_t(y) * w + x]) { x0 = std::min(x0, x); y0 = std::min(y0, y); x1 = std::max(x1, x); y1 = std::max(y1, y); }
        x0 = std::max(x0 - 12, 0); y0 = std::max(y0 - 12, 0); x1 = std::min(x1 + 13, w); y1 = std::min(y1 + 13, h);
        const int cw = x1 - x0, ch = y1 - y0;
        Grid Lc(size_t(cw) * ch);
        std::vector<uint8_t> mc(size_t(cw) * ch);
        for (int y = 0; y < ch; y++)
            for (int x = 0; x < cw; x++) {
                Lc[size_t(y) * cw + x] = L[size_t(y + y0) * w + x + x0];
                mc[size_t(y) * cw + x] = sel[size_t(y + y0) * w + x + x0];
            }
        Grid Lz;
        std::vector<uint8_t> mz;
        int hz = 0;
        StretchRows(Lc, mc, cw, ch, o.stretch, Lz, mz, hz);
        const EdgeNumbers s = MeasureEdges(Lz, Erode(mz, cw, hz, o.erode), cw, hz, o);
        r.su = s.su; r.sv = s.sv; r.flat = s.flat; r.blotch = s.blotch; r.blotchL = s.blotchL;
    }
    Obj out;
    out.emplace_back("n", Value::MakeNumber(double(r.n)));
    if (r.n == 0) return Value::MakeObject(std::move(out));
    std::vector<double> sob = r.sobel;
    const double p50 = Percentile(sob, 50), p90 = Percentile(sob, 90), p99 = Percentile(sob, 99);
    out.emplace_back("sobel", Value::MakeObject({{"p50", Num(p50 / 255.0)}, {"p90", Num(p90 / 255.0)}, {"p99", Num(p99 / 255.0)},
                                                 {"max", Num(sob.back() / 255.0)}}));
    if (o.hard >= 0) out.emplace_back("hard", Num(r.hard));
    out.emplace_back("sharp", Num(r.sharp));
    out.emplace_back("streakU", Num(r.su));
    out.emplace_back("streakV", Num(r.sv));
    out.emplace_back("flat", Num(r.flat));
    out.emplace_back("blotch", Num(r.blotch / 255.0));
    out.emplace_back("blotchLarge", Num(r.blotchL / 255.0));
    return Value::MakeObject(std::move(out));
}

// ---- request ----------------------------------------------------------------

bool WholeNumber(const Value* v, double lo, double hi, int& out) {
    if (!v) return true;
    if (!v->IsNumber() || v->AsNumber() != std::floor(v->AsNumber()) || v->AsNumber() < lo || v->AsNumber() > hi) return false;
    out = int(v->AsNumber());
    return true;
}

} // namespace

bool MeasurePicture(const std::string& kind, const std::vector<MeasuredPicture>& pictures,
                    const std::string& requestJson, std::string& json, std::string& error) {
    const bool isCompare = kind == "compare";
    if (kind != "stats" && !isCompare && kind != "edges") { error = "measurePicture's kind is stats, compare or edges."; return false; }
    if (pictures.size() < 2) { error = "measurePicture takes the picture, compare's other picture (or none) and the mask pictures."; return false; }
    for (size_t i = 0; i < pictures.size(); i++) {
        const MeasuredPicture& p = pictures[i];
        if (i == 1 && !isCompare) continue;
        if (!p.rgba || p.width < 1 || p.height < 1) { error = "a picture to measure is empty."; return false; }
    }
    const MeasuredPicture& src = pictures[0];
    if (isCompare && (pictures[1].width != src.width || pictures[1].height != src.height)) {
        error = "the pictures are " + std::to_string(src.width) + "x" + std::to_string(src.height) + " and " +
                std::to_string(pictures[1].width) + "x" + std::to_string(pictures[1].height) + "; read them at one size.";
        return false;
    }
    Value req;
    json::ParseError pe;
    if (!json::Parse(requestJson, req, &pe) || !req.IsObject()) { error = "measurePicture's request is a JSON object."; return false; }
    const int w = src.width, h = src.height;
    const Context cx{pictures, w, h};

    std::vector<uint8_t> base(size_t(w) * h, 1);
    if (const Value* m = req.Find("mask"); m && !ApplySelection(*m, cx, base, error)) return false;

    int rows = 0, columns = 0;
    if (!WholeNumber(req.Find("rows"), 1, h, rows)) { error = "rows is a whole number of bands, 1 to the picture's height (" + std::to_string(h) + ")."; return false; }
    if (!WholeNumber(req.Find("columns"), 1, w, columns)) { error = "columns is a whole number of bands, 1 to the picture's width (" + std::to_string(w) + ")."; return false; }
    const double threshold = req.NumberOr("threshold", 0);
    if (!(threshold >= 0 && threshold <= 1)) { error = "threshold is 0 to 1."; return false; }
    EdgeOptions eo;
    if (!WholeNumber(req.Find("erode"), 0, 64, eo.erode)) { error = "erode is a whole number of steps, 0 to 64."; return false; }
    eo.stretch = req.NumberOr("stretch", 1);
    if (!(eo.stretch >= 0.1 && eo.stretch <= 16)) { error = "stretch is 0.1 to 16."; return false; }
    eo.hard = req.NumberOr("hard", -1);
    if (req.Find("hard") && !(eo.hard >= 0 && eo.hard <= 1)) { error = "hard is a Sobel level, 0 to 1."; return false; }
    eo.contrast = req.NumberOr("contrast", 12.0 / 255.0) * 255.0;
    eo.flatStd = req.NumberOr("flatStd", 1.2 / 255.0) * 255.0;
    if (!(eo.contrast >= 0 && eo.contrast <= 255) || !(eo.flatStd >= 0 && eo.flatStd <= 255)) { error = "contrast and flatStd are 0 to 1."; return false; }

    auto measure = [&](const std::vector<uint8_t>& sel, bool whole) -> Value {
        if (kind == "stats") return Stats(src, sel, whole);
        if (isCompare) return Compare(src, pictures[1], sel, threshold);
        return Edges(src, sel, eo);
    };
    const bool whole = !req.Find("mask");
    Value top = measure(base, whole);
    Obj o = top.AsObject();

    auto bands = [&](int count, bool byRows) {
        std::vector<Value> list;
        const int extent = byRows ? h : w;
        for (int i = 0; i < count; i++) {
            const int a = int(std::floor(double(i) * extent / count)), b = int(std::floor(double(i + 1) * extent / count));
            std::vector<uint8_t> sel = base;
            for (int y = 0; y < h; y++)
                for (int x = 0; x < w; x++) {
                    const int t = byRows ? y : x;
                    if (t < a || t >= b) sel[size_t(y) * w + x] = 0;
                }
            Value v = measure(sel, false);
            Obj bo;
            bo.emplace_back(byRows ? "y" : "x", Value::MakeNumber(a));
            bo.emplace_back(byRows ? "height" : "width", Value::MakeNumber(b - a));
            for (auto& kv : v.AsObject()) bo.push_back(kv);
            list.push_back(Value::MakeObject(std::move(bo)));
        }
        return Value::MakeArray(std::move(list));
    };
    if (rows) o.emplace_back("rows", bands(rows, true));
    if (columns) o.emplace_back("columns", bands(columns, false));

    if (const Value* regions = req.Find("regions")) {
        if (!regions->IsArray()) { error = "regions is a list of { name, mask, box, rule }."; return false; }
        Obj named;
        for (const Value& r : regions->AsArray()) {
            const std::string name = r.StringOr("name", "");
            if (name.empty()) { error = "each region has a name."; return false; }
            std::vector<uint8_t> sel = base;
            if (!ApplySelection(r, cx, sel, error)) { error = "region " + name + ": " + error; return false; }
            named.emplace_back(name, measure(sel, false));
        }
        o.emplace_back("regions", Value::MakeObject(std::move(named)));
    }
    o.emplace(o.begin(), "width", Value::MakeNumber(w));
    o.emplace(o.begin() + 1, "height", Value::MakeNumber(h));
    json = json::Stringify(Value::MakeObject(std::move(o)));
    return true;
}

} // namespace magerie
