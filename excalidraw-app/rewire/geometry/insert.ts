import { FONT_FAMILY, randomId } from "@excalidraw/common";
import {
  newElement,
  newElementWith,
  newLinearElement,
  newTextElement,
} from "@excalidraw/element";
import { pointFrom } from "@excalidraw/math";

import type { ExcalidrawImperativeAPI as API } from "@excalidraw/excalidraw/types";
import type { ExcalidrawElement as Item } from "@excalidraw/element/types";
import type { LocalPoint, Radians } from "@excalidraw/math";

import { editable } from "../sketch";
import { orderGeometryLayers } from "./layers";
import { diagram, fit, normalize, geometryOf, project } from "./model";

import type { Graph } from "./chord-geometry.mjs";
import type { Mark, View } from "./model";

// An affine map from the geometry kernel into Excalidraw's scene, independent
// of the user's scroll and zoom. A point is the group's registration mark:
// moving, duplicating, scaling or rotating the whole group moves its axes too.
export type Plane = {
  x: number;
  y: number;
  unit: number;
  angle: number;
  view: View;
};
export type Placement = {
  graph: Graph;
  target?: string;
  x?: number;
  y?: number;
  width?: number;
};
type DrawingTurn = { id: string; direct: boolean };
export type Construction = {
  anchor: Item;
  members: Item[];
  graph: Graph;
  plane: Plane;
};
export function toScene(p: Plane, a: number, b: number) {
  const u = (a - 380) * p.unit,
    v = (b - 240) * p.unit,
    c = Math.cos(p.angle),
    s = Math.sin(p.angle);
  return { x: p.x + u * c - v * s, y: p.y + u * s + v * c };
}
export function toGraph(p: Plane, x: number, y: number) {
  const a = x - p.x,
    b = y - p.y,
    c = Math.cos(p.angle),
    s = Math.sin(p.angle);
  const k = p.unit * p.view.scale;
  return {
    x: p.view.cx + (a * c + b * s) / k,
    y: p.view.cy + (a * s - b * c) / k,
  };
}
export function constructions(items: readonly Item[]) {
  const groups = new Map<string, Item[]>();
  const result: Construction[] = [];
  for (const e of items) {
    if (e.isDeleted || !e.customData?.rewireNode || !e.groupIds[0]) continue;
    const key = e.groupIds[0];
    if (!groups.has(key)) groups.set(key, []);
    groups.get(key)!.push(e);
  }
  for (const anchor of items) {
    if (anchor.isDeleted || !anchor.customData?.rewireGeometry) continue;
    const graph = geometryOf(anchor);
    if (!graph?.nodes.length || anchor.width <= 0) continue;
    const x = anchor.x + anchor.width / 2,
      y = anchor.y + anchor.height / 2;
    if (anchor.type === "image") {
      // Older files stay untouched until a construction is actually edited.
      result.push({
        anchor,
        graph,
        members: [anchor],
        plane: {
          x,
          y,
          angle: anchor.angle,
          unit: Math.min(anchor.width / 760, anchor.height / 480),
          view: fit(graph),
        },
      });
      continue;
    }
    const members = groups.get(anchor.groupIds[0]);
    const view = anchor.customData.rewireView as View;
    const first = graph.nodes[0];
    if (
      anchor.type !== "ellipse" ||
      !members ||
      first.type !== "point" ||
      !view ||
      ![view.cx, view.cy, view.scale].every(Number.isFinite) ||
      view.scale <= 0 ||
      view.scale > 1e5 ||
      members.filter((m) => m.customData?.rewireGeometry).length !== 1
    )
      continue;
    const plane = {
      x: 0,
      y: 0,
      unit: anchor.width / 10,
      angle: anchor.angle,
      view,
    };
    const offset = toScene(plane, ...project(view, first.x!, first.y!));
    result.push({
      anchor,
      graph,
      members,
      plane: { ...plane, x: x - offset.x, y: y - offset.y },
    });
  }
  return result;
}

