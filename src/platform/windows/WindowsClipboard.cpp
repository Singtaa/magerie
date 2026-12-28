// Windows implementation of magerie::Clipboard (declared in core/clipboard/Clipboard.h).
//
// Backed by the Win32 clipboard API and WIC for image format conversion.
// All operations are synchronous and run on the calling thread; OpenClipboard
// retries briefly when contention is detected because another process may hold
// the global lock for a few ms (paste hooks, monitor tools, etc.).
#define WIN32_LEAN_AND_MEAN
#define NOMINMAX
#include "platform/windows/WindowsClipboard.h"
#include "fs/LongPath.h"
#include "os/WinString.h"
#include "clipboard/CfHtml.h"
#include "clipboard/ImageSourceURL.h"
#include "clipboard/RawImage.h"
#include "platform/windows/WicFactory.h"

#include <cstdio>

#include <windows.h>
#include <shellapi.h>
#include <shlobj.h>
#include <wincodec.h>
#include <wrl/client.h>

#include <string>
#include <thread>
#include <vector>

using Microsoft::WRL::ComPtr;

namespace magerie {

namespace {

// RAII wrapper around OpenClipboard. The Win32 clipboard is a process-wide
// exclusive resource; another app's paste hook can transiently hold it, so
// we retry a handful of times before giving up.
class ClipboardLock {
public:
    explicit ClipboardLock(HWND owner = nullptr) {
        for (int attempt = 0; attempt < 10; ++attempt) {
            if (::OpenClipboard(owner)) {
                _open = true;
                return;
            }
            std::this_thread::sleep_for(std::chrono::milliseconds(5));
        }
    }
    ~ClipboardLock() {
        if (_open) ::CloseClipboard();
    }
    explicit operator bool() const { return _open; }
    ClipboardLock(const ClipboardLock&) = delete;
    ClipboardLock& operator=(const ClipboardLock&) = delete;
private:
    bool _open = false;
};

// Hands `bytes` to the open clipboard as `format`; SetClipboardData owns the
// handle on success.
bool PutClipboardBytes(UINT format, const void* data, SIZE_T bytes) {
    HGLOBAL handle = ::GlobalAlloc(GMEM_MOVEABLE, bytes);
    if (!handle) return false;
    void* buffer = ::GlobalLock(handle);
    if (!buffer) {
        ::GlobalFree(handle);
        return false;
    }
    std::memcpy(buffer, data, bytes);
    ::GlobalUnlock(handle);
    if (!::SetClipboardData(format, handle)) {
        ::GlobalFree(handle);
        return false;
    }
    return true;
}

UINT HtmlFormat() {
    static const UINT format = ::RegisterClipboardFormatW(L"HTML Format");
    return format;
}

// The open clipboard's "HTML Format" payload, "" when it has none.
std::string HtmlFormatPayload() {
    HANDLE handle = HtmlFormat() ? ::GetClipboardData(HtmlFormat()) : nullptr;
    if (!handle) return {};
    const auto* bytes = static_cast<const char*>(::GlobalLock(handle));
    if (!bytes) return {};
    const SIZE_T size = ::GlobalSize(handle);
    size_t len = 0;
    while (len < size && bytes[len] != '\0') len++;   // CF_HTML is NUL-terminated
    std::string out(bytes, len);
    ::GlobalUnlock(handle);
    return out;
}

// Registered formats another app may put an image's own encoded bytes under
// (#520), beside the DIB, which holds one flattened frame.
const std::vector<UINT>& RawImageFormats() {
    static const std::vector<UINT> formats = [] {
        std::vector<UINT> out;
        for (const wchar_t* name : { L"GIF", L"image/gif", L"PNG", L"image/png", L"image/webp" }) {
            if (const UINT format = ::RegisterClipboardFormatW(name)) out.push_back(format);
        }
        return out;
    }();
    return formats;
}

// Up to `limit` of the open clipboard's bytes for `format`, "" when it has
// none. GlobalSize may round up past the data; an image's decoder stops at
// its own end, so trailing bytes are harmless.
std::string ClipboardBytes(UINT format, SIZE_T limit) {
    HANDLE handle = ::GetClipboardData(format);
    if (!handle) return {};
    const auto* bytes = static_cast<const char*>(::GlobalLock(handle));
    if (!bytes) return {};
    const SIZE_T size = ::GlobalSize(handle);
    std::string out(bytes, size < limit ? size : limit);
    ::GlobalUnlock(handle);
    return out;
}

bool WriteBytesToFile(const std::string& path, const std::string& bytes) {
    const std::wstring widePath = os::Utf8ToWide(path);
    HANDLE file = ::CreateFileW(widePath.c_str(), GENERIC_WRITE, 0, nullptr, CREATE_ALWAYS, FILE_ATTRIBUTE_NORMAL, nullptr);
    if (file == INVALID_HANDLE_VALUE) return false;
    DWORD written = 0;
    const BOOL ok = ::WriteFile(file, bytes.data(), static_cast<DWORD>(bytes.size()), &written, nullptr);
    ::CloseHandle(file);
    return ok && written == bytes.size();
}

// A format's name: the registered name, else the CF_ constant's.
std::string FormatName(UINT format) {
    if (format >= 0xC000) {
        wchar_t name[256];
        const int len = ::GetClipboardFormatNameW(format, name, 256);
        if (len > 0) return os::WideToUtf8(std::wstring_view(name, static_cast<size_t>(len)));
    }
    switch (format) {
        case CF_TEXT: return "CF_TEXT";
        case CF_BITMAP: return "CF_BITMAP";
        case CF_OEMTEXT: return "CF_OEMTEXT";
        case CF_DIB: return "CF_DIB";
        case CF_UNICODETEXT: return "CF_UNICODETEXT";
        case CF_HDROP: return "CF_HDROP";
        case CF_LOCALE: return "CF_LOCALE";
        case CF_DIBV5: return "CF_DIBV5";
        default: return "CF_" + std::to_string(format);
    }
}

} // namespace

void WindowsClipboard::SetText(const std::string& text) {
    std::wstring wide = os::Utf8ToWide(text);

    ClipboardLock lock;
    if (!lock) return;

    if (!::EmptyClipboard()) return;
    PutClipboardBytes(CF_UNICODETEXT, wide.c_str(), (wide.size() + 1) * sizeof(wchar_t));
}

void WindowsClipboard::SetFlavors(const std::string& text, const ClipboardFlavors& flavors) {
    const std::wstring wide = os::Utf8ToWide(text);
    const std::string html = clipboard::BuildCfHtml(flavors.html);

    ClipboardLock lock;
    if (!lock) return;
    // One empty, then every format: one change.
    if (!::EmptyClipboard()) return;
    if (!text.empty()) PutClipboardBytes(CF_UNICODETEXT, wide.c_str(), (wide.size() + 1) * sizeof(wchar_t));
    if (!html.empty() && HtmlFormat()) PutClipboardBytes(HtmlFormat(), html.c_str(), html.size() + 1);
}

ClipboardFlavors WindowsClipboard::GetFlavors(size_t maxBytes) {
    ClipboardFlavors out;
    ClipboardLock lock;
    if (!lock) return out;
    for (UINT format = ::EnumClipboardFormats(0); format != 0; format = ::EnumClipboardFormats(format)) {
        out.types.push_back(FormatName(format));
    }
    const std::string payload = HtmlFormatPayload();
    if (!payload.empty()) {
        std::string document = clipboard::ParseCfHtml(payload).document;
        if (document.size() > maxBytes) out.truncated = true;
        else out.html = std::move(document);
    }
    return out;
}

std::string WindowsClipboard::GetText() {
    ClipboardLock lock;
    if (!lock) return {};

    HANDLE handle = ::GetClipboardData(CF_UNICODETEXT);
    if (!handle) return {};

    auto* wide = static_cast<const wchar_t*>(::GlobalLock(handle));
    if (!wide) return {};
    std::string out = os::WideToUtf8(std::wstring_view(wide, wcsnlen(wide, ::GlobalSize(handle) / sizeof(wchar_t))));
    ::GlobalUnlock(handle);
    return out;
}

bool WindowsClipboard::HasImage() {
    // CF_DIB / CF_DIBV5 are the DDB/DIB image formats; CF_BITMAP is the legacy
    // HBITMAP form; the raw formats carry an image's own bytes.
    // IsClipboardFormatAvailable is a cheap (lock-free) query.
    if (::IsClipboardFormatAvailable(CF_DIBV5) || ::IsClipboardFormatAvailable(CF_DIB)
        || ::IsClipboardFormatAvailable(CF_BITMAP)) {
        return true;
    }
    for (UINT format : RawImageFormats()) {
        if (::IsClipboardFormatAvailable(format)) return true;
    }
    return false;
}

bool WindowsClipboard::GetImageAsFile(const std::string& destPath) {
    ClipboardLock lock;
    if (!lock) return false;

    // An image's own bytes first, as the Mac reader takes its raw flavours: an
    // animated GIF, APNG or WebP keeps its frames only verbatim (#520). The
    // signatures decide, so only each candidate's head is read.
    {
        const std::vector<UINT>& formats = RawImageFormats();
        std::vector<std::string> heads;
        for (UINT format : formats) heads.push_back(ClipboardBytes(format, 12));
        const int pick = clipboard::PickRawImage(heads);
        if (pick >= 0) {
            const std::string raw = ClipboardBytes(formats[pick], static_cast<SIZE_T>(-1));
            fprintf(stderr, "[Clipboard] image via raw format %s (%zu bytes)\n", FormatName(formats[pick]).c_str(), raw.size());
            return WriteBytesToFile(destPath, raw);
        }
    }

    IWICImagingFactory* wic = ThreadWicFactory();
    if (!wic) return false;

    // Prefer CF_DIBV5 (carries an explicit color profile and alpha mask) but
    // fall back to CF_DIB if not present.
    HANDLE handle = ::GetClipboardData(CF_DIBV5);
    if (!handle) handle = ::GetClipboardData(CF_DIB);
    if (!handle) return false;

    void* dibBytes = ::GlobalLock(handle);
    if (!dibBytes) return false;
    SIZE_T dibSize = ::GlobalSize(handle);

    // Wrap the DIB bits as a WIC stream. CreateBitmapFromMemory needs raw
    // pixel data, so instead we synthesize a BMP file in memory (BITMAPFILEHEADER
    // + the DIB bytes already on the clipboard) and decode it through WIC.
    std::vector<uint8_t> bmp(sizeof(BITMAPFILEHEADER) + dibSize);
    auto* fileHeader = reinterpret_cast<BITMAPFILEHEADER*>(bmp.data());
    auto* infoHeader = reinterpret_cast<BITMAPINFOHEADER*>(dibBytes);

    fileHeader->bfType = 0x4D42;  // 'BM'
    fileHeader->bfSize = static_cast<DWORD>(bmp.size());
    fileHeader->bfReserved1 = 0;
    fileHeader->bfReserved2 = 0;

    DWORD pixelOffset = sizeof(BITMAPFILEHEADER) + infoHeader->biSize;
    // Account for palette (for <= 8-bit DIBs) and color-mask bitfields (16/32-bit
    // BI_BITFIELDS DIBs).
    if (infoHeader->biBitCount <= 8) {
        DWORD paletteEntries = infoHeader->biClrUsed > 0
            ? infoHeader->biClrUsed
            : (1u << infoHeader->biBitCount);
        pixelOffset += paletteEntries * sizeof(RGBQUAD);
    } else if (infoHeader->biCompression == BI_BITFIELDS &&
               infoHeader->biSize == sizeof(BITMAPINFOHEADER)) {
        // Only a V3 BITMAPINFOHEADER (40 bytes) stores the 3 channel masks as a
        // separate block immediately after the header. V4/V5 headers
        // (BITMAPV4HEADER / BITMAPV5HEADER) carry the masks inline, so pixels begin
        // right after the header — adding the block for those would push bfOffBits
        // 12 bytes into the pixel data and corrupt the decode. That is exactly what
        // our own SetImageFromFile produces (CF_DIBV5 + BI_BITFIELDS), and what
        // Windows screenshots / browser copies use, so pasting those silently failed
        // (GetImageAsFile returned false) before this guard.
        pixelOffset += 3 * sizeof(DWORD);
    }
    fileHeader->bfOffBits = pixelOffset;

    std::memcpy(bmp.data() + sizeof(BITMAPFILEHEADER), dibBytes, dibSize);
    ::GlobalUnlock(handle);

    ComPtr<IWICStream> stream;
    if (FAILED(wic->CreateStream(&stream))) return false;
    if (FAILED(stream->InitializeFromMemory(bmp.data(), static_cast<DWORD>(bmp.size())))) return false;

    ComPtr<IWICBitmapDecoder> decoder;
    if (FAILED(wic->CreateDecoderFromStream(stream.Get(), nullptr, WICDecodeMetadataCacheOnDemand, &decoder))) {
        return false;
    }

    ComPtr<IWICBitmapFrameDecode> frame;
    if (FAILED(decoder->GetFrame(0, &frame))) return false;

    ComPtr<IWICFormatConverter> converter;
    if (FAILED(wic->CreateFormatConverter(&converter))) return false;
    if (FAILED(converter->Initialize(frame.Get(), GUID_WICPixelFormat32bppBGRA,
                                     WICBitmapDitherTypeNone, nullptr, 0.0,
                                     WICBitmapPaletteTypeCustom))) {
        return false;
    }

    // Encode to PNG at destPath.
    const std::wstring widePath = OsWidePath(destPath);  // the long form past MAX_PATH (#952)

    ComPtr<IWICStream> outStream;
    if (FAILED(wic->CreateStream(&outStream))) return false;
    if (FAILED(outStream->InitializeFromFilename(widePath.c_str(), GENERIC_WRITE))) return false;

    ComPtr<IWICBitmapEncoder> encoder;
    if (FAILED(wic->CreateEncoder(GUID_ContainerFormatPng, nullptr, &encoder))) return false;
    if (FAILED(encoder->Initialize(outStream.Get(), WICBitmapEncoderNoCache))) return false;

    ComPtr<IWICBitmapFrameEncode> outFrame;
    if (FAILED(encoder->CreateNewFrame(&outFrame, nullptr))) return false;
    if (FAILED(outFrame->Initialize(nullptr))) return false;

    UINT width = 0, height = 0;
    converter->GetSize(&width, &height);
    if (FAILED(outFrame->SetSize(width, height))) return false;

    WICPixelFormatGUID pf = GUID_WICPixelFormat32bppBGRA;
    if (FAILED(outFrame->SetPixelFormat(&pf))) return false;

    if (FAILED(outFrame->WriteSource(converter.Get(), nullptr))) return false;
    if (FAILED(outFrame->Commit())) return false;
    if (FAILED(encoder->Commit())) return false;

    return true;
}

namespace {

// A decoded frame as a top-down 32-bit CF_DIBV5 (BI_BITFIELDS, straight
// alpha, sRGB), in a movable global for SetClipboardData; null on failure.
HGLOBAL DibV5FromFrame(IWICImagingFactory* wic, IWICBitmapSource* frame) {
    UINT width = 0, height = 0;
    if (FAILED(frame->GetSize(&width, &height)) || width == 0 || height == 0) return nullptr;

    ComPtr<IWICFormatConverter> converter;
    if (FAILED(wic->CreateFormatConverter(&converter))) return nullptr;
    if (FAILED(converter->Initialize(frame, GUID_WICPixelFormat32bppBGRA,
                                     WICBitmapDitherTypeNone, nullptr, 0.0,
                                     WICBitmapPaletteTypeCustom))) {
        return nullptr;
    }

    const UINT stride = width * 4;
    const SIZE_T pixelBytes = static_cast<SIZE_T>(stride) * height;
    const SIZE_T headerBytes = sizeof(BITMAPV5HEADER);

    HGLOBAL handle = ::GlobalAlloc(GMEM_MOVEABLE, headerBytes + pixelBytes);
    if (!handle) return nullptr;
    void* mapped = ::GlobalLock(handle);
    if (!mapped) {
        ::GlobalFree(handle);
        return nullptr;
    }

    auto* header = reinterpret_cast<BITMAPV5HEADER*>(mapped);
    std::memset(header, 0, sizeof(BITMAPV5HEADER));
    header->bV5Size = sizeof(BITMAPV5HEADER);
    header->bV5Width = static_cast<LONG>(width);
    header->bV5Height = -static_cast<LONG>(height);  // negative = top-down
    header->bV5Planes = 1;
    header->bV5BitCount = 32;
    header->bV5Compression = BI_BITFIELDS;
    header->bV5SizeImage = static_cast<DWORD>(pixelBytes);
    header->bV5RedMask   = 0x00FF0000;
    header->bV5GreenMask = 0x0000FF00;
    header->bV5BlueMask  = 0x000000FF;
    header->bV5AlphaMask = 0xFF000000;
    header->bV5CSType = LCS_sRGB;
    header->bV5Intent = LCS_GM_GRAPHICS;

    BYTE* pixels = reinterpret_cast<BYTE*>(mapped) + headerBytes;
    const HRESULT hr = converter->CopyPixels(nullptr, stride, static_cast<UINT>(pixelBytes), pixels);
    ::GlobalUnlock(handle);
    if (FAILED(hr)) {
        ::GlobalFree(handle);
        return nullptr;
    }
    return handle;
}

// Empties the clipboard and puts `dib` on it as CF_DIBV5, then `png` (when
// given) under the registered "PNG" format, the flavour browsers and image
// apps read with its alpha. One change. Owns `dib` either way.
bool PutImageOnClipboard(HGLOBAL dib, const std::string* png) {
    ClipboardLock lock;
    if (!lock || !::EmptyClipboard() || !::SetClipboardData(CF_DIBV5, dib)) {
        ::GlobalFree(dib);
        return false;
    }
    if (png && !png->empty()) {
        static const UINT pngFormat = ::RegisterClipboardFormatW(L"PNG");
        // The DIB is there already: a missing PNG flavour still pastes.
        if (pngFormat) PutClipboardBytes(pngFormat, png->data(), png->size());
    }
    return true;
}

}  // namespace

bool WindowsClipboard::SetImageFromFile(const std::string& srcPath) {
    IWICImagingFactory* wic = ThreadWicFactory();
    if (!wic) return false;

    const std::wstring widePath = OsWidePath(srcPath);  // the long form past MAX_PATH (#952)
    if (widePath.empty()) return false;

    ComPtr<IWICBitmapDecoder> decoder;
    if (FAILED(wic->CreateDecoderFromFilename(widePath.c_str(), nullptr, GENERIC_READ,
                                              WICDecodeMetadataCacheOnDemand, &decoder))) {
        return false;
    }
    ComPtr<IWICBitmapFrameDecode> frame;
    if (FAILED(decoder->GetFrame(0, &frame))) return false;

    HGLOBAL dib = DibV5FromFrame(wic, frame.Get());
    return dib && PutImageOnClipboard(dib, nullptr);
}

bool WindowsClipboard::SetImagePNG(const std::string& png) {
    if (png.empty()) return false;
    IWICImagingFactory* wic = ThreadWicFactory();
    if (!wic) return false;

    ComPtr<IWICStream> stream;
    if (FAILED(wic->CreateStream(&stream))) return false;
    // WIC reads the bytes in place: `png` outlives the decoder below.
    if (FAILED(stream->InitializeFromMemory(
            reinterpret_cast<BYTE*>(const_cast<char*>(png.data())), static_cast<DWORD>(png.size())))) {
        return false;
    }
    ComPtr<IWICBitmapDecoder> decoder;
    if (FAILED(wic->CreateDecoderFromStream(stream.Get(), &GUID_ContainerFormatPng,
                                            WICDecodeMetadataCacheOnLoad, &decoder))) {
        return false;
    }
    ComPtr<IWICBitmapFrameDecode> frame;
    if (FAILED(decoder->GetFrame(0, &frame))) return false;

    HGLOBAL dib = DibV5FromFrame(wic, frame.Get());
    return dib && PutImageOnClipboard(dib, &png);
}

int WindowsClipboard::GetChangeCount() {
    // System-wide monotonic counter that increments on every clipboard change,
    // regardless of which app made the change. Suitable for our "did anything
    // touch the clipboard since I last looked?" check.
    return static_cast<int>(::GetClipboardSequenceNumber());
}

std::vector<std::string> WindowsClipboard::GetFilePaths() {
    std::vector<std::string> result;

    ClipboardLock lock;
    if (!lock) return result;

    HANDLE handle = ::GetClipboardData(CF_HDROP);
    if (!handle) return result;

    auto hdrop = static_cast<HDROP>(handle);
    UINT count = ::DragQueryFileW(hdrop, 0xFFFFFFFF, nullptr, 0);
    result.reserve(count);

    for (UINT i = 0; i < count; ++i) {
        UINT len = ::DragQueryFileW(hdrop, i, nullptr, 0);
        if (len == 0) continue;
        std::wstring buf(len + 1, L'\0');
        UINT written = ::DragQueryFileW(hdrop, i, buf.data(), len + 1);
        if (written == 0) continue;
        buf.resize(written);
        result.push_back(os::WideToUtf8(std::wstring_view(buf.c_str(), buf.size() + 1)));
    }

    return result;
}

std::string WindowsClipboard::GetImageSourceURL() {
    // Base: CF_HTML's SourceURL, else the shell URL flavour (public.url's twin).
    static const UINT kUrlFormat = ::RegisterClipboardFormatW(CFSTR_INETURLW);

    ClipboardLock lock;
    if (!lock) return "";

    const clipboard::CfHtml cf = clipboard::ParseCfHtml(HtmlFormatPayload());
    std::string base = cf.sourceUrl;
    if (base.empty()) {
        if (HANDLE handle = kUrlFormat ? ::GetClipboardData(kUrlFormat) : nullptr) {
            if (const auto* wide = static_cast<const wchar_t*>(::GlobalLock(handle))) {
                const size_t cap = ::GlobalSize(handle) / sizeof(wchar_t);
                base = os::WideToUtf8(std::wstring_view(wide, wcsnlen(wide, cap)));
                ::GlobalUnlock(handle);
            }
        }
    }
    const std::string url = clipboard::ImageSourceURL(cf.html, base);
    if (url.empty()) fprintf(stderr, "[Clipboard] no image source url\n");
    else fprintf(stderr, "[Clipboard] image source url: %s\n", url.c_str());
    return url;
}

} // namespace magerie
