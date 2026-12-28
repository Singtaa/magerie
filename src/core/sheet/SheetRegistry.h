#pragma once

// The live spreadsheet workbooks (#1088), by id ("sheet_<n>"), so the JS node
// that owns one and (later) the native element that draws it reach the same
// model. App owns it; main thread only. The JS owner releases its id.

#include "sheet/SheetEngine.h"

#include <cstdint>
#include <memory>
#include <string>
#include <unordered_map>

namespace magerie {

class SheetRegistry {
public:
    // Adds a workbook and returns its id.
    std::string Add(std::unique_ptr<SheetEngine> engine);
    SheetEngine* Get(const std::string& id) const;
    bool Release(const std::string& id);
    size_t Count() const { return _engines.size(); }

private:
    std::unordered_map<std::string, std::unique_ptr<SheetEngine>> _engines;
    uint64_t _next = 1;
};

} // namespace magerie
