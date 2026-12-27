import { arrayToMap } from "@excalidraw/common";
import {
  deepCopyElement,
  fixBindingsAfterDeletion,
  getElementAbsoluteCoords,
  getElementLineSegments,
  isFrameLikeElement,
  newElementWith,
} from "@excalidraw/element";
import { getLassoSelectedElementIds } from "@excalidraw/excalidraw/lasso/utils";
import { CaptureUpdateAction } from "@excalidraw/history";
import { pointFrom, pointRotateRads } from "@excalidraw/math";

import type { ElementsMap, ExcalidrawElement } from "@excalidraw/element/types";
import type { ExcalidrawImperativeAPI as API } from "@excalidraw/excalidraw/types";
import type { GlobalPoint } from "@excalidraw/math/types";

import { canClearInside } from "./boundary";
import { getContent } from "./embed";

function outline(element: ExcalidrawElement, map: ElementsMap) {
  const [, , , , cx, cy] = getElementAbsoluteCoords(element, map);
  if (element.type === "freedraw" || element.type === "line") {
    const center = pointFrom<GlobalPoint>(cx, cy);
    return element.points.map(([x, y]) =>
      pointRotateRads(
        pointFrom<GlobalPoint>(x + element.x, y + element.y),
        center,
        element.angle,
      ),
    );
  }
  const edges = getElementLineSegments(element, map);
  if (element.type === "ellipse") {
    return edges.map(([start]) => start);
  }
  // Rounded rectangles and diamonds return their sides and corners separately.
  const angle = ([x, y]: GlobalPoint) => Math.atan2(y - cy, x - cx);
  return edges
    .flat()
    .sort((a, b) => angle(a) - angle(b))
    .filter(
      ([x, y], i, pts) => !i || pts[i - 1][0] !== x || pts[i - 1][1] !== y,
    );
}

// The agent identifies a boundary. Only the client decides which elements it contains.
export function getRegionTargets(
  elements: readonly ExcalidrawElement[],
  boundaryId: string,
) {
  const live = elements.filter((el) => !el.isDeleted);
  const map = arrayToMap(live);
  const boundary = map.get(boundaryId);
  if (!boundary || !canClearInside(boundary)) {
    throw new Error("没有找到有效的闭合圈线，画布未改动");
  }
  const lassoPath = outline(boundary, map);
  if (
    lassoPath.length < 3 ||
    lassoPath.some(([x, y]) => !Number.isFinite(x) || !Number.isFinite(y))
  ) {
    throw new Error("无法确定圈选范围，请重新画圈");
  }
  // Never remove an entire frame, the boundary, or a locked frame's contents.
  const candidates = live.filter(
    (el) =>
      el.id !== boundaryId &&
      !el.locked &&
      !isFrameLikeElement(el) &&
      !(el.frameId && map.get(el.frameId)?.locked),
  );
  const { selectedElementIds } = getLassoSelectedElementIds({
    lassoPath,
    elements: candidates,
    elementsMap: map,
    elementsSegments: new Map(
      candidates.map((el) => [el.id, getElementLineSegments(el, map)]),
    ),
    enclosedElements: new Set(),
    intersectedElements: new Set(),
    mode: "contain",
  });
  const ids = new Set(selectedElementIds);
  // Bound labels follow their container. A protected member keeps its whole group.
  for (const el of live) {
    if (el.type === "text" && el.containerId && el.locked) {
      ids.delete(el.containerId);
    }
  }
  const protectedGroups = new Set(
    live.flatMap((el) =>
      !ids.has(el.id) && !(el.type === "text" && el.containerId)
        ? el.groupIds
        : [],
    ),
  );
  for (const el of live) {
    if (el.groupIds.some((id) => protectedGroups.has(id))) {
      ids.delete(el.id);
    }
  }
  for (const el of live) {
    if (
      el.type === "text" &&
      el.containerId &&
      ids.has(el.containerId) &&
      !el.locked
    ) {
      ids.add(el.id);
    }
  }
  return ids;
}

export function clearInside(api: API, boundaryId: string) {
  const original = api.getSceneElementsIncludingDeleted();
  const ids = getRegionTargets(original, boundaryId);
  const boundary = original.find((el) => el.id === boundaryId);
  const removeContent = !!(
    boundary &&
    getContent(boundary) &&
    !boundary.locked &&
    !(
      boundary.frameId &&
      api.getSceneElementsMapIncludingDeleted().get(boundary.frameId)?.locked
    )
  );
  if (!ids.size && !removeContent) {
    return "圈内没有可清空的完整元素";
  }
  // Repair bindings on copies so undo can restore the original connections.
  const elements = original.map((el) => {
    if (removeContent && el === boundary) {
      const customData: Record<string, unknown> = { ...el.customData };
      delete customData.rewireEmbed;
      delete customData.rewireEmbedTurn;
      return newElementWith(deepCopyElement(el), { customData });
    }
    if (ids.has(el.id)) {
      return newElementWith(el, { isDeleted: true });
    }
    if (
      el.boundElements?.some((b) => ids.has(b.id)) ||
      (el.type === "arrow" &&
        [el.startBinding, el.endBinding].some((b) => b && ids.has(b.elementId)))
    ) {
      return deepCopyElement(el);
    }
    return el;
  });
  fixBindingsAfterDeletion(
    elements,
    elements.filter((el) => ids.has(el.id)),
  );
  api.updateScene({
    elements,
    appState: {
      selectedElementIds: {},
      selectedGroupIds: {},
      editingGroupId: null,
      selectedLinearElement: null,
    },
    captureUpdate: CaptureUpdateAction.IMMEDIATELY,
  });
  return `已清空圈内 ${ids.size + Number(removeContent)} 个元素，可撤销`;
}
