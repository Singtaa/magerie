#include "terminal/TerminalEngine.h"
#include "runtime/MainLoop.h"
#include "runtime/PlatformServices.h"

#include "vterm.h"

#include <algorithm>
#include <atomic>
#include <chrono>
#include <cstdlib>
#include <cstring>
#include <deque>
#include <mutex>
#include <thread>
#include <utility>

namespace magerie {

namespace {

// Bounded per-frame parse slice: keeps a `cat bigfile` burst inside the
// App::Update 3ms budget (App.cpp task-completion budget note). Unparsed
// bytes stay queued; the reader thread blocks once kMaxBuffered is queued
// (natural flow control — it simply stops read()ing the PTY).
constexpr size_t kFrameParseBudget = 256 * 1024;
constexpr size_t kMaxBuffered = 1024 * 1024;
constexpr int kMaxScrollback = 10000;

void AppendUtf8(std::string& out, uint32_t cp) {
    if (cp < 0x80) {
        out.push_back((char)cp);
    } else if (cp < 0x800) {
        out.push_back((char)(0xC0 | (cp >> 6)));
        out.push_back((char)(0x80 | (cp & 0x3F)));
    } else if (cp < 0x10000) {
        out.push_back((char)(0xE0 | (cp >> 12)));
        out.push_back((char)(0x80 | ((cp >> 6) & 0x3F)));
        out.push_back((char)(0x80 | (cp & 0x3F)));
    } else {
        out.push_back((char)(0xF0 | (cp >> 18)));
        out.push_back((char)(0x80 | ((cp >> 12) & 0x3F)));
        out.push_back((char)(0x80 | ((cp >> 6) & 0x3F)));
        out.push_back((char)(0x80 | (cp & 0x3F)));
    }
}

// Decode the first codepoint of a UTF-8 string (returns 0 on empty/invalid).
uint32_t FirstCodepoint(const std::string& s) {
    if (s.empty()) return 0;
    const auto* b = (const unsigned char*)s.data();
    if (b[0] < 0x80) return b[0];
    if ((b[0] & 0xE0) == 0xC0 && s.size() >= 2)
        return ((uint32_t)(b[0] & 0x1F) << 6) | (b[1] & 0x3F);
    if ((b[0] & 0xF0) == 0xE0 && s.size() >= 3)
        return ((uint32_t)(b[0] & 0x0F) << 12) | ((uint32_t)(b[1] & 0x3F) << 6) | (b[2] & 0x3F);
    if ((b[0] & 0xF8) == 0xF0 && s.size() >= 4)
        return ((uint32_t)(b[0] & 0x07) << 18) | ((uint32_t)(b[1] & 0x3F) << 12) |
               ((uint32_t)(b[2] & 0x3F) << 6) | (b[3] & 0x3F);
    return 0;
}

// True when the UTF-8 string is exactly one codepoint (the shape of a
// printable key; named keys are longer).
bool IsSingleCodepoint(const std::string& s) {
    if (s.empty()) return false;
    const auto b0 = (unsigned char)s[0];
    size_t len = b0 < 0x80 ? 1 : (b0 & 0xE0) == 0xC0 ? 2 : (b0 & 0xF0) == 0xE0 ? 3 : (b0 & 0xF8) == 0xF0 ? 4 : 0;
    return len != 0 && s.size() == len;
}

bool SameColor(const Color& a, const Color& b) {
    return a.r == b.r && a.g == b.g && a.b == b.b && a.a == b.a;
}

} // namespace

// TerminalSession — one PTY + one vterm instance + one reader thread.
//
// Threading: the reader thread ONLY appends raw bytes to _inbuf under
// _inMutex. Everything vterm (parse, screen, callbacks, scrollback) runs on
// the main thread inside Tick()/KeyInput()/Resize(). vterm is not
// thread-safe; this split means it never needs to be.
class TerminalSession {
public:
    TerminalSession(std::unique_ptr<IPty> pty, int cols, int rows)
        : _pty(std::move(pty)), _cols(cols), _rows(rows) {
        _vt = vterm_new(rows, cols);
        vterm_set_utf8(_vt, 1);
        _state = vterm_obtain_state(_vt);
        _screen = vterm_obtain_screen(_vt);

        // Terminal default palette endpoints. The element paints run bgs, so
        // these ARE the visible colors, not placeholders.
        VTermColor fg, bg;
        vterm_color_rgb(&fg, 221, 221, 221);
        vterm_color_rgb(&bg, 16, 16, 20);
        vterm_state_set_default_colors(_state, &fg, &bg);

        static const VTermScreenCallbacks kCallbacks = {
            /*damage      */ &TerminalSession::OnDamage,
            /*moverect    */ &TerminalSession::OnMoveRect,
            /*movecursor  */ &TerminalSession::OnMoveCursor,
            /*settermprop */ &TerminalSession::OnSetTermProp,
            /*bell        */ &TerminalSession::OnBell,
            /*resize      */ &TerminalSession::OnResize,
            /*sb_pushline */ &TerminalSession::OnSbPushLine,
            /*sb_popline  */ &TerminalSession::OnSbPopLine,
            /*sb_clear    */ &TerminalSession::OnSbClear,
        };
        vterm_screen_set_callbacks(_screen, &kCallbacks, this);
        vterm_screen_set_damage_merge(_screen, VTERM_DAMAGE_SCROLL);
        vterm_screen_enable_altscreen(_screen, 1);
        vterm_screen_reset(_screen, 1);

        _reader = std::thread([this] { ReaderLoop(); });
        // The main-loop stall detector watches this session's queued bytes.
        _probe = mainloop::RegisterPendingProbe("TerminalSession", [this] { return _hasPending.load(); });
    }

