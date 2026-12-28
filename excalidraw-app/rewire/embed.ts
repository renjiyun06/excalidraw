import { get, set } from "idb-keyval";
import { newElementWith } from "@excalidraw/element";
import { CaptureUpdateAction } from "@excalidraw/history";

import type { ElementsMap, ExcalidrawElement } from "@excalidraw/element/types";
import type { ExcalidrawImperativeAPI as API } from "@excalidraw/excalidraw/types";

import { canClearInside } from "./boundary";
import {
  editable,
  hasBend,
  isSketchFrame,
  isStroke,
  placeInSketch,
  removeSketchFrame,
  sketchGroups,
  sketchRegion,
} from "./sketch";

export type Content = {
  kind: "html" | "url" | "three" | "glb";
  title: string;
  source: string;
  fit: "inside" | "mask";
};

// Never auto-run programs found in an imported drawing. Access is remembered
// only for the exact contents created or opened on this browser.
const opened = new WeakSet<Content>();
const approvalKey = (content: Content) => [
  "rewire.program.v1",
  content.kind,
  content.source,
];
export function allowProgram(content: Content) {
  if (content.kind === "url") {
    return;
  }
  opened.add(content);
  void set(approvalKey(content), true).catch(() => {});
}
export async function wasOpened(content: Content) {
  return (
    opened.has(content) ||
    (await get<boolean>(approvalKey(content)).catch(() => false))
  );
}

export type EmbedOperation = {
  type: "embed";
  boundaryId: string | string[];
  content: Content;
};

export const isBoundary = (el: ExcalidrawElement) =>
  !el.isDeleted &&
  (canClearInside(el) ||
    el.type === "frame" ||
    isSketchFrame(el) ||
    hasBend(el));

export const usesSketchBounds = (el: ExcalidrawElement) =>
  el.type !== "frame" && !canClearInside(el);

export function canEmbed(
  el: ExcalidrawElement,
  map: ElementsMap,
  occupied?: Set<string>,
) {
  if (
    !editable(el, map) ||
    el.width < 32 ||
    el.height < 32 ||
    !isBoundary(el)
  ) {
    return false;
  }
  if (isStroke(el) && el.groupIds.length) {
    const groups = occupied ?? sketchGroups(map.values());
    return !el.groupIds.some((id) => groups.has(id));
  }
  return true;
}

export function webURL(value: string) {
  try {
    const url = new URL(value);
    return (url.protocol === "https:" || url.protocol === "http:") &&
      !url.username &&
      !url.password &&
      value.length <= 2048
      ? url.href
      : null;
  } catch {
    return null;
  }
}

export function validContent(value: unknown): value is Content {
  if (!value || typeof value !== "object") {
    return false;
  }
  const { kind, title, source, fit } = value as Content;
  if (
    typeof source !== "string" ||
    typeof title !== "string" ||
    title.length > 160 ||
    (fit !== "inside" && fit !== "mask")
  ) {
    return false;
  }
  switch (kind) {
    case "html":
    case "three":
      return source.length <= 131072 && !!source.trim();
    case "url":
      return !!webURL(source);
    case "glb":
      return /^[\da-f]{32}$/.test(source);
    default:
      return false;
  }
}

export function getContent(el: ExcalidrawElement): Content | null {
  const data = el.customData?.rewireEmbed;
  return data && validContent(data) && isBoundary(el) ? data : null;
}

// Only generated programs can be included in the next request. Local files,
// site URLs, private customData and 3D camera state stay in this browser.
export function describeContent(el: ExcalidrawElement) {
  const data = getContent(el);
  if (!data) {
    return undefined;
  }
  const generated = !!el.customData?.rewireEmbedTurn;
  return {
    kind: data.kind,
    fit: data.fit,
    ...(generated && (data.kind === "html" || data.kind === "three")
      ? { title: data.title, source: data.source }
      : {}),
  };
}

export function replaceContent(
  api: API,
  id: string | string[],
  next: Content | null,
  turnId?: string,
) {
  const elements = api.getSceneElementsIncludingDeleted();
  const map = api.getSceneElementsMapIncludingDeleted();
  if (
    turnId &&
    elements.some((el) => el.customData?.rewireEmbedTurn === turnId)
  ) {
    return "内容已放入外框";
  }
  const region = Array.isArray(id) && next ? sketchRegion(id, map) : null;
  const target = typeof id === "string" ? map.get(id) : undefined;
  if (!region && (!target || !isBoundary(target) || !editable(target, map))) {
    throw new Error("请选择可编辑的图形，或一起选中勾勒范围的几笔");
  }
  if (next && target && !canEmbed(target, map)) {
    throw new Error("请选中完整的嵌入范围，宽高至少各 32 个画布单位");
  }
  if (next && (!validContent(next) || (turnId && next.kind === "glb"))) {
    throw new Error("内容格式无效或过长，画布未改动");
  }
  if (
    turnId &&
    next?.kind === "url" &&
    !api
      .getSceneElements()
      .some((el) => el.type === "text" && el.text.includes(next.source))
  ) {
    throw new Error("请把要嵌入的完整网址写在画布上");
  }
  const customData: Record<string, unknown> = { ...target?.customData };
  delete customData.rewireEmbed;
  delete customData.rewireEmbedTurn;
  if (next) {
    const { kind, source, title, fit } = next;
    const program: Content = {
      kind,
      source,
      title,
      fit: region || (target && usesSketchBounds(target)) ? "inside" : fit,
    };
    allowProgram(program);
    customData.rewireEmbed = program;
    if (turnId) {
      customData.rewireEmbedTurn = turnId;
    }
  }
  // A later label or arrow may be bound to the generated rectangle.
  // Keep its anchor in that case, just like a native user-drawn frame.
  const removeFrame =
    !next && target && isSketchFrame(target) && !target.boundElements?.length;
  api.updateScene({
    elements: region
      ? placeInSketch(elements, region, customData)
      : removeFrame
      ? removeSketchFrame(elements, target)
      : elements.map((el) =>
          el === target ? newElementWith(el, { customData }) : el,
        ),
    ...(region || removeFrame
      ? {
          appState: {
            selectedElementIds: {},
            selectedGroupIds: {},
            editingGroupId: null,
            selectedLinearElement: null,
          },
        }
      : {}),
    captureUpdate: CaptureUpdateAction.IMMEDIATELY,
  });
  return next ? "已嵌入，双击内容进入交互" : "已移除内容，外框已保留";
}
