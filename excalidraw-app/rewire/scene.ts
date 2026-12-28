import { LinearElementEditor } from "@excalidraw/element";
import {
  CaptureUpdateAction,
  convertToExcalidrawElements,
  exportScene,
  getCommonBounds,
} from "@excalidraw/excalidraw";

import type { ExcalidrawImperativeAPI as API } from "@excalidraw/excalidraw/types";
import type {
  ExcalidrawElement,
  ExcalidrawLinearElement,
} from "@excalidraw/element/types";

import { geometryOf } from "./geometry/model";
import { applyDrawing } from "./lesson";

import { canClearInside } from "./boundary";
import { clearInside } from "./clearInside";
import {
  canEmbed,
  describeContent,
  replaceContent,
  usesSketchBounds,
} from "./embed";
import { canUseStroke, sketchGroups } from "./sketch";

import type { Drawing, Lesson } from "./lesson";

import type { EmbedOperation } from "./embed";

export type Versions = Record<string, string>;
export type Operation =
  | Drawing
  | Lesson
  | EmbedOperation
  | { type: "clearInside"; boundaryId: string }
  | {
      type: "addText";
      text: string;
      arrowId?: string;
      x?: number;
      y?: number;
    };

export const versions = (elements: readonly ExcalidrawElement[]): Versions =>
  Object.fromEntries(
    elements.map((e) => [e.id, `${e.version}:${e.versionNonce}`]),
  );

export const changes = (current: Versions, old: Versions) => ({
  added: Object.keys(current).filter((id) => !Object.hasOwn(old, id)),
  updated: Object.keys(current).filter(
    (id) => Object.hasOwn(old, id) && current[id] !== old[id],
  ),
  deleted: Object.keys(old).filter((id) => !Object.hasOwn(current, id)),
});

export const signature = (api: API) =>
  JSON.stringify([
    api.getAppState().viewBackgroundColor,
    versions(api.getSceneElements()),
  ]);

function arrowEnd(api: API, arrow: ExcalidrawLinearElement) {
  const map = api.getSceneElementsMapIncludingDeleted();
  const reverse = !!arrow.startArrowhead && !arrow.endArrowhead;
  const at = (n: number) =>
    LinearElementEditor.getPointAtIndexGlobalCoordinates(arrow, n, map);
  const [x, y] = at(reverse ? 0 : -1);
  const [px, py] = at(reverse ? 1 : -2);
  return { x, y, dx: x - px, dy: y - py };
}

// Do not transfer arbitrary customData, attachments, hyperlinks or deleted elements.
export const sceneData = (api: API, baseline: Versions) => {
  const elements = api.getSceneElements();
  if (!elements.length) {
    throw new Error("请先在画布上写字或绘图");
  }
  if (elements.length > 3000) {
    throw new Error("本版每轮最多支持 3000 个元素");
  }
  const current = versions(elements);
  const map = api.getSceneElementsMapIncludingDeleted();
  const occupied = sketchGroups(elements);
  return {
    bounds: getCommonBounds(elements),
    background: api.getAppState().viewBackgroundColor,
    selected: Object.keys(api.getAppState().selectedElementIds),
    changes: changes(current, baseline),
    elements: elements.map((e) => ({
      id: e.id,
      type: e.type,
      x: e.x,
      y: e.y,
      width: e.width,
      height: e.height,
      angle: e.angle,
      strokeColor: e.strokeColor,
      backgroundColor: e.backgroundColor,
      groupIds: e.groupIds,
      frameId: e.frameId,
      ...(typeof e.customData?.rewireNode === "string" &&
      /^g[1-9]\d{0,15}$/.test(e.customData.rewireNode)
        ? { geometryNode: e.customData.rewireNode }
        : {}),
      ...(!e.customData?.rewireNode && canEmbed(e, map, occupied)
        ? {
            canEmbed: true,
            ...(usesSketchBounds(e) ? { embedByBounds: true } : {}),
          }
        : {}),
      ...(canUseStroke(e, map, occupied) ? { canEmbedPart: true } : {}),
      embed: describeContent(e),
      ...(e.customData?.rewireGeometry ? { geometry: geometryOf(e) } : {}),
      ...(e.locked ? { locked: true } : {}),
      ...(!e.customData?.rewireNode && canClearInside(e)
        ? { canClearInside: true }
        : {}),
      version: e.version,
      ...(e.type === "text" || e.customData?.rewireTurn
        ? { isReply: !!e.customData?.rewireTurn }
        : {}),
      ...(e.type === "text"
        ? {
            text: e.text,
            fontSize: e.fontSize,
            containerId: e.containerId,
          }
        : {}),
      ...("points" in e ? { points: e.points } : {}),
      ...(e.type === "arrow"
        ? {
            tip: arrowEnd(api, e),
            startBinding: e.startBinding?.elementId,
            endBinding: e.endBinding?.elementId,
            startArrowhead: e.startArrowhead,
            endArrowhead: e.endArrowhead,
          }
        : {}),
    })),
  };
};

