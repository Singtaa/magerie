#include "record/TakePlayer.h"

#include "record/TakeFile.h"
#include "record/StoredPng.h"

#include "fs/FileSystem.h"
#include "fs/LongPath.h"
#include "json/Json.h"

#include <algorithm>
#include <chrono>
#include <cmath>
#include <filesystem>
#include <fstream>
#include <limits>
#include <cstdio>
#include <map>
#include <optional>
#include <variant>

namespace magerie {

namespace {

template <class... Ts>
struct Overloaded : Ts... {
    using Ts::operator()...;
};
template <class... Ts>
Overloaded(Ts...) -> Overloaded<Ts...>;

// The command key's bit where the take was recorded: the recorder's
// "commandKey", else the app's "platform" (takes from before the recorder
// wrote it). 0 when the take does not say.
uint32_t RecordedCommandKey(TakeReader& reader) {
    const std::string key = reader.Meta("commandKey").value_or("");
    if (key == "meta") return Modifier::Meta;
    if (key == "ctrl") return Modifier::Ctrl;
    const std::string platform = reader.Meta("platform").value_or("");
    if (platform == "macos") return Modifier::Meta;
    if (platform == "windows") return Modifier::Ctrl;
    return 0;
}

// Ctrl and Meta trade places: a Mac take's Cmd is Windows' Ctrl, and its
// Ctrl lands on the Windows key (the OS's, so inert), and back.
uint32_t SwapCommand(uint32_t m) {
    const uint32_t rest = m & ~(Modifier::Ctrl | Modifier::Meta);
    return rest | ((m & Modifier::Ctrl) ? Modifier::Meta : 0) | ((m & Modifier::Meta) ? Modifier::Ctrl : 0);
}

int64_t SteadyNs() {
    return std::chrono::duration_cast<std::chrono::nanoseconds>(std::chrono::steady_clock::now().time_since_epoch()).count();
}

// To the microsecond, as a take's times are.
std::string Num(double v) {
    char buf[64];
    std::snprintf(buf, sizeof(buf), "%.3f", v);
    return buf;
}

PointerEventType PointerTypeOf(const std::string& e) {
    if (e == "down") return PointerEventType::Down;
    if (e == "up") return PointerEventType::Up;
    if (e == "cancel") return PointerEventType::Cancel;
    if (e == "enter") return PointerEventType::Enter;
    if (e == "leave") return PointerEventType::Leave;
    if (e == "lost") return PointerEventType::LostCapture;
    return PointerEventType::Move;
}

std::string BaseName(const std::string& path) {
    const size_t cut = path.find_last_of("/\\");
    return cut == std::string::npos ? path : path.substr(cut + 1);
}

// A file name that is safe in any folder: no separators, never empty.
std::string SafeName(const std::string& name, const std::string& fallback) {
    std::string out;
    for (char ch : BaseName(name)) out += (ch == '/' || ch == '\\' || ch == ':') ? '-' : ch;
    return out.empty() || out == "." || out == ".." ? fallback : out;
}

} // namespace

// One input row, parsed once at Load.
struct TakePlayer::Row {
    enum class Kind { Pointer, Key, Modifiers, Scroll, Pinch, Drop, Text, CaptureLost, Window, Drag, Dialog };
    double t = 0;
    Kind kind = Kind::Pointer;
    std::string label;  // "<k>:<e>", for the log
    PointerEvent pointer{};
    KeyboardEvent key{};
    uint32_t modifiers = 0;
    float dx = 0, dy = 0, x = 0, y = 0, magnification = 0;
    bool wheel = false;
    std::vector<std::string> files;
    TakeTextKind textKind = TakeTextKind::Insert;
    std::string text;
    int w = 0, h = 0;
    ExternalDrag drag;
    // A dialog's answer (kind Dialog): files are an open's (the work
    // folder's copies once Load wrote them), path a save's; text the name
    // the take shows (the first file's, the save's), dialogLabel an alert's
    // button.
    std::string dialogKind;  // "web" for a Webpage render's answer
    std::string askKey;      // what asks it: the kind, or "web " + url
    int cssHeight = 0;       // a render's page height, CSS px
    bool timedOut = false, capped = false;
    int button = -1;
    std::string path;
    std::string dialogLabel;
};

// What one paste in the take read from the clipboard.
struct TakePlayer::Paste {
    double t = 0;
    std::string text;
    ClipboardFlavors flavors;
    std::vector<std::string> filePaths;  // extracted under the work folder
    std::string imagePath;               // "" when the paste had no image
};

// The clipboard a replay's paste reads: the next paste's contents. A copy
// inside the replay writes here too, never to the person's clipboard.
class TakePlayer::ReplayClipboard : public IClipboard {
public:
    void Show(const Paste& p) {
        _text = p.text;
        _flavors = p.flavors;
        _files = p.filePaths;
        _image = p.imagePath;
        ++_changes;
    }
    void SetText(const std::string& text) override {
        _text = text;
        _flavors = {};
        _files.clear();
        _image.clear();
        ++_changes;
    }
    std::string GetText() override { return _text; }
    bool HasImage() override { return !_image.empty(); }
    bool GetImageAsFile(const std::string& destPath) override {
        if (_image.empty()) return false;
        auto copied = GetFileSystem().CopyFileData(_image, destPath, nullptr, true);
        return !std::get_if<FSError>(&copied);
    }
    std::string GetImageSourceURL() override { return ""; }
    bool SetImageFromFile(const std::string& srcPath) override {
        SetText("");
        _image = srcPath;
        return true;
    }
    int GetChangeCount() override { return _changes; }
    std::vector<std::string> GetFilePaths() override { return _files; }
    ClipboardFlavors GetFlavors(size_t) override { return _flavors; }
    void SetFlavors(const std::string& text, const ClipboardFlavors& flavors) override {
        SetText(text);
        _flavors = flavors;
    }

private:
    std::string _text;
    ClipboardFlavors _flavors;
    std::vector<std::string> _files;
    std::string _image;
    int _changes = 1;
};

TakePlayer::TakePlayer() = default;
TakePlayer::~TakePlayer() = default;

void TakePlayer::Hold(std::unique_ptr<FileLock> hold) { _hold = std::move(hold); }

void TakePlayer::Unload() {
    _loaded = false;
    _takePath.clear();
    _playing = false;
    ClockOff();
    _rows.clear();
    _pastes.clear();
    _sizes.clear();
    _recordedScale = 0;
    _clipboard.reset();
    _next = _nextPaste = 0;
    _dispatched = 0;
    _endMs = 0;
    // A take loaded next starts at its own start, ungated.
    _lastMs = _fromMs = _playStartMs = 0;
    _gateMs = _untilMs = -1;
    _pausedByPerson = false;
    _shownPaste = static_cast<size_t>(-1);
    CancelDialogs();
    _dialogHoldMs = -1;
    _dialogCounts = _webCounts = {};
    _parkedWeb.clear();
    _posters.clear();
    _answersDialogs = false;
}

bool TakePlayer::Load(const std::string& mgrPath, const std::string& workDir, std::string* error) {
    auto fail = [&](const std::string& why) {
        if (error) *error = why;
        Unload();
        return false;
    };
    Unload();
    const int64_t loadStart = SteadyNs();
    // A read that stops on an error (a damaged page), a row that does not
    // decode or params a row names and the take lacks refuse the whole
    // take: a replay never plays part of one (TakeReader).
    TakeReader reader;
    if (!reader.Open(mgrPath)) return fail("cannot read " + mgrPath);
    // A take recorded where the command key is the other modifier (a Mac
    // take replayed on Windows) plays its Cmd+Z as this platform's undo.
    const uint32_t recordedCommand = RecordedCommandKey(reader);
    const bool swapCommand = recordedCommand != 0 && recordedCommand != Modifier::Command;
    auto mods = [&](uint32_t m) { return swapCommand ? SwapCommand(m) : m; };

    // A dragged item's image, decoded once a hash.
    std::map<std::string, std::optional<ExternalDragImage>> dragImages;
    auto dragImage = [&](const take::DragImageRef& ref) -> std::optional<ExternalDragImage> {
        auto it = dragImages.find(ref.hash);
        if (it == dragImages.end()) {
            std::optional<ExternalDragImage> image;
            ExternalDragImage m;
            if (auto png = reader.CursorPng(ref.hash); png && DecodeStoredPng(*png, &m.rgba, &m.width, &m.height)) image = std::move(m);
            it = dragImages.emplace(ref.hash, std::move(image)).first;
        }
        if (!it->second) return std::nullopt;
        ExternalDragImage out = *it->second;
        out.x = ref.x;
        out.y = ref.y;
        out.w = ref.pw;
        out.h = ref.ph;
        return out;
    };

    // The input.
    const bool haveInput = reader.EachInput([&](const take::InputRow& in) {
        Row r;
        r.t = in.t;
        const bool keep = std::visit(
            Overloaded{
                [&](const take::PointerRow& v) {
                    // A hover over the Recorder panel never reaches the board.
                    // A press there is the panel's and is not in the take; a
                    // board drag that passes over the panel or ends there is
                    // the board's, its moves and its release included.
                    const bool hover = v.e == "move" || v.e == "enter" || v.e == "leave";
                    if (v.ui && hover && v.bs == 0) return false;
                    r.label = "ptr:" + v.e;
                    PointerEvent& p = r.pointer;
                    p.injected = true;
                    p.type = PointerTypeOf(v.e);
                    p.x = v.x;
                    p.y = v.y;
                    p.button = v.b;
                    p.buttons = v.bs;
                    p.modifiers = mods(v.m);
                    p.pointerType = v.dev == "pen" ? PointerType::Pen : v.dev == "touch" ? PointerType::Touch : PointerType::Mouse;
                    p.pressure = v.p;
                    p.tiltX = v.tx;
                    p.tiltY = v.ty;
                    p.twist = v.tw;
                    p.eraser = v.eraser;
                    p.pointerId = v.id;
                    p.timestamp = v.ts;
                    r.kind = Row::Kind::Pointer;
                    return true;
                },
                [&](const take::StateRow& v) {
                    if (v.w > 0 && v.h > 0) _sizes.push_back({in.t, v.w, v.h});
                    if (_recordedScale <= 0) _recordedScale = v.scale;
                    // Where the pointer was at Record: a hover there, so the
                    // board starts from the same hover.
                    r.label = "state:";
                    r.kind = Row::Kind::Pointer;
                    r.pointer.injected = true;
                    r.pointer.type = PointerEventType::Move;
                    r.pointer.pointerType = PointerType::Mouse;
                    r.pointer.x = v.x;
                    r.pointer.y = v.y;
                    r.pointer.buttons = 0;
                    r.pointer.modifiers = mods(v.m);
                    r.pointer.pressure = 1.0f;
                    return true;
                },
                [&](const take::KeyRow& v) {
                    // A key typed into a password prompt: the take has its
                    // time only, and the replay's terminal has no shell.
                    if (v.hidden) return false;
                    r.label = "key:" + v.e;
                    r.kind = Row::Kind::Key;
                    r.key.type = v.e == "up" ? KeyEventType::Up : KeyEventType::Down;
                    r.key.key = v.key;
                    r.key.code = v.code;
                    r.key.modifiers = mods(v.m);
                    r.key.repeat = v.repeat;
                    r.key.isComposing = v.composing;
                    return true;
                },
                [&](const take::ModsRow& v) {
                    r.label = "mods:";
                    r.kind = Row::Kind::Modifiers;
                    r.modifiers = mods(v.m);
                    return true;
                },
                [&](const take::ScrollRow& v) {
                    r.label = "scroll:";
                    r.kind = Row::Kind::Scroll;
                    r.dx = v.dx;
                    r.dy = v.dy;
                    r.x = v.x;
                    r.y = v.y;
                    r.wheel = v.wheel;
                    return true;
                },
                [&](const take::PinchRow& v) {
                    r.label = "pinch:";
                    r.kind = Row::Kind::Pinch;
                    r.magnification = v.mag;
                    r.x = v.x;
                    r.y = v.y;
                    return true;
                },
                [&](const take::DropRow& v) {
                    r.label = "drop:";
                    r.kind = Row::Kind::Drop;
                    r.x = v.x;
                    r.y = v.y;
                    for (const auto& f : v.files) r.files.push_back(f.path);
                    return true;
                },
                [&](const take::TextRow& v) {
                    if (v.hidden) return false;
                    r.label = "text:" + v.e;
                    r.kind = Row::Kind::Text;
                    r.textKind = v.e == "mark" ? TakeTextKind::Mark : v.e == "unmark" ? TakeTextKind::Unmark : TakeTextKind::Insert;
                    r.text = v.text;
                    return true;
                },
                [&](const take::LostRow&) {
                    r.label = "lost:";
                    r.kind = Row::Kind::CaptureLost;
                    return true;
                },
                // A resize during the take: the window follows, as the
                // layout did (input is in window points).
                [&](const take::WindowRow& v) {
                    if (v.w <= 0 || v.h <= 0) return false;
                    _sizes.push_back({in.t, v.w, v.h});
                    r.label = "window:";
                    r.kind = Row::Kind::Window;
                    r.w = v.w;
                    r.h = v.h;
                    return true;
                },
                // cursor, focus and scale rows: the app-drawn cursor's
                // (slice 5) and what the readable layer says; not input. A
                // focus loss plays as the rows it caused (the capture lost,
                // the key-ups).
                [&](const take::DragRow& v) {
                    r.label = "drag:" + v.ph;
                    r.kind = Row::Kind::Drag;
                    ExternalDrag& d = r.drag;
                    d.phase = v.ph == "enter" ? ExternalDrag::Phase::Enter : v.ph == "move" ? ExternalDrag::Phase::Move : ExternalDrag::Phase::Exit;
                    d.x = v.x;
                    d.y = v.y;
                    d.op = v.op;
                    d.count = v.n;
                    for (const auto& ref : v.items) {
                        if (auto image = dragImage(ref)) d.images.push_back(std::move(*image));
                    }
                    return true;
                },
                [&](const take::DialogRow& v) {
                    r.label = "dialog:" + v.kind;
                    r.kind = Row::Kind::Dialog;
                    r.dialogKind = v.kind;
                    r.askKey = v.kind;
                    r.button = v.button;
                    r.dialogLabel = v.label;
                    r.path = v.path;
                    const auto base = [](const std::string& p) { return p.substr(p.find_last_of("/\\") + 1); };
                    for (const auto& f : v.files) {
                        r.files.push_back(f.path);
                        // A folder has no bytes: an empty one in the work
                        // folder stands for it (marked so Load makes it).
                        if (f.dir) r.files.back() = "\x01" + f.path;
                    }
                    r.text = v.kind == "save" ? base(v.path) : v.kind == "eyedropper" ? v.color : v.files.empty() ? "" : base(v.files.front().path);
                    return true;
                },
                [&](const take::CursorRow&) { return false; },
                [&](const take::FocusRow&) { return false; },
                [&](const take::ScaleRow&) { return false; },
            },
            in.body);
        if (keep) _rows.push_back(std::move(r));
    });
    if (!haveInput) return fail(mgrPath + " is not a take");
    std::stable_sort(_rows.begin(), _rows.end(), [](const Row& a, const Row& b) { return a.t < b.t; });
    // A take that kept its dialogs' answers (its meta says so; a punch-in's
    // rows in a take from before do too) answers them; one from before shows
    // its dialogs, as it always did.
    _answersDialogs = reader.Meta("dialogs").value_or("") == "answered" ||
                      std::any_of(_rows.begin(), _rows.end(), [](const Row& r) { return r.kind == Row::Kind::Dialog; });

    _endMs = reader.PathEndMs();
    if (_endMs <= 0 && !_rows.empty()) _endMs = _rows.back().t;

    // The pastes: each `paste` note with the payloads written for it (those
    // after the note before it, up to its own time).
    struct PasteNote {
        double t;
        std::string what;
    };
    std::vector<PasteNote> notes;
    reader.EachUi([&](const take::UiRow& u) {
        if (u.kind != "paste") return;
        json::Value v;
        // A ui note is JS's own; its "what" is the paste's kind.
        if (json::Parse(u.json, v)) notes.push_back({u.t, v.StringOr("what", "")});
    });
    using PayloadRow = TakeReader::PayloadRow;
    std::vector<PayloadRow> payloads;
    reader.EachPayload([&](const PayloadRow& p) {
        if (p.kind == "pasteFile" || p.kind == "pasteText" || p.kind == "pasteClip" || p.kind == "pasteImage") payloads.push_back(p);
    });
    auto bytesOf = [&](const PayloadRow& p) {
        std::string out;
        reader.EachChunk(p.hash, [&](const char* d, size_t n) { out.append(d, n); });
        return out;
    };
    // A file's bytes straight to `dest`, a chunk at a time.
    auto writeOut = [&](const PayloadRow& p, const std::string& dest) {
        std::error_code ec;
        std::filesystem::create_directories(std::filesystem::path(OsFsPath(dest)).parent_path(), ec);
        std::ofstream out(OsFsPath(dest), std::ios::binary | std::ios::trunc);
        if (!out) return false;
        reader.EachChunk(p.hash, [&](const char* d, size_t n) { out.write(d, static_cast<std::streamsize>(n)); });
        return static_cast<bool>(out);
    };
    size_t pi = 0;
    double prevT = -1;
    for (size_t n = 0; n < notes.size(); ++n) {
        Paste paste;
        paste.t = notes[n].t;
        std::string clipJson;
        std::vector<std::string> recordedPaths;
        for (; pi < payloads.size() && payloads[pi].t <= notes[n].t + 0.05; ++pi) {
            const PayloadRow& p = payloads[pi];
            if (p.t <= prevT || p.size < 0) continue;
            const std::string dir = workDir + "/paste-" + std::to_string(n + 1);
            if (p.kind == "pasteFile") {
                const std::string dest = dir + "/" + SafeName(p.name, "file-" + std::to_string(p.seq));
                if (writeOut(p, dest)) paste.filePaths.push_back(dest);
            } else if (p.kind == "pasteImage") {
                const std::string dest = dir + "/" + SafeName(p.name, "clipboard.png");
                if (writeOut(p, dest)) paste.imagePath = dest;
            } else if (p.kind == "pasteText") {
                paste.text = bytesOf(p);
            } else if (p.kind == "pasteClip") {
                clipJson = bytesOf(p);
            }
        }
        // The snapshot the paste classified (a take from before pasteClip
        // has its text and files only).
        json::Value clip;
        if (!clipJson.empty() && json::Parse(clipJson, clip) && clip.IsObject()) {
            paste.text = clip.StringOr("text", paste.text);
            paste.flavors.html = clip.StringOr("html", "");
            paste.flavors.tsv = clip.StringOr("tsv", "");
            paste.flavors.truncated = clip.BoolOr("truncated", false);
            if (const json::Value* types = clip.FindArray("types")) {
                for (const auto& s : types->AsArray()) if (s.IsString()) paste.flavors.types.push_back(s.AsString());
            }
            if (const json::Value* urls = clip.FindArray("urls")) {
                for (const auto& s : urls->AsArray()) if (s.IsString()) paste.flavors.urls.push_back(s.AsString());
            }
            if (!clip.BoolOr("hasImage", false)) paste.imagePath.clear();
        }
        _pastes.push_back(std::move(paste));
        prevT = notes[n].t;
    }
    // A drop's files from the take's bytes (dropFile payloads, written right
    // after their drop row, one a regular file), under the work folder: the
    // replay needs no Finder and no file where it was. A take from before
    // them, or a file that could not be read, drops the recorded path.
    {
        std::vector<PayloadRow> dropped;
        reader.EachPayload([&](const PayloadRow& p) {
            if (p.kind == "dropFile") dropped.push_back(p);
        });
        size_t di = 0;
        int dropN = 0;
        for (Row& r : _rows) {
            if (r.kind != Row::Kind::Drop) continue;
            ++dropN;
            for (std::string& path : r.files) {
                const std::string name = path.substr(path.find_last_of("/\\") + 1);
                while (di < dropped.size() && dropped[di].t < r.t - 0.05) ++di;
                if (di >= dropped.size() || dropped[di].name != name || dropped[di].t > r.t + 1000) continue;
                const PayloadRow& p = dropped[di++];
                if (p.size < 0) continue;
                const std::string dest = workDir + "/drop-" + std::to_string(dropN) + "/" + SafeName(p.name, "file-" + std::to_string(p.seq));
                if (writeOut(p, dest)) path = dest;
            }
        }
    }
    // A dialog's answer, its paths in the work folder: an open's files from
    // the take's bytes (dialogFile payloads, as a drop's), a folder it
    // picked as an empty one there, a save's path there under the name the
    // take gave. A file whose bytes the take lacks is left out of the
    // answer: a replay never opens, and so never saves over, the person's
    // own file.
    {
        std::vector<PayloadRow> picked;
        reader.EachPayload([&](const PayloadRow& p) {
            if (p.kind == "dialogFile") picked.push_back(p);
        });
        size_t di = 0;
        int dialogN = 0;
        for (Row& r : _rows) {
            if (r.kind != Row::Kind::Dialog) continue;
            ++dialogN;
            const std::string dir = workDir + "/dialog-" + std::to_string(dialogN);
            if (r.dialogKind == "save") {
                if (r.path.empty()) continue;
                const std::string name = r.path.substr(r.path.find_last_of("/\\") + 1);
                std::error_code ec;
                std::filesystem::create_directories(OsFsPath(dir), ec);
                r.path = dir + "/" + SafeName(name, "saved");
                continue;
            }
            std::vector<std::string> kept;
            for (const std::string& recorded : r.files) {
                if (!recorded.empty() && recorded[0] == '\x01') {
                    const std::string folder = recorded.substr(1);
                    const std::string dest = dir + "/" + SafeName(folder.substr(folder.find_last_of("/\\") + 1), "folder");
                    std::error_code ec;
                    if (std::filesystem::create_directories(OsFsPath(dest), ec) || std::filesystem::is_directory(OsFsPath(dest), ec)) {
                        kept.push_back(dest);
                    }
                    continue;
                }
                const std::string name = recorded.substr(recorded.find_last_of("/\\") + 1);
                while (di < picked.size() && picked[di].t < r.t - 0.05) ++di;
                if (di >= picked.size() || picked[di].name != name || picked[di].t > r.t + 1000) continue;
                const PayloadRow& p = picked[di++];
                if (p.size < 0) continue;
                const std::string dest = dir + "/" + SafeName(p.name, "file-" + std::to_string(p.seq));
                if (writeOut(p, dest)) kept.push_back(dest);
            }
            r.files = std::move(kept);
        }
    }
    // A Webpage node's renders (`web` ui notes, each with its PNG as a `web`
    // payload; noteWebSnapshot): each the answer to a render the replay asks
    // for of that address, at the time the take's came, the PNG in the work
    // folder. A note whose bytes the take lacks answers with an error.
    {
        struct WebNote {
            double t;
            std::string url, title;
            int64_t payload;
            int cssHeight;
            bool timedOut, capped;
        };
        std::vector<WebNote> webNotes;
        struct PosterNote {
            std::string key, posterJson;
            int64_t payload;
        };
        std::vector<PosterNote> posterNotes;
        reader.EachUi([&](const take::UiRow& u) {
            if (u.kind == "webPoster") {
                json::Value v;
                std::vector<json::RawMember> raw;
                if (!json::Parse(u.json, v) || !v.IsObject() || !json::ParseObjectMembers(u.json, raw)) return;
                const json::Value* poster = v.FindObject("poster");
                const std::string key = v.StringOr("key", "");
                if (key.empty() || !poster) return;
                // The poster's words as the take wrote them.
                auto it = std::find_if(raw.begin(), raw.end(), [](const json::RawMember& m) { return m.key == "poster"; });
                if (it == raw.end()) return;
                posterNotes.push_back({key, std::string(it->value), static_cast<int64_t>(v.NumberOr("payload", 0))});
                return;
            }
            if (u.kind != "web") return;
            json::Value v;
            if (!json::Parse(u.json, v) || !v.IsObject()) return;
            webNotes.push_back({u.t, v.StringOr("url", ""), v.StringOr("title", ""), static_cast<int64_t>(v.NumberOr("payload", 0)),
                                static_cast<int>(v.NumberOr("height", 0)), v.BoolOr("timedOut", false), v.BoolOr("capped", false)});
        });
        std::map<int64_t, PayloadRow> pages;
        reader.EachPayload([&](const PayloadRow& p) {
            if (p.kind == "web" || p.kind == "webPoster") pages[p.seq] = p;
        });
        // A video's poster as the take's board showed it, its thumbnail in
        // the work folder: the replay draws it with no network.
        int posterN = 0;
        for (const PosterNote& n : posterNotes) {
            Poster poster{n.key, n.posterJson, ""};
            auto p = pages.find(n.payload);
            if (n.payload > 0 && p != pages.end() && p->second.size > 0 && p->second.kind == "webPoster") {
                const std::string dest = workDir + "/poster-" + std::to_string(++posterN) + "/thumbnail";
                if (writeOut(p->second, dest)) poster.path = dest;
            }
            _posters.push_back(std::move(poster));
        }
        int webN = 0;
        for (const WebNote& n : webNotes) {
            if (n.url.empty()) continue;
            Row r;
            r.t = n.t;
            r.kind = Row::Kind::Dialog;
            r.label = "web:render";
            r.dialogKind = "web";
            r.askKey = "web " + n.url;
            r.dialogLabel = n.title;
            r.cssHeight = n.cssHeight;
            r.timedOut = n.timedOut;
            r.capped = n.capped;
            auto p = pages.find(n.payload);
            if (p != pages.end() && p->second.size > 0 && p->second.kind == "web") {
                const std::string dest = workDir + "/web-" + std::to_string(++webN) + "/page.png";
                if (writeOut(p->second, dest)) r.path = dest;
            }
            _rows.push_back(std::move(r));
        }
        if (!webNotes.empty()) std::stable_sort(_rows.begin(), _rows.end(), [](const Row& a, const Row& b) { return a.t < b.t; });
    }
    if (reader.Damage().empty()) reader.Verify();
    const std::string damage = reader.Damage();
    if (!damage.empty()) return fail(std::filesystem::path(OsFsPath(mgrPath)).filename().string() + " is damaged (" + damage + ")");
    _clipboard = std::make_unique<ReplayClipboard>();
    _loaded = true;
    _takePath = mgrPath;
    _cost = {};
    _cost.loadMs = static_cast<double>(SteadyNs() - loadStart) / 1e6;
    return true;
}

bool TakePlayer::Play(double fromMs, double rate) {
    if (!_loaded) return false;
    // Too big for the screen: the window could not take the take's size.
    if (!Fit().fits) return false;
    // A play from elsewhere starts the timers' take clock afresh.
    ClockOff();
    // An ask the last play left waiting gets no answer from this one.
    CancelDialogs();
    _dialogHoldMs = -1;
    _dialogCounts = _webCounts = {};
    _parkedWeb.clear();
    _fromMs = _playStartMs = std::max(0.0, fromMs);
    _rate = rate;
    _gateMs = -1;
    _untilMs = -1;
    _pausedByPerson = false;
    _startNs = ClockNs();
    _tickClockMs = -1;
    _lastMs = _fromMs;
    _next = static_cast<size_t>(std::lower_bound(_rows.begin(), _rows.end(), _fromMs, [](const Row& r, double t) { return r.t < t; }) -
                                _rows.begin());
    _nextPaste = 0;
    _shownPaste = static_cast<size_t>(-1);
    _dispatchedLog.clear();
    // Input is in window points: the window first, as the take had it there.
    SizeWindowFor(_fromMs);
    const double loadMs = _cost.loadMs;
    _cost = {};
    _cost.loadMs = loadMs;
    _playing = true;
    return true;
}

bool TakePlayer::Resume(double rate) {
    if (!_loaded || _playing || (_next >= _rows.size() && _lastMs >= _endMs)) return false;
    if (rate >= 0) _rate = rate;
    _untilMs = -1;
    _fromMs = _playStartMs = _lastMs;
    _startNs = ClockNs();
    _tickClockMs = -1;
    // A dialog's wait counts from here: a pause is not the app's slowness.
    if (_dialogHoldMs >= 0) _dialogWaitNs = SteadyNs();
    _playing = true;
    _pausedByPerson = false;
    return true;
}

void TakePlayer::Pause() {
    if (!_playing) return;
    _lastMs = NowMs();
    _playing = false;
    ClockOff();
}

void TakePlayer::PushClock(double ms) {
    if (!_doors.clock) return;
    _clockOn = true;
    _doors.clock(ms);
}

void TakePlayer::ClockOff() {
    if (!_clockOn) return;
    _clockOn = false;
    if (_doors.clockOff) _doors.clockOff();
}

void TakePlayer::SetGate(double ms) {
    // A clock waiting at the gate goes on from it when the gate moves on or
    // lifts, from now: from the tick that found it there, the take would
    // jump the wait since that tick (a few ms a hold), and an export's
    // sound would fall behind its pictures by them.
    if (_playing && _rate > 0 && _gateMs >= 0 && (ms < 0 || ms > _gateMs) && ClockMs() > _gateMs) {
        _fromMs = _gateMs;
        _startNs = ClockNs();
    }
    _gateMs = ms;
}

double TakePlayer::ClockMs() const {
    if (_rate <= 0) return _next < _rows.size() ? _rows[_next].t : _endMs;
    return _fromMs + static_cast<double>(ClockNs() - _startNs) / 1e6 * _rate;
}

int64_t TakePlayer::ClockNs() const {
    return _stepped ? _stepBaseNs + static_cast<int64_t>(std::llround(_steppedMs * 1e6)) : SteadyNs();
}

void TakePlayer::SetSteppedClock(bool on) {
    if (on == _stepped) return;
    const int64_t now = ClockNs();
    if (on) {
        _stepBaseNs = now;
        _steppedMs = 0;
        _stepped = true;
        return;
    }
    // The wall's clock from here: a play under way goes on where the steps
    // had it.
    _stepped = false;
    _startNs += SteadyNs() - now;
}

void TakePlayer::Step(double ms) {
    if (_stepped && ms > 0) _steppedMs += ms;
}

double TakePlayer::NowMs() const {
    // While a row is handled, its time: what the take's handler read
    // (TakeRecorder::ClockMs).
    if (_dispatching) return _dispatchMs;
    if (!_playing) return _lastMs;
    double clock = ClockMs();
    if (const double hold = HoldMs(); hold >= 0) clock = std::min(clock, hold);
    if (_untilMs >= 0) clock = std::min(clock, _untilMs);
    return clock;
}

double TakePlayer::HoldMs() const {
    if (_gateMs < 0) return _dialogHoldMs;
    if (_dialogHoldMs < 0) return _gateMs;
    return std::min(_gateMs, _dialogHoldMs);
}

void TakePlayer::AskDialog(const std::string& kind, DialogAnswerFn answer) {
    if (!answer) return;
    _asks.push_back({kind, std::move(answer), ++_askSeq});
}

uint64_t TakePlayer::AskWebRender(const std::string& url, DialogAnswerFn answer) {
    if (!answer) return 0;
    const std::string key = "web " + url;
    DropParkedWeb(ParkedClockMs() - _dialogWaitMs);
    for (auto p = _parkedWeb.begin(); p != _parkedWeb.end(); ++p) {
        if (_rows[*p].askKey != key) continue;
        const TakeDialogAnswer a = AnswerOf(_rows[*p]);
        _parkedWeb.erase(p);
        ++_webCounts.answered;
        answer(a);
        return 0;
    }
    const bool ahead = std::any_of(_rows.begin() + static_cast<std::ptrdiff_t>(std::min(_next, _rows.size())), _rows.end(),
                                   [&](const Row& r) { return r.kind == Row::Kind::Dialog && r.askKey == key; });
    if (!ahead) {
        ++_webCounts.refused;
        TakeDialogAnswer a;
        a.error = "This page isn't in the take";
        answer(a);
        return 0;
    }
    const uint64_t id = kAskIdBase + ++_askSeq;
    _asks.push_back({key, std::move(answer), id});
    return id;
}

std::string TakePlayer::PostersJson() const {
    std::string out = "[";
    for (const Poster& p : _posters) {
        if (out.size() > 1) out += ",";
        out += "{\"key\":" + json::Quote(p.key) + ",\"poster\":" + p.posterJson + ",\"path\":" + json::Quote(p.path) + "}";
    }
    return out + "]";
}

void TakePlayer::CancelAsk(uint64_t id) {
    auto it = std::find_if(_asks.begin(), _asks.end(), [id](const DialogAsk& a) { return a.id == id; });
    if (it == _asks.end()) return;
    DialogAsk ask = std::move(*it);
    _asks.erase(it);
    ++CountsFor(ask.key).cancelled;
    // Answered once, a cancel too, as the renderer does.
    TakeDialogAnswer cancelled;
    cancelled.error = "Cancelled";
    ask.answer(cancelled);
}

TakeDialogAnswer TakePlayer::AnswerOf(const Row& r) {
    TakeDialogAnswer a;
    a.button = r.button;
    if (r.dialogKind == "open") a.paths = r.files;
    else if (r.dialogKind == "save") a.path = r.path;
    else if (r.dialogKind == "eyedropper") a.color = r.text;
    else if (r.dialogKind == "web") {
        a.ok = !r.path.empty();
        a.path = r.path;
        a.error = a.ok ? "" : "The take's render of this page could not be read";
        a.cssHeight = r.cssHeight;
        a.title = r.dialogLabel;
        a.timedOut = r.timedOut;
        a.capped = r.capped;
    }
    return a;
}

double TakePlayer::ParkedClockMs() const {
    if (_dispatching) return _dispatchMs;
    const double row = _next > 0 && _next <= _rows.size() ? _rows[_next - 1].t : 0;
    const double clock = NowMs();
    return _rate > 0 && std::isfinite(clock) ? std::max(clock, row) : row;
}

void TakePlayer::DropParkedWeb(double beforeMs) {
    auto gone = std::remove_if(_parkedWeb.begin(), _parkedWeb.end(), [&](size_t i) {
        if (i < _rows.size() && _rows[i].t >= beforeMs) return false;
        ++_webCounts.missed;
        return true;
    });
    _parkedWeb.erase(gone, _parkedWeb.end());
}

bool TakePlayer::AnswerDialog(const Row& row) {
    for (const DialogAsk& a : _asks) {
        if (a.key != row.askKey) continue;
        ReleaseDialogHold();
        return true;
    }
    if (row.dialogKind == "web") {
        _parkedWeb.push_back(_next);
        return true;
    }
    if (_dialogHoldMs < 0 || _dialogHoldMs != row.t) {
        _dialogHoldMs = row.t;
        _dialogWaitNs = SteadyNs();
        return false;
    }
    if (static_cast<double>(SteadyNs() - _dialogWaitNs) / 1e6 < _dialogWaitMs) return false;
    // Never asked: the take goes on, the answer unused.
    ++CountsFor(row.askKey).missed;
    ReleaseDialogHold();
    return true;
}

void TakePlayer::ReleaseDialogHold() {
    if (_dialogHoldMs < 0) return;
    // The clock waited at the hold: it goes on from there, as at a gate.
    if (_playing && _rate > 0 && ClockMs() > _dialogHoldMs && (_gateMs < 0 || _gateMs > _dialogHoldMs)) {
        _fromMs = _dialogHoldMs;
        _startNs = ClockNs();
    }
    _dialogHoldMs = -1;
}

void TakePlayer::CancelDialogs() {
    // An answer can ask again: the ones waiting now, then those.
    DropParkedWeb(std::numeric_limits<double>::infinity());
    std::vector<DialogAsk> asks;
    asks.swap(_asks);
    for (DialogAsk& a : asks) {
        ++CountsFor(a.key).cancelled;
        TakeDialogAnswer cancelled;
        if (IsWebKey(a.key)) cancelled.error = "Cancelled";
        a.answer(cancelled);
    }
}

std::string TakePlayer::DialogsJson() const {
    std::string out = "[";
    for (const Row& r : _rows) {
        if (r.kind != Row::Kind::Dialog || r.dialogKind == "web") continue;
        if (out.size() > 1) out += ",";
        out += "[" + Num(r.t) + "," + json::Quote(r.dialogKind) + "," + json::Quote(r.text) + "," +
               std::to_string(r.files.size() > 1 ? r.files.size() - 1 : 0) + "," + json::Quote(r.dialogLabel) + "]";
    }
    return out + "]";
}

IClipboard* TakePlayer::Clipboard() {
    return _playing ? _clipboard.get() : nullptr;
}

// The clipboard holds what the next paste in the take read.
void TakePlayer::PreparePasteFor(double t) {
    while (_nextPaste < _pastes.size() && _pastes[_nextPaste].t < t - 0.05) ++_nextPaste;
    if (_nextPaste < _pastes.size() && _clipboard && _shownPaste != _nextPaste) {
        _shownPaste = _nextPaste;
        _clipboard->Show(_pastes[_nextPaste]);
    }
}

bool TakePlayer::PersonInput(bool pauses, float x, float y, bool hasPoint) {
    if (!_loaded || _dispatching || !_playing) return false;
    if (hasPoint && _panelW > 0 && _panelH > 0 && x >= _panelX && y >= _panelY && x < _panelX + _panelW && y < _panelY + _panelH) {
        return false;
    }
    if (pauses) {
        Pause();
        _pausedByPerson = true;
    }
    return true;
}

void TakePlayer::Dispatch(const Row& r) {
    struct Flag {
        bool& f;
        explicit Flag(bool& v) : f(v) { f = true; }
        ~Flag() { f = false; }
    } dispatching(_dispatching);
    _dispatchMs = r.t;
    ++_dispatched;
    _dispatchedLog.push_back(r.label);
    switch (r.kind) {
        case Row::Kind::Pointer: if (_doors.pointer) _doors.pointer(r.pointer); break;
        case Row::Kind::Key: if (_doors.key) _doors.key(r.key); break;
        case Row::Kind::Modifiers: if (_doors.modifiers) _doors.modifiers(r.modifiers); break;
        case Row::Kind::Scroll: if (_doors.scroll) _doors.scroll(r.dx, r.dy, r.x, r.y, r.wheel); break;
        case Row::Kind::Pinch: if (_doors.magnify) _doors.magnify(r.magnification, r.x, r.y); break;
        case Row::Kind::Drop: if (_doors.drop) _doors.drop(r.files, r.x, r.y); break;
        case Row::Kind::Dialog: {
            auto it = std::find_if(_asks.begin(), _asks.end(), [&](const DialogAsk& a) { return a.key == r.askKey; });
            if (it == _asks.end()) break;
            DialogAnswerFn answer = std::move(it->answer);
            _asks.erase(it);
            ++CountsFor(r.askKey).answered;
            answer(AnswerOf(r));
            break;
        }
        case Row::Kind::Text: if (_doors.text) _doors.text(r.textKind, r.text); break;
        case Row::Kind::CaptureLost: if (_doors.captureLost) _doors.captureLost(); break;
        case Row::Kind::Window: if (_doors.window) _doors.window(r.w, r.h); break;
        case Row::Kind::Drag: if (_doors.drag) _doors.drag(r.drag); break;
    }
}

bool TakePlayer::StartsFrame(const Row& r) {
    switch (r.kind) {
        case Row::Kind::Pointer:
            return r.pointer.type == PointerEventType::Down || r.pointer.type == PointerEventType::Up ||
                   r.pointer.type == PointerEventType::Cancel;
        case Row::Kind::Key: return r.key.type == KeyEventType::Down;
        case Row::Kind::Drop:
        case Row::Kind::Dialog:
        case Row::Kind::CaptureLost:
        case Row::Kind::Window: return true;
        default: return false;
    }
}

const TakePlayer::Size* TakePlayer::SizeAt(double ms) const {
    const Size* at = nullptr;
    for (const auto& s : _sizes) {
        if (s.t > ms && at) break;
        at = &s;
    }
    return at;
}

TakePlayer::ScreenFit TakePlayer::Fit() const {
    ScreenFit f;
    for (const auto& s : _sizes) {
        f.takeW = std::max(f.takeW, s.w);
        f.takeH = std::max(f.takeH, s.h);
    }
    int w = 0, h = 0;
    if (_roomForTestsW > 0 && _roomForTestsH > 0) {
        w = _roomForTestsW;
        h = _roomForTestsH;
    } else if (!_doors.room || !_doors.room(w, h) || w <= 0 || h <= 0) {
        return f;
    }
    f.roomW = w;
    f.roomH = h;
    f.fits = f.takeW <= w && f.takeH <= h;
    return f;
}

bool TakePlayer::StartSize(int& w, int& h) const {
    const Size* at = SizeAt(0);
    if (!at) return false;
    w = at->w;
    h = at->h;
    return true;
}

void TakePlayer::SizeWindowFor(double ms) {
    const Size* at = SizeAt(ms);
    if (at && _doors.window) _doors.window(at->w, at->h);
}

bool TakePlayer::Tick() {
    if (!_playing) return false;
    const int64_t start = SteadyNs();
    int64_t inDoors = 0;
    // At the gate the clock waits: it goes on from the gate, not from where
    // the wall clock got to meanwhile.
    if (const double hold = HoldMs(); _rate > 0 && hold >= 0 && ClockMs() > hold) {
        _fromMs = hold;
        _startNs = ClockNs();
    }
    // An export's pace: a late frame takes the take on by the pace only, and
    // waits out the rest (SetFramePace).
    if (_rate > 0 && _paceMs > 0 && _tickClockMs >= 0 && ClockMs() > _tickClockMs + _paceMs) {
        _fromMs = _tickClockMs + _paceMs;
        _startNs = ClockNs();
        ++_cost.paced;
    }
    _tickClockMs = _rate > 0 ? ClockMs() : -1;
    // As fast as frames go: every row up to the gate (and the scrub's end).
    double now = _rate > 0 ? NowMs() : HoldMs() >= 0 ? HoldMs() : std::numeric_limits<double>::infinity();
    if (_untilMs >= 0) now = std::min(now, _untilMs);
    bool any = false;
    // At any rate a press, a release, a key down, a drop or a resize starts
    // a frame of its own: the moves before it are laid out and hovered
    // first, as the person's frames had them (a control a hover shows is
    // there to press), also when a slow frame left several due at once. A
    // key's text stays with its key down, as the OS sends them. At most
    // kCatchUpRows rows a frame.
    size_t sent = 0;
    // A row's door can pause the player (a press on the board in a replay
    // pauses it): stop there.
    while (_playing && _next < _rows.size() && _rows[_next].t <= now) {
        if (sent > 0 && (StartsFrame(_rows[_next]) || sent >= kCatchUpRows)) break;
        ++sent;
        const Row& r = _rows[_next];
        PreparePasteFor(r.t);
        const int64_t doorStart = SteadyNs();
        // The timers the take's earlier input set fire before this row, as
        // they did in the take (theirs is the app's time, behind the doors).
        // One that pauses the take leaves the row for the resume.
        PushClock(r.t);
        if (!_playing) break;
        // A dialog's answer waits for the app's ask (AnswerDialog).
        if (r.kind == Row::Kind::Dialog && !AnswerDialog(r)) break;
        ++_next;
        Dispatch(r);
        inDoors += SteadyNs() - doorStart;
        any = true;
    }
    if (!_parkedWeb.empty()) DropParkedWeb(ParkedClockMs() - _dialogWaitMs);
    if (_playing) {
        const int64_t doorStart = SteadyNs();
        PushClock(NowMs());
        inDoors += SteadyNs() - doorStart;
    }
    if (_playing && _next >= _rows.size() && NowMs() >= _endMs) {
        _lastMs = _endMs;
        _playing = false;
        // An ask the take never answered: as the dialog's Cancel.
        CancelDialogs();
    }
    // A scrub's end: every row up to it run, and no change before it waiting.
    if (_playing && _untilMs >= 0 && (_next >= _rows.size() || _rows[_next].t > _untilMs) &&
        (HoldMs() < 0 || HoldMs() > _untilMs) && (_rate <= 0 || ClockMs() >= _untilMs)) {
        _lastMs = _untilMs;
        _untilMs = -1;
        _playing = false;
    }
    if (!_playing) ClockOff();
    // The player's own cost: the frame's tick less what the app's handlers
    // took behind the doors (theirs, as a person's input would be).
    const int64_t own = SteadyNs() - start - inDoors;
    ++_cost.ticks;
    _cost.ownNs += own;
    _cost.ownMaxNs = std::max(_cost.ownMaxNs, own);
    _cost.doorsNs += inDoors;
    return any;
}

std::string TakePlayer::KeysJson() const {
    std::string out = "[";
    for (const Row& r : _rows) {
        if (r.kind != Row::Kind::Key || r.key.type != KeyEventType::Down || r.key.repeat) continue;
        if (out.size() > 1) out += ",";
        out += "[" + Num(r.t) + "," + json::Quote(r.key.key) + "," + json::Quote(r.key.code) + "," + std::to_string(r.key.modifiers) + "]";
    }
    return out + "]";
}

std::string TakePlayer::StatusJson() const {
    const Size* start = SizeAt(0);
    const ScreenFit fit = Fit();
    return "{\"loaded\":" + std::string(_loaded ? "true" : "false") + ",\"playing\":" + (_playing ? "true" : "false") +
           ",\"nowMs\":" + Num(NowMs()) + ",\"endMs\":" + Num(_endMs) + ",\"dispatched\":" + std::to_string(_dispatched) +
           ",\"rows\":" + std::to_string(_rows.size()) + ",\"pastes\":" + std::to_string(_pastes.size()) +
           ",\"next\":" + std::to_string(_next) + ",\"nextMs\":" + Num(_next < _rows.size() ? _rows[_next].t : -1) +
           ",\"pausedByPerson\":" + (_pausedByPerson ? "true" : "false") +
           ",\"gateMs\":" + Num(_gateMs) + ",\"dialogs\":{\"answered\":" + std::to_string(_dialogCounts.answered) +
           ",\"missed\":" + std::to_string(_dialogCounts.missed) + ",\"cancelled\":" + std::to_string(_dialogCounts.cancelled) +
           ",\"waiting\":" + std::to_string(std::count_if(_asks.begin(), _asks.end(), [](const DialogAsk& a) { return !IsWebKey(a.key); })) +
           ",\"holdMs\":" + Num(_dialogHoldMs) + "},\"web\":{\"answered\":" + std::to_string(_webCounts.answered) +
           ",\"missed\":" + std::to_string(_webCounts.missed) + ",\"cancelled\":" + std::to_string(_webCounts.cancelled) +
           ",\"refused\":" + std::to_string(_webCounts.refused) +
           ",\"waiting\":" + std::to_string(std::count_if(_asks.begin(), _asks.end(), [](const DialogAsk& a) { return IsWebKey(a.key); })) +
           "},\"loadMs\":" + Num(_cost.loadMs) + ",\"ticks\":" +
           std::to_string(_cost.ticks) + ",\"ownUsMean\":" + Num(_cost.ticks ? _cost.ownNs / 1e3 / _cost.ticks : 0) +
           ",\"ownUsMax\":" + Num(_cost.ownMaxNs / 1e3) + ",\"doorsMs\":" + Num(_cost.doorsNs / 1e6) + ",\"paced\":" + std::to_string(_cost.paced) +
           ",\"recordedScale\":" + Num(_recordedScale) + ",\"window\":{\"w\":" +
           std::to_string(start ? start->w : 0) + ",\"h\":" + std::to_string(start ? start->h : 0) + "},\"screen\":{\"fits\":" +
           (fit.fits ? "true" : "false") + ",\"take\":{\"w\":" + std::to_string(fit.takeW) + ",\"h\":" + std::to_string(fit.takeH) +
           "},\"room\":{\"w\":" + std::to_string(fit.roomW) + ",\"h\":" + std::to_string(fit.roomH) + "}}}";
}

} // namespace magerie
