#pragma once

#include "scripting/JSRuntime.h"

namespace magerie {

// Registers `magerie.sheet.*` (#1088): spreadsheet workbooks in the native
// SheetRegistry (src/core/sheet/), by id. Reads and writes go by cell or by
// operation, never per cell in a JS loop. A failed call returns null / false
// and leaves its reason for `lastError()`. Declarations: js/src/magerie-sheet.d.ts.
class SheetBindings {
public:
    static void Register(JSRuntime& runtime, JSValue& magerieNS);
};

} // namespace magerie
