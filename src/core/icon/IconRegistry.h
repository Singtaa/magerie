#pragma once

#include "icon/IconTypes.h"
#include "Types.h"
#include <unordered_map>
#include <string>
#include <vector>
#include <mutex>
#include <memory>

namespace magerie {

// Inherited SVG attributes that cascade through <g> groups
struct SvgInheritedAttrs {
    Color fill = Color::Black();
    Color stroke = Color::Transparent();
    float strokeWidth = 0.0f;
    StrokeCap strokeCap = StrokeCap::Butt;
    StrokeJoin strokeJoin = StrokeJoin::Miter;
    FillRule fillRule = FillRule::NonZero;
    bool fillIsCurrentColor = false;
    bool strokeIsCurrentColor = false;
};

// Singleton registry for icons
// Stores raw SVG strings, parses on first use, caches parsed data
class IconRegistry {
public:
    static IconRegistry& Instance();

    // Register an icon with its SVG source
    void Register(const std::string& name, const std::string& svgSource);

    // Check if icon is registered
    bool Has(const std::string& name) const;

    // Get parsed icon data (parses on first access, then cached)
    std::shared_ptr<const IconData> Get(const std::string& name);

    // Get all registered icon names
    std::vector<std::string> GetNames() const;

    // Clear all icons (for testing)
    void Clear();

private:
    IconRegistry() = default;
    ~IconRegistry() = default;
    IconRegistry(const IconRegistry&) = delete;
    IconRegistry& operator=(const IconRegistry&) = delete;

    // Parse SVG string into IconData
    IconData ParseSvg(const std::string& svgSource);

    // Parse all child elements within a region of the SVG source
    void ParseChildElements(const std::string& svgSource, size_t regionStart, size_t regionEnd,
                            const SvgInheritedAttrs& inherited, const Mat3& parentTransform,
                            std::vector<IconPath>& outPaths, int depth = 0);

    // Parse a single SVG element and add its paths to outPaths
    void ParseElement(const std::string& tag, const std::string& element,
                      const SvgInheritedAttrs& inherited, const Mat3& transform,
                      std::vector<IconPath>& outPaths);

    // Apply fill/stroke/style attributes from an element string onto inherited attrs
    SvgInheritedAttrs MergeAttributes(const std::string& element, const SvgInheritedAttrs& inherited);

    // Build an IconPath with proper fill/stroke from merged attributes
    IconPath BuildIconPath(const PathData& pathData, const SvgInheritedAttrs& attrs, const Mat3& transform);

    // Transform all commands in a PathData through a Mat3
    static PathData TransformPathData(const PathData& pathData, const Mat3& transform);

    // Parse SVG transform attribute string into a Mat3
    static Mat3 ParseTransform(const std::string& value);

    // Parse a color value (hex, rgb, named colors, currentColor)
    Color ParseColor(const std::string& value, bool& outIsCurrentColor);

    // Extract attribute value from element string
    std::string ExtractAttribute(const std::string& element, const std::string& attrName);

    // Extract a float attribute with a default value
    float ExtractFloatAttr(const std::string& element, const std::string& attrName, float defaultValue);

    // Parse SVG points attribute "x1,y1 x2,y2 ..." into a vector of Points
    static std::vector<Point> ParsePoints(const std::string& pointsStr);

    // Find the end of an element (handles self-closing and paired tags)
    static size_t FindElementEnd(const std::string& source, size_t tagStart, const std::string& tag);

    // Extract the inner content region of a paired element (e.g., <g>...</g>)
    static bool FindInnerContent(const std::string& source, size_t tagStart,
                                  const std::string& tag, size_t& innerStart, size_t& innerEnd);

    mutable std::mutex _mutex;
    std::unordered_map<std::string, std::string> _svgSources;  // name -> raw SVG
    std::unordered_map<std::string, std::shared_ptr<IconData>> _cache;  // name -> parsed data
};

} // namespace magerie
