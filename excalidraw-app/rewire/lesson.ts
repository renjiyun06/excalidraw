import { pointFrom } from "@excalidraw/math";

import { del, get, set } from "idb-keyval";
import {
  CaptureUpdateAction,
  convertToExcalidrawElements,
} from "@excalidraw/excalidraw";

import type { LocalPoint } from "@excalidraw/math";
import type { ExcalidrawImperativeAPI as API } from "@excalidraw/excalidraw/types";
import type { NonDeletedExcalidrawElement } from "@excalidraw/element/types";

import { prepareGeometry } from "./geometry/insert";

import type { Placement } from "./geometry/insert";

export type Step = { caption: string; focus?: string[]; durationMs?: number };
export type Piece = {
  type: string;
  x: number;
  y: number;
  width?: number;
  height?: number;
  text?: string;
  points?: number[][];
  color?: string;
  size?: number;
};
export type Lesson = {
  type: "lesson";
  steps: Step[];
  draw: Piece[][];
  geometry?: Placement;
};
export type Drawing = {
  type: "draw";
  draw: Piece[];
  geometry?: Placement;
};
type Sheet = {
  elements: readonly NonDeletedExcalidrawElement[];
  background: string;
};
export type Take = {
  before: Sheet;
  after: Sheet;
  files: ReturnType<API["getFiles"]>;
};
export type Recording = { id: string; steps: Step[] };

export function sheet(api: API): Sheet {
  return {
    elements: api.getSceneElements(),
    background: api.getAppState().viewBackgroundColor,
  };
}
const memory = new Map<string, Take>();
const prefix = "rewire.lesson.v2.";
const recent = `${prefix}history`;
let queued = Promise.resolve();
export function saveTake(api: API, board: string, id: string, before: Sheet) {
  const after = sheet(api);
  const files: Take["files"] = {};
  const originals = api.getFiles();
  for (const item of [...before.elements, ...after.elements]) {
    if (item.type === "image" && item.fileId && originals[item.fileId]) {
      files[item.fileId] = originals[item.fileId];
    }
  }
  const take = structuredClone({ before, after, files });
  const key = `${prefix + board}.${id}`;
  memory.set(key, take);
  if (memory.size > 3) {
    memory.delete(memory.keys().next().value!);
  }
  // Store only the last twelve completed pairs. Image files stay on this device.
  queued = queued
    .then(async () => {
      const history = (await get<string[]>(recent)) || [];
      const others = history.filter((k) => k !== key && k.startsWith(prefix));
      await set(key, take);
      await set(recent, [key, ...others.slice(0, 11)]);
      for (const k of others.slice(11)) {
        await del(k);
      }
    })
    .catch(() => {
      /* the current tab can still replay the in-memory copy */
    });
  return take;
}
export async function readTake(board: string, id: string) {
  const key = `${prefix + board}.${id}`;
  return memory.get(key) ?? (await get<Take>(key).catch(() => undefined));
}
function nativePiece(p: Piece, turn: string, index?: number) {
  const coord = (n: unknown): n is number =>
    typeof n === "number" && Number.isFinite(n) && Math.abs(n) <= 1e6;
  const bad = () => new Error("图形无效，已保留原画");
  if (!p || !coord(p.x) || !coord(p.y)) {
    throw bad();
  }
  const props = {
    x: p.x,
    y: p.y,
    strokeColor:
      typeof p.color === "string" && /^#[0-9a-f]{6}$/i.test(p.color)
        ? p.color
        : "#5f3dc4",
    roughness: 0,
    customData: {
      rewireTurn: turn,
      ...(index == null ? { rewireDirect: true } : { rewireStep: index }),
    },
  };
  switch (p.type) {
    case "text":
      if (
        typeof p.text !== "string" ||
        !p.text.trim() ||
        p.text.length > 2000
      ) {
        throw bad();
      }
      return convertToExcalidrawElements([
        {
          ...props,
          type: "text",
          text: p.text,
          fontSize: coord(p.size) ? Math.max(12, Math.min(80, p.size)) : 22,
        },
      ])[0];
    case "arrow":
    case "line": {
      if (
        !Array.isArray(p.points) ||
        p.points.length < 2 ||
        p.points.length > 512 ||
        !p.points.every(
          (q) => Array.isArray(q) && q.length === 2 && q.every(coord),
        ) ||
        p.points[0].some((x) => x !== 0)
      ) {
        throw bad();
      }
      const points = p.points.map((q) => pointFrom<LocalPoint>(q[0], q[1]));
      return convertToExcalidrawElements([
        { ...props, type: p.type, points },
      ])[0];
    }
    case "diamond":
    case "rectangle":
    case "ellipse":
      if (
        !coord(p.width) ||
        !coord(p.height) ||
        p.width <= 0 ||
        p.height <= 0
      ) {
        throw bad();
      }
      return convertToExcalidrawElements([
        { ...props, type: p.type, width: p.width, height: p.height },
      ])[0];
    default:
      throw bad();
  }
}
function prepareDrawing(
  api: API,
  doc: Document,
  id: string,
  operation: Lesson | Drawing,
) {
  const original = api.getSceneElementsIncludingDeleted();
  const direct = operation.type === "draw";
  if (original.some((el) => el.customData?.rewireTurn === id)) {
    return null;
  }
  const { geometry } = operation;
  const groups = direct ? [operation.draw] : operation.draw;
  if (
    !direct &&
    (!Array.isArray(operation.steps) ||
      !operation.steps.length ||
      operation.steps.length > 32 ||
      !Array.isArray(groups) ||
      groups.length !== operation.steps.length)
  ) {
    throw new Error("讲解步骤格式无效");
  }
  if (
    !groups.every(Array.isArray) ||
    groups.reduce((n, pieces) => n + pieces.length, 0) > 160
  ) {
    throw new Error("图形列表无效或过长");
  }
  const additions = groups.flatMap((pieces, i) =>
    pieces.map((p) => nativePiece(p, id, direct ? undefined : i)),
  );
  const geo = geometry
    ? prepareGeometry(api, doc, geometry, { id, direct })
    : null;
  if (!geo && !additions.length) {
    throw new Error("回复缺少图形或文字");
  }
  return [...(geo?.elements ?? original), ...additions];
}

// Use exactly the same element IDs for the temporary playback and the
// finished frame. A cancelled presentation never enters the undo history.
export function stageLesson(
  api: API,
  doc: Document,
  id: string,
  lesson: Lesson,
) {
  const elements = prepareDrawing(api, doc, id, lesson);
  if (!elements) {
    throw new Error("该段讲解已经写入画板");
  }
  const before = sheet(api);
  const take: Take = {
    before,
    after: {
      ...before,
      elements: elements.filter(
        (e): e is NonDeletedExcalidrawElement => !e.isDeleted,
      ),
    },
    files: api.getFiles(),
  };
  return {
    take,
    commit() {
      api.updateScene({
        elements,
        captureUpdate: CaptureUpdateAction.IMMEDIATELY,
      });
    },
  };
}

export function applyDrawing(
  api: API,
  doc: Document,
  id: string,
  operation: Lesson | Drawing,
) {
  const elements = prepareDrawing(api, doc, id, operation);
  if (elements) {
    api.updateScene({
      elements,
      captureUpdate: CaptureUpdateAction.IMMEDIATELY,
    });
  }
  return operation.type === "draw" ? "已完成作图" : "已收到分步讲解";
}
