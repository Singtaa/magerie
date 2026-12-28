#include "sheet/SheetRegistry.h"

namespace magerie {

std::string SheetRegistry::Add(std::unique_ptr<SheetEngine> engine) {
    std::string id = "sheet_" + std::to_string(_next++);
    _engines.emplace(id, std::move(engine));
    return id;
}

SheetEngine* SheetRegistry::Get(const std::string& id) const {
    auto it = _engines.find(id);
    return it == _engines.end() ? nullptr : it->second.get();
}

bool SheetRegistry::Release(const std::string& id) {
    return _engines.erase(id) > 0;
}

} // namespace magerie
