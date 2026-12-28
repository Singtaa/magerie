#pragma once
#include <cstdint>

namespace magerie {

class Element;

enum class PointerType {
    Mouse,
    Touch,
    Pen
};

enum class PointerEventType {
    Down,
    Move,
    Up,
    Cancel,
    Enter,
    Leave,
    LostCapture  // Fired on the element that holds capture when capture is stolen by OS
};

// Mouse button constants (bitmask for `buttons`)
namespace MouseButton {
    constexpr uint32_t None   = 0;
    constexpr uint32_t Left   = 1;
    constexpr uint32_t Right  = 2;
    constexpr uint32_t Middle = 4;
}

// Modifier key constants (bitmask)
namespace Modifier {
    constexpr uint32_t None  = 0;
    constexpr uint32_t Shift = 1;
    constexpr uint32_t Ctrl  = 2;
    constexpr uint32_t Alt   = 4;
    constexpr uint32_t Meta  = 8;  // Cmd on Mac, Win on Windows

    // The platform's command modifier: Cmd (Meta) on macOS, Ctrl on
    // Windows. The Win key (Meta on Windows) is the OS's: no command, as in
    // Figma and Photoshop there (#1030).
#if defined(_WIN32)
    constexpr uint32_t Command = Ctrl;
#else
    constexpr uint32_t Command = Meta;
#endif

    // True when the platform's command modifier is held.
    constexpr bool IsCommandKey(uint32_t modifiers) {
        return (modifiers & Command) != 0;
    }
}

struct PointerEvent {
    // Event type
    PointerEventType type;

    // Position (logical points, relative to window)
    float x;
    float y;

    // Position relative to target element (set during dispatch)
    float offsetX;
    float offsetY;

    // Position relative to current handler element (set during bubbling)
    // These are recalculated for each element in the bubble path
    float containerX;
    float containerY;

    // Cumulative scroll offset from ancestors in the bubble path
    // Accumulated as event bubbles up through scroll-enabled elements
    // Use this to convert containerX/Y to content position:
    //   contentY = containerY + scrollY
    float scrollX;
    float scrollY;

    // Pointer identification
    uint32_t pointerId;
    PointerType pointerType;

    // Button state
    uint32_t button;   // Button that triggered this event (0=left, 1=middle, 2=right)
    uint32_t buttons;  // Bitmask of all currently pressed buttons

    // Modifier keys
    uint32_t modifiers;  // Bitmask of Modifier::*

    // Stylus properties (tablet pen / future iPad support)
    float pressure;  // 0.0 to 1.0; 1.0 from a device with no pressure (a mouse), as macOS reports it (#861)
    // Tilt as a NORMALIZED vector, each axis in [-1, 1]: (0,0) = pen upright
    // (perpendicular), magnitude approaching 1 = laid flat. The brush engine
    // derives altitude (= hypot(tiltX, tiltY), how far tilted) and azimuth
    // (= atan2(tiltY, tiltX), lean direction). This matches macOS NSEvent.tilt;
    // Windows converts its WM_POINTER ±90° tilt into this same range. NOT W3C
    // PointerEvent degrees — chosen so the engine needs no trig at the boundary.
    float tiltX;     // -1 to 1 (normalized)
    float tiltY;     // -1 to 1 (normalized)
    float twist;     // 0 to 359 degrees (barrel roll, art pens only)
    // The pen is flipped over: this sample comes from its eraser end (#899).
    // macOS: the tablet proximity event's pointingDeviceType; Windows Ink:
    // PEN_FLAG_INVERTED / PEN_FLAG_ERASER; Wintab: TPS_INVERT. Pens only.
    bool eraser;

    // Event time in SECONDS from a monotonic platform clock (macOS
    // NSEvent.timestamp = seconds since boot; Windows uses QueryPerformanceCounter
    // seconds: a pen sample's own PerformanceCount, a mouse message's handling
    // time, and the in-stroke mouse trail mapped back from GetMessageTime
    // offsets). Only DELTAS within a stroke are meaningful (the epoch
    // differs from Date.now()), and that is all the brush smoothing / velocity
    // estimator + deterministic replay need: a precise per-sample dt instead of
    // the coarse, jittery wall-clock the live path otherwise falls back to. 0
    // when the platform did not stamp it (callers then fall back to Date.now()).
    double timestamp;

    // True when an injection binding (tests, benches, the dev-ui / agent
    // CLI) synthesized this event rather than the OS delivering it. An
    // injected sample has no physical pointer behind it, so nothing may
    // judge it against the live cursor (#488's replay classifier).
    bool injected;

    // The element a press at this point reaches first: from the element under
    // the pointer up, the first with a press handler (onPointerDown or
    // onClick, Element::HasClickHandler). On a captured move, which is not
    // hit-tested, the element holding the capture (#912).
    const Element* pressTarget;
    // True while the handler running is pressTarget's own: a press here goes
    // to this element first. Set per handler while bubbling, like containerX.
    bool isPressTarget;

    // Propagation control
    bool propagationStopped;

    // A pointer-up handler asked that this press pass through (#1017): App
    // replays it, a down and then an up at the down's point, to whatever is
    // under the element that asked. That element is passThroughElement, set
    // by its own dispatch; compared, never dereferenced. Read on an up only.
    bool passThroughRequested;
    const Element* passThroughElement;

    // Convenience methods
    bool ShiftKey() const { return modifiers & Modifier::Shift; }
    bool CtrlKey() const { return modifiers & Modifier::Ctrl; }
    bool AltKey() const { return modifiers & Modifier::Alt; }
    bool MetaKey() const { return modifiers & Modifier::Meta; }

    // True when the platform's primary command modifier is held — Cmd on
    // macOS, Ctrl on Windows. Use this for Cmd+C / Cmd+A / Cmd+Z paths
    // that should work cross-platform without per-handler platform branches.
    bool CmdKey() const { return Modifier::IsCommandKey(modifiers); }

    void StopPropagation() { propagationStopped = true; }
    void PassThrough() { passThroughRequested = true; }

    // Default constructor
    PointerEvent()
        : type(PointerEventType::Move)
        , x(0), y(0)
        , offsetX(0), offsetY(0)
        , containerX(0), containerY(0)
        , scrollX(0), scrollY(0)
        , pointerId(0)
        , pointerType(PointerType::Mouse)
        , button(0), buttons(0)
        , modifiers(0)
        , pressure(1.0f)
        , tiltX(0), tiltY(0), twist(0)
        , eraser(false)
        , timestamp(0.0)
        , injected(false)
        , pressTarget(nullptr)
        , isPressTarget(false)
        , propagationStopped(false)
        , passThroughRequested(false)
        , passThroughElement(nullptr)
    {}
};

} // namespace magerie
