// WindowsWindowVideo: Windows.Graphics.Capture on the app's own window into a
// Media Foundation sink writer (docs/design/record-mode.md section 5), the
// shape of the Mac's AppleWindowVideo.mm. One run a capture, all of its state
// on its own serial queue (a thread); the main thread only starts, marks and
// stops it, and hears back through MainThreadQueue.
//
// The video has a constant frame rate on the take's clock: frame k shows at
// k / fps of take time, the newest captured frame at or before it
// (TakeFrameClock.h places them), and a window that did not change repeats
// its last frame (the capture sends a frame only when the window changed). A
// gate's hold makes no frames, and the sound heard in it is left out
// (TakeSoundJoin.h), so the video is as long as the take.
//
// A frame never leaves the GPU: the capture's surface is converted to NV12 at
// the video's size by the video processor (WindowsWindowVideoFrames.h) and
// handed to the hardware H.264 encoder as a DXGI surface. H.264 at about 0.1
// bit a pixel, the app's sound (WindowsAppSound.h) as AAC in its own track.
// Capture times are QPC, the clock the frames and the sound both carry.

#ifdef _WIN32_WINNT
#undef _WIN32_WINNT
#endif
#define _WIN32_WINNT 0x0A00
#ifdef NTDDI_VERSION
#undef NTDDI_VERSION
#endif
#define NTDDI_VERSION 0x0A00000A
#ifndef WIN32_LEAN_AND_MEAN
#define WIN32_LEAN_AND_MEAN
#endif
#ifndef NOMINMAX
#define NOMINMAX
#endif

#include "platform/windows/WindowsWindowVideo.h"

#include "async/MainThreadQueue.h"
#include "fs/FileSystem.h"
#include "fs/LongPath.h"
#include "os/WinString.h"
#include "platform/windows/WindowsAppSound.h"
#include "platform/windows/WindowsWindow.h"
#include "platform/windows/WindowsWindowVideoFrames.h"
#include "record/TakeFrameClock.h"
#include "record/TakeSoundJoin.h"

#include <codecapi.h>
#include <d3d11_4.h>
#include <dxgi1_2.h>
#include <mfapi.h>
#include <mferror.h>
#include <mfidl.h>
#include <mfreadwrite.h>
#include <windows.graphics.capture.interop.h>
#include <windows.graphics.directx.direct3d11.interop.h>
#include <winrt/Windows.Foundation.h>
#include <winrt/Windows.Foundation.Metadata.h>
#include <winrt/Windows.Graphics.Capture.h>
#include <winrt/Windows.Graphics.DirectX.Direct3D11.h>
#include <wrl/client.h>

#include <algorithm>
#include <atomic>
#include <chrono>
#include <cmath>
#include <condition_variable>
#include <cstdio>
#include <deque>
#include <functional>
#include <mutex>
#include <string>
#include <thread>
#include <utility>
#include <vector>

namespace magerie {

namespace {

using Microsoft::WRL::ComPtr;
namespace wgc = winrt::Windows::Graphics::Capture;
namespace wd3d = winrt::Windows::Graphics::DirectX::Direct3D11;

// H.264's largest frame at level 5.2 (the Mac's bound too).
constexpr int kMaxWidth = 4096;
constexpr int kMaxHeight = 2304;
// The app's sound reaches the loopback a little after it plays: the capture
// runs on this long past the stop, so the take's last sound is in.
constexpr int64_t kAudioTailMs = 250;
// No frame this long after the capture started: the window is not on screen.
constexpr int64_t kFirstFrameMs = 3000;
// Output frames the encoder may have taken and not yet encoded before a new
// one is dropped (the Mac's readyForMoreMediaData): two seconds. After a
// hitch on the main thread the clock places the hitch's frames at once, and
// the encoder clears them within half a second (measured: 30 frames from a
// 0.5 s hitch); only an encoder slower than real time falls this far behind.
// Its samples only point at the NV12 slots (WindowsWindowVideoFrames.cpp
// keeps eight).
constexpr double kBacklogSeconds = 2.0;

int Even(double v) {
    const int n = static_cast<int>(std::lround(v));
    return std::max(2, n - (n & 1));
}

int64_t QpcNs() {
    static const int64_t freq = [] {
        LARGE_INTEGER f;
        QueryPerformanceFrequency(&f);
        return static_cast<int64_t>(f.QuadPart);
    }();
    LARGE_INTEGER t;
    QueryPerformanceCounter(&t);
    // Split so the product never overflows.
    const int64_t s = t.QuadPart / freq, r = t.QuadPart % freq;
    return s * 1000000000LL + r * 1000000000LL / freq;
}

std::string Hex(HRESULT hr) {
    char buf[16];
    std::snprintf(buf, sizeof(buf), "0x%08lX", static_cast<unsigned long>(hr));
    return buf;
}

std::string Describe(const winrt::hresult_error& e) {
    const std::string message = winrt::to_string(e.message());
    return (message.empty() ? std::string("error") : message) + " (" + Hex(e.code()) + ")";
}

void SetColour(IMFMediaType* type) {
    type->SetUINT32(MF_MT_YUV_MATRIX, MFVideoTransferMatrix_BT709);
    type->SetUINT32(MF_MT_VIDEO_PRIMARIES, MFVideoPrimaries_BT709);
    type->SetUINT32(MF_MT_TRANSFER_FUNCTION, MFVideoTransFunc_709);
    type->SetUINT32(MF_MT_VIDEO_NOMINAL_RANGE, MFNominalRange_16_235);
}

// A sink writer on `path` (the \\?\ form past MAX_PATH, as
// WindowsVideoMedia.cpp's OpenSinkWriter does).
HRESULT OpenSink(const std::string& path, IMFAttributes* attrs, IMFSinkWriter** out) {
    const std::wstring wide = OsWidePath(path);
    if (wide.rfind(L"\\\\?\\", 0) != 0) return MFCreateSinkWriterFromURL(wide.c_str(), nullptr, attrs, out);
    ComPtr<IMFByteStream> stream;
    HRESULT hr = MFCreateFile(MF_ACCESSMODE_WRITE, MF_OPENMODE_DELETE_IF_EXIST, MF_FILEFLAGS_NONE, wide.c_str(), &stream);
    if (FAILED(hr)) return hr;
    const std::wstring name = wide.substr(wide.find_last_of(L"\\/") + 1);
    return MFCreateSinkWriterFromURL(name.c_str(), stream.Get(), attrs, out);
}

struct SoundBlock {
    std::vector<float> interleaved;
    int64_t frames = 0;
    int64_t hostNs = 0;
};

class Run : public std::enable_shared_from_this<Run> {
public:
    Run(HWND hwnd, const WindowVideoSettings& settings, IWindowVideoCapture::Started started, IWindowVideoCapture::Finished finished)
        : _hwnd(hwnd), _settings(settings), _started(std::move(started)), _finished(std::move(finished)) {
        if (_settings.fps <= 0) _settings.fps = 60;
        _clock = std::make_unique<TakeFrameClock>(_settings.fps);
        _result.path = settings.path;
    }