    ~TerminalSession() { mainloop::UnregisterPendingProbe(_probe); Stop(); vterm_free(_vt); }

    void Stop() {
        if (_stopRequested.exchange(true)) {
            if (_reader.joinable()) _reader.join();
            return;
        }
        _pty->CloseAndTerminate();
        if (_reader.joinable()) _reader.join();
    }

    // Queue app-authored output (the board-control banner, #618) exactly as
    // if the PTY had produced it: same mutex-guarded queue, same Tick drain,
    // so it renders through the one parse path and never races the reader.
    // Output only - nothing here reaches the child.
    void InjectOutput(const std::string& bytes) {
        {
            std::lock_guard<std::mutex> lock(_inMutex);
            _inbuf.insert(_inbuf.end(), bytes.begin(), bytes.end());
        }
        _hasPending = true;
        // A producer like the reader: wake the loop so Service parses it
        // with no frame (core/runtime/MainLoop.h). On the main thread the pass
        // would also see WantsFrame, but not while the driver is paused.
        mainloop::Wake();
    }

    // Main thread: bytes (or an exit) are still waiting for Tick, which
    // parses a bounded slice per call; App::WantsFrame keeps ticking while so.
    bool HasPending() const { return _hasPending.load(); }

    // The bytes the last Tick parsed (empty when it parsed none): the take
    // recorder's tap (TerminalEngine::SetOutputTap).
    const std::vector<uint8_t>& LastParsed() const { return _parseChunk; }

    bool Tick() {
        bool exitNoticed = false;
        if (_exited.load() && !_exitReported) {
            _exitReported = true;
            exitNoticed = true;
        }
        _parseChunk.clear();
        if (_hasPending.load()) {
            {
                std::lock_guard<std::mutex> lock(_inMutex);
                size_t take = std::min(_inbuf.size(), kFrameParseBudget);
                _parseChunk.assign(_inbuf.begin(), _inbuf.begin() + (ptrdiff_t)take);
                _inbuf.erase(_inbuf.begin(), _inbuf.begin() + (ptrdiff_t)take);
                if (_inbuf.empty() && _exited.load() == _exitReported) _hasPending = false;
            }
            if (!_parseChunk.empty()) {
                vterm_input_write(_vt, (const char*)_parseChunk.data(), _parseChunk.size());
                vterm_screen_flush_damage(_screen);
                PumpOutput();
            }
        }
        // DEC 2026 synchronized output: hold repaints while the app batches a
        // frame; the mode-off edge sets _dirty so the full frame lands at once.
        bool changed = (_dirty && !_syncHold) || exitNoticed;
        if (_dirty && !_syncHold) _dirty = false;
        return changed;
    }

    void Resize(int cols, int rows) {
        cols = std::max(2, cols);
        rows = std::max(2, rows);
        if (cols == _cols && rows == _rows) return;
        _cols = cols;
        _rows = rows;
        vterm_set_size(_vt, rows, cols);  // fires sb_popline refills + damage
        vterm_screen_flush_damage(_screen);
        _pty->Resize(cols, rows);         // kernel delivers SIGWINCH
        _dirty = true;
    }

