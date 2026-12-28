#pragma once

#include <cstdint>
#include <string>
#include <algorithm>
#include <cmath>

namespace magerie {

// Color

struct Color {
    float r = 0.0f;
    float g = 0.0f;
    float b = 0.0f;
    float a = 1.0f;

    Color() = default;
    Color(float r, float g, float b, float a = 1.0f) : r(r), g(g), b(b), a(a) {}

    static Color FromRGBA(uint8_t r, uint8_t g, uint8_t b, uint8_t a = 255) {
        return Color(r / 255.0f, g / 255.0f, b / 255.0f, a / 255.0f);
    }

    static Color FromHex(const std::string& hex) {
        std::string h = hex;
        if (!h.empty() && h[0] == '#') {
            h = h.substr(1);
        }

        // Expand 3-char (#RGB) to 6-char (#RRGGBB)
        if (h.length() == 3) {
            h = std::string() + h[0] + h[0] + h[1] + h[1] + h[2] + h[2];
        }
        // Expand 4-char (#RGBA) to 8-char (#RRGGBBAA)
        else if (h.length() == 4) {
            h = std::string() + h[0] + h[0] + h[1] + h[1] + h[2] + h[2] + h[3] + h[3];
        }

        if (h.length() == 6) {
            uint32_t val = std::stoul(h, nullptr, 16);
            return FromRGBA((val >> 16) & 0xFF, (val >> 8) & 0xFF, val & 0xFF);
        } else if (h.length() == 8) {
            uint32_t val = std::stoul(h, nullptr, 16);
            return FromRGBA((val >> 24) & 0xFF, (val >> 16) & 0xFF, (val >> 8) & 0xFF, val & 0xFF);
        }

        return Color();
    }

    static Color White() { return Color(1.0f, 1.0f, 1.0f, 1.0f); }
    static Color Black() { return Color(0.0f, 0.0f, 0.0f, 1.0f); }
    static Color Transparent() { return Color(0.0f, 0.0f, 0.0f, 0.0f); }

    bool operator==(const Color& other) const {
        return r == other.r && g == other.g && b == other.b && a == other.a;
    }

    bool operator!=(const Color& other) const {
        return !(*this == other);
    }
};

// Point

struct Point {
    float x = 0.0f;
    float y = 0.0f;

    Point() = default;
    Point(float x, float y) : x(x), y(y) {}

    Point operator+(const Point& other) const {
        return Point(x + other.x, y + other.y);
    }

    Point operator-(const Point& other) const {
        return Point(x - other.x, y - other.y);
    }
};

// Size

struct Size {
    float width = 0.0f;
    float height = 0.0f;

    Size() = default;
    Size(float w, float h) : width(w), height(h) {}
};

// Rect

struct Rect {
    float x = 0.0f;
    float y = 0.0f;
    float width = 0.0f;
    float height = 0.0f;

    Rect() = default;
    Rect(float x, float y, float w, float h) : x(x), y(y), width(w), height(h) {}
    Rect(Point origin, Size size) : x(origin.x), y(origin.y), width(size.width), height(size.height) {}

    Point Origin() const { return Point(x, y); }
    Size GetSize() const { return Size(width, height); }

    float Left() const { return x; }
    float Top() const { return y; }
    float Right() const { return x + width; }
    float Bottom() const { return y + height; }

    bool Contains(const Point& p) const {
        return p.x >= x && p.x < x + width && p.y >= y && p.y < y + height;
    }

    bool Contains(float px, float py) const {
        return Contains(Point(px, py));
    }

    Rect Intersection(const Rect& other) const {
        float l = std::max(Left(), other.Left());
        float t = std::max(Top(), other.Top());
        float r = std::min(Right(), other.Right());
        float b = std::min(Bottom(), other.Bottom());

        if (l < r && t < b) {
            return Rect(l, t, r - l, b - t);
        }
        return Rect();
    }

    bool IsEmpty() const {
        return width <= 0 || height <= 0;
    }

    // Axis-aligned union: smallest Rect containing both rects.
    // An empty rect is treated as a no-op: Union(empty) == *this, Union(*this,empty)==*this.
    Rect Union(const Rect& other) const {
        if (other.IsEmpty()) return *this;
        if (IsEmpty()) return other;
        float l = std::min(Left(),  other.Left());
        float t = std::min(Top(),   other.Top());
        float r = std::max(Right(), other.Right());
        float b = std::max(Bottom(),other.Bottom());
        return Rect(l, t, r - l, b - t);
    }

    bool operator==(const Rect& other) const {
        return x == other.x && y == other.y && width == other.width && height == other.height;
    }

    bool operator!=(const Rect& other) const {
        return !(*this == other);
    }
};

// Mat3 - 3x3 transformation matrix

struct Mat3 {
    float m[9];  // Column-major: [0,1,2] = col0, [3,4,5] = col1, [6,7,8] = col2

    Mat3() : m{1,0,0, 0,1,0, 0,0,1} {}  // Identity

    static Mat3 Identity() {
        return Mat3();
    }

    static Mat3 Translate(float x, float y) {
        Mat3 result;
        result.m[6] = x;
        result.m[7] = y;
        return result;
    }

    static Mat3 Scale(float sx, float sy) {
        Mat3 result;
        result.m[0] = sx;
        result.m[4] = sy;
        return result;
    }

    static Mat3 Rotate(float radians) {
        Mat3 result;
        float c = std::cos(radians);
        float s = std::sin(radians);
        result.m[0] = c;
        result.m[1] = s;
        result.m[3] = -s;
        result.m[4] = c;
        return result;
    }

    static Mat3 Skew(float skewX, float skewY) {
        Mat3 result;
        result.m[3] = std::tan(skewX);
        result.m[1] = std::tan(skewY);
        return result;
    }

