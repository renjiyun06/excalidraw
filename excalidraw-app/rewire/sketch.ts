import { randomId } from "@excalidraw/common";
import {
  getCommonBounds,
  newElement,
  newElementWith,
} from "@excalidraw/element";

import type { ElementsMap, ExcalidrawElement } from "@excalidraw/element/types";

export function isStroke(el: ExcalidrawElement) {
  return el.type === "line" || el.type === "freedraw";
}

// A diagonal or a nearly straight pen stroke is not a region by itself.
// Measure spread perpendicular to the longest chord from the first sample.
export function hasBend(el: ExcalidrawElement) {
  if ((el.type !== "line" && el.type !== "freedraw") || el.points.length < 3) {
    return false;
  }
  const [x, y] = el.points[0];
  let dx = 0;
  let dy = 0;
  for (const [u, v] of el.points) {
    if ((u - x) ** 2 + (v - y) ** 2 > dx ** 2 + dy ** 2) {
      dx = u - x;
      dy = v - y;
    }
  }
  const threshold = 0.1 * Math.min(el.width, el.height) * Math.hypot(dx, dy);
  return el.points.some(
    ([u, v]) => Math.abs(dx * (v - y) - dy * (u - x)) > threshold,
  );
}

export function editable(el: ExcalidrawElement, map: ElementsMap) {
  return (
    !el.isDeleted && !el.locked && (!el.frameId || !map.get(el.frameId)?.locked)
  );
}

export function isSketchFrame(el: ExcalidrawElement) {
  return el.type === "rectangle" && !!el.customData?.rewireSketchFrame;
}

export function sketchGroups(elements: Iterable<ExcalidrawElement>) {
  const groups = new Set<string>();
  for (const el of elements) {
    if (!el.isDeleted && isSketchFrame(el) && el.groupIds[0]) {
      groups.add(el.groupIds[0]);
    }
  }
  return groups;
}

export function canUseStroke(
  el: ExcalidrawElement,
  map: ElementsMap,
  occupied: Set<string>,
) {
  return (
    isStroke(el) &&
    editable(el, map) &&
    !el.customData?.rewireEmbed &&
    !el.customData?.rewireNode &&
    !el.groupIds.some((id) => occupied.has(id))
  );
}

// Selection or the canvas session supplies the exact strokes. Never infer
// membership by proximity: writing and arrows can be very close to a sketch.
export function sketchRegion(ids: string[], map: ElementsMap) {
  const members = new Set(ids);
  if (members.size < 2 || members.size !== ids.length) {
    return null;
  }
  const strokes: ExcalidrawElement[] = [];
  const occupied = sketchGroups(map.values());
  for (const id of ids) {
    const el = map.get(id);
    if (!el || !canUseStroke(el, map, occupied)) {
      return null;
    }
    const first = strokes[0];
    if (
      first &&
      (el.frameId !== first.frameId ||
        el.groupIds.length !== first.groupIds.length ||
        el.groupIds.some((group, i) => group !== first.groupIds[i]))
    ) {
      return null;
    }
    strokes.push(el);
  }
  const [x, y, x2, y2] = getCommonBounds(strokes, map);
  const width = x2 - x;
  const height = y2 - y;
  if (
    ![x, y, width, height].every(Number.isFinite) ||
    width < 32 ||
    height < 32
  ) {
    return null;
  }
  return {
    members,
    x,
    y,
    width,
    height,
    frameId: strokes[0].frameId,
    groupIds: strokes[0].groupIds,
  };
}

// Insert the viewport below the ink so the original strokes remain visible.
// Grouping, placement and content are committed in the same history entry.
export function placeInSketch(
  elements: readonly ExcalidrawElement[],
  region: NonNullable<ReturnType<typeof sketchRegion>>,
  customData: Record<string, unknown>,
) {
  const { members, x, y, width, height, frameId } = region;
  const group = randomId();
  const groupIds = [group, ...region.groupIds];
  const frame = newElement({
    type: "rectangle",
    x,
    y,
    width,
    height,
    frameId,
    groupIds,
    strokeColor: "transparent",
    backgroundColor: "transparent",
    roughness: 0,
    customData: { ...customData, rewireSketchFrame: group },
  });
  const updated = elements.map((el) =>
    members.has(el.id) ? newElementWith(el, { groupIds }) : el,
  );
  updated.splice(
    elements.findIndex((el) => members.has(el.id)),
    0,
    frame,
  );
  return updated;
}

export function removeSketchFrame(
  elements: readonly ExcalidrawElement[],
  frame: ExcalidrawElement,
) {
  const group = frame.customData?.rewireSketchFrame;
  return elements.map((el) => {
    if (el === frame) {
      return newElementWith(el, { isDeleted: true });
    }
    if (
      !el.isDeleted &&
      isStroke(el) &&
      frame.groupIds.includes(group) &&
      el.groupIds.includes(group)
    ) {
      if (el.locked) {
        throw new Error("请先解锁组成这个范围的笔迹");
      }
      return newElementWith(el, {
        groupIds: el.groupIds.filter((id) => id !== group),
      });
    }
    return el;
  });
}