    void KeyInput(const KeyboardEvent& ev) {
        if (ev.type != KeyEventType::Down) return;
        if (_viewOffset != 0) {
            _viewOffset = 0;  // typing snaps back to the live screen
            _dirty = true;
        }

        VTermModifier mod = VTERM_MOD_NONE;
        if (ev.CtrlKey()) mod = (VTermModifier)(mod | VTERM_MOD_CTRL);
        if (ev.AltKey())  mod = (VTermModifier)(mod | VTERM_MOD_ALT);

        VTermKey special = VTERM_KEY_NONE;
        const std::string& k = ev.key;
        if      (k == "Enter")      special = VTERM_KEY_ENTER;
        else if (k == "Tab")        special = VTERM_KEY_TAB;
        else if (k == "Backspace")  special = VTERM_KEY_BACKSPACE;
        else if (k == "Escape")     special = VTERM_KEY_ESCAPE;
        else if (k == "ArrowUp")    special = VTERM_KEY_UP;
        else if (k == "ArrowDown")  special = VTERM_KEY_DOWN;
        else if (k == "ArrowLeft")  special = VTERM_KEY_LEFT;
        else if (k == "ArrowRight") special = VTERM_KEY_RIGHT;
        else if (k == "Delete")     special = VTERM_KEY_DEL;
        else if (k == "Home")       special = VTERM_KEY_HOME;
        else if (k == "End")        special = VTERM_KEY_END;
        else if (k == "PageUp")     special = VTERM_KEY_PAGEUP;
        else if (k == "PageDown")   special = VTERM_KEY_PAGEDOWN;
        else if (k.size() >= 2 && k[0] == 'F' && k[1] >= '1' && k[1] <= '9') {
            int fn = std::atoi(k.c_str() + 1);
            if (fn >= 1 && fn <= 12) special = (VTermKey)VTERM_KEY_FUNCTION(fn);
        }

        if (special != VTERM_KEY_NONE) {
            // Specials keep SHIFT (Shift+Tab -> CSI Z etc.).
            if (ev.ShiftKey()) mod = (VTermModifier)(mod | VTERM_MOD_SHIFT);
            vterm_keyboard_key(_vt, special, mod);
        } else {
            // Printable = exactly ONE codepoint. Every other key string is a
            // NAME ("Shift", "Control", "CapsLock", "Insert", "NumLock", ...)
            // and must write nothing. Windows delivers a WM_KEYDOWN for a bare
            // modifier press (macOS routes those to flagsChanged, so the Mac
            // path never sees them), and taking the first letter of "Shift"
            // typed an S before every shifted character in a Terminal node
            // (found live on the #618 P3 checkpoint: "$LASTEXITCODE" arrived
            // as "S$SLSASSST...").
            uint32_t cp = FirstCodepoint(k);
            if (cp == 0 || !IsSingleCodepoint(k)) return;
            // Printables: the key string already carries shift ("A", "$");
            // pass only Ctrl/Alt so vterm emits control bytes / ESC prefixes.
            vterm_keyboard_unichar(_vt, cp, mod);
        }
        PumpOutput();
    }

    void PasteText(const std::string& utf8) {
        vterm_keyboard_start_paste(_vt);
        size_t i = 0;
        while (i < utf8.size()) {
            const auto* b = (const unsigned char*)utf8.data() + i;
            size_t len = (*b < 0x80) ? 1 : ((*b & 0xE0) == 0xC0) ? 2 : ((*b & 0xF0) == 0xE0) ? 3 : 4;
            len = std::min(len, utf8.size() - i);
            uint32_t cp = FirstCodepoint(utf8.substr(i, len));
            if (cp == '\n') cp = '\r';
            if (cp >= 0x20 || cp == '\r' || cp == '\t') {
                vterm_keyboard_unichar(_vt, cp, VTERM_MOD_NONE);
            }
            i += len;
        }
        vterm_keyboard_end_paste(_vt);
        PumpOutput();
    }

