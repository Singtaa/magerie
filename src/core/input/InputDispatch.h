#pragma once
#include <cstdint>

namespace magerie {

// One native dispatch of an input event to JS (#784). Each kind runs inside
// one React batch (`App::RunInputDispatch`), so every setState made by the
// handlers it reaches (the target, its ancestors while bubbling, a global
// handler) renders once, at the end of the dispatch, as ReactDOM batches one
// dispatched event. The steps of one OS event that a browser would dispatch
// as separate events (hover, focus, the pointer event, the click, the capture
// loss) are separate kinds, so a later step still sees an earlier step's
// render. A dispatch that starts inside another runs as part of it, except
// injected input (ElementBindings::InjectedInputScope): an agent's ui_* event
// is its own step even inside the agent's request, as a person's would be.
//
// A discrete dispatch (key, text input, pointer down / up / cancel, click,
// focus, modifier, menu command, file drop) also runs the passive effects
// still pending when it starts (a timer's or a promise's commit) before its
// handlers, and its own batch's effects before it returns, as React 18 does
// for a discrete event: its handlers see every earlier commit's effects, and
// the next event's handlers see its own. The continuous kinds
// (InputDispatchDefersEffects: hover, pointer move, capture loss, scroll,
// pinch) leave their effects to the next render, as before #784, so a drag or
// a stroke gains no render per move.
//
// Values index the per-kind counters that MAGERIE_INPUT_STATS dumps by name.
enum class InputDispatch : int32_t {
    Hover = 0,      // pointer enter / leave along the hover path
    Focus,          // blur of the old element, focus of the new one
    Pointer,        // down / up / cancel, bubbling target -> root
    PointerMove,    // a move, bubbling target -> root
    Click,          // onClick after an up over the pressed element
    LostCapture,    // the OS took pointer capture away
    Modifier,       // the global modifier observer
    Key,            // global key handler, then the focused element's key handlers and native text editing
    TextInput,      // IME and text-input-client commits straight into a TextInputElement
    Scroll,         // wheel / trackpad scroll, every handler up the decliner chain
    Magnify,        // pinch
    FileDrop,       // files dropped on the window
    MenuCommand,    // a native menu item running a JS command
    AgentRequest,   // one agent server request (MCP / the magerie command) reaching the JS handler (#712)
    Count
};

inline const char* InputDispatchName(InputDispatch kind) {
    switch (kind) {
        case InputDispatch::Hover:       return "hover";
        case InputDispatch::Focus:       return "focus";
        case InputDispatch::Pointer:     return "pointer";
        case InputDispatch::PointerMove: return "pointerMove";
        case InputDispatch::Click:       return "click";
        case InputDispatch::LostCapture: return "lostCapture";
        case InputDispatch::Modifier:    return "modifier";
        case InputDispatch::Key:         return "key";
        case InputDispatch::TextInput:   return "textInput";
        case InputDispatch::Scroll:      return "scroll";
        case InputDispatch::Magnify:     return "magnify";
        case InputDispatch::FileDrop:    return "fileDrop";
        case InputDispatch::MenuCommand: return "menuCommand";
        case InputDispatch::AgentRequest: return "agentRequest";
        case InputDispatch::Count:       break;
    }
    return "?";
}

// The continuous kinds, whose passive effects wait for the next render (see
// above).
inline bool InputDispatchDefersEffects(InputDispatch kind) {
    return kind == InputDispatch::Hover || kind == InputDispatch::PointerMove ||
           kind == InputDispatch::LostCapture || kind == InputDispatch::Scroll ||
           kind == InputDispatch::Magnify;
}

} // namespace magerie
