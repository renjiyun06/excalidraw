import { get, set } from "idb-keyval";
import { newElementWith } from "@excalidraw/element";
import { CaptureUpdateAction } from "@excalidraw/history";

import type { ExcalidrawElement } from "@excalidraw/element/types";
import type { ExcalidrawImperativeAPI as API } from "@excalidraw/excalidraw/types";

import { canClearInside } from "./boundary";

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
  boundaryId: string;
  content: Content;
};

export const isBoundary = (el: ExcalidrawElement) =>
  !el.isDeleted && (canClearInside(el) || el.type === "frame");

export const canEmbed = (el: ExcalidrawElement) =>
  !el.locked && isBoundary(el) && el.width >= 32 && el.height >= 32;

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
  id: string,
  next: Content | null,
  turnId?: string,
) {
  const elements = api.getSceneElementsIncludingDeleted();
  const target = elements.find((el) => el.id === id && !el.isDeleted);
  if (
    !target ||
    !isBoundary(target) ||
    target.locked ||
    (target.frameId &&
      api.getSceneElementsMapIncludingDeleted().get(target.frameId)?.locked)
  ) {
    throw new Error("请使用未锁定的闭合外框");
  }
  if (turnId && target.customData?.rewireEmbedTurn === turnId) {
    return "内容已放入外框";
  }
  if (next && !canEmbed(target)) {
    throw new Error("外框太小，请放大后重试");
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
  const customData: Record<string, unknown> = { ...target.customData };
  delete customData.rewireEmbed;
  delete customData.rewireEmbedTurn;
  if (next) {
    const { kind, source, title, fit } = next;
    const program = { kind, source, title, fit };
    allowProgram(program);
    customData.rewireEmbed = program;
    if (turnId) {
      customData.rewireEmbedTurn = turnId;
    }
  }
  api.updateScene({
    elements: elements.map((el) =>
      el === target ? newElementWith(el, { customData }) : el,
    ),
    captureUpdate: CaptureUpdateAction.IMMEDIATELY,
  });
  return next ? "已嵌入，双击内容进入交互" : "已移除内容，外框已保留";
}