    // Main thread: the queue starts, and sets the capture up on it.
    void Begin() {
        _running = true;
        std::shared_ptr<Run> self = shared_from_this();
        std::thread([self] { self->Loop(); }).detach();
        std::shared_ptr<void> capturable = LetTestWindowBeCaptured(_hwnd);
        if (!capturable) {
            Post([this] { SetUp(); });
            return;
        }
        // A test window: its styles are back before the capture starts. The
        // item is made on the queue all the same: on Windows 10 one made on
        // the main thread answers no other (RPC_E_WRONG_THREAD). The main
        // thread lets go of the window, and doesn't wait for the item: making
        // one may ask the window something.
        Post([self, capturable = std::move(capturable)]() mutable {
            self->MakeItem();
            MainThreadQueue::Post([self, capturable = std::move(capturable)]() mutable {
                capturable.reset();
                self->Post([self] { self->SetUp(); });
            });
        });
    }

    bool Running() const { return _running.load(); }

    // Main thread.
    void Mark() {
        const int64_t now = QpcNs();
        _clock->Note(now, 0);
        Post([this, now] {
            if (_done || _stopping || _marked || !_sink) return;
            _marked = true;
            _nextSlot = 0;
            // The window as it is at the mark is the first frame.
            if (_last >= 0) {
                QueueFrame(_last, now);
                _last = -1;
            }
            Place();
        });
    }

    // Main thread, each frame of the play.
    void NoteTake(double takeMs) {
        _clock->Note(QpcNs(), takeMs);
        Post([this] {
            if (_done || _stopping || !_marked) return;
            Place();
        });
    }

    // Main thread.
    void Stop() {
        Post([this] { StopNow(); });
    }

private:
    // The queue.
    void Post(std::function<void()> job, int64_t afterMs = 0) {
        {
            std::lock_guard<std::mutex> lock(_queueMutex);
            if (_quit) return;  // the queue has ended
            const auto at =std::chrono::steady_clock::now() + std::chrono::milliseconds(afterMs);
            if (afterMs > 0) _timers.push_back({at, std::move(job)});
            else _jobs.push_back(std::move(job));
        }
        _queueCv.notify_one();
    }

