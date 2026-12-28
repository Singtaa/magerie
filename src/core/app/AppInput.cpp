// App's input dispatch: pointer, keyboard, modifier, scroll and magnify
// events from the platform layers, hit-tested and run as one React batch
// per step (input/InputDispatch.h). The rest of App is in App.cpp.

#include "app/App.h"
#include "elements/Element.h"
#include "scripting/bindings/ElementBindings.h"
#include <algorithm>
#include <chrono>
#include <cstdio>
#include <string>
#include <vector>

namespace magerie {

// Pointer Events

// From the hit element up, the first that takes a press.
static Element* PressTargetFrom(Element* hit) {
    for (Element* e = hit; e; e = e->GetParent()) {
        if (e->HasClickHandler()) return e;
    }
    return nullptr;
}

void App::RefreshPressTarget() {
    Element* hit = HitTesting::HitTest(_root, _mouseX, _mouseY);
    if (!hit) return;
    Element* press = PressTargetFrom(hit);
    if (press == _lastPressTarget) return;
    _lastPressTarget = press;
    PointerEvent event = _lastPointerEvent;
    event.type = PointerEventType::Move;
    event.x = _mouseX;
    event.y = _mouseY;
    event.pressTarget = press;
    event.propagationStopped = false;
    RunInputDispatch(InputDispatch::PointerMove, [&] { hit->DispatchPointerMoveCapture(event); });
}

void App::OnPointerEvent(PointerEvent event) {
    if (!_root) return;
    if (_arrivalClock) {
        if (event.type == PointerEventType::Up) _arrivals.releases++;
        if (event.type == PointerEventType::Down || (event.type == PointerEventType::Move && event.buttons != 0)) {
            const double now = _arrivalClock();
            if (_arrivals.count == 0) _arrivals.oldest = now;
            _arrivals.newest = now;
            _arrivals.osNewest = event.timestamp;
            _arrivals.count++;
            if (event.type == PointerEventType::Down) _arrivals.presses++;
        }
    }
    // A replay plays: a person's press pauses it, and their pointer is not
    // the take's (record/TakePlayer.h).
    if (_takePlayer && _takePlayer->PersonInput(event.type == PointerEventType::Down, event.x, event.y, true)) return;
    // While the board handles it, the take's clock reads the row's time.
    const TakeInputHold takeClock(_takeRecorder.get());
    if (_takeRecorder && !_replayingPress) _takeRecorder->OnPointer(event);
    if (event.type == PointerEventType::Down && !_replayingPress) _lastDownEvent = event;

    // The pen flipped (#899): report it before the event that flipped, so a
    // tool switch it causes is in place for the samples after it.
    if (event.pointerType == PointerType::Pen && event.eraser != _penEraser) {
        _penEraser = event.eraser;
        if (auto cb = _penEndChangeCallback) cb(_penEraser);
    }

    // Snapshot observable scene state so we only mark dirty when it actually
    // changed: an idle mouse-move over a populated scene pays only for
    // hover/focus/press transitions, not a full-frame re-layout + re-render.
    Element* const prevFocused = _focusedElement;
    Element* const prevPressed = _pressedElement;

    _mouseX = event.x;
    _mouseY = event.y;

    // Hit test to find target element (used for hover, focus, and release detection).
    // Skip hit test during captured Move events — the captured element is the target
    // and hover is not updated, so the hit test result would be unused.
    Element* hitTarget = nullptr;
    // A press hit-tests the layout as it is now. The input before it may have
    // moved an element with no layout since: a drop resets the drag offset
    // at once while the node's new spot waits for layout, so a press in that
    // window found the node where it stood before the drag (Windows runs
    // Update twice a frame; a replay's rows can come back to back). The flag
    // stays set, as RefreshHoverState leaves it, so Update's own pass runs.
    if (event.type == PointerEventType::Down && _layoutDirty) {
        _root->CalculateLayout(static_cast<float>(_windowWidth), static_cast<float>(_windowHeight));
        _layoutPasses++;
        _root->UpdateLayoutRects(0, 0);
    }
    if (!(_capturedElement && event.type == PointerEventType::Move)) {
        hitTarget = HitTesting::HitTest(_root, event.x, event.y, _hitSkip);
    }

    // Use captured element for move/up events if capture is active
    Element* target = hitTarget;
    if (_capturedElement && (event.type == PointerEventType::Move || event.type == PointerEventType::Up)) {
        target = _capturedElement;
    }

    // Who holds this up's press, and its ancestors: only they may pass it
    // through (#1017). Taken before the dispatch and compared after it, never
    // dereferenced then: a handler may unmount the holder.
    std::vector<const Element*> pressHolders;
    if (event.type == PointerEventType::Up && !_replayingPress) {
        for (const Element* e = _capturedElement ? _capturedElement : _pressedElement; e; e = e->GetParent()) {
            pressHolders.push_back(e);
        }
    }

    // Handle hover state changes for Move events (always based on hit test, not capture)
    // UpdateHoverState dispatches Enter/Leave to all elements in the hover path
    // This uses path-based tracking so parent elements stay hovered when moving to children
    // Skip during pointer capture: hover changes are irrelevant while dragging, and
    // the full HitTestAll + enter/leave dispatch is expensive. Hover will be refreshed
    // on the next Move event after capture is released.
    if (event.type == PointerEventType::Move && !_capturedElement) {
        // UpdateHoverState dispatches Enter/Leave to ALL elements in the hover path
        // (including the hit target), so no separate dispatch is needed
        if (DispatchHoverUpdate(event.x, event.y)) {
            // Hover transitions need a repaint (hover styles, cursors);
            // geometry changes from Enter/Leave JS handlers flow through
            // the reconciler's own dirty mark, so a hover transition never
            // forces a whole-tree layout (AGR P1.4).
            MarkPaintChanged();
        }
        ResolveCursorFromHover();
    }

    // Handle focus on pointer down
    if (event.type == PointerEventType::Down && target) {
        // Find focusable element in hierarchy
        Element* focusTarget = target;
        while (focusTarget && !focusTarget->IsFocusable()) {
            focusTarget = focusTarget->GetParent();
        }
        if (focusTarget) {
            SetFocus(focusTarget);
        }
    }

    // What a press here reaches first (#912): from the hit element up, the
    // first with a press handler. The brush ring shows only where that is the
    // board's own handler. A captured move is not hit-tested: the element
    // holding the gesture stands in.
    event.pressTarget = hitTarget ? PressTargetFrom(hitTarget) : _capturedElement;
    _lastPressTarget = event.pressTarget;
    _lastPointerEvent = event;

    // Calculate offset coordinates relative to target element
    if (target) {
        Rect targetRect = target->GetLayoutRect();
        event.offsetX = event.x - targetRect.x;
        event.offsetY = event.y - targetRect.y;
    }

    // A down takes the press before its handlers run, so an unmount there
    // lets go of it (ClearElementReferences); the up walks the holder's
    // parents, and an unmounted holder is freed the next frame.
    if (event.type == PointerEventType::Down) {
        _scrollCapturedElement = nullptr;
        if (target && target->IsEnabled()) _pressedElement = target;
    }

    // Dispatch to target (will bubble up), as one React batch (#784). A move
    // is continuous; down, up and cancel are discrete (InputDispatch.h). A
    // move runs its capture phase first (#912): the board follows the pointer
    // even over a control that stops its moves from bubbling. A press does
    // too: the board takes a Space press before a node can.
    if (target) {
        const InputDispatch kind = event.type == PointerEventType::Move ? InputDispatch::PointerMove : InputDispatch::Pointer;
        RunInputDispatch(kind, [&] {
            if (event.type == PointerEventType::Move) target->DispatchPointerMoveCapture(event);
            else if (event.type == PointerEventType::Down) target->DispatchPointerDownCapture(event);
            if (!event.propagationStopped) target->DispatchPointerEvent(event);
        });
    }

    // Track pressed element for state management
    if (event.type == PointerEventType::Down) {
        if (_pressedElement && _pressedElement == target) target->SetPressed(true);
    } else if (event.type == PointerEventType::Up) {
        if (_pressedElement) {
            _pressedElement->SetPressed(false);

            // Legacy onClick support - trigger if released over same element
            // Its own batch: the click sees the up handlers' render, as a
            // browser's click is its own event after pointerup (#784).
            if (hitTarget == _pressedElement && event.button == 0) {
                Element* pressed = _pressedElement;
                RunInputDispatch(InputDispatch::Click, [pressed] { pressed->HandleClick(); });
            }
            _pressedElement = nullptr;
        }

        // Auto-release capture on pointer up
        EndPointerCapture();
    }

    // For Move events, everything that matters (React commits via
    // resetAfterCommit, SharedValue writes, animation ticks) flows through
    // its own dirty-mark path, so only a focus/press transition needs the
    // blanket. Down/Up/Enter/Leave/LostCapture keep it because their JS
    // handlers commonly mutate state through paths the reconciler doesn't
    // round-trip during a single event.
    //
    // Captured pointer moves are ALWAYS an active gesture (drag-select, resize,
    // box select, wire drag, sliders) at pointer rate. JS gestures self-dirty
    // (SharedValue writes, React state); the dispatch owes a REPAINT only for
    // native-only mutations (#56: TextInputElement::HandleDragMove sets C++
    // selection fields directly, and without a dirty mark the frame waits for the
    // next unrelated tick). Scroll offsets and text selection are read at render
    // and hit-test time, so render-dirty is enough. Layout is forced only for
    // text inputs, whose native editing can change intrinsic size; everything
    // else skips the whole-tree Yoga + rect walk per move (AGR P1.4, audit B15).
    if (event.type != PointerEventType::Move ||
        _focusedElement != prevFocused ||
        _pressedElement != prevPressed) {
        _layoutDirty = true; MarkPaintChanged();
    } else if (_capturedElement) {
        MarkPaintChanged();
        if (_capturedElement->IsTextInput()) {
            _layoutDirty = true;
        }
    }

    // An up handler passed this press through (#1017): replay it under the
    // element that asked. Once: a replayed up can't ask again. Only the
    // press's holder (or an ancestor of it) may ask, so a stray call from a
    // handler the up merely bubbled through can't take a press elsewhere;
    // that call does nothing and says so once.
    if (event.type == PointerEventType::Up && event.passThroughElement && !_replayingPress) {
        if (std::find(pressHolders.begin(), pressHolders.end(), event.passThroughElement) != pressHolders.end()) {
            ReplayPressBelow(event.passThroughElement);
        } else if (!_passThroughMisuseLogged) {
            _passThroughMisuseLogged = true;
            std::fprintf(stderr, "[pass-through] ignored: e.passThrough() from an element that does not hold the press (#1017)\n");
        }
    }
}

void App::ReplayPressBelow(const Element* skip) {
    // The original press's point, button, pointer id and modifiers, so a
    // Shift or Alt tap means the same to what is under it.
    PointerEvent down = _lastDownEvent;
    down.type = PointerEventType::Down;
    down.propagationStopped = false;
    down.passThroughRequested = false;
    down.passThroughElement = nullptr;
    PointerEvent up = down;
    up.type = PointerEventType::Up;
    up.buttons = 0;
    _replayingPress = true;
    _hitSkip = skip;
    OnPointerEvent(down);
    OnPointerEvent(up);
    _hitSkip = nullptr;
    _replayingPress = false;
}

void App::SetHoldKey(std::string code, HoldKey::Ask ask) {
    _holdKey.Set(std::move(code), !ask ? HoldKey::Ask{} : [this, ask = std::move(ask)](const char* phase, double heldMs, const std::string& key) {
        bool taken = false;
        RunInputDispatch(InputDispatch::Key, [&] { taken = ask(phase, heldMs, key); });
        MarkPaintChanged();
        return taken;
    });
}

bool App::OfferHoldKey(const KeyboardEvent& event, std::function<void()> press) {
    return _holdKey.Offer(event, std::move(press), !_capturingShortcut);
}

void App::ReleaseHeldKeys() {
    _holdKey.Lost();
    std::map<std::string, std::string> held;
    held.swap(_heldKeys);
    for (const auto& [code, key] : held) {
        KeyboardEvent up;
        up.type = KeyEventType::Up;
        up.key = key;
        up.code = code;
        OnKeyboardEvent(up);
    }
    OnModifierChanged(0);
}

KeyDelivery App::OnKeyboardEvent(KeyboardEvent event) {
    if (_takePlayer && _takePlayer->PersonInput(event.type == KeyEventType::Down, 0, 0, false)) return {};
    if (OfferHoldKey(event, [this, event] { OnKeyboardEvent(event); })) return {};
    // A declined key equivalent was heard at NoteKeyEquivalent already.
    const TakeInputHold takeClock(_takeRecorder.get());
    if (_takeRecorder && !event.shortcutDeclined) _takeRecorder->OnKey(event);
    // Catch modifier transitions surfaced via key events. macOS routes
    // modifier-only press/release through flagsChanged: → OnModifierChanged
    // directly; Windows surfaces them as WM_(SYS)KEYDOWN/UP for VK_MENU et
    // al., so we observe the modifier mask on every key event here too.
    OnModifierChanged(event.modifiers);
    // Neither a modifier nor a key the platform could not name is one
    // ReleaseHeldKeys should let go.
    if (!event.code.empty() && event.code != "Unknown" && !event.IsModifierKey()) {
        if (event.type == KeyEventType::Down) _heldKeys[event.code] = event.key;
        else _heldKeys.erase(event.code);
    }

    // The shortcut handler and the focused element's handlers are one
    // dispatch, as a browser's window listener and its target are (#784).
    bool consumedByShortcut = false;
    const bool focusEdits = _focusedElement && _focusedElement->IsTextInput();
    const std::string focusedId = _focusedElement ? _focusedElement->GetTestId() : std::string();
    RunInputDispatch(InputDispatch::Key, [&] {
        // Global key handler for shortcut interception (keybindings system)
        // Only intercept keyDown events (not keyUp) to avoid double-triggering
        if (event.type == KeyEventType::Down && !event.shortcutDeclined && ElementBindings::CallGlobalKeyHandler(this, event)) {
            consumedByShortcut = true;
            return;
        }
        // Dispatch to focused element
        if (_focusedElement) {
            _focusedElement->DispatchKeyboardEvent(event);
        }
    });
    if (consumedByShortcut) {
        // Consumed by a JS shortcut — any state it mutated flows
        // through the reconciler (layout) or SharedValues (render);
        // the dispatch layer owes a repaint at most (AGR P1.4).
        MarkPaintChanged();
        return { KeyDelivery::To::Shortcut, {} };
    }

    // Native text editing mutates content directly and can change the
    // input's intrinsic size: force layout for text inputs only. All other
    // key handling is JS-side and self-dirties via the reconciler, so a key
    // event never forces a whole-tree layout (AGR P1.4).
    MarkPaintChanged();
    if (_focusedElement && _focusedElement->IsTextInput()) {
        _layoutDirty = true;
    }
    if (focusEdits) return { KeyDelivery::To::Element, focusedId };
    if (event.received) return { KeyDelivery::To::Element, event.receivedBy };
    return {};
}

void App::OnModifierChanged(uint32_t modifiers) {
    if (modifiers == _lastObservedModifiers) return;
    _lastObservedModifiers = modifiers;
    const TakeInputHold takeClock(_takeRecorder.get());
    if (_takeRecorder) _takeRecorder->OnModifiers(modifiers);
    RunInputDispatch(InputDispatch::Modifier, [&] { ElementBindings::CallGlobalModifierObserver(this, modifiers); });
    // The HUD (or anything else listening) needs to re-render — modifier
    // changes don't otherwise mark the frame dirty.
    MarkPaintChanged();
}

bool App::OnScroll(float deltaX, float deltaY, float x, float y, bool wheel) {
    if (!_root) return false;
    if (_takePlayer && _takePlayer->PersonInput(false, x, y, true)) return true;
    const TakeInputHold takeClock(_takeRecorder.get());
    if (_takeRecorder) _takeRecorder->OnScroll(deltaX, deltaY, x, y, wheel);
    // Every handler up the decliner chain is one dispatch (#784).
    bool consumed = false;
    Element::SetScrollIsWheel(wheel);
    RunInputDispatch(InputDispatch::Scroll, [&] { consumed = OnScrollDispatch(deltaX, deltaY, x, y); });
    Element::SetScrollIsWheel(false);
    return consumed;
}

bool App::OnScrollDispatch(float deltaX, float deltaY, float x, float y) {

    auto now = std::chrono::high_resolution_clock::now();

    // Check if we should release scroll capture (timeout after 1000ms of no scroll)
    if (_scrollCapturedElement) {
        auto elapsed = std::chrono::duration_cast<std::chrono::milliseconds>(now - _lastScrollTime).count();
        if (elapsed > 1000) {
            _scrollCapturedElement = nullptr;
        }
    }

    _lastScrollTime = now;

    // If we have a captured element, validate it's still the correct target.
    // The element tree may have changed (e.g., a modal/menu opened over the
    // captured area), so re-check that a fresh hit test still resolves to the
    // same scroll handler. A closer handler (e.g., menu's onScroll) takes priority.
    if (_scrollCapturedElement && _scrollCapturedElement->HasScrollHandler()) {
        Element* currentHit = HitTesting::HitTest(_root, x, y);
        Element* freshTarget = currentHit;
        while (freshTarget) {
            if (freshTarget->HasScrollHandler()) break;
            freshTarget = freshTarget->GetParent();
        }
        if (freshTarget == _scrollCapturedElement) {
            // DispatchScroll runs arbitrary JS which can synchronously unmount
            // the dispatched element (ClearElementReferences nulls the field,
            // #287 item 16) or mark layout changed (MarkLayoutChanged also
            // nulls it). Snapshot before dispatching and NEVER walk from an
            // Element* after a dispatch unless the field still matches it —
            // the graveyard keeps the memory alive until the next Update, but
            // a detached parent chain must not be re-captured (that pointer
            // would dangle one frame later: the #308-class UAF).
            Element* const captured = _scrollCapturedElement;
            if (captured->DispatchScroll(deltaX, deltaY)) {
                // Scroll offsets are consumed at render/hit-test time
                // (GetWorldTransform / BoxElement::Render); layout rects
                // never read them, so a repaint is all a scroll needs
                // (AGR P1.4, audit B16 — this was a whole-tree Yoga pass
                // + rect walk + hover re-hit-test per scroll tick).
                // If the handler unmounted its element, ClearElementReferences
                // already released the capture — nothing to re-assign here.
                MarkPaintChanged();
                return true;
            }
            // Handler declined the event (returned false, e.g. the Windows
            // wheel-zoom fallthrough): release the capture and keep bubbling
            // ABOVE the decliner — unless the dispatch invalidated the capture
            // (unmount / layout change), in which case the chain is unsafe.
            if (_scrollCapturedElement != captured) return false;
            Element* above = captured->GetParent();
            _scrollCapturedElement = nullptr;
            for (Element* t = above; t; t = t->GetParent()) {
                if (!t->HasScrollHandler()) continue;
                // Capture BEFORE dispatching so ClearElementReferences wins if
                // the handler unmounts the element mid-dispatch (#287).
                _scrollCapturedElement = t;
                if (t->DispatchScroll(deltaX, deltaY)) {
                    MarkPaintChanged();
                    return true;
                }
                if (_scrollCapturedElement != t) return false;  // invalidated mid-dispatch
                _scrollCapturedElement = nullptr;
            }
            return false;
        }
        // A different element would handle scroll now — release stale capture
        _scrollCapturedElement = nullptr;
    }

    // No capture - find scroll target via hit test
    Element* target = HitTesting::HitTest(_root, x, y);

    // Bubble up to find a CONSUMING scroll handler (a decliner keeps bubbling)
    while (target) {
        if (target->HasScrollHandler()) {
            // Capture BEFORE dispatching — see the captured path above (#287).
            _scrollCapturedElement = target;
            if (target->DispatchScroll(deltaX, deltaY)) {
                // See the captured-scroll path above: scroll is render-only.
                MarkPaintChanged();
                return true;
            }
            if (_scrollCapturedElement != target) return false;  // invalidated mid-dispatch
            _scrollCapturedElement = nullptr;
        }
        target = target->GetParent();
    }

    // No scroll handler consumed the event - clear capture. Returning false
    // lets the platform route the wheel elsewhere (Windows: zoom fallthrough).
    _scrollCapturedElement = nullptr;
    return false;
}

void App::OnMagnify(float magnification, float x, float y) {
    if (!_root) return;
    if (_takePlayer && _takePlayer->PersonInput(false, x, y, true)) return;
    const TakeInputHold takeClock(_takeRecorder.get());
    if (_takeRecorder) _takeRecorder->OnMagnify(magnification, x, y);

    // Find target element via hit test
    Element* target = HitTesting::HitTest(_root, x, y);

    // Bubble up to find magnify handler
    while (target) {
        if (target->HasMagnifyHandler()) {
            RunInputDispatch(InputDispatch::Magnify, [&] { target->DispatchMagnify(magnification, x, y); });
            // Magnify handlers are JS-side (board pinch writes
            // SharedValues); like scroll, a repaint is all the
            // dispatch layer owes (AGR P1.4).
            MarkPaintChanged();
            return;
        }
        target = target->GetParent();
    }
}

} // namespace magerie
