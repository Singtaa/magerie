# link/: the App Link's listener

The sockets of the App Link (docs/design/app-link.md): how any app on the
machine tells Magerie what is going on in it while a voice note records over
its window. Loopback only: nothing leaves the machine.

## Dependencies

Layer: features. `os/Socket.h` (the loopback calls), `fs/` (the discovery
file, 0600), `async/MainThreadQueue.h`. Used by
`scripting/bindings/VoiceBindings.cpp` (`magerie.voice.link`).

## Usage

- `LinkServer.h`: `LinkServer::Start(first, last, dir, handler, &error)`
  listens on the first free port of the range (47700-47709 in the app, 0 for
  one the OS picks in tests) and writes `<dir>/<pid>.json` (the port and a
  fresh token) when `dir` is given. One thread polls every connection and
  posts each open, message and close to the main thread. A connection is a
  plain socket (one JSON message a line) or a WebSocket (`GET /link`, one a
  text frame); a message is at most 64 KB. `Send` frames for the kind;
  `Close` ends it.
- The protocol (the handshake, the token, who may send, recording, the clock)
  is JS's: `js/src/voice/link.ts`.