    void Loop() {
        winrt::init_apartment(winrt::apartment_type::multi_threaded);
        const bool mf = SUCCEEDED(MFStartup(MF_VERSION, MFSTARTUP_LITE));
        for (;;) {
            std::function<void()> job;
            {
                std::unique_lock<std::mutex> lock(_queueMutex);
                for (;;) {
                    if (_quit) break;
                    if (!_jobs.empty()) {
                        job = std::move(_jobs.front());
                        _jobs.pop_front();
                        break;
                    }
                    auto next = std::min_element(_timers.begin(), _timers.end(), [](const auto& a, const auto& b) { return a.first < b.first; });
                    if (next != _timers.end() && next->first <= std::chrono::steady_clock::now()) {
                        job = std::move(next->second);
                        _timers.erase(next);
                        break;
                    }
                    if (next != _timers.end()) _queueCv.wait_until(lock, next->first);
                    else _queueCv.wait(lock);
                }
            }
            if (!job) break;
            // A WinRT call that throws ends the capture with its message,
            // never the app.
            try {
                job();
            } catch (const winrt::hresult_error& e) {
                Fail("The window capture failed: " + Describe(e));
            } catch (const std::exception& e) {
                Fail(std::string("The window capture failed: ") + e.what());
            }
        }
        // Jobs that came after the end hold the run (a frame's, a sound
        // block's): they go, or the run would hold itself.
        {
            std::deque<std::function<void()>> jobs;
            std::vector<std::pair<std::chrono::steady_clock::time_point, std::function<void()>>> timers;
            {
                std::lock_guard<std::mutex> lock(_queueMutex);
                jobs.swap(_jobs);
                timers.swap(_timers);
            }
        }
        // Everything the run made goes on this thread, its apartment's.
        CloseCapture();
        _sound.reset();
        _audioQueued.clear();
        _sink.Reset();
        _frames.reset();
        _device = nullptr;
        if (mf) MFShutdown();
        winrt::uninit_apartment();
    }

    void Quit() {
        std::lock_guard<std::mutex> lock(_queueMutex);
        _quit = true;
        _queueCv.notify_one();
    }

    void Fail(const std::string& why) {
        if (_done) return;
        if (!_startedPosted) FailStart(why);
        else FinishWithError(why);
    }

    void PostStarted(bool ok, const std::string& error) {
        _startedPosted = true;
        auto started = _started;
        MainThreadQueue::Post([started, ok, error] {
            if (started) started(ok, error);
        });
    }

    HRESULT MakeItem() {
        auto interop = winrt::try_get_activation_factory<wgc::GraphicsCaptureItem, IGraphicsCaptureItemInterop>();
        if (!interop) return E_NOINTERFACE;
        return interop->CreateForWindow(_hwnd, winrt::guid_of<wgc::GraphicsCaptureItem>(), winrt::put_abi(_item));
    }

    void SetUp() {
        if (_stopping) {
            FinishWithError("Stopped before the capture started");
            return;
        }
        if (!wgc::GraphicsCaptureSession::IsSupported()) {
            FailStart("Window capture needs Windows 10 version 1903 or later");
            return;
        }
        const HRESULT ihr = _item ? S_OK : MakeItem();
        if (FAILED(ihr) || !_item) {
            FailStart("This window cannot be captured: " + Hex(ihr));
            return;
        }
        const wgc::GraphicsCaptureItem item = _item;
        const auto size = item.Size();
        const UINT dpi = GetDpiForWindow(_hwnd);
        const double scale = _settings.fullDetail ? 1.0 : 96.0 / (dpi ? dpi : 96);
        double w = size.Width * scale, h = size.Height * scale;
        if (w > kMaxWidth || h > kMaxHeight) {
            const double fit = std::min(kMaxWidth / w, kMaxHeight / h);
            w *= fit;
            h *= fit;
        }
        const int width = Even(w), height = Even(h);
        _result.width = width;
        _result.height = height;

        _frames = std::make_unique<WindowVideoFrames>();
        std::string why;
        if (!_frames->Init(width, height, &why)) {
            FailStart(why);
            return;
        }
        ComPtr<IDXGIDevice> dxgi;
        _frames->Device()->QueryInterface(IID_PPV_ARGS(&dxgi));
        winrt::com_ptr<::IInspectable> inspectable;
        const HRESULT dhr = dxgi ? CreateDirect3D11DeviceFromDXGIDevice(dxgi.Get(), inspectable.put()) : E_NOINTERFACE;
        if (FAILED(dhr)) {
            FailStart("The window capture has no graphics device: " + Hex(dhr));
            return;
        }
        _device = inspectable.as<wd3d::IDirect3DDevice>();

        // The app's sound first: its track is in the file only if it starts.
        if (_settings.audio) {
            _sound = std::make_unique<AppSoundCapture>();
            std::weak_ptr<Run> weak = weak_from_this();
            if (!_sound->Start(
                    [weak](const float* samples, int64_t frames, int64_t hostNs) {
                        auto self = weak.lock();
                        if (!self) return;
                        SoundBlock block;
                        block.interleaved.assign(samples, samples + frames * AppSoundCapture::kChannels);
                        block.frames = frames;
                        block.hostNs = hostNs;
                        self->Post([self, block = std::move(block)]() mutable { self->TakeAudio(std::move(block)); });
                    },
                    &why)) {
                _sound.reset();
                _soundNote = "No sound in the video: " + why;
            }
        }
        if (!OpenWriter(width, height, &why)) {
            FailStart(why);
            return;
        }

        _pool = wgc::Direct3D11CaptureFramePool::CreateFreeThreaded(_device, winrt::Windows::Graphics::DirectX::DirectXPixelFormat::B8G8R8A8UIntNormalized, 3, size);
        _poolSize = size;
        std::weak_ptr<Run> weak = weak_from_this();
        _arrived = _pool.FrameArrived([weak](const wgc::Direct3D11CaptureFramePool& pool, const winrt::Windows::Foundation::IInspectable&) {
            auto self = weak.lock();
            if (!self) return;
            try {
                wgc::Direct3D11CaptureFrame frame = pool.TryGetNextFrame();
                if (frame) self->Post([self, frame] { self->OnFrame(frame); });
            } catch (...) {
            }
        });
        _closed = item.Closed([weak](const wgc::GraphicsCaptureItem&, const winrt::Windows::Foundation::IInspectable&) {
            if (auto self = weak.lock()) self->Post([self] { self->StoppedByItself("The window capture stopped: the window closed"); });
        });
        _session = _pool.CreateCaptureSession(item);
        using winrt::Windows::Foundation::Metadata::ApiInformation;
        // The app draws the replayed cursor itself (ExportCursor.h).
        if (ApiInformation::IsPropertyPresent(L"Windows.Graphics.Capture.GraphicsCaptureSession", L"IsCursorCaptureEnabled")) {
            _session.IsCursorCaptureEnabled(false);
        }
        // No yellow frame around the window on screen while it runs (Windows
        // 11; an unpackaged app is allowed without asking).
        if (ApiInformation::IsPropertyPresent(L"Windows.Graphics.Capture.GraphicsCaptureSession", L"IsBorderRequired")) {
            try {
                wgc::GraphicsCaptureAccess::RequestAccessAsync(wgc::GraphicsCaptureAccessKind::Borderless).get();
                _session.IsBorderRequired(false);
            } catch (...) {
            }
        }
        _session.StartCapture();
        Post([this] {
            if (!_done && !_startedPosted) FailStart("This window cannot be captured (is it on screen?)");
        }, kFirstFrameMs);
    }

