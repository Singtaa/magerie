declare module "./magerie" {
  interface MagerieGlobal {
    lasso: {
      /**
       * Rasterizes the ops in order, then traces the mask with Marching
       * Squares. `bbox` is world space and encloses every op. Returns
       * polylines in MASK coords: `worldX = bbox.minX - 1/pxPerUnit +
       * maskX / pxPerUnit`. [] for empty or zero-area input.
       */
      rasterizeAndTrace(
        ops: ReadonlyArray<{
          type: "replace" | "union" | "subtract" | "intersect" | "xor";
          polygon: ReadonlyArray<{ x: number; y: number }>;
        }>,
        bbox: { minX: number; minY: number; maxX: number; maxY: number },
        pxPerUnit: number,
        /** Intersected with their union; [] gives an empty result, omitted
         *  no clip. */
        clipPolygons?: ReadonlyArray<ReadonlyArray<{ x: number; y: number }>>
      ): Array<{ x: number[]; y: number[] }>;

      /**
       * rasterizeAndTrace without the trace: w*h bytes, 0 outside, 255
       * inside. Pixel (x, y) covers world
       * (originX + (x + 0.5) / pxPerUnit, originY + (y + 0.5) / pxPerUnit).
       */
      rasterizeOpsToMask(
        ops: ReadonlyArray<{
          type: "replace" | "union" | "subtract" | "intersect" | "xor";
          polygon: ReadonlyArray<{ x: number; y: number }>;
        }>,
        originX: number,
        originY: number,
        pxPerUnit: number,
        w: number,
        h: number,
        clipPolygons?: ReadonlyArray<ReadonlyArray<{ x: number; y: number }>>,
        /** Only the w x h window at (winX, winY), byte-identical to that rect
         *  of the whole mask. */
        winX?: number,
        winY?: number,
      ): Uint8Array;

      /** Test-only: false sends every pixel down the per-pixel walk, the
       *  reference the interior run fill matches byte for byte (#1077). */
      _setRunFillForTests(on: boolean): void;

      /** Mutations bump `version`, which keys the mask cache. */
      state: {
        version(): number;
        opCount(): number;
        /** No ops (an inverted selection is ops too, #244). */
        isEmpty(): boolean;
        clear(): void;
        applyOp(
          type: "replace" | "union" | "subtract" | "intersect" | "xor",
          polygon: ReadonlyArray<{ x: number; y: number }>,
        ): void;
        setClipPolygons(
          polygons: ReadonlyArray<ReadonlyArray<{ x: number; y: number }>>,
        ): void;
        translate(dx: number, dy: number): void;
        /** A canvas-size alpha mask, cached by (canvasId, version,
         *  transformHash), one per canvas: a miss replaces it, a released
         *  canvas drops it. BORROWED: don't release (setSelectionMask takes
         *  its own ref). */
        maskForCanvas(
          canvasId: string,
          worldOriginX: number,
          worldOriginY: number,
          pxPerUnit: number,
          transformHash: string,
        ): string;
        invalidateCanvasCache(canvasId: string): void;
        clearCache(): void;
        cacheSize(): number;
      };
    };
  }
}

export {}