    // Fetch the cell at (displayRow, col) honoring the scrollback view
    // offset: the top _viewOffset viewport rows come from history, the rest
    // from the live screen. Returns false past the row's stored extent
    // (caller substitutes a blank).
    bool CellAt(int displayRow, int col, VTermScreenCell& out) {
        if (displayRow < _viewOffset) {
            int histIdx = (int)_scrollback.size() - _viewOffset + displayRow;
            if (histIdx < 0 || histIdx >= (int)_scrollback.size()) return false;
            const auto& line = _scrollback[(size_t)histIdx];
            if (col >= (int)line.size()) return false;
            out = line[(size_t)col];
            return true;
        }
        VTermPos pos;
        pos.row = displayRow - _viewOffset;
        pos.col = col;
        if (pos.row >= _rows) return false;
        return vterm_screen_get_cell(_screen, pos, &out) != 0;
    }

    static VTermScreenCell BlankCell() {
        VTermScreenCell cell;
        std::memset(&cell, 0, sizeof(cell));
        cell.width = 1;
        cell.fg.type = VTERM_COLOR_DEFAULT_FG;
        cell.bg.type = VTERM_COLOR_DEFAULT_BG;
        return cell;
    }

    void GetRowRuns(int row, std::vector<TerminalRun>& out) {
        out.clear();
        if (row < 0 || row >= _rows) return;

        TerminalRun cur;
        bool open = false;
        for (int col = 0; col < _cols;) {
            VTermScreenCell cell;
            if (!CellAt(row, col, cell)) cell = BlankCell();
            int w = cell.width > 0 ? cell.width : 1;

            VTermColor fgc = cell.fg, bgc = cell.bg;
            vterm_screen_convert_color_to_rgb(_screen, &fgc);
            vterm_screen_convert_color_to_rgb(_screen, &bgc);
            Color fg(fgc.rgb.red / 255.0f, fgc.rgb.green / 255.0f, fgc.rgb.blue / 255.0f, 1.0f);
            Color bg(bgc.rgb.red / 255.0f, bgc.rgb.green / 255.0f, bgc.rgb.blue / 255.0f, 1.0f);
            if (cell.attrs.reverse) std::swap(fg, bg);

            bool bold = cell.attrs.bold != 0;
            bool italic = cell.attrs.italic != 0;
            bool underline = cell.attrs.underline != VTERM_UNDERLINE_OFF;
            bool strike = cell.attrs.strike != 0;

            bool sameRun = open && SameColor(fg, cur.fg) && SameColor(bg, cur.bg) &&
                           bold == cur.bold && italic == cur.italic &&
                           underline == cur.underline && strike == cur.strikethrough;
            if (!sameRun) {
                if (open) out.push_back(cur);
                cur = TerminalRun{};
                cur.startCol = col;
                cur.widthCols = 0;
                cur.fg = fg;
                cur.bg = bg;
                cur.bold = bold;
                cur.italic = italic;
                cur.underline = underline;
                cur.strikethrough = strike;
                open = true;
            }
            size_t bytesBefore = cur.text.size();
            if (cell.chars[0] == 0) {
                cur.text.push_back(' ');
            } else {
                for (int i = 0; i < VTERM_MAX_CHARS_PER_CELL && cell.chars[i]; i++) {
                    AppendUtf8(cur.text, cell.chars[i]);
                }
            }
            cur.clusterBytes.push_back((uint16_t)(cur.text.size() - bytesBefore));
            cur.clusterCells.push_back((uint8_t)w);
            cur.widthCols += w;
            col += w;  // wide chars: never query the (uint32_t)-1 trailing cell
        }
        if (open) out.push_back(cur);
    }

    int GetScrollOffset() const { return _viewOffset; }
    bool IsAltScreen() const { return _altScreen; }
    int GetMouseMode() const { return _mouseMode; }

    static VTermModifier VTermModsFromBits(uint32_t modifiers) {
        int mod = VTERM_MOD_NONE;
        if (modifiers & Modifier::Shift) mod |= VTERM_MOD_SHIFT;
        if (modifiers & Modifier::Alt) mod |= VTERM_MOD_ALT;
        if (modifiers & Modifier::Ctrl) mod |= VTERM_MOD_CTRL;
        return (VTermModifier)mod;
    }

    void MouseButton(int row, int col, int button, bool pressed, uint32_t modifiers) {
        VTermModifier mod = VTermModsFromBits(modifiers);
        vterm_mouse_move(_vt, row, col, mod);
        vterm_mouse_button(_vt, button, pressed, mod);
        PumpOutput();
    }