    bool OpenWriter(int width, int height, std::string* error) {
        // Written beside the file, put in its place at the end: a capture cut
        // short never leaves half a video under the take's name.
        const std::string& finalPath = _settings.path;
        const size_t cut = finalPath.find_last_of("/\\");
        const std::string dir = cut == std::string::npos ? std::string(".") : finalPath.substr(0, cut);
        std::string stem = cut == std::string::npos ? finalPath : finalPath.substr(cut + 1);
        if (const size_t dot = stem.find_last_of('.'); dot != std::string::npos) stem.resize(dot);
        auto made = GetFileSystem().Mkdir(dir);
        if (const auto* e = std::get_if<FSError>(&made); e && !GetFileSystem().Exists(dir)) {
            *error = "The folder " + dir + " could not be made: " + e->message;
            return false;
        }
        _tmpPath = dir + "\\." + stem + ".writing.mp4";
        GetFileSystem().Delete(_tmpPath);

        ComPtr<IMFAttributes> attrs;
        MFCreateAttributes(&attrs, 3);
        attrs->SetUnknown(MF_SINK_WRITER_D3D_MANAGER, _frames->Manager());
        attrs->SetUINT32(MF_READWRITE_ENABLE_HARDWARE_TRANSFORMS, TRUE);
        // The run drops a frame the encoder cannot take in time instead.
        attrs->SetUINT32(MF_SINK_WRITER_DISABLE_THROTTLING, TRUE);
        HRESULT hr = OpenSink(_tmpPath, attrs.Get(), &_sink);
        if (FAILED(hr) || !_sink) {
            *error = "The video file could not be made: " + Hex(hr);
            return false;
        }
        const int fps = _settings.fps;
        const double bitrate = std::min(80e6, std::max(4e6, width * static_cast<double>(height) * fps * 0.1));
        ComPtr<IMFMediaType> out, in;
        MFCreateMediaType(&out);
        out->SetGUID(MF_MT_MAJOR_TYPE, MFMediaType_Video);
        out->SetGUID(MF_MT_SUBTYPE, MFVideoFormat_H264);
        out->SetUINT32(MF_MT_AVG_BITRATE, static_cast<UINT32>(bitrate));
        out->SetUINT32(MF_MT_INTERLACE_MODE, MFVideoInterlace_Progressive);
        out->SetUINT32(MF_MT_MPEG2_PROFILE, eAVEncH264VProfile_High);
        out->SetUINT32(MF_MT_MAX_KEYFRAME_SPACING, static_cast<UINT32>(fps * 2));
        MFSetAttributeSize(out.Get(), MF_MT_FRAME_SIZE, width, height);
        MFSetAttributeRatio(out.Get(), MF_MT_FRAME_RATE, fps, 1);
        MFSetAttributeRatio(out.Get(), MF_MT_PIXEL_ASPECT_RATIO, 1, 1);
        SetColour(out.Get());
        DWORD video = 0;
        hr = _sink->AddStream(out.Get(), &video);
        MFCreateMediaType(&in);
        in->SetGUID(MF_MT_MAJOR_TYPE, MFMediaType_Video);
        in->SetGUID(MF_MT_SUBTYPE, MFVideoFormat_NV12);
        in->SetUINT32(MF_MT_INTERLACE_MODE, MFVideoInterlace_Progressive);
        MFSetAttributeSize(in.Get(), MF_MT_FRAME_SIZE, width, height);
        MFSetAttributeRatio(in.Get(), MF_MT_FRAME_RATE, fps, 1);
        MFSetAttributeRatio(in.Get(), MF_MT_PIXEL_ASPECT_RATIO, 1, 1);
        SetColour(in.Get());
        if (SUCCEEDED(hr)) hr = _sink->SetInputMediaType(video, in.Get(), nullptr);
        if (FAILED(hr)) {
            *error = "The video encoder refused the window's size: " + Hex(hr);
            return false;
        }
        _videoStream = video;
        if (_sound) {
            ComPtr<IMFMediaType> aout, ain;
            MFCreateMediaType(&aout);
            aout->SetGUID(MF_MT_MAJOR_TYPE, MFMediaType_Audio);
            aout->SetGUID(MF_MT_SUBTYPE, MFAudioFormat_AAC);
            aout->SetUINT32(MF_MT_AUDIO_BITS_PER_SAMPLE, 16);
            aout->SetUINT32(MF_MT_AUDIO_SAMPLES_PER_SECOND, static_cast<UINT32>(AppSoundCapture::kRate));
            aout->SetUINT32(MF_MT_AUDIO_NUM_CHANNELS, AppSoundCapture::kChannels);
            aout->SetUINT32(MF_MT_AUDIO_AVG_BYTES_PER_SECOND, 192000 / 8);
            DWORD audio = 0;
            hr = _sink->AddStream(aout.Get(), &audio);
            MFCreateMediaType(&ain);
            ain->SetGUID(MF_MT_MAJOR_TYPE, MFMediaType_Audio);
            ain->SetGUID(MF_MT_SUBTYPE, MFAudioFormat_PCM);
            ain->SetUINT32(MF_MT_AUDIO_BITS_PER_SAMPLE, 16);
            ain->SetUINT32(MF_MT_AUDIO_SAMPLES_PER_SECOND, static_cast<UINT32>(AppSoundCapture::kRate));
            ain->SetUINT32(MF_MT_AUDIO_NUM_CHANNELS, AppSoundCapture::kChannels);
            ain->SetUINT32(MF_MT_AUDIO_BLOCK_ALIGNMENT, AppSoundCapture::kChannels * 2);
            ain->SetUINT32(MF_MT_AUDIO_AVG_BYTES_PER_SECOND, static_cast<UINT32>(AppSoundCapture::kRate) * AppSoundCapture::kChannels * 2);
            if (SUCCEEDED(hr)) hr = _sink->SetInputMediaType(audio, ain.Get(), nullptr);
            if (FAILED(hr)) {
                *error = "The sound encoder could not start: " + Hex(hr);
                return false;
            }
            _audioStream = audio;
            _audioOn = true;
        }
        hr = _sink->BeginWriting();
        if (FAILED(hr)) {
            *error = "The video file could not be written: " + Hex(hr);
            return false;
        }
        _encoder = EncoderName();
        return true;
    }

