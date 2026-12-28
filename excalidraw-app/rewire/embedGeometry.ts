import { getElementAbsoluteCoords } from "@excalidraw/element";

import type {
  ElementsMap,
  ExcalidrawElement,
  StaticCanvasRenderConfig,
} from "@excalidraw/element/types";

import { getContent, usesSketchBounds } from "./embed";

type Point = [number, number];
type Aperture = {
  x: number;
  y: number;
  width: number;
  height: number;
  angle: number;
  polygon?: Point[];
  ellipse?: boolean;
};

// A small scanline grid finds a usable rectangle even for a concave hand-drawn
// border. Keep the original samples for the alternative exact-clip mode.
function insideBox(points: Point[]) {
  const n = 48;
  const heights = new Array<number>(n).fill(0);
  let best = 0;
  let box = [0, 0, 0, 0];
  for (let row = 0; row < n; row++) {
    const y = (row + 0.5) / n;
    const cuts: number[] = [];
    points.forEach(([x1, y1], i) => {
      const [x2, y2] = points[(i + 1) % points.length];
      if (y1 > y ? y2 <= y : y2 > y) {
        cuts.push((x1 + ((x2 - x1) * (y - y1)) / (y2 - y1)) * n);
      }
    });
    cuts.sort((a, b) => a - b);
    let col = 0;
    for (let i = 0; i < n; i++) {
      while (col < cuts.length && cuts[col] <= i) {
        col++;
      }
      heights[i] = col % 2 && cuts[col] >= i + 1 ? heights[i] + 1 : 0;
      let height = heights[i];
      for (let start = i; start >= 0 && height; start--) {
        height = Math.min(height, heights[start]);
        const width = i - start + 1;
        if (width * height > best) {
          best = width * height;
          box = [start / n, (row - height + 1) / n, width / n, height / n];
        }
      }
    }
  }
  return box;
}

const cache = new WeakMap<
  ExcalidrawElement,
  { version: number; value: Aperture | null }
>();

function measure(el: ExcalidrawElement, map: ElementsMap): Aperture | null {
  const content = getContent(el);
  if (!content) {
    return null;
  }
  const [x1, y1, x2, y2, cx, cy] = getElementAbsoluteCoords(el, map);
  const w = x2 - x1;
  const h = y2 - y1;
  if (!(w >= 4 && h >= 4 && Number.isFinite(w + h + cx + cy + el.angle))) {
    return null;
  }
  const mask = content.fit === "mask";
  let polygon: Point[] | undefined;
  let fx = 0;
  let fy = 0;
  let fw = 1;
  let fh = 1;
  // Do not join the loose ends with a diagonal or crop the page to a U or L.
  if ((el.type === "freedraw" || el.type === "line") && !usesSketchBounds(el)) {
    polygon = el.points.map(
      ([x, y]): Point => [(el.x + x - x1) / w, (el.y + y - y1) / h],
    );
    if (!mask) {
      [fx, fy, fw, fh] = insideBox(polygon);
      polygon = undefined;
    }
  } else if (el.type === "diamond" && mask) {
    polygon = [
      [0.5, 0],
      [1, 0.5],
      [0.5, 1],
      [0, 0.5],
    ];
  } else if (!mask && (el.type === "ellipse" || el.type === "diamond")) {
    fw = fh = el.type === "ellipse" ? Math.SQRT1_2 : 0.5;
    fx = fy = (1 - fw) / 2;
  }
  const dx = w * (fx + fw / 2 - 0.5);
  const dy = h * (fy + fh / 2 - 0.5);
  const cos = Math.cos(el.angle);
  const sin = Math.sin(el.angle);
  const inset = Math.min(6, el.strokeWidth + 2, (w * fw) / 6, (h * fh) / 6);
  const width = w * fw - inset * 2;
  const height = h * fh - inset * 2;
  if (width < 2 || height < 2) {
    return null;
  }
  return {
    x: cx + dx * cos - dy * sin,
    y: cy + dx * sin + dy * cos,
    width,
    height,
    angle: el.angle,
    polygon,
    ellipse: mask && el.type === "ellipse",
  };
}

export function aperture(el: ExcalidrawElement, map: ElementsMap) {
  const cached = cache.get(el);
  if (cached?.version === el.version) {
    return cached.value;
  }
  const value = measure(el, map);
  cache.set(el, { version: el.version, value });
  return value;
}

export function clipStyle(box: Aperture) {
  if (box.ellipse) {
    return "ellipse(50% 50%)";
  }
  return box.polygon
    ? `polygon(evenodd,${box.polygon
        .map(([x, y]) => `${100 * x}% ${100 * y}%`)
        .join(",")})`
    : undefined;
}

// The live document sits below the static scene. Clear just its aperture at
// this element's z-order; later ink, labels and selection handles stay visible.
export const revealContent: NonNullable<
  StaticCanvasRenderConfig["renderElementOverlay"]
> = (ctx, el, map) => {
  if (!el.customData?.rewireEmbed || !el.opacity) {
    return;
  }
  const box = aperture(el, map);
  if (!box) {
    return;
  }
  const { x, y, width, height, angle, polygon, ellipse } = box;
  ctx.translate(x, y);
  ctx.rotate(angle);
  ctx.translate(-width / 2, -height / 2);
  if (polygon || ellipse) {
    ctx.beginPath();
    if (polygon) {
      polygon.forEach(([px, py], i) =>
        i
          ? ctx.lineTo(px * width, py * height)
          : ctx.moveTo(px * width, py * height),
      );
      ctx.closePath();
    } else {
      ctx.ellipse(
        width / 2,
        height / 2,
        width / 2,
        height / 2,
        0,
        0,
        Math.PI * 2,
      );
    }
    ctx.clip("evenodd");
    ctx.beginPath();
  }
  ctx.clearRect(0, 0, width, height);
};
