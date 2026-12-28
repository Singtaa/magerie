# sheet/

The Spreadsheet node's engine (#1088; the plan is the proposal on that issue). The formula engine is IronCalc, a Rust library, built by cargo into a static library and called through a C ABI; everything else here is C++.

| File | What |
|------|------|
| `engine/` | The Rust crate: `engine/src/lib.rs` wraps IronCalc's `UserModel` in `extern "C"` functions, `include/magerie_sheet.h` declares them. Its README says how it builds. |
| `SheetEngine.h/.cpp` | One workbook: owns its handle, turns the C strings and bytes into `std::string` and `std::vector`. |
| `SheetRegistry.h/.cpp` | The live workbooks by id (`sheet_<n>`). App owns it (`BindingServices::sheets`); the JS owner releases its id. |

Dependencies: the engine crate (linked as the CMake target `sheet_engine`); nothing else in `src/core`.

Usage: JS reaches it as `magerie.sheet` (`scripting/bindings/SheetBindings.cpp`, declared in `js/src/magerie-sheet.d.ts`). Sheets are 0-based, rows and columns 1-based (A1 is row 1, column 1). A failed call returns null / false and leaves its reason for `lastError()`. Pinned by `js/tests/sheet-engine.test.tsx`.