    // The H.264 encoder the sink writer chose, for the log: its name, and
    // whether it is the GPU's.
    std::string EncoderName() {
        ComPtr<IMFSinkWriterEx> ex;
        if (FAILED(_sink.As(&ex))) return "?";
        GUID category = {};
        ComPtr<IMFTransform> mft;
        for (DWORD i = 0; SUCCEEDED(ex->GetTransformForStream(_videoStream, i, &category, mft.ReleaseAndGetAddressOf())); i++) {
            if (category != MFT_CATEGORY_VIDEO_ENCODER) continue;
            ComPtr<IMFAttributes> attrs;
            if (FAILED(mft->GetAttributes(&attrs)) || !attrs) return "an encoder (software)";
            wchar_t name[256] = {};
            const bool named = SUCCEEDED(attrs->GetString(MFT_FRIENDLY_NAME_Attribute, name, 256, nullptr));
            UINT32 length = 0;
            const bool hardware = SUCCEEDED(attrs->GetStringLength(MFT_ENUM_HARDWARE_URL_Attribute, &length));
            return (named ? os::WideToUtf8(name) : std::string("an encoder")) + (hardware ? " (hardware)" : " (software)");
        }
        return "?";
    }

    void OnFrame(const wgc::Direct3D11CaptureFrame& frame) {
        if (_done || _stopping || !_frames) {
            frame.Close();
            return;
        }
        const auto content = frame.ContentSize();
        // The window resized: the pool follows it (this frame stays good).
        if (content.Width != _poolSize.Width || content.Height != _poolSize.Height) {
            _poolSize = content;
            _pool.Recreate(_device, winrt::Windows::Graphics::DirectX::DirectXPixelFormat::B8G8R8A8UIntNormalized, 3, content);
        }
        auto access = frame.Surface().as<::Windows::Graphics::DirectX::Direct3D11::IDirect3DDxgiInterfaceAccess>();
        ComPtr<ID3D11Texture2D> texture;
        access->GetInterface(IID_PPV_ARGS(&texture));
        // SystemRelativeTime: QPC time in 100 ns units.
        const int64_t hostNs = static_cast<int64_t>(frame.SystemRelativeTime().count()) * 100;
        const int64_t t0 = QpcNs();
        const int slot = _frames->Convert(texture.Get(), content.Width, content.Height);
        _convertNs += QpcNs() - t0;
        _converted++;
        frame.Close();
        if (slot < 0) return;
        if (!_startedPosted) PostStarted(true, "");
        if (_marked) {
            _result.newFrames++;
            QueueFrame(slot, hostNs);
            Place();
            return;
        }
        // Before the mark only the newest frame counts: the video's first.
        if (_last >= 0) _frames->Release(_last);
        _last = slot;
    }