export function centered(api: API, graph: Graph, placement?: Placement): Plane {
  const state = api.getAppState();
  const width =
    placement?.width ??
    Math.min(
      660,
      state.width * 1.01,
      (Math.max(135, state.height - 212) * 760) / 480,
    ) / state.zoom.value;
  const x =
    placement?.x != null
      ? placement.x + width / 2
      : state.width / 2 / state.zoom.value - state.scrollX;
  const y =
    placement?.y != null
      ? placement.y + (width * 240) / 760
      : state.height / 2 / state.zoom.value - state.scrollY;
  if (
    ![x, y, width].every((v) => Number.isFinite(v) && Math.abs(v) < 1e7) ||
    width <= 0 ||
    width > 10000
  )
    throw new Error("几何图的位置或宽度无效");
  const view = fit(graph);
  const unit = placement
    ? width / 760
    : Math.max(width / 760, 0.83 / state.zoom.value);
  return {
    x,
    y,
    unit,
    angle: 0,
    view: { ...view, scale: (view.scale * (width / 760)) / unit },
  };
}

function nativeMark(
  mark: Mark,
  p: Plane,
  groupIds: readonly string[],
  frameId: string | null,
  customData: Record<string, unknown>,
): Item {
  const xy = (a: number, b: number) => toScene(p, a, b);
  const base = {
    groupIds,
    frameId,
    customData,
    roughness: 0,
    strokeColor: mark.color,
    strokeWidth: Math.max(1, Math.min(6, 2.25 * p.unit)),
    angle: p.angle as Radians,
  };
  if (mark.kind === "line") {
    const a = xy(mark.a[0], mark.a[1]),
      b = xy(mark.b[0], mark.b[1]);
    const dx = b.x - a.x,
      dy = b.y - a.y;
    return newLinearElement({
      ...base,
      type: "line",
      ...a,
      angle: 0 as Radians,
      width: Math.abs(dx),
      height: Math.abs(dy),
      strokeStyle: mark.dashed ? "dashed" : "solid",
      points: [pointFrom<LocalPoint>(0, 0), pointFrom<LocalPoint>(dx, dy)],
    });
  }
  const { x, y } = xy(mark.x, mark.y);
  if (mark.kind === "label") {
    return newTextElement({
      ...base,
      x,
      y,
      text: mark.text,
      fontSize: mark.size * p.unit,
      fontFamily: FONT_FAMILY.Helvetica,
      textAlign: "center",
      verticalAlign: "middle",
    });
  }
  const r = mark.radius * p.unit;
  const arc =
    mark.kind === "arc"
      ? {
          start: (-mark.start - Math.max(0, mark.sweep)) as Radians,
          sweep: Math.abs(mark.sweep) as Radians,
        }
      : null;
  return newElement({
    ...base,
    type: "ellipse",
    x: x - r,
    y: y - r,
    width: r * 2,
    height: r * 2,
    arc,
    ...(mark.kind === "point"
      ? {
          strokeColor: "#ffffff",
          strokeWidth: 1,
          fillStyle: "solid",
          backgroundColor: mark.radius === 5 ? "#3973d1" : mark.color,
        }
      : {}),
  });
}