    void MouseMove(int row, int col, uint32_t modifiers) {
        vterm_mouse_move(_vt, row, col, VTermModsFromBits(modifiers));
        PumpOutput();
    }

    bool ScrollBy(int rows) {
        if (_altScreen) return false;
        int maxOffset = (int)_scrollback.size();
        int next = std::min(std::max(_viewOffset + rows, 0), maxOffset);
        if (next == _viewOffset) return false;
        _viewOffset = next;
        _dirty = true;
        return true;
    }

    std::string GetTextRange(int startRow, int startCol, int endRow, int endCol) {
        if (startRow > endRow || (startRow == endRow && startCol > endCol)) {
            std::swap(startRow, endRow);
            std::swap(startCol, endCol);
        }
        startRow = std::max(0, startRow);
        endRow = std::min(endRow, _rows - 1);
        std::string out;
        for (int row = startRow; row <= endRow; row++) {
            int c0 = (row == startRow) ? std::max(0, startCol) : 0;
            int c1 = (row == endRow) ? std::min(endCol, _cols - 1) : _cols - 1;
            std::string line;
            for (int col = c0; col <= c1;) {
                VTermScreenCell cell;
                if (!CellAt(row, col, cell)) cell = BlankCell();
                if (cell.chars[0] == (uint32_t)-1) { col++; continue; }  // wide trail
                if (cell.chars[0] == 0) {
                    line.push_back(' ');
                } else {
                    for (int i = 0; i < VTERM_MAX_CHARS_PER_CELL && cell.chars[i]; i++) {
                        AppendUtf8(line, cell.chars[i]);
                    }
                }
                col += cell.width > 0 ? cell.width : 1;
            }
            while (!line.empty() && line.back() == ' ') line.pop_back();
            out += line;
            if (row < endRow) out += '\n';
        }
        return out;
    }

    void GetCursor(int& row, int& col, bool& visible) {
        VTermPos pos;
        vterm_state_get_cursorpos(_state, &pos);
        row = pos.row;
        col = pos.col;
        visible = _cursorVisible && !_exited.load() && _viewOffset == 0;
    }

    TerminalStatus GetStatus() const {
        TerminalStatus s;
        s.running = !_exited.load();
        s.exitCode = _exitCode.load();
        s.cols = _cols;
        s.rows = _rows;
        s.title = _title;
        s.secretInput = SecretInput();
        return s;
    }

    int SecretInput() const { return _pty ? _pty->SecretInput() : -1; }

    std::string DebugGetRecentWrites() const { return _debugRecentWrites; }

    int DebugIgnoresCtrlC() const { return _pty ? _pty->DebugIgnoresCtrlC() : -1; }

    bool DebugStandInPid(int pid) { return _pty && _pty->DebugStandInPid(pid); }

    std::string DebugGetScreenText() {
        std::string out;
        std::vector<TerminalRun> runs;
        for (int row = 0; row < _rows; row++) {
            GetRowRuns(row, runs);
            std::string line;
            for (const auto& r : runs) line += r.text;
            while (!line.empty() && line.back() == ' ') line.pop_back();
            out += line;
            if (row + 1 < _rows) out += '\n';
        }
        return out;
    }

private:
    void ReaderLoop() {
        uint8_t buf[16384];
        for (;;) {
            ptrdiff_t n = _pty->Read(buf, sizeof(buf));
            if (n <= 0) break;
            for (;;) {
                {
                    std::lock_guard<std::mutex> lock(_inMutex);
                    if (_inbuf.size() < kMaxBuffered) {
                        _inbuf.insert(_inbuf.end(), buf, buf + n);
                        break;
                    }
                }
                if (_stopRequested.load()) return;
                std::this_thread::sleep_for(std::chrono::milliseconds(2));
            }
            _hasPending = true;
            mainloop::Wake();   // bytes queued: parse them without waiting for a frame
        }
        _exitCode = _pty->WaitExit();
        _exited = true;
        _hasPending = true;  // wake Tick so the exit is noticed
        mainloop::Wake();
    }