    // A converted frame for the clock to place; its slot is held until the
    // clock releases it.
    void QueueFrame(int slot, int64_t hostNs) {
        const uint64_t id = _nextId++;
        _held.emplace_back(id, slot);
        _clock->Frame(hostNs, id);
    }

    int HeldSlot(uint64_t id) const {
        for (const auto& held : _held) {
            if (held.first == id) return held.second;
        }
        return -1;
    }

    void ReleaseFrame(uint64_t id) {
        for (auto it = _held.begin(); it != _held.end(); ++it) {
            if (it->first != id) continue;
            _frames->Release(it->second);
            _held.erase(it);
            return;
        }
    }

    // Write the output frames the take's clock has reached, and the sound.
    void Place() {
        _clock->Place([this](uint64_t id, int64_t count) { ShowFrame(id, count); }, [this](uint64_t id) { ReleaseFrame(id); });
        PlaceAudio(false);
    }

    void ShowFrame(uint64_t id, int64_t count) {
        const int slot = HeldSlot(id);
        if (slot < 0) {
            _nextSlot += count;
            _result.dropped += count;
            return;
        }
        for (int64_t i = 0; i < count; i++) AppendSlot(slot);
    }

    int64_t SlotHns(int64_t slot) const { return static_cast<int64_t>(std::llround(static_cast<double>(slot) * 1e7 / _settings.fps)); }

    void AppendSlot(int slot) {
        const int64_t pts = SlotHns(_nextSlot), duration = SlotHns(_nextSlot + 1) - pts;
        _nextSlot++;
        MF_SINK_WRITER_STATISTICS st = {};
        st.cb = sizeof(st);
        if (SUCCEEDED(_sink->GetStatistics(_videoStream, &st)) &&
            (_maxBacklog = std::max<int64_t>(_maxBacklog, static_cast<int64_t>(st.qwNumSamplesReceived - st.qwNumSamplesEncoded)),
             static_cast<double>(st.qwNumSamplesReceived - st.qwNumSamplesEncoded) >= kBacklogSeconds * _settings.fps)) {
            _result.dropped++;
            return;
        }
        const int64_t t0 = QpcNs();
        ComPtr<IMFSample> sample = _frames->Sample(slot, pts, duration);
        if (!sample || FAILED(_sink->WriteSample(_videoStream, sample.Get()))) {
            _result.dropped++;
            return;
        }
        _writeNs += QpcNs() - t0;
        _result.frames++;
    }

    void TakeAudio(SoundBlock block) {
        if (!_audioOn || !_marked || _audioClosed || _done) return;
        // A block from before the mark: the clock holds its part before the
        // take's start (no sound goes in from before it).
        _audioQueued.push_back(std::move(block));
        PlaceAudio(false);
    }

    // The sound the take's clock has reached: the samples heard while it
    // moved, each at its take time (a hold's are left out). Ending: the
    // take's clock is noted no more, so the sound up to its last note goes in
    // and the rest is after the end.
    void PlaceAudio(bool ending) {
        if (!_audioOn) return;
        const int64_t endNs = ending ? _clock->LastHostNs() : 0;
        if (!_join) _join = std::make_unique<TakeSoundJoin>(AppSoundCapture::kChannels, AppSoundCapture::kRate);
        const TakeSoundJoin::Out out = [this](const std::vector<const float*>& planes, int64_t count) {
            if (WriteAudio(planes, count)) _result.audioFrames += count;
            else _result.audioDropped += count;
        };
        while (!_audioQueued.empty()) {
            const SoundBlock& b = _audioQueued.front();
            _planes.resize(AppSoundCapture::kChannels);
            for (int c = 0; c < AppSoundCapture::kChannels; c++) {
                _planes[c].resize(static_cast<size_t>(b.frames));
                for (int64_t i = 0; i < b.frames; i++) _planes[c][i] = b.interleaved[static_cast<size_t>(i) * AppSoundCapture::kChannels + c];
            }
            std::vector<const float*> planes;
            for (const auto& p : _planes) planes.push_back(p.data());
            if (!_join->Add(*_clock, b.hostNs, planes, b.frames, out, endNs)) break;
            _audioQueued.pop_front();
        }
        if (ending) _join->Finish(out);
    }

