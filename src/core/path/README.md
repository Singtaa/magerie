# Path

Vector path data structures, parsing, and utilities for the Path element.

## Files

### `PathTypes.h`
Core types for path representation and styling.

**Enums**:
- `StrokeCap` - Line ending style: `Butt`, `Round`, `Square`
- `StrokeJoin` - Corner style: `Miter`, `Round`, `Bevel`
- `FillRule` - Fill algorithm: `NonZero`, `EvenOdd`

**Style Structures**:
- `StrokeStyle` - Stroke color, width, cap, join, miter limit, dash pattern
- `FillStyle` - Fill color, fill rule
- `PathStyle` - Combined stroke and fill styles with opacity

**Path Commands** (as `std::variant`):
- `MoveToCmd` - Move pen to position
- `LineToCmd` - Draw line to position
- `QuadToCmd` - Quadratic bezier curve
- `CubicToCmd` - Cubic bezier curve
- `ArcToCmd` - Elliptical arc
- `CloseCmd` - Close current subpath

### `PathData.h` / `PathData.cpp`
Container for path commands with fluent builder interface.

**Building Methods**:
```cpp
PathData path;
path.MoveTo(0, 0)
    .LineTo(100, 0)
    .CubicTo(150, 0, 150, 50, 100, 50)
    .Close();
```

**Convenience Shapes**:
- `AddRect(x, y, w, h)` - Rectangle
- `AddRoundRect(x, y, w, h, r)` - Rounded rectangle
- `AddCircle(cx, cy, r)` - Circle
- `AddEllipse(cx, cy, rx, ry)` - Ellipse

**Queries**:
- `GetBounds()` - Bounding rectangle of path
- `GetCurrentPoint()` - Current pen position
- `IsEmpty()` - Check if path has commands

### `PathParser.h` / `PathParser.cpp`
SVG path string parser (`PathParser::Parse(d)`; `PathData::FromString` is the convenience wrapper).

**Supported Commands**:
| Command | Name | Parameters |
|---------|------|------------|
| M/m | MoveTo | x, y |
| L/l | LineTo | x, y |
| H/h | Horizontal LineTo | x |
| V/v | Vertical LineTo | y |
| Q/q | Quadratic Bezier | cpx, cpy, x, y |
| T/t | Smooth Quadratic | x, y |
| C/c | Cubic Bezier | cp1x, cp1y, cp2x, cp2y, x, y |
| S/s | Smooth Cubic | cp2x, cp2y, x, y |
| A/a | Arc | rx, ry, rotation, large-arc, sweep, x, y |
| Z/z | Close Path | (none) |

Lowercase commands use relative coordinates.

**Usage**:
```cpp
PathData path = PathData::FromString("M 0 0 C 50 0, 50 100, 100 100 Z");
```

### `PathTessellator.h` / `PathTessellator.cpp`
Converts paths to triangles for GPU rendering.

**Output Structure**:
```cpp
struct TessellatedPath {
    std::vector<PathVertex> fillVertices;
    std::vector<uint32_t> fillIndices;
    std::vector<PathVertex> strokeVertices;
    std::vector<uint32_t> strokeIndices;
};
```

**Main Entry Point**:
```cpp
PathTessellator tessellator;
tessellator.SetFlatteningTolerance(0.25f);  // Max deviation in DEVICE pixels (default; divided by displayScale)
TessellatedPath result = tessellator.Tessellate(pathData, pathStyle, displayScale);
```

**Algorithms Implemented**:

1. **Bezier Flattening** (Adaptive Subdivision)
   - Uses de Casteljau algorithm for subdivision
   - Adaptive: subdivides more in high-curvature regions
   - Default tolerance 0.25 device pixels (`_flattenTolerance`), scaled by `displayScale` so Retina stays smooth

2. **Stroke Expansion**
   - Generates triangle strip for stroke geometry
   - **Line Caps**: `Butt`, `Round`, `Square`
   - **Line Joins**: `Miter` (with limit), `Round`, `Bevel`
   - Handles closed paths (no caps, continuous joins)

3. **Fill Triangulation** (libtess2, vendored under `libtess2/`)
   - Pass 1: `TESS_POLYGONS` gives a clean interior triangle list
   - Pass 2: `TESS_BOUNDARY_CONTOURS` gives the resolved outline for feathering
   - Honors `FillRule` (non-zero / even-odd), holes, multi-subpath and self-intersecting input
   - `TriangulatePolygon` (ear clipping) remains only as a private helper

4. **Edge Feathering** (Anti-Aliasing)
   - Generates 1-pixel fringe strips around shape edges
   - Per-vertex alpha: 1.0 (inner/opaque) → 0.0 (outer/transparent)
   - Applied to both stroke and fill geometry
   - Works with MSAA for high-quality anti-aliasing on Retina displays

**Individual Operations** (for flexibility):
```cpp
// Step 1: Flatten curves to polylines
std::vector<Polyline> polylines = tessellator.Flatten(pathData);

// Step 2: Generate stroke triangles
tessellator.TessellateStroke(polylines, strokeStyle, vertices, indices);

// Step 3: Generate fill triangles
tessellator.TessellateFill(polylines, FillRule::NonZero, vertices, indices);
```

### `PathHitTest.h` / `PathHitTest.cpp`
Point-in-path testing for interaction.

**Hit Testing** (all static):
```cpp
bool hit = PathHitTest::HitTest(pathData, x, y, pathStyle, hitSlop);  // stroke OR fill per style
PathHitTest::HitTestStroke(pathData, x, y, strokeStyle, hitSlop);
PathHitTest::HitTestFill(pathData, x, y, FillRule::NonZero);
```

**Algorithms**:
- **Stroke Hit Test**: Point-to-polyline distance with stroke width tolerance
- **Fill Hit Test**: Winding number algorithm for point-in-polygon
- **Hit Slop**: Configurable expansion for touch targets

### `libtess2/`
Vendored polygon tessellator (SGI-derived, see `libtess2/README.md`) used by `TessellateFill`.

## Usage Example

```cpp
#include "path/PathData.h"

// Build programmatically
PathData path;
path.MoveTo(0, 50)
    .CubicTo(25, 0, 75, 0, 100, 50)  // S-curve
    .Close();

// Or parse from SVG string
PathData path2 = PathData::FromString("M 0 50 C 25 0, 75 0, 100 50 Z");

// Get bounds
Rect bounds = path.GetBounds();
```
