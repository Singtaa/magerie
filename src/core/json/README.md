# core/json - JSON reader

The core's one JSON reader (#819): strict RFC 8259 over UTF-8 bytes into a
small value tree (`json::Value`), with a depth limit and UTF-8 validation.
Malformed input is rejected with the byte offset where it stops being JSON.

- **Shape file:** `Json.h` (types, `Parse`, and the rules for the cases RFC 8259
  leaves open)
- **Implementation:** `Json.cpp`
- **Dependencies:** the C++ standard library only
- **Tests:** `js/tests/core-json.test.tsx`, through `magerie._jsonParseForTests`,
  against the JSONTestSuite cases in `js/tests/fixtures/json-test-suite`

Consumers: the video descriptor parser (`core/video`). Settings' and the
pipeline executors' hand-rolled flat readers move onto it after the #819 video
steps.

Native code that emits JSON builds small fixed shapes by hand, with `Quote`
for each string (the document owner file, `core/storage`). `Stringify` writes
a parsed `Value` back as compact text, for JSON kept as it came (a glb node's
extras that the mesh does not model, `core/mesh/MeshGltfImport.cpp`).