    // The next samples of the video's sound, as 16-bit PCM at their place
    // from the mark.
    bool WriteAudio(const std::vector<const float*>& planes, int64_t count) {
        if (count <= 0) return true;
        const int channels = AppSoundCapture::kChannels;
        const DWORD bytes = static_cast<DWORD>(count * channels * 2);
        ComPtr<IMFMediaBuffer> buffer;
        ComPtr<IMFSample> sample;
        BYTE* data = nullptr;
        if (FAILED(MFCreateMemoryBuffer(bytes, &buffer)) || FAILED(buffer->Lock(&data, nullptr, nullptr))) return false;
        auto* pcm = reinterpret_cast<int16_t*>(data);
        for (int64_t i = 0; i < count; i++) {
            for (int c = 0; c < channels; c++) {
                const float v = planes.empty() ? 0.0f : planes[std::min<size_t>(c, planes.size() - 1)][i];
                pcm[i * channels + c] = static_cast<int16_t>(std::lround(std::clamp(v, -1.0f, 1.0f) * 32767.0f));
            }
        }
        buffer->Unlock();
        buffer->SetCurrentLength(bytes);
        const double rate = AppSoundCapture::kRate;
        const int64_t pts = static_cast<int64_t>(std::llround(static_cast<double>(_audioWritten) * 1e7 / rate));
        const int64_t end = static_cast<int64_t>(std::llround(static_cast<double>(_audioWritten + count) * 1e7 / rate));
        _audioWritten += count;
        if (FAILED(MFCreateSample(&sample))) return false;
        sample->AddBuffer(buffer.Get());
        sample->SetSampleTime(pts);
        sample->SetSampleDuration(end - pts);
        return SUCCEEDED(_sink->WriteSample(_audioStream, sample.Get()));
    }

    void StoppedByItself(const std::string& why) {
        if (_done || _stopping) return;
        // The window went away, or the system stopped the capture: what was
        // written is kept.
        _stopError = why;
        StopNow();
    }

    void StopNow() {
        if (_done || _stopping) return;
        _stopping = true;
        // The frames stop now; the sound runs on a moment for its tail.
        const int64_t tail = _marked && _audioOn ? kAudioTailMs : 0;
        Post([this] {
            CloseCapture();
            // The sound's last blocks are on the queue ahead of the finish.
            if (_sound) _sound->Stop();
            Post([this] { Finish(); });
        }, tail);
    }

    void CloseCapture() {
        if (_pool) {
            _pool.FrameArrived(_arrived);
            if (_item) _item.Closed(_closed);
            if (_session) _session.Close();
            _pool.Close();
        }
        _session = nullptr;
        _pool = nullptr;
        _item = nullptr;
    }

    void Finish() {
        if (_done) return;
        if (!_marked) {
            FinishWithError("Stopped before the take played");
            return;
        }
        // The video ends at the take's last noted time: the frames and sound
        // the notes reach go in, the rest came after the end.
        _audioClosed = true;
        PlaceAudio(true);
        _clock->Finish(_clock->LastTakeMs(), [this](uint64_t id, int64_t count) { ShowFrame(id, count); }, [this](uint64_t id) { ReleaseFrame(id); });
        _result.seconds = static_cast<double>(_nextSlot) / _settings.fps;
        // The sound track runs to the video's end: silence where the app
        // played none (a block the loopback never sent is not a sample lost).
        if (_audioOn) {
            const int64_t target = static_cast<int64_t>(std::llround(_result.seconds * AppSoundCapture::kRate));
            std::vector<float> zeros(4800, 0.0f);
            const std::vector<const float*> planes(AppSoundCapture::kChannels, zeros.data());
            while (_audioWritten < target) {
                if (!WriteAudio(planes, std::min<int64_t>(4800, target - _audioWritten))) break;
            }
        }
        // Drain the encoders before Finalize (#970: a sink still holding
        // samples at Finalize can close the file with none of them).
        const DWORD streams[] = {_videoStream, _audioStream};
        for (int i = 0; i < (_audioOn ? 2 : 1); i++) {
            if (FAILED(_sink->NotifyEndOfSegment(streams[i]))) continue;
            MF_SINK_WRITER_STATISTICS st = {};
            st.cb = sizeof(st);
            const auto giveUp = std::chrono::steady_clock::now() + std::chrono::seconds(2);
            while (SUCCEEDED(_sink->GetStatistics(streams[i], &st)) &&
                   (st.qwNumSamplesEncoded < st.qwNumSamplesReceived || st.qwNumSamplesProcessed < st.qwNumSamplesEncoded) &&
                   std::chrono::steady_clock::now() < giveUp) {
                std::this_thread::sleep_for(std::chrono::milliseconds(1));
            }
        }
        const HRESULT hr = _sink->Finalize();
        _sink.Reset();
        if (FAILED(hr)) {
            FinishWithError("The video could not be written: " + Hex(hr));
            return;
        }
        auto published = GetFileSystem().PublishFile(_tmpPath, _settings.path);
        const auto* placed = std::get_if<PublishOutcome>(&published);
        if (!placed) {
            FinishWithError("The video could not be saved: " + std::get<FSError>(published).message);
            return;
        }
        _result.path = placed->path;
        _result.ok = true;
        _result.error = !_stopError.empty() ? _stopError : _soundNote;
        Post_();
    }

    void FailStart(const std::string& error) {
        CloseCapture();
        if (_sound) _sound->Stop();
        _sink.Reset();
        if (!_tmpPath.empty()) GetFileSystem().Delete(_tmpPath);
        _done = true;
        _running = false;
        PostStarted(false, error);
        Quit();
    }