// Reuse IDs, bindings and the group’s stack position. A drag changes one native
// history entry. Unrelated objects, including ink across a circle, never enter it.
export function materialize(
  api: API,
  doc: Document,
  graph: Graph,
  plane: Plane,
  prior?: Construction,
  turn?: DrawingTurn,
) {
  const map = api.getSceneElementsMapIncludingDeleted();
  const current = api.getSceneElementsIncludingDeleted();
  const members = prior?.members ?? [];
  if (
    members.some(
      (e) =>
        !editable(e, map) ||
        map.get(e.id)?.versionNonce !== e.versionNonce ||
        map.get(e.id)?.version !== e.version,
    )
  )
    throw new Error("几何图已改变或锁定，请重新选择");
  const native = prior?.anchor.type === "ellipse";
  const groupIds = native
    ? prior.anchor.groupIds
    : [randomId(), ...(prior?.anchor.groupIds ?? [])];
  const old = new Map(members.map((e) => [e.customData?.rewirePart, e]));
  const ids = new Set(members.map((e) => e.id));
  const marks: Mark[] = [];
  const first = graph.nodes[0];
  if (first) {
    diagram(doc, graph, plane.view, {
      emit: (mark) => marks.push(mark),
      infinite: true,
    });
    if (!marks.some((m) => m.kind === "point" && m.id === first.id)) {
      const [x, y] = project(plane.view, first.x!, first.y!);
      marks.push({
        id: first.id,
        kind: "point",
        x,
        y,
        color: "transparent",
        radius: 5,
      });
    }
  }
  const counts = new Map<string, number>();
  const keep = new Map<string, Item>();
  const added: Item[] = [];
  const origin = turn?.id ?? prior?.anchor.customData?.rewireTurn;
  const direct =
    turn?.direct ?? prior?.anchor.customData?.rewireDirect === true;
  let anchorId = "";
  for (const mark of marks) {
    const anchor = mark.id === first.id && mark.kind === "point";
    const key = mark.id + "." + mark.kind;
    const seq = counts.get(key) ?? 0;
    counts.set(key, seq + 1);
    const part = anchor ? "anchor" : key + "." + seq;
    const previous = old.get(part);
    const data = {
      ...previous?.customData,
      rewireNode: mark.id,
      rewirePart: part,
      ...(origin ? { rewireTurn: origin, rewireDirect: direct } : {}),
      ...(anchor
        ? {
            rewireGeometry: graph,
            rewireView: plane.view,
            ...(turn && prior ? { rewirePrior: prior.anchor.id } : {}),
          }
        : {}),
    };
    let item = nativeMark(
      mark,
      plane,
      groupIds,
      prior?.anchor.frameId ?? null,
      data,
    );
    if (
      ![item.x, item.y, item.width, item.height].every(
        (v) => Number.isFinite(v) && Math.abs(v) < 1e7,
      )
    )
      throw new Error("请缩小构造范围");
    if (mark.color === "transparent") item = { ...item, opacity: 0 };
    if (previous && previous.type === item.type) {
      const updated = newElementWith(previous, {}, true);
      item = {
        ...item,
        id: previous.id,
        index: previous.index,
        seed: previous.seed,
        version: updated.version,
        versionNonce: updated.versionNonce,
        boundElements: previous.boundElements,
        link: previous.link,
        opacity: mark.color === "transparent" ? 0 : previous.opacity || 100,
      };
      keep.set(previous.id, item);
    } else added.push(item);
    if (anchor) anchorId = item.id;
  }
  const elements = current.map((e) =>
    !ids.has(e.id)
      ? e
      : keep.get(e.id) ?? newElementWith(e, { isDeleted: true }),
  );
  const last = elements.findLastIndex((e) => ids.has(e.id));
  elements.splice(last < 0 ? elements.length : last + 1, 0, ...added);
  orderGeometryLayers(elements, groupIds[0]);
  return { elements, anchorId };
}

export function prepareGeometry(
  api: API,
  doc: Document,
  placement: Placement,
  turn: DrawingTurn,
) {
  const graph = normalize(placement.graph);
  if (!graph.nodes.length) throw new Error("请先作图");
  const prior = placement.target
    ? constructions(api.getSceneElements()).find(
        (c) => c.anchor.id === placement.target,
      )
    : undefined;
  if (placement.target && !prior) throw new Error("原几何图已变化或锁定");
  return materialize(
    api,
    doc,
    graph,
    prior?.plane ?? centered(api, graph, placement),
    prior,
    turn,
  );
}
