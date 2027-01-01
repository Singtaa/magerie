#include "platform/windows/Mp4TrackTiming.h"

#include <algorithm>
#include <cstdint>
#include <cstdio>
#include <cstdlib>
#include <cstring>
#include <optional>
#include <vector>

namespace magerie {

namespace {

uint32_t Be32(const uint8_t* p) {
    return ((uint32_t)p[0] << 24) | ((uint32_t)p[1] << 16) | ((uint32_t)p[2] << 8) | (uint32_t)p[3];
}
uint64_t Be64(const uint8_t* p) { return ((uint64_t)Be32(p) << 32) | Be32(p + 4); }

// Calls f(type, payload, payloadSize) for each box in [p, p + n). Stops at
// the first malformed header.
template <typename F>
void ForEachBox(const uint8_t* p, size_t n, F&& f) {
    size_t off = 0;
    while (off + 8 <= n) {
        uint64_t size = Be32(p + off);
        size_t header = 8;
        if (size == 1) {
            if (off + 16 > n) return;
            size = Be64(p + off + 8);
            header = 16;
        } else if (size == 0) {
            size = n - off;
        }
        if (size < header || size > n - off) return;
        f(p + off + 4, p + off + header, (size_t)size - header);
        off += (size_t)size;
    }
}

bool Is(const uint8_t* type, const char* fourcc) { return std::memcmp(type, fourcc, 4) == 0; }

// The timescale field of mvhd / mdhd (same layout up to it).
uint32_t HeaderTimescale(const uint8_t* p, size_t n) {
    if (n < 24) return 0;
    return p[0] == 1 ? Be32(p + 20) : Be32(p + 12);
}

struct Track {
    bool found = false;
    uint32_t timescale = 0;  // mdhd: media time units (the sample rate for AAC)
    bool hasEdit = false;
    int64_t mediaTime = 0;   // first media edit's start, media units
    uint64_t emptyTime = 0;  // the empty edits before it, movie units
    uint64_t presentEnd = 0; // empty edits + that edit's duration, movie units
    bool simpleEdit = true;  // at most one media edit (else the end is not ours to guess)
    int64_t firstTime = 0;   // where the earliest piece lies, media units
};

void ReadEdits(const uint8_t* p, size_t n, Track& t) {
    if (n < 8) return;
    const bool v1 = p[0] == 1;
    const uint32_t count = Be32(p + 4);
    const size_t entry = v1 ? 20 : 12;
    uint64_t empty = 0;
    bool media = false;
    for (uint32_t i = 0; i < count && 8 + (size_t)(i + 1) * entry <= n; i++) {
        const uint8_t* e = p + 8 + (size_t)i * entry;
        const uint64_t dur = v1 ? Be64(e) : Be32(e);
        const int64_t mt = v1 ? (int64_t)Be64(e + 8) : (int64_t)(int32_t)Be32(e + 4);
        if (mt == -1) {
            if (media) { t.simpleEdit = false; break; }
            empty += dur;
            continue;
        }
        if (media) { t.simpleEdit = false; break; }
        media = true;
        t.hasEdit = true;
        t.mediaTime = mt;
        t.emptyTime = empty;
        t.presentEnd = dur > 0 ? empty + dur : 0;
    }
}

// The earliest presentation time among the first pieces of a track (stts +
// ctts), media units. With B-frames the first picture shown sits a frame or
// two into the file: a reordered group is shorter than this looks. nullopt: a
// fragmented file, whose pieces are not listed here.
std::optional<int64_t> FirstPieceTime(const uint8_t* stts, size_t sn, const uint8_t* ctts, size_t cn) {
    if (!stts || sn < 16 || Be32(stts + 4) == 0) return std::nullopt;
    if (!ctts || cn < 16) return 0;
    constexpr int kLook = 64;
    const uint32_t sRuns = Be32(stts + 4), cRuns = Be32(ctts + 4);
    const bool isSigned = ctts[0] == 1;
    uint32_t si = 0, ci = 0, sUsed = 0, cUsed = 0;
    int64_t decode = 0, first = INT64_MAX;
    for (int k = 0; k < kLook; k++) {
        while (ci < cRuns && 16 + (size_t)ci * 8 <= cn && cUsed >= Be32(ctts + 8 + (size_t)ci * 8)) { ci++; cUsed = 0; }
        if (ci >= cRuns || 16 + (size_t)ci * 8 > cn) break;
        const uint32_t raw = Be32(ctts + 12 + (size_t)ci * 8);
        first = std::min(first, decode + (isSigned ? (int64_t)(int32_t)raw : (int64_t)raw));
        cUsed++;
        while (si < sRuns && 16 + (size_t)si * 8 <= sn && sUsed >= Be32(stts + 8 + (size_t)si * 8)) { si++; sUsed = 0; }
        if (si >= sRuns || 16 + (size_t)si * 8 > sn) break;
        decode += Be32(stts + 12 + (size_t)si * 8);
        sUsed++;
    }
    return first == INT64_MAX ? 0 : first;
}

void ReadTrack(const uint8_t* p, size_t n, const char* kind, Track& out) {
    Track t;
    bool wanted = false;
    const uint8_t* stts = nullptr;
    const uint8_t* ctts = nullptr;
    size_t sn = 0, cn = 0;
    ForEachBox(p, n, [&](const uint8_t* type, const uint8_t* q, size_t m) {
        if (Is(type, "edts")) {
            ForEachBox(q, m, [&](const uint8_t* ty, const uint8_t* r, size_t k) {
                if (Is(ty, "elst")) ReadEdits(r, k, t);
            });
        } else if (Is(type, "mdia")) {
            ForEachBox(q, m, [&](const uint8_t* ty, const uint8_t* r, size_t k) {
                if (Is(ty, "mdhd")) t.timescale = HeaderTimescale(r, k);
                else if (Is(ty, "hdlr") && k >= 12 && Is(r + 8, kind)) wanted = true;
                else if (Is(ty, "minf")) ForEachBox(r, k, [&](const uint8_t* tz, const uint8_t* u, size_t j) {
                    if (Is(tz, "stbl")) ForEachBox(u, j, [&](const uint8_t* tw, const uint8_t* v, size_t i) {
                        if (Is(tw, "stts")) { stts = v; sn = i; }
                        else if (Is(tw, "ctts")) { ctts = v; cn = i; }
                    });
                });
            });
        }
    });
    if (!wanted || out.found) return;
    // Unlisted, sound begins at the file's start, and a picture's reordering is
    // what its edit list skips.
    t.firstTime = FirstPieceTime(stts, sn, ctts, cn).value_or(std::strcmp(kind, "vide") == 0 ? t.mediaTime : 0);
    t.found = true;
    out = t;
}

// What a track's edit list skips and delays. One with more than one media
// entry is a cut film: which part a stamp belongs to is not ours to guess.
editlist::Edits EditsOf(const Track& t, uint32_t movieScale) {
    editlist::Edits e;
    if (!t.found || !t.hasEdit || !t.simpleEdit || t.timescale == 0) return e;
    e.skipSec = (double)t.mediaTime / t.timescale;
    e.firstSec = (double)t.firstTime / t.timescale;
    if (movieScale > 0) e.emptySec = (double)t.emptyTime / movieScale;
    return e;
}

// iTunSMPB from an ilst: '----' boxes carry mean / name / data children.
bool ReadItunSmpb(const uint8_t* p, size_t n, std::string& value) {
    bool got = false;
    ForEachBox(p, n, [&](const uint8_t* type, const uint8_t* q, size_t m) {
        if (got || !Is(type, "----")) return;
        std::string name, data;
        ForEachBox(q, m, [&](const uint8_t* ty, const uint8_t* r, size_t k) {
            if (Is(ty, "name") && k >= 4) name.assign((const char*)r + 4, k - 4);
            else if (Is(ty, "data") && k >= 8) data.assign((const char*)r + 8, k - 8);
        });
        if (name == "iTunSMPB") { value = data; got = true; }
    });
    return got;
}

// meta is a FullBox in ISO files and a plain box in QuickTime ones: a plain
// one starts straight with its hdlr child.
bool ReadMeta(const uint8_t* p, size_t n, std::string& value) {
    const size_t skip = (n >= 8 && Is(p + 4, "hdlr")) ? 0 : 4;
    if (n < skip) return false;
    bool got = false;
    ForEachBox(p + skip, n - skip, [&](const uint8_t* type, const uint8_t* q, size_t m) {
        if (!got && Is(type, "ilst")) got = ReadItunSmpb(q, m, value);
    });
    return got;
}

// " 00000000 00000840 00000338 0000000000015888 ..." -> delay, padding, length.
bool ParseItunSmpb(const std::string& s, uint64_t& delay, uint64_t& length) {
    uint64_t v[4] = {};
    const char* c = s.c_str();
    for (int i = 0; i < 4; i++) {
        while (*c == ' ') c++;
        char* end = nullptr;
        v[i] = std::strtoull(c, &end, 16);
        if (end == c) return false;
        c = end;
    }
    delay = v[1];
    length = v[3];
    return true;
}

// The moov box's bytes, wherever it sits among the top-level boxes. Capped so
// a hostile size never allocates the disk.
bool ReadMoov(const std::wstring& path, std::vector<uint8_t>& moov) {
    FILE* f = _wfopen(path.c_str(), L"rb");
    if (!f) return false;
    bool ok = false;
    uint64_t off = 0;
    for (int guard = 0; guard < 4096; guard++) {
        uint8_t h[16];
        if (_fseeki64(f, (long long)off, SEEK_SET) != 0 || std::fread(h, 1, 8, f) != 8) break;
        uint64_t size = Be32(h);
        uint64_t header = 8;
        if (size == 1) {
            if (std::fread(h + 8, 1, 8, f) != 8) break;
            size = Be64(h + 8);
            header = 16;
        }
        if (Is(h + 4, "moov")) {
            if (size == 0) {
                _fseeki64(f, 0, SEEK_END);
                size = (uint64_t)_ftelli64(f) - off;
                _fseeki64(f, (long long)(off + header), SEEK_SET);
            }
            if (size < header || size - header > (64ull << 20)) break;
            moov.resize((size_t)(size - header));
            ok = std::fread(moov.data(), 1, moov.size(), f) == moov.size();
            break;
        }
        if (size < header) break;  // size 0 (to EOF) on a non-moov box: no moov after it
        off += size;
    }
    std::fclose(f);
    return ok;
}

}  // namespace

Mp4AudioTiming ReadMp4AudioTiming(const std::wstring& path) {
    Mp4AudioTiming out;
    std::vector<uint8_t> moov;
    if (!ReadMoov(path, moov)) return out;

    uint32_t movieScale = 0;
    Track track;
    std::string smpb;
    bool hasSmpb = false;
    ForEachBox(moov.data(), moov.size(), [&](const uint8_t* type, const uint8_t* q, size_t m) {
        if (Is(type, "mvhd")) movieScale = HeaderTimescale(q, m);
        else if (Is(type, "trak")) ReadTrack(q, m, "soun", track);
        else if (Is(type, "meta") && !hasSmpb) hasSmpb = ReadMeta(q, m, smpb);
        else if (Is(type, "udta") && !hasSmpb) {
            ForEachBox(q, m, [&](const uint8_t* ty, const uint8_t* r, size_t k) {
                if (!hasSmpb && Is(ty, "meta")) hasSmpb = ReadMeta(r, k, smpb);
            });
        }
    });
    if (!track.found) return out;

    // An edit list that skips the priming wins over the tag. Whether Media
    // Foundation applied it is for whoever reads the timestamps to find out.
    if (track.hasEdit && track.mediaTime > 0) {
        out.edits = EditsOf(track, movieScale);
        if (track.simpleEdit && track.presentEnd > 0 && movieScale > 0) {
            out.endSec = (double)track.presentEnd / movieScale;
        }
        return out;
    }
    uint64_t delay = 0, length = 0;
    if (hasSmpb && track.timescale > 0 && ParseItunSmpb(smpb, delay, length) && length > 0) {
        out.startOffsetSec = (double)delay / track.timescale;
        out.endSec = (double)length / track.timescale;
        out.fromItunSmpb = true;
        return out;
    }
    // An edit list from media 0: no priming signalled, but its end still
    // trims the padding.
    if (track.hasEdit && track.simpleEdit && track.presentEnd > 0 && movieScale > 0) {
        out.endSec = (double)track.presentEnd / movieScale;
    }
    return out;
}

editlist::Edits ReadMp4PictureEdits(const std::wstring& path) {
    std::vector<uint8_t> moov;
    if (!ReadMoov(path, moov)) return {};
    uint32_t movieScale = 0;
    Track track;
    ForEachBox(moov.data(), moov.size(), [&](const uint8_t* type, const uint8_t* q, size_t m) {
        if (Is(type, "mvhd")) movieScale = HeaderTimescale(q, m);
        else if (Is(type, "trak")) ReadTrack(q, m, "vide", track);
    });
    return EditsOf(track, movieScale);
}

}  // namespace magerie