    void FinishWithError(const std::string& error) {
        CloseCapture();
        if (_sound) _sound->Stop();
        _sink.Reset();
        if (!_tmpPath.empty()) GetFileSystem().Delete(_tmpPath);
        _result.ok = false;
        _result.error = error;
        Post_();
    }

    // The result to the main thread; the queue ends.
    void Post_() {
        _done = true;
        if (_converted > 0) {
            std::fprintf(stderr, "[export-win] %s; %lld frames converted, %.3f ms each (CPU side); %lld written, %.3f ms each, at most %lld waiting to encode; %lld captured frames skipped (no slot), %d slots\n",
                         _encoder.c_str(), static_cast<long long>(_converted), static_cast<double>(_convertNs) / 1e6 / static_cast<double>(_converted),
                         static_cast<long long>(_result.frames), _result.frames ? static_cast<double>(_writeNs) / 1e6 / static_cast<double>(_result.frames) : 0.0, static_cast<long long>(_maxBacklog),
                         static_cast<long long>(_frames ? _frames->Skipped() : 0), _frames ? _frames->SlotsMade() : 0);
        }
        _running = false;
        auto finished = _finished;
        const WindowVideoResult result = _result;
        MainThreadQueue::Post([finished, result] {
            if (finished) finished(result);
        });
        Quit();
    }

    HWND _hwnd;
    WindowVideoSettings _settings;
    IWindowVideoCapture::Started _started;
    IWindowVideoCapture::Finished _finished;
    std::atomic<bool> _running{false};
    std::unique_ptr<TakeFrameClock> _clock;  // its own lock: noted from the main thread

    std::mutex _queueMutex;
    std::condition_variable _queueCv;
    std::deque<std::function<void()>> _jobs;
    std::vector<std::pair<std::chrono::steady_clock::time_point, std::function<void()>>> _timers;
    bool _quit = false;

    // Everything below is the queue's.
    std::unique_ptr<WindowVideoFrames> _frames;
    wd3d::IDirect3DDevice _device{nullptr};
    wgc::GraphicsCaptureItem _item{nullptr};
    wgc::Direct3D11CaptureFramePool _pool{nullptr};
    wgc::GraphicsCaptureSession _session{nullptr};
    winrt::Windows::Graphics::SizeInt32 _poolSize{};
    winrt::event_token _arrived{}, _closed{};
    ComPtr<IMFSinkWriter> _sink;
    DWORD _videoStream = 0, _audioStream = 0;
    std::string _encoder;
    int64_t _maxBacklog = 0;
    std::string _tmpPath;
    std::unique_ptr<AppSoundCapture> _sound;
    std::string _soundNote;  // why the video has no sound, when it has none
    bool _audioOn = false;
    std::deque<SoundBlock> _audioQueued;
    std::unique_ptr<TakeSoundJoin> _join;
    std::vector<std::vector<float>> _planes;
    int64_t _audioWritten = 0;  // sample frames in the track, silence included
    int _last = -1;  // the newest frame's slot before the mark
    std::deque<std::pair<uint64_t, int>> _held;  // the clock's frames: id, slot
    uint64_t _nextId = 0;
    int64_t _nextSlot = 0;
    bool _marked = false, _stopping = false, _audioClosed = false, _done = false, _startedPosted = false;
    std::string _stopError;
    WindowVideoResult _result;
    int64_t _converted = 0, _convertNs = 0, _writeNs = 0;
};

class WindowsWindowVideo final : public IWindowVideoCapture {
public:
    explicit WindowsWindowVideo(HWND hwnd) : _hwnd(hwnd) {}
    ~WindowsWindowVideo() override {
        // The run finishes its file on its own queue; its callbacks are the
        // export's, which guards them.
        if (_run) _run->Stop();
    }

    bool Start(const WindowVideoSettings& settings, Started started, Finished finished, std::string* error) override {
        if (_run && _run->Running()) {
            if (error) *error = "A capture runs already";
            return false;
        }
        if (!_hwnd || !IsWindow(_hwnd)) {
            if (error) *error = "This window cannot be captured";
            return false;
        }
        if (IsIconic(_hwnd)) {
            if (error) *error = "This window cannot be captured while it is minimized";
            return false;
        }
        _run = std::make_shared<Run>(_hwnd, settings, std::move(started), std::move(finished));
        _run->Begin();
        return true;
    }
    void Mark() override {
        if (_run) _run->Mark();
    }
    void NoteTake(double takeMs) override {
        if (_run) _run->NoteTake(takeMs);
    }
    void Stop() override {
        if (_run) _run->Stop();
    }
    bool IsRunning() const override { return _run && _run->Running(); }

private:
    HWND _hwnd;
    std::shared_ptr<Run> _run;
};

}  // namespace

std::unique_ptr<IWindowVideoCapture> MakeWindowsWindowVideo(HWND hwnd) {
    return std::make_unique<WindowsWindowVideo>(hwnd);
}

}  // namespace magerie