    Mat3 operator*(const Mat3& b) const {
        Mat3 result;
        for (int col = 0; col < 3; col++) {
            for (int row = 0; row < 3; row++) {
                result.m[col * 3 + row] =
                    m[0 * 3 + row] * b.m[col * 3 + 0] +
                    m[1 * 3 + row] * b.m[col * 3 + 1] +
                    m[2 * 3 + row] * b.m[col * 3 + 2];
            }
        }
        return result;
    }

    Point Transform(const Point& p) const {
        float x = m[0] * p.x + m[3] * p.y + m[6];
        float y = m[1] * p.x + m[4] * p.y + m[7];
        return Point(x, y);
    }

    // Inverse of a 2D affine matrix (bottom row is always [0, 0, 1])
    // Returns identity if the matrix is singular (determinant ≈ 0)
    Mat3 Inverse() const {
        // For affine 2D: top-left 2x2 is [m[0],m[3]; m[1],m[4]], translation is [m[6],m[7]]
        float det = m[0] * m[4] - m[3] * m[1];
        if (std::abs(det) < 1e-12f) {
            return Identity();
        }
        float invDet = 1.0f / det;
        Mat3 result;
        result.m[0] =  m[4] * invDet;
        result.m[1] = -m[1] * invDet;
        result.m[3] = -m[3] * invDet;
        result.m[4] =  m[0] * invDet;
        // Inverse translation: -inv(A) * t
        result.m[6] = -(result.m[0] * m[6] + result.m[3] * m[7]);
        result.m[7] = -(result.m[1] * m[6] + result.m[4] * m[7]);
        return result;
    }

    // Transform the 4 corners of a rect and return the axis-aligned bounding box
    Rect TransformRect(const Rect& r) const {
        Point p0 = Transform(Point(r.x, r.y));
        Point p1 = Transform(Point(r.x + r.width, r.y));
        Point p2 = Transform(Point(r.x, r.y + r.height));
        Point p3 = Transform(Point(r.x + r.width, r.y + r.height));
        float minX = std::min({p0.x, p1.x, p2.x, p3.x});
        float minY = std::min({p0.y, p1.y, p2.y, p3.y});
        float maxX = std::max({p0.x, p1.x, p2.x, p3.x});
        float maxY = std::max({p0.y, p1.y, p2.y, p3.y});
        return Rect(minX, minY, maxX - minX, maxY - minY);
    }
};

// Transform2D

struct Transform2D {
    // Value equality: a setter marks the frame only when a value changed (#760).
    bool operator==(const Transform2D&) const = default;
    float translateX = 0.0f;
    float translateY = 0.0f;
    float scaleX = 1.0f;
    float scaleY = 1.0f;
    float rotation = 0.0f;     // radians
    float skewX = 0.0f;        // radians
    float skewY = 0.0f;        // radians
    float originX = 0.5f;      // 0-1 fraction of element width
    float originY = 0.5f;      // 0-1 fraction of element height

    Transform2D() = default;

    bool IsIdentity() const {
        return translateX == 0.0f && translateY == 0.0f &&
               scaleX == 1.0f && scaleY == 1.0f &&
               rotation == 0.0f && skewX == 0.0f && skewY == 0.0f;
    }

    void Reset() {
        translateX = translateY = 0.0f;
        scaleX = scaleY = 1.0f;
        rotation = skewX = skewY = 0.0f;
        originX = originY = 0.5f;
    }

    // Compute transformation matrix for given element rect
    // Transforms are applied around the origin point (originX, originY) in world coordinates
    //
    // The matrix performs: T(worldOrigin+translate) * R * Sk * S * T(-worldOrigin)
    // Where worldOrigin = (elementRect.x + originX * width, elementRect.y + originY * height)
    // This correctly handles CSS-style transforms that operate around an origin within the element
    Mat3 ToMatrix(const Rect& elementRect) const {
        // Calculate origin in world coordinates (element position + fractional offset within element)
        float worldOriginX = elementRect.x + originX * elementRect.width;
        float worldOriginY = elementRect.y + originY * elementRect.height;

        // Check if we have any non-translation transforms
        bool hasTransforms = scaleX != 1.0f || scaleY != 1.0f ||
                            rotation != 0.0f || skewX != 0.0f || skewY != 0.0f;

        if (!hasTransforms) {
            // Just translation - simple case
            Mat3 result = Mat3::Identity();
            result.m[6] = translateX;
            result.m[7] = translateY;
            return result;
        }

        // Start with pre-translation to bring world origin to (0, 0)
        Mat3 result = Mat3::Translate(-worldOriginX, -worldOriginY);

        // Apply scale (around origin now at (0, 0))
        if (scaleX != 1.0f || scaleY != 1.0f) {
            result = Mat3::Scale(scaleX, scaleY) * result;
        }

        // Apply skew
        if (skewX != 0.0f || skewY != 0.0f) {
            result = Mat3::Skew(skewX, skewY) * result;
        }

        // Apply rotation
        if (rotation != 0.0f) {
            result = Mat3::Rotate(rotation) * result;
        }

        // Apply post-translation to restore world origin and add user translation
        result = Mat3::Translate(worldOriginX + translateX, worldOriginY + translateY) * result;

        return result;
    }

    // Legacy overload for element dimensions only (no position)
    // Note: This version cannot properly handle transform-origin as it doesn't know the element position
    // Use ToMatrix(Rect) instead when position information is available
    Mat3 ToMatrix(float elementWidth, float elementHeight) const {
        return ToMatrix(Rect(0, 0, elementWidth, elementHeight));
    }
};

} // namespace magerie
