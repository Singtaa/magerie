#include "input/HoldKey.h"
#include <utility>

namespace magerie {

void HoldKey::Set(std::string code, Ask ask) {
    if (code != _code) *this = HoldKey{};
    _code = std::move(code);
    _ask = std::move(ask);
}

bool HoldKey::Tell(const char* phase, double heldMs, const std::string& key) {
    // A copy: the handler may set another key, or none, while it runs.
    const Ask ask = _ask;
    return ask && ask(phase, heldMs, key);
}

void HoldKey::Press() {
    std::function<void()> press;
    press.swap(_press);
    _held = false;
    if (!press) return;
    _pressing = true;
    press();
    _pressing = false;
}

void HoldKey::Lost() {
    if (_held) {
        _held = false;
        _press = nullptr;
        Tell("lost", -1);
    }
    _escape = false;
    _taken.clear();
}

bool HoldKey::Offer(const KeyboardEvent& event, std::function<void()> press, bool mayBegin) {
    if (_code.empty() || _pressing) return false;
    const bool down = event.type == KeyEventType::Down;
    const double heldMs = _held && event.timestamp > 0 && _downAt > 0 ? (event.timestamp - _downAt) * 1000.0 : -1.0;

    if (event.code == "Escape") {
        if (_escape && (!down || event.repeat)) {
            _escape = down;
            return true;
        }
        _escape = down && (_held || _byPointer) && Tell("escape", heldMs);
        return _escape;
    }

    if (event.code == _code) {
        if (_held) {
            // A key held down repeats: none of that types.
            if (down) return true;
            if (Tell("up", heldMs)) {
                _held = false;
                _press = nullptr;
                return true;
            }
            // A tap: the press now, and the release after it, this event.
            Press();
            return false;
        }
        if (!down || event.repeat || event.modifiers != 0 || event.isComposing || !mayBegin) return false;
        if (!Tell("down", 0)) return false;
        _held = true;
        _downAt = event.timestamp;
        _press = std::move(press);
        return true;
    }

    if (!_taken.empty() && event.code == _taken && (!down || event.repeat)) {
        if (!down) _taken.clear();
        return true;
    }
    if (!down || event.IsModifierKey()) return false;
    // Another key before the hold began: fast typing, so the tap goes first.
    if (_held && !Tell("other", heldMs)) Press();
    if (!(_held || _byPointer) || event.repeat || event.modifiers != 0 || event.isComposing) return false;
    if (!Tell("key", heldMs, event.key)) return false;
    _taken = event.code;
    return true;
}

} // namespace magerie
