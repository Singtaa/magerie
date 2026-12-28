#pragma once

#include "input/KeyboardEvent.h"
#include <functional>
#include <string>

namespace magerie {

/** The key held to talk (magerie.setHoldKey), by its place on the keyboard
 *  ("Backquote"). Pressed alone it is offered to one handler before anything
 *  else hears it, whatever has the keyboard. Let go soon it was a tap: the
 *  press goes its usual way then, on the way up. App owns the one of a window
 *  and gives it every key event first (App::OfferHoldKey). */
class HoldKey {
public:
    /** What became of the key, and how long it has been down (ms, -1: not
     *  known); `key`: the other key pressed during a hold. True: the handler
     *  takes it (magerie.d.ts, setHoldKey). */
    using Ask = std::function<bool(const char* phase, double heldMs, const std::string& key)>;

    /** The key and who is asked; "" for none. The same key again changes only who is asked. */
    void Set(std::string code, Ask ask);
    /** While `on`, Esc is offered with no key held (a hold made with the mouse). */
    void SetTakesEscape(bool on) { _byPointer = on; }
    /** True: the event is the held key's (or the Esc that ends a hold, or a key
     *  the handler took during it) and goes nowhere else. `press` is the key-down's usual way, for a tap.
     *  `mayBegin`: a press now may be a hold. */
    bool Offer(const KeyboardEvent& event, std::function<void()> press, bool mayBegin);
    /** The window lost the keyboard: the key is up, whatever the handler
     *  answers, and a press that was not yet a hold types nothing. */
    void Lost();

private:
    bool Tell(const char* phase, double heldMs, const std::string& key = {});
    void Press();

    std::string _code;
    Ask _ask;
    bool _held = false;
    bool _byPointer = false;
    // An Esc the handler took: its repeats and its release go nowhere either.
    bool _escape = false;
    // Another key the handler took during a hold: as with that Esc.
    std::string _taken;
    // The tap's own press is on its way: not offered again.
    bool _pressing = false;
    double _downAt = 0;
    std::function<void()> _press;
};

} // namespace magerie