export async function snapshot(
  api: API,
  baseline: Versions,
  emptyBoard?: Document,
) {
  if (emptyBoard && !api.getSceneElements().length) {
    const { scrollX, scrollY, width, height, zoom, viewBackgroundColor } =
      api.getAppState();
    const x = -scrollX;
    const y = -scrollY;
    const canvas = emptyBoard.createElement("canvas");
    canvas.width = 640;
    canvas.height = Math.round(
      640 * Math.min(3, Math.max(0.25, height / Math.max(1, width))),
    );
    const ctx = canvas.getContext("2d")!;
    ctx.fillStyle = viewBackgroundColor;
    ctx.fillRect(0, 0, canvas.width, canvas.height);
    return {
      scene: {
        bounds: [x, y, x + width / zoom.value, y + height / zoom.value],
        background: viewBackgroundColor,
        selected: [],
        changes: changes({}, baseline),
        elements: [],
      },
      preview: canvas.toDataURL("image/jpeg").split(",")[1],
    };
  }
  const scene = sceneData(api, baseline);
  const budget = Math.min(
    540000,
    930000 - new TextEncoder().encode(JSON.stringify(scene)).byteLength,
  );
  if (budget < 2048) {
    throw new Error("画面数据过大，请精简后再提交");
  }
  const data = { elements: api.getSceneElements(), files: api.getFiles() };
  for (const size of [1440, 960, 640]) {
    const canvas = await exportScene({
      type: "canvas",
      data,
      config: {
        padding: 20,
        widthOrHeight: size,
        canvasBackgroundColor: scene.background,
      },
    });
    for (const quality of [0.88, 0.65, 0.44]) {
      const preview = canvas.toDataURL("image/jpeg", quality).split(",")[1];
      if (preview && preview.length <= budget) {
        return { scene, preview };
      }
    }
  }
  throw new Error("预览图过大，请精简后再提交");
}

export function applyReply(
  api: API,
  id: string,
  operation: Operation,
  doc: Document,
) {
  if (operation?.type === "lesson" || operation?.type === "draw") {
    return applyDrawing(api, doc, id, operation);
  }
  if (operation?.type === "embed") {
    if (!operation.content) {
      throw new Error("会话未返回有效的嵌入内容");
    }
    return replaceContent(api, operation.boundaryId, operation.content, id);
  }
  if (operation?.type === "clearInside") {
    return clearInside(api, operation.boundaryId);
  }
  if (
    operation?.type !== "addText" ||
    typeof operation.text !== "string" ||
    !operation.text.trim() ||
    operation.text.length > 4000
  ) {
    throw new Error("会话返回的文字格式无效");
  }
  const elements = api.getSceneElementsIncludingDeleted();
  if (elements.some((e) => e.customData?.rewireTurn === id)) {
    return "已写入回复";
  }
  const [text] = convertToExcalidrawElements([
    {
      type: "text",
      x: 0,
      y: 0,
      text: operation.text.trim(),
      fontSize: 22,
      strokeColor: "#5f3dc4",
      customData: { rewireTurn: id },
    },
  ]);
  let { x, y } = operation;
  if (operation.arrowId) {
    const target = api
      .getSceneElements()
      .find((e) => e.id === operation.arrowId);
    if (target?.type !== "arrow") {
      throw new Error("目标箭头已发生变化");
    }
    const tip = arrowEnd(api, target);
    const horizontal = Math.abs(tip.dx) >= Math.abs(tip.dy);
    x =
      tip.x +
      (horizontal ? (tip.dx < 0 ? -text.width - 14 : 14) : -text.width / 2);
    y =
      tip.y +
      (horizontal ? -text.height / 2 : tip.dy < 0 ? -text.height - 14 : 14);
  }
  if (
    typeof x !== "number" ||
    typeof y !== "number" ||
    !Number.isFinite(x) ||
    !Number.isFinite(y) ||
    Math.abs(x) > 1e7 ||
    Math.abs(y) > 1e7
  ) {
    throw new Error("会话没有提供有效的回复位置");
  }
  api.updateScene({
    elements: [...elements, { ...text, x, y }],
    captureUpdate: CaptureUpdateAction.IMMEDIATELY,
  });
  return "已写入回复";
}
