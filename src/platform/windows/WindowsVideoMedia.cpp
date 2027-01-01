// WindowsVideoMedia.cpp - Media Foundation reads: probe, decode, thumbnails,
// the filmstrip, the sequential frame reader and the MF worker count. Split
// out of WindowsVideoEngine.cpp (#819 item 6).

#include "platform/windows/WindowsVideoInternal.h"
#include "runtime/TestConfig.h"
#include "video/FrameReadLimit.h"

#include <unordered_set>

namespace magerie {
namespace winvideo {

bool FileExistsW(const std::wstring& wpath) {
    DWORD attrs = GetFileAttributesW(wpath.c_str());
    return attrs != INVALID_FILE_ATTRIBUTES && !(attrs & FILE_ATTRIBUTE_DIRECTORY);
}

// A path past MAX_PATH arrives in the \\?\ form (OsWidePath, #952). The
// MF*FromURL calls parse their argument as a URL, so such a path opens through
// a byte stream instead: MFCreateFile is CreateFileW underneath, which takes
// the form, and the stream carries the file name the source resolver and the
// sink writer pick the container by. A short path keeps the URL call as is.
static bool IsLongForm(const std::wstring& wpath) {
    return wpath.rfind(L"\\\\?\\", 0) == 0;
}

HRESULT OpenSourceReader(const std::wstring& wpath, IMFAttributes* attrs, IMFSourceReader** out) {
    if (!IsLongForm(wpath)) return MFCreateSourceReaderFromURL(wpath.c_str(), attrs, out);
    ComPtr<IMFByteStream> stream;
    HRESULT hr = MFCreateFile(MF_ACCESSMODE_READ, MF_OPENMODE_FAIL_IF_NOT_EXIST, MF_FILEFLAGS_NONE,
                              wpath.c_str(), &stream);
    if (FAILED(hr)) return hr;
    return MFCreateSourceReaderFromByteStream(stream.Get(), attrs, out);
}

HRESULT OpenSinkWriter(const std::wstring& wpath, IMFAttributes* attrs, IMFSinkWriter** out) {
    if (!IsLongForm(wpath)) return MFCreateSinkWriterFromURL(wpath.c_str(), nullptr, attrs, out);
    ComPtr<IMFByteStream> stream;
    HRESULT hr = MFCreateFile(MF_ACCESSMODE_WRITE, MF_OPENMODE_DELETE_IF_EXIST, MF_FILEFLAGS_NONE,
                              wpath.c_str(), &stream);
    if (FAILED(hr)) return hr;
    // With a byte stream the URL only names the container, by its extension.
    const std::wstring name = wpath.substr(wpath.find_last_of(L"\\/") + 1);
    return MFCreateSinkWriterFromURL(name.c_str(), stream.Get(), attrs, out);
}

void MakeParentDirs(const std::string& utf8Path) {
    const size_t cut = utf8Path.find_last_of("/\\");
    if (cut == std::string::npos || cut == 0) return;
    std::error_code ec;
    std::filesystem::create_directories(OsFsPath(utf8Path.substr(0, cut)), ec);
}

std::string Narrow(const std::wstring& wide) {
    if (wide.empty()) return std::string();
    int n = WideCharToMultiByte(CP_UTF8, 0, wide.data(), (int)wide.size(), nullptr, 0, nullptr, nullptr);
    std::string s(n, '\0');
    WideCharToMultiByte(CP_UTF8, 0, wide.data(), (int)wide.size(), s.data(), n, nullptr, nullptr);
    return s;
}

namespace {

std::string FourCCFromSubtype(const GUID& sub) {
    static const uint8_t kBaseTail[8] = {0x80, 0x00, 0x00, 0xAA, 0x00, 0x38, 0x9B, 0x71};
    if (sub.Data2 != 0x0000 || sub.Data3 != 0x0010) return "";
    if (std::memcmp(sub.Data4, kBaseTail, 8) != 0) return "";
    char c[5] = {
        (char)(sub.Data1 & 0xFF), (char)((sub.Data1 >> 8) & 0xFF),
        (char)((sub.Data1 >> 16) & 0xFF), (char)((sub.Data1 >> 24) & 0xFF), 0,
    };
    for (int i = 0; i < 4; i++) if (c[i] < 32 || c[i] > 126) { c[i] = 0; break; }
    std::string fourcc(c);
    // Report the container sample-entry FourCC that AVFoundation returns (the
    // probe contract + tests expect these), not MF's codec-GUID FourCC.
    if (fourcc == "H264") return "avc1";
    if (fourcc == "HEVC" || fourcc == "HEV1" || fourcc == "hev1") return "hvc1";
    return fourcc;
}

// ── Duration (shared by probe / filmstrip / audio peaks / proxy) ─────────

// Presentation duration attribute in seconds; 0 when absent or zero.
static double ReadPresentationDurationSec(IMFSourceReader* reader) {
    double sec = 0.0;
    PROPVARIANT durVar;
    PropVariantInit(&durVar);
    if (SUCCEEDED(reader->GetPresentationAttribute(
            (DWORD)MF_SOURCE_READER_MEDIASOURCE, MF_PD_DURATION, &durVar))) {
        if (durVar.vt == VT_UI8)      sec = (double)durVar.uhVal.QuadPart / 1e7;
        else if (durVar.vt == VT_I8)  sec = (double)durVar.hVal.QuadPart / 1e7;
    }
    PropVariantClear(&durVar);
    return sec;
}

std::atomic<int> g_durationScanFailuresForTests{0};

// TEST ONLY (#901): one armed failure, taken.
bool TakeDurationScanFailureForTests() {
    int n = g_durationScanFailuresForTests.load();
    while (n > 0 && !g_durationScanFailuresForTests.compare_exchange_weak(n, n - 1)) {}
    return n > 0;
}

// Fragmented MP4 (moof/mvex boxes — OBS-style live muxes, DASH downloads) can
// carry an mvhd duration of 0 with no sidx/mfra index; MF_PD_DURATION then
// reports 0 even though the streams decode fine. AVFoundation derives the real
// duration for these, so a 0 here is a Mac-parity gap that made such files
// import as zero-length clips. Fallback: a decode-free demux scan of the first
// video (else first audio) stream for the last sample's end time. No
// SetCurrentMediaType is applied, so samples arrive compressed — the scan is
// demux + disk I/O only (a 57 MB 20 s source scans in well under a second on
// the probe worker).
// nullopt: the scan failed (open or a read), so the answer must not be cached
// (#901). 0: no stream to scan.
static std::optional<double> ScanContainerDurationSec(const std::wstring& wpath) {
    auto failed = [&](const char* step, HRESULT hr) -> std::optional<double> {
        std::cerr << "[video] duration scan: " << step << " failed for " << Narrow(wpath) << ": hr=0x"
                  << std::hex << (unsigned long)hr << std::dec << "\n";
        return std::nullopt;
    };
    ComPtr<IMFSourceReader> r;
    if (TakeDurationScanFailureForTests()) return failed("open (test)", E_FAIL);
    const HRESULT hr = OpenSourceReader(wpath, nullptr, &r);
    if (FAILED(hr) || !r) return failed("open", hr);
    r->SetStreamSelection((DWORD)MF_SOURCE_READER_ALL_STREAMS, FALSE);
    DWORD stream = (DWORD)MF_SOURCE_READER_FIRST_VIDEO_STREAM;
    if (FAILED(r->SetStreamSelection(stream, TRUE))) {
        stream = (DWORD)MF_SOURCE_READER_FIRST_AUDIO_STREAM;
        if (FAILED(r->SetStreamSelection(stream, TRUE))) return 0.0;
    }
    double maxEndSec = 0.0;
    std::optional<double> firstStampSec;
    // Runaway guard: a 3 h 60 fps stream is ~650k samples; 10M covers any sane file.
    for (int i = 0; i < 10000000; i++) {
        DWORD actual = 0, flags = 0;
        LONGLONG ts = 0;
        ComPtr<IMFSample> s;
        const HRESULT read = r->ReadSample(stream, 0, &actual, &flags, &ts, &s);
        if (FAILED(read)) return failed("read", read);
        if (flags & MF_SOURCE_READERF_ERROR) return failed("read", E_FAIL);
        if (s) {
            double end = (double)ts / 1e7;
            if (!firstStampSec) firstStampSec = end;
            LONGLONG dur = 0;
            if (SUCCEEDED(s->GetSampleDuration(&dur)) && dur > 0) end += (double)dur / 1e7;
            if (end > maxEndSec) maxEndSec = end;
        }
        if (flags & MF_SOURCE_READERF_ENDOFSTREAM) break;
    }
    if (!firstStampSec) return maxEndSec;
    const editlist::Edits edits = stream == (DWORD)MF_SOURCE_READER_FIRST_VIDEO_STREAM
        ? ReadMp4PictureEdits(wpath) : ReadMp4AudioTiming(wpath).edits;
    return std::max(0.0, maxEndSec - editlist::StampOffsetSec(*firstStampSec, edits).value_or(0.0));
}

}  // namespace

// What a per-file cache is keyed by, beside the path: an answer holds while the
// file's size and time do.
using FileVersion = std::pair<uint64_t, uint64_t>;

static std::optional<FileVersion> VersionOf(const std::wstring& wpath) {
    WIN32_FILE_ATTRIBUTE_DATA fad{};
    if (!GetFileAttributesExW(wpath.c_str(), GetFileExInfoStandard, &fad)) return std::nullopt;
    return FileVersion(((uint64_t)fad.nFileSizeHigh << 32) | fad.nFileSizeLow,
                       ((uint64_t)fad.ftLastWriteTime.dwHighDateTime << 32) | fad.ftLastWriteTime.dwLowDateTime);
}

// Attribute first; scan fallback when it reports 0. The scan is a full-file
// demux pass, and up to four consumers ask per import (probe, filmstrip,
// audio peaks, proxy progress) — cache it by (path, size, mtime), the same
// key shape as the audio-peaks cache, so a big unindexed file is scanned
// once per file version. Mutex-guarded: probe/filmstrip/peaks run on
// different worker threads. A failed scan answers 0 uncached (#901).
double ReadDurationSecWithFallback(IMFSourceReader* reader, const std::wstring& wpath) {
    double sec = ReadPresentationDurationSec(reader);
    if (sec > 0) return sec;

    const std::optional<FileVersion> version = VersionOf(wpath);
    static std::mutex s_scanCacheMtx;
    static std::unordered_map<std::wstring, std::pair<FileVersion, double>> s_scanCache;
    if (version) {
        std::lock_guard<std::mutex> lk(s_scanCacheMtx);
        auto it = s_scanCache.find(wpath);
        if (it != s_scanCache.end() && it->second.first == *version) return it->second.second;
    }
    const std::optional<double> scanned = ScanContainerDurationSec(wpath);
    if (!scanned) return 0.0;
    if (version) {
        std::lock_guard<std::mutex> lk(s_scanCacheMtx);
        s_scanCache[wpath] = { *version, *scanned };
    }
    return *scanned;
}

void SetDurationScanFailuresForTests(int n) {
    g_durationScanFailuresForTests.store(n);
}

// ── Probe (W1) ───────────────────────────────────────────────────────────
VideoSourceInfo ProbeSync(const std::string& path) {
    VideoSourceInfo info;
    std::wstring wpath = OsWidePath(path);
    if (wpath.empty() || !FileExistsW(wpath)) {
        info.error = "file not found";
        return info;
    }

    ComMtaScope com;

    ComPtr<IMFSourceReader> reader;
    HRESULT hr = OpenSourceReader(wpath, nullptr, &reader);
    if (FAILED(hr) || !reader) {
        info.error = "cannot open media";
        return info;
    }

    info.duration = ReadDurationSecWithFallback(reader.Get(), wpath);

    ComPtr<IMFMediaType> videoType;
    bool hasVideo = SUCCEEDED(reader->GetNativeMediaType(
        (DWORD)MF_SOURCE_READER_FIRST_VIDEO_STREAM, 0, &videoType)) && videoType;

    ComPtr<IMFMediaType> audioType;
    info.hasAudio = SUCCEEDED(reader->GetNativeMediaType(
        (DWORD)MF_SOURCE_READER_FIRST_AUDIO_STREAM, 0, &audioType)) && audioType;

    if (hasVideo) {
        UINT32 w = 0, h = 0;
        if (SUCCEEDED(MFGetAttributeSize(videoType.Get(), MF_MT_FRAME_SIZE, &w, &h))) {
            info.width = (int)w;
            info.height = (int)h;
        }
        UINT32 num = 0, den = 0;
        if (SUCCEEDED(MFGetAttributeRatio(videoType.Get(), MF_MT_FRAME_RATE, &num, &den)) && den != 0) {
            info.fps = (double)num / (double)den;
        }
        UINT32 rot = 0;
        if (SUCCEEDED(videoType->GetUINT32(MF_MT_VIDEO_ROTATION, &rot))) {
            info.rotation = (int)(rot % 360);
        }
        GUID sub = GUID_NULL;
        if (SUCCEEDED(videoType->GetGUID(MF_MT_SUBTYPE, &sub))) {
            info.codec = FourCCFromSubtype(sub);
        }
        info.ok = true;
        return info;
    }

    if (info.hasAudio) {
        info.width = 0;
        info.height = 0;
        info.fps = 0;
        // An iTunSMPB file's length is its real audio; MF's duration still
        // counts the priming and padding, which would loop as silence.
        const Mp4AudioTiming timing = ReadMp4AudioTiming(wpath);
        if (timing.fromItunSmpb) info.duration = timing.endSec;
        info.ok = true;
        return info;
    }

    info.error = "no video or audio track";
    return info;
}

// ── Frame geometry / rotation (shared by thumbnail + playback) ───────────

// Rotate a top-down 4-byte-per-pixel image clockwise by 0/90/180/270 degrees,
// updating w/h. Byte-order agnostic (moves whole pixels), so it serves both
// RGBA (thumbnail) and BGRA (playback). Direction for 90/270 is unverified
// against a rotated fixture (all fixtures are rotation 0); 0/180 are exact.
std::vector<uint8_t> Rotate4(const std::vector<uint8_t>& src, int& w, int& h, int rotation) {
    if (rotation == 0 || rotation == 360 || src.empty()) return src;
    const int sw = w, sh = h;
    std::vector<uint8_t> out((size_t)sw * sh * 4);
    auto sample = [&](int x, int y) -> const uint8_t* { return &src[((size_t)y * sw + x) * 4]; };
    if (rotation == 180) {
        for (int y = 0; y < sh; y++)
            for (int x = 0; x < sw; x++) {
                const uint8_t* p = sample(x, y);
                uint8_t* o = &out[((size_t)(sh - 1 - y) * sw + (sw - 1 - x)) * 4];
                o[0] = p[0]; o[1] = p[1]; o[2] = p[2]; o[3] = p[3];
            }
        return out;
    }
    const int dw = sh, dh = sw;
    for (int y = 0; y < sh; y++) {
        for (int x = 0; x < sw; x++) {
            const uint8_t* p = sample(x, y);
            int dx, dy;
            if (rotation == 90) { dx = sh - 1 - y; dy = x; }
            else                { dx = y;          dy = sw - 1 - x; }
            uint8_t* o = &out[((size_t)dy * dw + dx) * 4];
            o[0] = p[0]; o[1] = p[1]; o[2] = p[2]; o[3] = p[3];
        }
    }
    w = dw; h = dh;
    return out;
}

// Box-average resample of a top-down RGBA image to exactly (dw,dh). Correct for
// downscaling (dw<=sw, dh<=sh); degrades to nearest-sample for upscales (each
// dest maps to a >=1-px source box). Shared by DownscaleRGBA (thumbnails) and
// FilmstripSync (per-tile height cap).
std::vector<uint8_t> ResampleBoxRGBA(const std::vector<uint8_t>& src, int sw, int sh,
                                     int dw, int dh) {
    std::vector<uint8_t> out((size_t)dw * dh * 4);
    for (int dy = 0; dy < dh; dy++) {
        int y0 = (int)((int64_t)dy * sh / dh);
        int y1 = std::max(y0 + 1, (int)((int64_t)(dy + 1) * sh / dh));
        y1 = std::min(y1, sh);
        for (int dx = 0; dx < dw; dx++) {
            int x0 = (int)((int64_t)dx * sw / dw);
            int x1 = std::max(x0 + 1, (int)((int64_t)(dx + 1) * sw / dw));
            x1 = std::min(x1, sw);
            uint32_t r = 0, g = 0, b = 0, a = 0, n = 0;
            for (int y = y0; y < y1; y++)
                for (int x = x0; x < x1; x++) {
                    const uint8_t* p = &src[((size_t)y * sw + x) * 4];
                    r += p[0]; g += p[1]; b += p[2]; a += p[3]; n++;
                }
            uint8_t* o = &out[((size_t)dy * dw + dx) * 4];
            if (n == 0) { o[0] = o[1] = o[2] = 0; o[3] = 255; continue; }
            o[0] = (uint8_t)(r / n);
            o[1] = (uint8_t)(g / n);
            o[2] = (uint8_t)(b / n);
            o[3] = (uint8_t)(a / n);
        }
    }
    return out;
}

// Bilinear resample of a top-down 4-channel image to exactly (dw,dh). Correct
// for upscales and mild downscales; heavy downscales should use
// ResampleBoxRGBA (area-correct, no shimmer). Channel-order agnostic
// (RGBA/BGRA - all four channels interpolate independently). #418 playback
// scale quality: used by BlitFit's magnify path.
std::vector<uint8_t> ResampleBilinear4(const std::vector<uint8_t>& src, int sw, int sh,
                                       int dw, int dh) {
    std::vector<uint8_t> out((size_t)dw * dh * 4);
    for (int dy = 0; dy < dh; dy++) {
        double sy = ((dy + 0.5) * sh / (double)dh) - 0.5;
        sy = sy < 0 ? 0 : (sy > sh - 1 ? sh - 1 : sy);
        const int y0 = (int)sy;
        const int y1 = std::min(y0 + 1, sh - 1);
        const double fy = sy - y0;
        for (int dx = 0; dx < dw; dx++) {
            double sx = ((dx + 0.5) * sw / (double)dw) - 0.5;
            sx = sx < 0 ? 0 : (sx > sw - 1 ? sw - 1 : sx);
            const int x0 = (int)sx;
            const int x1 = std::min(x0 + 1, sw - 1);
            const double fx = sx - x0;
            const double w00 = (1 - fx) * (1 - fy), w10 = fx * (1 - fy);
            const double w01 = (1 - fx) * fy,       w11 = fx * fy;
            const uint8_t* p00 = &src[((size_t)y0 * sw + x0) * 4];
            const uint8_t* p10 = &src[((size_t)y0 * sw + x1) * 4];
            const uint8_t* p01 = &src[((size_t)y1 * sw + x0) * 4];
            const uint8_t* p11 = &src[((size_t)y1 * sw + x1) * 4];
            uint8_t* o = &out[((size_t)dy * dw + dx) * 4];
            for (int c = 0; c < 4; c++)
                o[c] = (uint8_t)(p00[c] * w00 + p10[c] * w10 + p01[c] * w01 + p11[c] * w11 + 0.5);
        }
    }
    return out;
}

namespace {

std::vector<uint8_t> DownscaleRGBA(const std::vector<uint8_t>& src, int sw, int sh,
                                   int maxDim, int& outW, int& outH) {
    outW = sw;
    outH = sh;
    if (maxDim > 0 && (sw > maxDim || sh > maxDim)) {
        double scale = (double)maxDim / (double)std::max(sw, sh);
        outW = std::max(1, (int)std::llround(sw * scale));
        outH = std::max(1, (int)std::llround(sh * scale));
    }
    if (outW == sw && outH == sh) return src;
    return ResampleBoxRGBA(src, sw, sh, outW, outH);
}

bool ReadRgb32Geometry(IMFMediaType* type, int& w, int& h, LONG& stride) {
    UINT32 uw = 0, uh = 0;
    if (FAILED(MFGetAttributeSize(type, MF_MT_FRAME_SIZE, &uw, &uh)) || uw == 0 || uh == 0) {
        return false;
    }
    w = (int)uw;
    h = (int)uh;
    UINT32 rawStride = 0;
    if (SUCCEEDED(type->GetUINT32(MF_MT_DEFAULT_STRIDE, &rawStride))) {
        stride = (LONG)(INT32)rawStride;
    } else {
        stride = (LONG)w * 4;
    }
    return true;
}

}  // namespace

// Create an RGB32 SourceReader for `path` (advanced video processing on, only
// the first video stream selected). Returns rotation via out param. nullptr on
// failure. Caller must be on an MTA COM thread.
// Process-wide D3D11 device manager for MF source readers. DXVA-capable
// decoder MFTs are D3D11-aware and only engage when the reader carries a
// device manager (MF_SOURCE_READER_D3D_MANAGER) — HARDWARE_TRANSFORMS alone
// merely allows hardware MFTs in enumeration, so before this the H.264 decode
// + the NV12->RGB32 conversion both ran on the CPU and un-proxied 1080p60
// playback dropped ~1 in 4 frames (proxied clips were small enough to hide
// it). This is a DEDICATED device, never the renderer's: MF's decoder/VP MFTs
// call it from their own worker threads, so it needs only its own multithread
// protection and can never contend with D2D (the #308/#417 lesson stays
// intact — the decode threads still touch no renderer state).
// Leaked raw pointer on purpose (static COM singleton doctrine: a static
// ComPtr's atexit Release races DLL unload).
IMFDXGIDeviceManager* GetVideoDxgiManager() {
    // Diagnostic kill-switch: force software decode to A/B DXVA on a given
    // machine.
    static const bool s_disabled = []() { const char* e = std::getenv("MAGERIE_NO_DXVA"); return e && *e; }();
    if (s_disabled) return nullptr;

    // Mutex-guarded holder instead of a one-shot static: a GPU reset (TDR,
    // driver update mid-session) removes the device, and without recovery
    // every reader created afterwards would silently produce nothing until an
    // app restart. On device-loss the next caller recreates the device and
    // ResetDevice()s the SAME manager; readers created from then on are
    // healthy (live sessions heal on their next SetDescriptor / reopen).
    // Manager + devices are leaked on purpose (static COM singleton doctrine:
    // a static ComPtr's atexit Release races DLL unload; the removed device
    // is also leaked rather than released under MF's feet — rare event).
    static std::mutex s_mtx;
    static IMFDXGIDeviceManager* s_mgr = nullptr;
    static UINT s_token = 0;
    static ID3D11Device* s_dev = nullptr;
    static bool s_neverCreated = false;   // no HW device on this machine: don't retry per reader

    // --light stays off the graphics card: video decodes in software.
    if (magerie::g_testConfig.light) return nullptr;
    std::lock_guard<std::mutex> lk(s_mtx);
    if (s_neverCreated) return nullptr;
    if (s_dev && s_dev->GetDeviceRemovedReason() != S_OK) s_dev = nullptr;   // lost: recreate below
    if (s_mgr && s_dev) return s_mgr;

    Microsoft::WRL::ComPtr<ID3D11Device> dev;
    const UINT flags = D3D11_CREATE_DEVICE_VIDEO_SUPPORT | D3D11_CREATE_DEVICE_BGRA_SUPPORT;
    if (FAILED(D3D11CreateDevice(nullptr, D3D_DRIVER_TYPE_HARDWARE, nullptr, flags,
                                 nullptr, 0, D3D11_SDK_VERSION, &dev, nullptr, nullptr)) || !dev) {
        // First-ever failure = no capable device: permanent SW decode. A
        // failure during device-loss recovery retries on the next caller.
        if (!s_mgr) s_neverCreated = true;
        return nullptr;
    }
    // MF's decoder/VP MFTs use the device from their own worker threads.
    Microsoft::WRL::ComPtr<ID3D11DeviceContext> ctx;
    dev->GetImmediateContext(&ctx);
    Microsoft::WRL::ComPtr<ID3D11Multithread> mt;
    if (ctx && SUCCEEDED(ctx.As(&mt)) && mt) mt->SetMultithreadProtected(TRUE);
    if (!s_mgr) {
        if (FAILED(MFCreateDXGIDeviceManager(&s_token, &s_mgr)) || !s_mgr) {
            s_mgr = nullptr;
            s_neverCreated = true;
            return nullptr;
        }
    }
    if (FAILED(s_mgr->ResetDevice(dev.Get(), s_token))) return nullptr;   // retry next caller
    s_dev = dev.Detach();
    return s_mgr;
}

ComPtr<ID3D11Device> GetVideoD3DDevice() {
    IMFDXGIDeviceManager* mgr = GetVideoDxgiManager();
    HANDLE h = nullptr;
    if (!mgr || FAILED(mgr->OpenDeviceHandle(&h))) return nullptr;
    ComPtr<ID3D11Device> dev;
    mgr->GetVideoService(h, IID_PPV_ARGS(&dev));
    mgr->CloseDeviceHandle(h);
    return dev;
}

// `targetW/targetH` (optional): cap the DECODED frame size — the video
// processor then scales during the NV12->RGB32 convert, which is far cheaper
// than converting full-res and box-filtering on the compose thread (measured
// ~11.6 ms/frame BlitFit + oversized convert for a 1080p source in a 720p
// raster; the capped path blits ~1:1). 0 = native size. Never upscales; falls
// back to native if the sized type is rejected.
// `allowDxva`: attach the D3D manager so the DXVA HW decoder + GPU video
// processor engage. Only BuildClipDecoders opts in, and only for sources
// large enough to matter (see the size gate there) — tiny streams decode
// fine on CPU and HW decoders misbehave below their minimum resolutions
// (the 64x48 pixel-e2e fixtures came back wrong under DXVA on real
// hardware), so small sources keep the byte-stable software path.
// Turn off frame-rate conversion in the video processor the source reader put
// on its video stream (the NV12 -> RGB32 conversion), so each decoded sample
// comes out with its own time and duration. With it on, a variable-rate file
// (a timelapse bake holds one sample per state, #766 P2-2) was re-timed onto a
// uniform grid at its average rate: a 5-state 2 s bake read as 5 frames 0.4 s
// apart with the blank first state dropped. A constant-rate source reads the
// same either way. Call after SetCurrentMediaType.
void DisableReaderVideoProcessorFrc(IMFSourceReader* reader) {
    ComPtr<IMFSourceReaderEx> ex;
    if (FAILED(reader->QueryInterface(IID_PPV_ARGS(&ex)))) return;
    for (DWORD i = 0;; i++) {
        GUID category = GUID_NULL;
        ComPtr<IMFTransform> transform;
        if (FAILED(ex->GetTransformForStream((DWORD)MF_SOURCE_READER_FIRST_VIDEO_STREAM, i, &category, &transform))) return;
        ComPtr<IMFAttributes> attrs;
        if (category == MFT_CATEGORY_VIDEO_PROCESSOR && SUCCEEDED(transform->GetAttributes(&attrs)) && attrs) {
            attrs->SetUINT32(MF_XVP_DISABLE_FRC, TRUE);
        }
    }
}

VideoReader CreateRgb32VideoReader(const std::wstring& wpath, int& rotationOut,
                                   int targetW, int targetH, bool allowDxva) {
    rotationOut = 0;
    // HARDWARE_TRANSFORMS + the D3D manager unlock the DXVA HW decoder MFT
    // (#418 perf): playback + the per-clip session decode threads stop pegging
    // the CPU on software H.264, which is what made dropping a clip onto the
    // Timeline lag the UI. Advanced video processing stays on for the
    // NV12 -> RGB32 conversion + scaling (GPU video processor with the manager).
    ComPtr<IMFAttributes> attrs;
    if (SUCCEEDED(MFCreateAttributes(&attrs, 3))) {
        attrs->SetUINT32(MF_SOURCE_READER_ENABLE_ADVANCED_VIDEO_PROCESSING, TRUE);
        attrs->SetUINT32(MF_READWRITE_ENABLE_HARDWARE_TRANSFORMS, TRUE);
        if (allowDxva) {
            if (IMFDXGIDeviceManager* mgr = GetVideoDxgiManager()) {
                attrs->SetUnknown(MF_SOURCE_READER_D3D_MANAGER, mgr);
            }
        }
    }
    VideoReader out;
    ComPtr<IMFSourceReader>& reader = out.reader;
    if (FAILED(OpenSourceReader(wpath, attrs.Get(), &reader)) || !reader) return {};
    reader->SetStreamSelection((DWORD)MF_SOURCE_READER_ALL_STREAMS, FALSE);
    reader->SetStreamSelection((DWORD)MF_SOURCE_READER_FIRST_VIDEO_STREAM, TRUE);
    UINT32 nativeW = 0, nativeH = 0;
    {
        ComPtr<IMFMediaType> nativeType;
        if (SUCCEEDED(reader->GetNativeMediaType(
                (DWORD)MF_SOURCE_READER_FIRST_VIDEO_STREAM, 0, &nativeType)) && nativeType) {
            UINT32 rot = 0;
            if (SUCCEEDED(nativeType->GetUINT32(MF_MT_VIDEO_ROTATION, &rot))) rotationOut = (int)(rot % 360);
            MFGetAttributeSize(nativeType.Get(), MF_MT_FRAME_SIZE, &nativeW, &nativeH);
        }
    }
    auto makeRgbType = [](UINT32 w, UINT32 h) -> ComPtr<IMFMediaType> {
        ComPtr<IMFMediaType> t;
        if (FAILED(MFCreateMediaType(&t))) return nullptr;
        t->SetGUID(MF_MT_MAJOR_TYPE, MFMediaType_Video);
        t->SetGUID(MF_MT_SUBTYPE, MFVideoFormat_RGB32);
        if (w > 0 && h > 0) MFSetAttributeSize(t.Get(), MF_MT_FRAME_SIZE, w, h);
        return t;
    };
    if (targetW > 1 && targetH > 1 && nativeW > 0 && nativeH > 0 &&
        ((UINT32)targetW < nativeW || (UINT32)targetH < nativeH)) {
        ComPtr<IMFMediaType> sized = makeRgbType((UINT32)targetW & ~1u, (UINT32)targetH & ~1u);
        if (sized && SUCCEEDED(reader->SetCurrentMediaType(
                (DWORD)MF_SOURCE_READER_FIRST_VIDEO_STREAM, nullptr, sized.Get()))) {
            DisableReaderVideoProcessorFrc(reader.Get());
            out.LearnStamps(wpath);
            return out;
        }
        // Sized type rejected by this source's chain: fall through to native.
    }
    ComPtr<IMFMediaType> rgbType = makeRgbType(0, 0);
    if (!rgbType || FAILED(reader->SetCurrentMediaType(
            (DWORD)MF_SOURCE_READER_FIRST_VIDEO_STREAM, nullptr, rgbType.Get()))) {
        return {};
    }
    DisableReaderVideoProcessorFrc(reader.Get());
    out.LearnStamps(wpath);
    return out;
}

// Probe a file's native video geometry + rotation cheaply (no decoder is
// configured on this throwaway reader). Feeds the decode-size cap + DXVA gate
// decisions that must be made BEFORE the real reader is created.
bool ProbeNativeVideoSize(const std::wstring& wpath, UINT32& w, UINT32& h, int& rotation) {
    w = h = 0; rotation = 0;
    ComPtr<IMFSourceReader> pr;
    if (FAILED(OpenSourceReader(wpath, nullptr, &pr)) || !pr) return false;
    ComPtr<IMFMediaType> nt;
    if (FAILED(pr->GetNativeMediaType((DWORD)MF_SOURCE_READER_FIRST_VIDEO_STREAM, 0, &nt)) || !nt) return false;
    MFGetAttributeSize(nt.Get(), MF_MT_FRAME_SIZE, &w, &h);
    UINT32 rot = 0;
    if (SUCCEEDED(nt->GetUINT32(MF_MT_VIDEO_ROTATION, &rot))) rotation = (int)(rot % 360);
    return w > 0 && h > 0;
}

// One line per file and subject: a film is opened again for every tile, cursor
// and thumbnail.
static bool FirstToSay(const std::string& path, const char* what) {
    static std::mutex s_mtx;
    static std::unordered_set<std::string> s_said;
    std::lock_guard<std::mutex> lk(s_mtx);
    return s_said.insert(std::string(what) + "|" + path).second;
}

void LogUnknownStamps(const std::string& path, const char* track, double firstStampSec, const editlist::Edits& e) {
    if (!FirstToSay(path, track)) return;
    fprintf(stderr, "[video] %s: the %s starts at %.4f s, which fits nothing its edit list says (skips %.4f s, "
                    "delays %.4f s, first piece at %.4f s); its times stay as they are\n",
            path.c_str(), track, firstStampSec, e.skipSec, e.emptySec, e.firstSec);
}

// One read at the reader's position, its time as Media Foundation stamps it
// less what LearnStamps found.
ComPtr<IMFSample> VideoReader::Read(double& ptsSec) {
    readError = S_OK;
    for (int guard = 0; guard < 64; guard++) {
        ComPtr<IMFSample> sample;
        DWORD actualStream = 0, flags = 0;
        LONGLONG ts = 0;
        readError = reader->ReadSample((DWORD)MF_SOURCE_READER_FIRST_VIDEO_STREAM, 0,
                                       &actualStream, &flags, &ts, &sample);
        if (FAILED(readError)) {
            if (FirstToSay(path, "read error")) {
                fprintf(stderr, "[video] %s: a picture could not be read (0x%08lX)\n", path.c_str(), (unsigned long)readError);
            }
            return nullptr;
        }
        if (flags & MF_SOURCE_READERF_ENDOFSTREAM) {
            if (!gavePicture && FirstToSay(path, "no picture")) {
                fprintf(stderr, "[video] %s: Windows reached the end without giving a picture\n", path.c_str());
            }
            return nullptr;
        }
        if (!sample) continue;   // a stream tick: a gap
        gavePicture = true;
        if (stampOffsetSec > 0) {
            ts -= std::llround(stampOffsetSec * 1e7);
            sample->SetSampleTime(ts);
        }
        ptsSec = (double)ts / 1e7;
        return sample;
    }
    readError = E_UNEXPECTED;   // ticks alone
    return nullptr;
}

// By version of the file: every thumbnail, filmstrip and decode cursor opens a
// reader of its own, and the answer is the file's.
void VideoReader::LearnStamps(const std::wstring& wpath) {
    path = Narrow(wpath);
    static std::mutex s_mtx;
    static std::unordered_map<std::wstring, std::pair<FileVersion, double>> s_known;
    const std::optional<FileVersion> version = VersionOf(wpath);
    if (version) {
        std::lock_guard<std::mutex> lk(s_mtx);
        const auto it = s_known.find(wpath);
        if (it != s_known.end() && it->second.first == *version) {
            stampOffsetSec = it->second.second;
            return;
        }
    }
    const editlist::Edits edits = ReadMp4PictureEdits(wpath);
    if (edits.skipSec > 0) {
        first = Read(firstPts);
        if (!first) return;   // the caller's own read fails again
        const std::optional<double> off = editlist::StampOffsetSec(firstPts, edits);
        if (!off) LogUnknownStamps(path, "picture", firstPts, edits);
        stampOffsetSec = off.value_or(0.0);
        if (stampOffsetSec > 0) {
            firstPts -= stampOffsetSec;
            first->SetSampleTime(std::llround(firstPts * 1e7));
        }
    }
    if (version) {
        std::lock_guard<std::mutex> lk(s_mtx);
        s_known[wpath] = { *version, stampOffsetSec };
    }
}

void VideoReader::Seek(double sec) {
    first.Reset();
    PROPVARIANT pv;
    PropVariantInit(&pv);
    pv.vt = VT_I8;
    pv.hVal.QuadPart = (LONGLONG)std::llround(sec * 1e7);
    reader->SetCurrentPosition(GUID_NULL, pv);
    PropVariantClear(&pv);
}

ComPtr<IMFSample> VideoReader::Next(double& ptsSec) {
    if (first) {
        ptsSec = firstPts;
        return std::move(first);
    }
    return Read(ptsSec);
}

// Pull a sample's pixels into a BGRA frame (geometry from the reader's current
// media type; forces A=255). This is where a DXVA-backed sample pays its
// GPU->CPU readback.
bool ReaderFrameGeometry(IMFSourceReader* reader, int& w, int& h, LONG& stride) {
    ComPtr<IMFMediaType> curType;
    if (FAILED(reader->GetCurrentMediaType((DWORD)MF_SOURCE_READER_FIRST_VIDEO_STREAM, &curType)) || !curType)
        return false;
    return ReadRgb32Geometry(curType.Get(), w, h, stride);
}

bool ExtractBgraFromSample(IMFSourceReader* reader, IMFSample* sample, BgraFrame& out) {
    if (!sample) return false;
    int w = 0, h = 0;
    LONG stride = 0;
    if (!ReaderFrameGeometry(reader, w, h, stride)) return false;
    ComPtr<IMFMediaBuffer> buffer;
    if (FAILED(sample->ConvertToContiguousBuffer(&buffer)) || !buffer) return false;
    BYTE* data = nullptr;
    DWORD maxLen = 0, curLen = 0;
    if (FAILED(buffer->Lock(&data, &maxLen, &curLen)) || !data) return false;

    // resize, not assign(n, 0): callers reuse the frame buffer across reads
    // (DecodeCursor::held), and an 8 MB zero-fill per 1080p frame was real
    // per-frame cost on the decode thread. Every byte is overwritten below.
    out.bgra.resize((size_t)w * h * 4);
    const LONG absStride = std::labs(stride);
    if ((DWORD)(absStride * h) <= curLen || absStride == (LONG)w * 4) {
        for (int y = 0; y < h; y++) {
            int srcRow = (stride < 0) ? (h - 1 - y) : y;
            const BYTE* row = data + (size_t)srcRow * absStride;
            uint8_t* dst = &out.bgra[(size_t)y * w * 4];
            std::memcpy(dst, row, (size_t)w * 4);  // B,G,R,X
            // Force A=255 word-wise (BGRA little-endian: alpha = high byte).
            uint32_t* dst32 = reinterpret_cast<uint32_t*>(dst);
            for (int x = 0; x < w; x++) dst32[x] |= 0xFF000000u;
        }
    } else {
        std::fill(out.bgra.begin(), out.bgra.end(), (uint8_t)0);  // malformed stride: black frame
    }
    buffer->Unlock();
    out.w = w;
    out.h = h;
    return true;
}

// Read the next decoded frame at the reader's current position. Returns false
// on EOF/error, else fills `out` + `ptsSec` (source-time of the frame).
bool ReadNextBgra(VideoReader& reader, BgraFrame& out, double& ptsSec) {
    ComPtr<IMFSample> sample = reader.Next(ptsSec);
    if (!sample) return false;
    return ExtractBgraFromSample(reader.Get(), sample.Get(), out);
}

namespace {

// Seek to `timeSec` then read forward to the frame whose display interval
// CONTAINS it - the frame with the greatest pts <= timeSec (floor semantics,
// #424), matching Mac/AVFoundation. A source reader's SetCurrentPosition lands
// on the preceding KEYFRAME (which can be far from timeSec on a sparse-GOP
// file, e.g. an export), so the forward-advance is still required (#418); it
// now stops BEFORE crossing timeSec instead of at-or-after it, so a sub-frame
// request (t=0.02 at 8fps) returns frame 0 like Mac, not frame 1. timeSec <= 0
// reads from the current position. Returns false on immediate EOF/decode
// failure; an EOF mid-advance keeps the last good frame. Shared by the
// thumbnail + filmstrip decode paths.
// `landedPts` (optional) reports the pts of the FIRST frame read, i.e. where
// the seek actually landed — the filmstrip uses a landing BEHIND the previous
// tile as the "seeks reset to zero" signal.
bool SeekAndDecodeBgra(VideoReader& reader, double timeSec, BgraFrame& out,
                       double* landedPts = nullptr) {
    if (timeSec > 0) reader.Seek(timeSec);
    double pts = 0;
    if (!ReadNextBgra(reader, out, pts)) return false;
    if (landedPts) *landedPts = pts;
    if (timeSec <= 0 || pts > timeSec + 1e-3) return true;  // already at/past t
    const int maxAdvance = 1200;
    for (int guard = 0; guard < maxAdvance; guard++) {
        BgraFrame next;
        double npts = 0;
        if (!ReadNextBgra(reader, next, npts)) break;   // EOF: keep last good frame
        if (npts > timeSec + 1e-3) break;               // next starts after t -> current frame displays at t
        out = std::move(next);
        pts = npts;
    }
    return true;
}

}  // namespace

DecodedImage ThumbnailSync(const std::string& path, double timeSec, int maxDim) {
    DecodedImage img;
    std::wstring wpath = OsWidePath(path);
    if (wpath.empty() || !FileExistsW(wpath)) return img;

    ComMtaScope com;
    // Same decode-size cap + DXVA gate as the filmstrip: the output is capped
    // at maxDim anyway, so decoding above the fit size is invisible.
    int targetW = 0, targetH = 0;
    bool allowDxva = false;
    {
        UINT32 nw = 0, nh = 0;
        int preRot = 0;
        if (ProbeNativeVideoSize(wpath, nw, nh, preRot) && maxDim > 0) {
            const double longest = (double)std::max(nw, nh);   // rotation-invariant
            const double s = longest > 0 ? (double)maxDim / longest : 1.0;
            if (s < 1.0) {
                targetW = std::max(2, (int)std::lround(nw * s));
                targetH = std::max(2, (int)std::lround(nh * s));
            }
            allowDxva = (uint64_t)nw * nh >= kDxvaMinArea;
        }
    }
    int rotation = 0;
    VideoReader reader = CreateRgb32VideoReader(wpath, rotation, targetW, targetH, allowDxva);
    if (!reader) return img;

    BgraFrame frame;
    if (!SeekAndDecodeBgra(reader, timeSec, frame)) return img;

    // BGRA -> RGBA (thumbnail path uploads via CreateTextureFromRGBABytes).
    std::vector<uint8_t> rgba((size_t)frame.w * frame.h * 4);
    for (size_t i = 0; i < rgba.size(); i += 4) {
        rgba[i + 0] = frame.bgra[i + 2];  // R
        rgba[i + 1] = frame.bgra[i + 1];  // G
        rgba[i + 2] = frame.bgra[i + 0];  // B
        rgba[i + 3] = 255;
    }

    int rw = frame.w, rh = frame.h;
    std::vector<uint8_t> rotated = Rotate4(rgba, rw, rh, rotation);
    int outW = 0, outH = 0;
    img.pixels = DownscaleRGBA(rotated, rw, rh, maxDim, outW, outH);
    img.width = outW;
    img.height = outH;
    return img;
}

// `alive` (nullable) is the engine's alive flag: a teardown clears it and the
// strip stops at the next tile, so the destructor's MFShutdown wait is short
// (#683).
FilmstripImage FilmstripSync(const std::string& path, int count, int tileHeight,
                             const std::atomic<bool>* alive) {
    FilmstripImage out;
    if (count <= 0 || tileHeight <= 0) return out;
    std::wstring wpath = OsWidePath(path);
    if (wpath.empty() || !FileExistsW(wpath)) return out;

    ComMtaScope com;
    // Tiles are ~tileHeight px tall: decode AT tile size (the video processor
    // scales during the convert) and use DXVA for big sources. This was the
    // "LOOOONG time to show up" fix — per tile the old path seeked then
    // software-decoded every advance frame at native 1080p and converted the
    // full 8 MB frame, ~5-10 s per 12-tile strip on real 1080p sources.
    int targetW = 0, targetH = 0;
    bool allowDxva = false;
    {
        UINT32 nw = 0, nh = 0;
        int preRot = 0;
        if (ProbeNativeVideoSize(wpath, nw, nh, preRot)) {
            const bool preSwap = (preRot == 90 || preRot == 270);
            const double nativeDispH = preSwap ? (double)nw : (double)nh;
            const double s = nativeDispH > 0 ? (double)tileHeight / nativeDispH : 1.0;
            if (s < 1.0) {
                targetW = std::max(2, (int)std::lround(nw * s));
                targetH = std::max(2, (int)std::lround(nh * s));
            }
            allowDxva = (uint64_t)nw * nh >= kDxvaMinArea;
        }
    }
    int rotation = 0;
    // ONE reader reused across all tile seeks: tiles are sampled in increasing
    // time order, so every SetCurrentPosition is a forward seek (the well-behaved
    // case) and we avoid N HW-decoder inits.
    VideoReader reader = CreateRgb32VideoReader(wpath, rotation, targetW, targetH, allowDxva);
    if (!reader) return out;

    // Duration (source seconds) to sample tiles uniformly. A zero duration
    // ATTRIBUTE is the unindexed-fragmented-MP4 signal (same class the probe's
    // scan fallback serves): such sources also re-parse the whole container on
    // every SetCurrentPosition (~0.6 s per seek on a 57 MB source), so the
    // tile loop below goes SEQUENTIAL from the start for them.
    double duration = ReadPresentationDurationSec(reader.Get());
    const bool unindexed = !(duration > 0);
    if (unindexed) duration = ReadDurationSecWithFallback(reader.Get(), wpath);  // cached scan
    if (!(duration > 0)) return out;

    // Display size (native frame size with rotation applied) to bound the strip
    // width BEFORE decoding: D3D11 textures cap at 16384/side, so clamp the tile
    // count to keep the strip under 8192 px wide (mirrors the Metal cap).
    int natW = 0, natH = 0;
    {
        ComPtr<IMFMediaType> curType;
        LONG stride = 0;
        if (FAILED(reader.Get()->GetCurrentMediaType(
                (DWORD)MF_SOURCE_READER_FIRST_VIDEO_STREAM, &curType)) || !curType ||
            !ReadRgb32Geometry(curType.Get(), natW, natH, stride)) {
            return out;
        }
    }
    const bool swap = (rotation == 90 || rotation == 270);
    const double dispW = swap ? natH : natW;
    const double dispH = swap ? natW : natH;
    if (dispW <= 0 || dispH <= 0) return out;
    const int expectedTileW = std::max(1, (int)std::llround(dispW * tileHeight / dispH));
    count = std::max(1, std::min(count, 8192 / expectedTileW));

    // Decode each tile: seek -> at-or-after frame -> BGRA->RGBA -> rotate ->
    // height-cap resample. The FIRST decoded frame fixes the tile cell
    // (tileW,tileH) and allocates the strip; a failed tile stays transparent.
    //
    // Fragmented MP4s whose DURATION ATTRIBUTE is 0 (the probe-fallback class;
    // a finalized one may still carry an mfra, but MF's mp4 source handles
    // them poorly either way) make SetCurrentPosition re-parse the container —
    // seek-per-tile cost ~0.6 s each, measured ~9 s for a 12-tile strip of a
    // 20 s 1080p60 source. Tile times are strictly increasing, so such files
    // go SEQUENTIAL from tile 0; additionally, when a seek LANDS BEHIND the
    // previous tile on any other file we know seeking regressed and switch to
    // the sequential pass — the frames the detection seek re-decoded had to
    // be decoded anyway.
    int tileW = 0, tileH = 0, decoded = 0;
    bool seeksWork = !unindexed;
    double prevPts = -1.0;
    // Sequential-mode cursor: `held` = the sample with the greatest pts at/below
    // the read position; `pending` = a sample already consumed past a tile
    // boundary (becomes `held` for the next tile). Samples advance WITHOUT
    // pixel extraction (VideoReader::Next) so in-between frames never pay the
    // DXVA GPU->CPU Lock stall — only the `count` tile frames do.
    ComPtr<IMFSample> held, pending;
    double heldPts = 0, pendingPts = 0;
    auto readTileSequential = [&](double t, BgraFrame& frame) -> bool {
        if (pending) { held = pending; heldPts = pendingPts; pending = nullptr; }
        if (!held) {
            held = reader.Next(heldPts);
            if (!held) return false;   // immediate EOF
        }
        // Budget the advance from the ACTUAL gap (a long unindexed recording
        // can put minutes between tiles): gap x 240 fps + margin covers any
        // real frame rate without letting a bad-pts stream loop forever.
        const int budget = (int)std::llround(std::max(0.0, t - heldPts) * 240.0) + 600;
        for (int g = 0; g < budget && heldPts <= t + 1e-3; g++) {
            double npts = 0;
            ComPtr<IMFSample> next = reader.Next(npts);
            if (!next) break;                                              // EOF: keep last good frame
            if (npts > t + 1e-3) { pending = next; pendingPts = npts; break; }  // held displays at t
            held = next; heldPts = npts;
        }
        return ExtractBgraFromSample(reader.Get(), held.Get(), frame);
    };
    for (int i = 0; i < count; i++) {
        if (alive && !alive->load()) return {};   // engine teardown (#683): stop between tiles
        const double t = duration * (i + 0.5) / count;
        BgraFrame frame;
        if (seeksWork) {
            double landed = 0;
            if (!SeekAndDecodeBgra(reader, t, frame, &landed)) continue;  // failed tile stays transparent
            // A seek that LANDED BEHIND the previous tile means seeking on this
            // source is a reset-to-start — go sequential for the remaining tiles.
            if (i > 0 && landed + 1e-3 < prevPts) seeksWork = false;
            prevPts = t;
        } else {
            if (!readTileSequential(t, frame)) continue;
        }

        std::vector<uint8_t> rgba((size_t)frame.w * frame.h * 4);
        for (size_t p = 0; p < rgba.size(); p += 4) {
            rgba[p + 0] = frame.bgra[p + 2];  // R
            rgba[p + 1] = frame.bgra[p + 1];  // G
            rgba[p + 2] = frame.bgra[p + 0];  // B
            rgba[p + 3] = 255;
        }
        int rw = frame.w, rh = frame.h;
        std::vector<uint8_t> rotated = Rotate4(rgba, rw, rh, rotation);
        if (rw <= 0 || rh <= 0) continue;

        if (!decoded) {
            // Height-capped, aspect-preserved cell from the first decoded frame
            // (never upscales beyond natural, like AVAssetImageGenerator.maximumSize).
            tileH = std::min(tileHeight, rh);
            tileW = std::max(1, (int)std::llround((double)rw * tileH / rh));
            out.strip.width = tileW * count;
            out.strip.height = tileH;
            out.strip.pixels.assign((size_t)out.strip.width * tileH * 4, 0);
        }
        // Resample this frame to the fixed cell and copy it into column i. Same
        // source size every tile, so the resample is consistent; a later frame
        // that differed would still be stretched into the cell (like Mac).
        std::vector<uint8_t> tile = ResampleBoxRGBA(rotated, rw, rh, tileW, tileH);
        for (int y = 0; y < tileH; y++) {
            const uint8_t* srow = &tile[(size_t)y * tileW * 4];
            uint8_t* drow = &out.strip.pixels[((size_t)y * out.strip.width + (size_t)i * tileW) * 4];
            std::memcpy(drow, srow, (size_t)tileW * 4);
        }
        decoded++;
    }
    if (decoded == 0) {
        fprintf(stderr, "[video] filmstrip failed for %s (no frames decoded)\n", path.c_str());
        return FilmstripImage{};
    }
    out.tileWidth = tileW;
    out.tileCount = count;
    return out;
}

// Main thread: one read of the reader on a TaskQueue worker; its completion
// registers the frame, fires onDone, then starts the next queued read (#827).
// The same delivery path (and latency) as GenerateThumbnail, so the reader is
// never slower than the fallback and wins whenever decode dominates.
void StartFrameRead(std::shared_ptr<WinFrameReader> fr, double timeSec,
                    std::function<void(const std::string&, int, int)> onDone,
                    TaskQueue* queue, TextureRegistry* textures) {
    fr->reading = true;
    struct Read { DecodedImage img; bool timedOut = false; };
    queue->Submit<std::shared_ptr<Read>>(
        [fr, timeSec]() -> std::shared_ptr<Read> {
            auto r = std::make_shared<Read>();
            r->img = fr->ReadUpToBlocking(timeSec, r->timedOut);
            return r;
        },
        [fr, queue, textures, timeSec, onDone = std::move(onDone)](std::shared_ptr<Read> r) {
            if (r->timedOut) {
                frameread::CountTimedOut();
                fprintf(stderr, "[video] frame read at %.3f s: the video decoder did not answer within %d ms; "
                        "the reader answers no frame from here (#1091)\n", timeSec, frameread::LimitMs());
                fr->failure = frameread::StallMessage(frameread::LimitMs());
                fr->reading = false;
                std::deque<PendingFrameRead> queued;
                queued.swap(fr->queued);
                if (onDone) onDone("", 0, 0);
                for (PendingFrameRead& q : queued) if (q.onDone) q.onDone("", 0, 0);
                return;
            }
            DecodedImage& img = r->img;
            if (onDone) {
                if (!img.valid() || !textures) onDone("", 0, 0);
                else {
                    std::string id = textures->CreateTextureFromRGBABytes(
                        img.pixels.data(), img.width, img.height);
                    onDone(id, img.width, img.height);
                }
            }
            fr->reading = false;
            if (fr->queued.empty()) return;
            PendingFrameRead next = std::move(fr->queued.front());
            fr->queued.pop_front();
            StartFrameRead(fr, next.timeSec, std::move(next.onDone), queue, textures);
        },
        nullptr, "video-framereader");
}

namespace {

// Convert a decoded BGRA frame to an upright, maxDim-bounded RGBA image (the
// BGRA->RGBA + rotate + downscale tail of ThumbnailSync, minus the reader open).
DecodedImage FrameReaderToRgba(const BgraFrame& frame, int rotation, int maxDim) {
    DecodedImage img;
    if (frame.w <= 0 || frame.h <= 0) return img;
    std::vector<uint8_t> rgba((size_t)frame.w * frame.h * 4);
    for (size_t i = 0; i < rgba.size(); i += 4) {
        rgba[i + 0] = frame.bgra[i + 2];  // R
        rgba[i + 1] = frame.bgra[i + 1];  // G
        rgba[i + 2] = frame.bgra[i + 0];  // B
        rgba[i + 3] = 255;
    }
    int rw = frame.w, rh = frame.h;
    std::vector<uint8_t> rotated = Rotate4(rgba, rw, rh, rotation);
    int outW = 0, outH = 0;
    img.pixels = DownscaleRGBA(rotated, rw, rh, maxDim, outW, outH);
    img.width = outW;
    img.height = outH;
    return img;
}

}  // namespace

// Decode-thread body: open the reader (signal the open handshake), then service
// forward read requests until cancelled. The reader is created + used + released
// entirely on this thread inside one ComMtaScope, so its MTA never tears down
// mid-life. `fr` is co-owned (by value), so it stays alive until this returns.
void FrameReaderThreadMain(std::shared_ptr<WinFrameReader> fr) {
    ComMtaScope com;
    int rotation = 0;
    VideoReader reader = CreateRgb32VideoReader(OsWidePath(fr->path), rotation);
    {
        std::lock_guard<std::mutex> lk(fr->mtx);
        fr->openOk = (bool)reader;
        fr->openDone = true;
    }
    fr->cv.notify_all();
    if (!reader) return;

    // Forward decode cursor: the frame showing + its source pts, and one decoded
    // frame of lookahead (the showing frame has ended only once the next one
    // starts).
    BgraFrame held;
    double heldPts = -1e9;
    bool haveHeld = false;
    BgraFrame next;
    double nextPts = 0;
    bool haveNext = false;
    bool eof = false;

    for (;;) {
        double t = 0;
        {
            std::unique_lock<std::mutex> lk(fr->mtx);
            fr->cv.wait(lk, [&] { return fr->hasReq || fr->cancelled; });
            if (fr->cancelled) break;
            t = fr->reqTime;
            fr->hasReq = false;
        }
        frameread::WaitOutStallForTests([&] { std::lock_guard<std::mutex> lk(fr->mtx); return fr->cancelled; });
        // Given up at the bound (#1091): stop here, as the Mac stops on
        // `closed`, not decode on for a read nobody waits for.
        {
            std::lock_guard<std::mutex> lk(fr->mtx);
            if (fr->cancelled) break;
        }
        // Forward-only, each source frame decoded once: the frame SHOWING at t,
        // i.e. the last one starting at or before it (#766 P2-2, Apple parity).
        // It used to be the first at/after t, a frame early on a constant-rate
        // source and a whole held state early on a variable-rate one (a
        // timelapse bake). The tolerance absorbs time-to-tick rounding; before
        // the first frame starts, the first frame shows; at EOF the last good
        // frame holds.
        const double showAt = t + 1e-4;
        for (;;) {
            if (!haveNext) {
                if (eof) break;
                if (!ReadNextBgra(reader, next, nextPts)) { eof = true; break; }
                frameread::CountFrameDecoded();
                haveNext = true;
                continue;
            }
            if (haveHeld && nextPts > showAt) break;
            held = std::move(next);
            heldPts = nextPts;
            haveHeld = true;
            next = BgraFrame{};
            haveNext = false;
        }
        DecodedImage img = haveHeld ? FrameReaderToRgba(held, rotation, fr->maxDim) : DecodedImage{};
        {
            std::lock_guard<std::mutex> lk(fr->mtx);
            fr->respImg = std::move(img);
            fr->hasResp = true;
        }
        fr->cv.notify_all();
    }
    // `reader` released here, inside the still-open ComMtaScope.
}

MfWorkerTracker& MfWorkers() {
    static MfWorkerTracker* tracker = new MfWorkerTracker();
    return *tracker;
}

using MfWorkerRef = std::shared_ptr<MfWorkerToken>;

int MfWorkersInFlight() {
    auto& t = MfWorkers();
    std::lock_guard<std::mutex> lk(t.mtx);
    return t.inFlight;
}

// True once every MF worker has finished, false if `bound` ran out first.
bool WaitForMfWorkersIdle(std::chrono::milliseconds bound) {
    auto& t = MfWorkers();
    std::unique_lock<std::mutex> lk(t.mtx);
    return t.cv.wait_for(lk, bound, [&] { return t.inFlight == 0; });
}

// What teardowns did (process-wide, main thread only): read back by
// GetTeardownStatsForTests.
IVideoEngineTestHooks::TeardownStatsForTests g_teardownStats;

}  // namespace winvideo
}  // namespace magerie
