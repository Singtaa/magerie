// MainThreadQueue — post a lambda to be invoked on the main thread next tick.
//
// Cross-platform alternative to GCD's `dispatch_async(dispatch_get_main_queue,…)`.
// Used by platform impls (Windows WebSocket today) to marshal callbacks back
// to the main thread so JS interop is safe. `Post` wakes the main loop
// (mainloop::Wake, runtime/MainLoop.h), so a post is served even while no frame is
// ticking; the host loop drains it from App::Update or App::Service.
//
// macOS impls may keep using GCD instead; both styles coexist.
#pragma once

#include <functional>

namespace magerie {
namespace MainThreadQueue {

// Queue `fn` to run on the next `Drain()`. Thread-safe; callable from any thread.
void Post(std::function<void()> fn);

// Run all queued functions in FIFO order. Must be called only from the main
// thread (typically once per host-loop tick). Returns true if any ran.
bool Drain();

} // namespace MainThreadQueue
} // namespace magerie
