import type { PortShape } from "../graph-model"
import { PathBuilder } from "../utils"

/** Inscribed in the circle at (cx, cy); radius is half the port size. */
export function getPortShapePath(shape: PortShape, cx: number, cy: number, radius: number): string {
    switch (shape) {
        case "circle":
            return new PathBuilder().circle(cx, cy, radius).build()

        case "diamond": {
            return new PathBuilder()
                .moveTo(cx, cy - radius)
                .lineTo(cx + radius, cy)
                .lineTo(cx, cy + radius)
                .lineTo(cx - radius, cy)
                .close()
                .build()
        }

    }
}
