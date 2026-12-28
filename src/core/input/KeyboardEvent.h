#pragma once
#include <string>
#include <cstdint>
#include "input/PointerEvent.h"  // For Modifier namespace

namespace magerie {

enum class KeyEventType {
    Down,
    Up
};

struct KeyboardEvent {
    KeyEventType type;

    // Key identification
    std::string key;   // "a", "Enter", "ArrowUp", "Escape", etc.
    std::string code;  // Physical key: "KeyA", "Enter", "ArrowUp"

    // Modifier keys (uses same bitmask as PointerEvent)
    uint32_t modifiers;

    // State
    bool repeat;  // True if key is held down (repeat event)

    // Event time in SECONDS, on the same clock as PointerEvent::timestamp
    // (macOS NSEvent.timestamp, seconds since boot; Windows QPC when the
    // message is handled). 0 when the platform did not stamp it. Lets a
    // diagnostic tell how late a key arrived behind a paced event backlog
    // (#767, keybindings/keyDiag.ts).
    double timestamp;

    // IME composition in progress on the focused element — mirrors DOM
    // KeyboardEvent.isComposing. JS handlers check this before treating
    // Enter/Space/etc. as a commit action (e.g. ChatBox "send on Enter"
    // must stay quiet while Pinyin is selecting a candidate).
    bool isComposing;

    // The shortcut handler already declined this press. macOS asks it at the
    // key-equivalent stage, then AppKit hands the same press to keyDown:.
    bool shortcutDeclined;

    // Propagation
    bool propagationStopped;
    bool defaultPrevented;

    // Set by the first element whose handler for this edge runs (#922 H6).
    bool received;
    std::string receivedBy;  // its testID; "" when unnamed

    // Convenience methods
    bool ShiftKey() const { return modifiers & Modifier::Shift; }
    bool CtrlKey() const { return modifiers & Modifier::Ctrl; }
    bool AltKey() const { return modifiers & Modifier::Alt; }
    bool MetaKey() const { return modifiers & Modifier::Meta; }

    // The key is itself a modifier (or Caps Lock), by its place.
    bool IsModifierKey() const {
        return code.rfind("Shift", 0) == 0 || code.rfind("Control", 0) == 0 || code.rfind("Alt", 0) == 0
            || code.rfind("Meta", 0) == 0 || code == "CapsLock";
    }

    // True when the platform's primary command modifier is held — Cmd on
    // macOS, Ctrl on Windows. Use this for Cmd+C / Cmd+A / Cmd+Z paths
    // that should work cross-platform without per-handler platform branches.
    bool CmdKey() const { return Modifier::IsCommandKey(modifiers); }

    void StopPropagation() { propagationStopped = true; }
    void PreventDefault() { defaultPrevented = true; }

    // Default constructor
    KeyboardEvent()
        : type(KeyEventType::Down)
        , key("")
        , code("")
        , modifiers(0)
        , repeat(false)
        , timestamp(0.0)
        , isComposing(false)
        , shortcutDeclined(false)
        , propagationStopped(false)
        , defaultPrevented(false)
        , received(false)
    {}
};

/** Who took a key (#922 H6): the shortcut handler; the first element up the
 *  focus chain with a handler for that edge, or the focused text input's
 *  own editing; or nobody. */
struct KeyDelivery {
    enum class To { Nobody, Shortcut, Element };
    To to = To::Nobody;
    std::string testId;  // To::Element; "" when unnamed
};

} // namespace magerie