    // Drain vterm's output buffer (query replies like DA1/CPR, encoded key
    // bytes) back into the PTY. Apps use DA1 as a sync barrier — skipping
    // this hangs them (research doc §2.2).
    void PumpOutput() {
        char buf[4096];
        size_t n;
        while ((n = vterm_output_read(_vt, buf, sizeof(buf))) > 0) {
            // Debug ring of recent PTY writes (#561): lets tests assert the
            // exact bytes the app received (key/mouse encodings) without
            // depending on shell echo semantics, which differ per platform
            // (zsh echoes unrecognised escapes, PSReadLine swallows them).
            _debugRecentWrites.append(buf, n);
            if (_debugRecentWrites.size() > kDebugWriteRing) {
                _debugRecentWrites.erase(0, _debugRecentWrites.size() - kDebugWriteRing);
            }
            if (!_pty->Write((const uint8_t*)buf, n)) break;
        }
    }

    // vterm screen callbacks (main thread, during vterm_input_write)
    static int OnDamage(VTermRect rect, void* user) {
        (void)rect;
        static_cast<TerminalSession*>(user)->_dirty = true;
        return 1;
    }
    static int OnMoveRect(VTermRect dest, VTermRect src, void* user) {
        (void)dest; (void)src;
        // P1 repaints the visible grid from the screen model each frame, so a
        // scroll is just damage. The rect is the hook for a future blit cache.
        static_cast<TerminalSession*>(user)->_dirty = true;
        return 1;
    }
    static int OnMoveCursor(VTermPos pos, VTermPos oldpos, int visible, void* user) {
        (void)pos; (void)oldpos;
        auto* s = static_cast<TerminalSession*>(user);
        s->_cursorVisible = visible != 0;
        s->_dirty = true;
        return 1;
    }
    static int OnSetTermProp(VTermProp prop, VTermValue* val, void* user) {
        auto* s = static_cast<TerminalSession*>(user);
        switch (prop) {
            case VTERM_PROP_TITLE:
                if (val->string.initial) s->_titleAccum.clear();
                s->_titleAccum.append(val->string.str, val->string.len);
                if (val->string.final) {
                    s->_title = s->_titleAccum;
                    s->_dirty = true;
                }
                return 1;
            case VTERM_PROP_CURSORVISIBLE:
                s->_cursorVisible = val->boolean != 0;
                s->_dirty = true;
                return 1;
            case VTERM_PROP_SYNCOUTPUT:  // MAGERIE PATCH, libvterm/PATCHES.md
                s->_syncHold = val->boolean != 0;
                if (!s->_syncHold) s->_dirty = true;  // flush the held frame
                return 1;
            case VTERM_PROP_MOUSE:
                s->_mouseMode = val->number;
                return 1;
            case VTERM_PROP_ALTSCREEN:
                s->_altScreen = val->boolean != 0;
                s->_viewOffset = 0;  // no scrollback view across screen switches
                s->_dirty = true;
                return 1;
            default:
                return 0;
        }
    }
    static int OnBell(void* user) {
        (void)user;  // P4: visual bell
        return 1;
    }
    static int OnResize(int rows, int cols, void* user) {
        auto* s = static_cast<TerminalSession*>(user);
        s->_rows = rows;
        s->_cols = cols;
        s->_dirty = true;
        return 1;
    }
    static int OnSbPushLine(int cols, const VTermScreenCell* cells, void* user) {
        auto* s = static_cast<TerminalSession*>(user);
        s->_scrollback.emplace_back(cells, cells + cols);
        while ((int)s->_scrollback.size() > kMaxScrollback) s->_scrollback.pop_front();
        return 1;
    }
    static int OnSbPopLine(int cols, VTermScreenCell* cells, void* user) {
        auto* s = static_cast<TerminalSession*>(user);
        if (s->_scrollback.empty()) return 0;
        const auto& line = s->_scrollback.back();
        int n = std::min((int)line.size(), cols);
        for (int i = 0; i < n; i++) cells[i] = line[i];
        for (int i = n; i < cols; i++) {
            std::memset(&cells[i], 0, sizeof(VTermScreenCell));
            cells[i].width = 1;
            cells[i].fg.type = VTERM_COLOR_DEFAULT_FG;
            cells[i].bg.type = VTERM_COLOR_DEFAULT_BG;
        }
        s->_scrollback.pop_back();
        return 1;
    }
    static int OnSbClear(void* user) {
        static_cast<TerminalSession*>(user)->_scrollback.clear();
        return 1;
    }

    std::unique_ptr<IPty> _pty;
    VTerm* _vt = nullptr;
    VTermState* _state = nullptr;
    VTermScreen* _screen = nullptr;
    int _cols;
    int _rows;

