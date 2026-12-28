import {
  isEllipseArcElement,
  isLineElement,
  isPathALoop,
} from "@excalidraw/element";

import type { ExcalidrawElement } from "@excalidraw/element/types";

export function canClearInside(el: ExcalidrawElement) {
  // A placement rectangle inferred from a sketch is never a deletion boundary.
  if (
    el.isDeleted ||
    el.customData?.rewireSketchFrame ||
    el.width <= 0 ||
    el.height <= 0
  ) {
    return false;
  }
  switch (el.type) {
    case "ellipse":
      return !isEllipseArcElement(el);
    case "rectangle":
    case "diamond":
      return true;
    case "line":
      return (
        isLineElement(el) &&
        el.points.length >= 3 &&
        (el.polygon || isPathALoop(el.points))
      );
    case "freedraw": {
      if (el.points.length < 4) {
        return false;
      }
      // A small pen-up gap is common on touch screens.
      const first = el.points[0];
      const last = el.points[el.points.length - 1];
      return (
        isPathALoop(el.points) ||
        Math.hypot(first[0] - last[0], first[1] - last[1]) <=
          Math.min(48, 0.15 * Math.min(el.width, el.height))
      );
    }
    default:
      return false;
  }
}
