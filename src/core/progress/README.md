# progress/: In-flight Operation Registry

App-wide tracker for long-running ops (file drop, image export, .mage save, pipeline executes, video/audio ingest, AI inference). UI consumers (the `<ProgressToasts />` overlay in JS) subscribe to changes; producers (native + JS callers) push status updates.

## Why native

Most heavy ops in Magerie are C++: image decode/upload, pipeline execute, .mage save, export. A pure-JS registry would force every native op to bounce status updates through QuickJS: slow and prone to thread-safety mistakes. Native is the right home.

The system is per-App (each window owns one), matching the multi-window refactor (`ElementBindingState`, `BlobStoreBindingState`, etc.).

## Public API

`ProgressRegistry` (`Progress.h`) exposes:
- `Start(label, total) → id`: `total == 0` means indeterminate.
- `Update(id, current)`: monotonic; clamped to `total`; throttled (1% delta OR 50 ms).
- `Done(id)` / `Fail(id, error)` / `Cancel(id)`: terminal transitions, always notify.
- `IsCancelled(id)`: cheap atomic check for op loops.
- `Clear(id)`: remove a terminal entry once the UI is done animating.
- `GetSnapshot()`: copy of all current entries, sorted by id.
- `Subscribe(cb) → subId` / `Unsubscribe(subId)`: change notifications.

JS surface lives in `scripting/bindings/ProgressBindings.{h,cpp}` and is exposed as `magerie.progress.*`.

## Threading

- All public methods are thread-safe.
- `Update` / `IsCancelled` are designed for tight loops on worker threads.
- Subscribers are invoked synchronously on the mutator's thread. Bindings invoke their JS callbacks via `SafeJSCall` directly: the convention matches `WebSocketBindings` and friends, where the platform impl marshals back to the main thread (`MainThreadQueue::Post` on Windows, `dispatch_async` on Mac) BEFORE invoking the registered C++ callback. All current producers run on the JS thread already, so no marshaling is wired up here yet. Future worker-thread producers (pipeline execute, image export) must follow the same convention: marshal back to main before calling `Update`.

## Cancellation contract

Cooperative. `Cancel(id)` flips an atomic; ops have to check `IsCancelled(id)` periodically and unwind cleanly (release textures, close files, etc.). The registry never interrupts a running op.

## Lifecycle of an entry

Active → (Done | Failed | Cancelled). Terminal entries stay in the registry until `Clear(id)`. `Clear` on an active entry is a no-op, so an op that stops without a toast calls `Cancel` first, then `Clear`; a bare `Clear` leaves the entry active for good (#896). The UI uses the terminal-state snapshot to drive its fade-out animation, then calls `Clear` (or simply stops rendering: the next snapshot omits cleared entries).