    std::thread _reader;
    std::mutex _inMutex;
    std::vector<uint8_t> _inbuf;             // reader-appended, Tick-drained
    std::vector<uint8_t> _parseChunk;        // main-thread scratch, capacity reused
    std::atomic<bool> _hasPending{false};
    int _probe = 0;   // mainloop::RegisterPendingProbe id
    std::atomic<bool> _stopRequested{false};
    std::atomic<bool> _exited{false};
    std::atomic<int> _exitCode{-1};
    bool _exitReported = false;

    bool _dirty = false;
    bool _syncHold = false;                  // DEC 2026 hold
    bool _altScreen = false;
    int _mouseMode = 0;                      // VTERM_PROP_MOUSE (0=none .. 3=move)
    int _viewOffset = 0;                     // rows scrolled into history (0 = live)
    bool _cursorVisible = true;
    std::string _title;
    std::string _titleAccum;

    std::deque<std::vector<VTermScreenCell>> _scrollback;

    static constexpr size_t kDebugWriteRing = 1024;
    std::string _debugRecentWrites;
};

// TerminalEngine

TerminalEngine::TerminalEngine(std::unique_ptr<IPtyFactory> ptyFactory)
    : _ptyFactory(std::move(ptyFactory)) {}

TerminalEngine::~TerminalEngine() { StopAll(); }

TerminalSession* TerminalEngine::Find(const std::string& id) {
    auto it = _sessions.find(id);
    return it == _sessions.end() ? nullptr : it->second.get();
}

// One dim line before the shell's first output (#618): the discoverability
// half of zero-setup board control. Constant text, injected as OUTPUT (never
// input), so the shell prompt lands right under it. Tests recognise the line
// by its "Magerie" prefix (terminal-shell.ts hasPrompt) and ignore it.
// Dim, one line, CRLF: the text itself lives in Pty.h so the Windows factory
// prints the identical words through the shell (see PrintsBoardBanner).
static const std::string kBannerReady =
    std::string("\x1b[2m") + kBoardBannerReadyText + "\x1b[0m\r\n";
static const std::string kBannerOff =
    std::string("\x1b[2m") + kBoardBannerOffText + "\x1b[0m\r\n";

std::string TerminalEngine::CreateSession(int cols, int rows, const std::string& cwd) {
    if (!_ptyFactory) return "";
    cols = std::max(2, cols);
    rows = std::max(2, rows);
    std::string id = "term-" + std::to_string(_nextId++);
    TerminalBoardControl bc = _boardControl;
    bc.terminalId = id;
    auto pty = _ptyFactory->SpawnDefaultShell(cols, rows, cwd, bc);
    if (!pty) return "";
    auto session = std::make_unique<TerminalSession>(std::move(pty), cols, rows);
    if (!_ptyFactory->PrintsBoardBanner()) {
        session->InjectOutput(_boardControl.mcpUrl.empty() ? kBannerOff : kBannerReady);
    }
    _sessions[id] = std::move(session);
    return id;
}

bool TerminalEngine::ResizeSession(const std::string& id, int cols, int rows) {
    auto* s = Find(id);
    if (!s) return false;
    s->Resize(cols, rows);
    return true;
}

void TerminalEngine::KillSession(const std::string& id) {
    auto it = _sessions.find(id);
    if (it == _sessions.end()) return;
    StopAndRecord(*it->second);
    _sessions.erase(it);
}

namespace {
constexpr size_t kMaxReapedExitCodes = 64;
}

void TerminalEngine::StopAndRecord(TerminalSession& s) {
    s.Stop();   // joins the reader, which reaped the shell
    if (_reapedExitCodes.size() >= kMaxReapedExitCodes) _reapedExitCodes.erase(_reapedExitCodes.begin());
    _reapedExitCodes.push_back(s.GetStatus().exitCode);
}

bool TerminalEngine::GetStatus(const std::string& id, TerminalStatus& out) {
    auto* s = Find(id);
    if (!s) return false;
    out = s->GetStatus();
    return true;
}

int TerminalEngine::SecretInput(const std::string& id) {
    auto* s = Find(id);
    return s ? s->SecretInput() : -1;
}

bool TerminalEngine::GetRowRuns(const std::string& id, int row, std::vector<TerminalRun>& out) {
    auto* s = Find(id);
    if (!s) { out.clear(); return false; }
    s->GetRowRuns(row, out);
    return true;
}

bool TerminalEngine::GetCursor(const std::string& id, int& row, int& col, bool& visible) {
    auto* s = Find(id);
    if (!s) return false;
    s->GetCursor(row, col, visible);
    return true;
}

int TerminalEngine::GetScrollOffset(const std::string& id) {
    auto* s = Find(id);
    return s ? s->GetScrollOffset() : 0;
}

bool TerminalEngine::ScrollBy(const std::string& id, int rows) {
    auto* s = Find(id);
    return s ? s->ScrollBy(rows) : false;
}

bool TerminalEngine::IsAltScreen(const std::string& id) {
    auto* s = Find(id);
    return s ? s->IsAltScreen() : false;
}

std::string TerminalEngine::GetTextRange(const std::string& id, int startRow, int startCol,
                                         int endRow, int endCol) {
    auto* s = Find(id);
    return s ? s->GetTextRange(startRow, startCol, endRow, endCol) : "";
}

int TerminalEngine::GetMouseMode(const std::string& id) {
    auto* s = Find(id);
    return s ? s->GetMouseMode() : 0;
}

void TerminalEngine::MouseButton(const std::string& id, int row, int col, int button,
                                 bool pressed, uint32_t modifiers) {
    auto* s = Find(id);
    if (s) s->MouseButton(row, col, button, pressed, modifiers);
}

void TerminalEngine::MouseMove(const std::string& id, int row, int col, uint32_t modifiers) {
    auto* s = Find(id);
    if (s) s->MouseMove(row, col, modifiers);
}

void TerminalEngine::KeyInput(const std::string& id, const KeyboardEvent& ev) {
    auto* s = Find(id);
    if (s) s->KeyInput(ev);
}

void TerminalEngine::PasteText(const std::string& id, const std::string& utf8) {
    auto* s = Find(id);
    if (s) s->PasteText(utf8);
}

bool TerminalEngine::HasPending() const {
    for (const auto& pair : _sessions) {
        if (pair.second->HasPending()) return true;
    }
    return false;
}

bool TerminalEngine::Tick() {
    bool changed = false;
    for (auto& pair : _sessions) {
        if (pair.second->Tick()) changed = true;
        if (_outputTap) {
            const auto& parsed = pair.second->LastParsed();
            if (!parsed.empty()) _outputTap(pair.first, parsed.data(), parsed.size());
        }
    }
    return changed;
}

void TerminalEngine::StopAll() {
    for (auto& pair : _sessions) StopAndRecord(*pair.second);
    _sessions.clear();
}

std::string TerminalEngine::DebugGetRecentWrites(const std::string& id) {
    auto* s = Find(id);
    return s ? s->DebugGetRecentWrites() : "";
}

std::string TerminalEngine::DebugGetScreenText(const std::string& id) {
    auto* s = Find(id);
    return s ? s->DebugGetScreenText() : "";
}

int TerminalEngine::DebugShellIgnoresCtrlC(const std::string& id) {
    auto* s = Find(id);
    return s ? s->DebugIgnoresCtrlC() : -1;
}

bool TerminalEngine::DebugStandInPid(const std::string& id, int pid) {
    auto* s = Find(id);
    return s && s->DebugStandInPid(pid);
}

int TerminalEngine::DebugSetAppIgnoresCtrlC(int on) {
    return _ptyFactory ? _ptyFactory->DebugSetAppIgnoresCtrlC(on) : -1;
}

std::vector<int> TerminalEngine::DebugTakeReapedExitCodes() {
    std::vector<int> out;
    out.swap(_reapedExitCodes);
    return out;
}

int TerminalEngine::DebugSetQuietChildErrors(int on) {
    return _ptyFactory ? _ptyFactory->DebugSetQuietChildErrors(on) : -1;
}

bool TerminalEngine::DebugSetShellForTests(const std::string& shell, const std::vector<std::string>& env) {
    return _ptyFactory && _ptyFactory->DebugSetShellForTests(shell, env);
}

std::string TerminalEngine::DebugStartupCommandForTests(bool boardReady) const {
    return _ptyFactory ? _ptyFactory->DebugStartupCommandForTests(boardReady) : std::string();
}

std::unique_ptr<TerminalEngine> CreateTerminalEngine() {
    return Platform().createTerminalEngine();
}

} // namespace magerie
