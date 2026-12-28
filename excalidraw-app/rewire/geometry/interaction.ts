import {
  Geometry,
  acceptsParent,
  intersections,
  parentCount,
} from "./chord-geometry.mjs";
import { project, visibleLine } from "./model";
import { inkBounds } from "./board-ink.mjs";
import { toGraph, toScene } from "./insert";
import type { Construction, Plane } from "./insert";
import type { Graph, NodeSpec, Value } from "./chord-geometry.mjs";

type Point = { x: number; y: number };
export function local(plane: Plane, point: Point) {
  const { x, y } = toGraph(plane, point.x, point.y);
  return {
    x: Math.round(x * 100000) / 100000,
    y: Math.round(y * 100000) / 100000,
  };
}

type Crossing = { curves: string[]; branch: number };
export type Hit = {
  group: Construction;
  id: string;
  location?: Point;
  crossing?: Crossing;
};

export function takesPoint(mode: string, index: number) {
  return (
    mode === "point" ||
    (mode !== "hand" && acceptsParent(mode, index, { kind: "point" }))
  );
}

// A construction is a snapshot. Reuse its evaluated values and clipped
// strokes across pointer moves and rebuild them on the next scene change.
type Shape = { node: NodeSpec; value: Value; stroke?: number[] };
const cache = new WeakMap<Construction, Shape[]>();
function shapes(group: Construction) {
  const known = cache.get(group);
  if (known) return known;
  const { graph, plane } = group;
  const values = new Geometry().load(graph).evaluate();
  const bounds = inkBounds({ geometry: graph }, []);
  const result: Shape[] = [];
  for (const node of graph.nodes) {
    const value = values.get(node.id);
    if (!value || (node.hidden ?? node.auxiliary)) continue;
    const stroke =
      value.kind === "line"
        ? visibleLine(value, bounds, plane.view)
        : undefined;
    result.push({ node, value, stroke });
  }
  cache.set(group, result);
  return result;
}

function strokeDistance([a, b, c, d]: number[], x: number, y: number) {
  const u = c - a,
    w = d - b;
  const t = Math.min(
    1,
    Math.max(0, ((x - a) * u + (y - b) * w) / (u * u + w * w)),
  );
  return Math.hypot(x - a - t * u, y - b - t * w);
}

// A hit on an implicit crossing carries a recipe, not a rounded coordinate.
// Nothing gets added to the graph until the gesture is committed.
export function hitTest(
  groups: Construction[],
  point: Point,
  radius: number,
  mode: string,
  parents: string[],
) {
  let hit: Hit | undefined;
  let best = Infinity;
  const snap = takesPoint(mode, parents.length) && mode !== "extension";
  for (const group of groups) {
    const { plane } = group;
    const { x, y } = toGraph(plane, point.x, point.y);
    const scale = plane.unit * plane.view.scale;
    const near: Shape[] = [];
    const loc = (p: Point) => toScene(plane, ...project(plane.view, p.x, p.y));
    for (const shape of shapes(group)) {
      const { node: n, value: v, stroke } = shape;
      let d = Infinity;
      if (v.kind === "point") d = Math.hypot(x - v.x, y - v.y);
      if (v.kind === "circle" || v.kind === "arc") {
        d = Math.abs(Math.hypot(x - v.x, y - v.y) - v.r);
        // Include the entire supporting circle in this coarse pass. The
        // kernel clips individual branches, including at an arc's endpoints.
        if (snap && d * scale <= radius) near.push(shape);
        if (v.kind === "arc") {
          const angle = Math.atan2(y - v.y, x - v.x);
          const tau = 2 * Math.PI;
          if (
            ((angle - v.start) * Math.sign(v.sweep) + tau) % tau >
            Math.abs(v.sweep) + 0.002
          )
            continue;
        }
      }
      if (stroke) {
        d = strokeDistance(stroke, x, y);
        if (snap && d * scale <= radius) near.push(shape);
      }
      if (
        mode === "point"
          ? v.kind !== "point"
          : mode !== "hand" && !acceptsParent(mode, parents.length, v)
      )
        continue;
      if (parents.at(-1) === n.id && !snap) continue;
      if (v.kind === "measure") {
        d = Math.hypot(x - v.x, y - v.y);
        if (n.type === "angle" || n.type === "equalAngles")
          d = Math.abs(d - 24 / plane.view.scale);
      }
      const distance = d * scale;
      const score = distance + (v.kind === "point" ? 0 : radius);
      if (distance <= radius && score <= best) {
        best = score;
        hit = {
          group,
          id: n.id,
          location: v.kind === "point" ? loc(v) : undefined,
        };
      }
    }
    // Only pair curves under the pointer. Preserve branch indices across
    // null entries from clipped arcs and segments. Prefer an existing point
    // when the same spot is also a crossing (e.g. a shared endpoint).
    for (let i = 0; i < near.length; i++) {
      const a = near[i];
      for (let j = i + 1; j < near.length; j++) {
        const b = near[j];
        const contacts = intersections(a.value, b.value);
        for (const [branch, p] of contacts.entries()) {
          if (!p) continue;
          const distance = Math.hypot(x - p.x, y - p.y) * scale;
          if (distance > radius || distance >= best - 1e-7) continue;
          if (
            (a.stroke && strokeDistance(a.stroke, p.x, p.y) > 1e-7) ||
            (b.stroke && strokeDistance(b.stroke, p.x, p.y) > 1e-7)
          )
            continue;
          best = distance;
          hit = {
            group,
            id: "",
            location: loc(p),
            crossing: { curves: [a.node.id, b.node.id], branch },
          };
        }
      }
    }
    if (mode === "hand" && best >= radius) {
      for (const el of group.members) {
        if (el.type !== "text") continue;
        const dx = point.x - el.x - el.width / 2,
          dy = point.y - el.y - el.height / 2;
        const c = Math.cos(el.angle),
          s = Math.sin(el.angle);
        if (
          Math.abs(dx * c + dy * s) <= el.width / 2 + 2 &&
          Math.abs(dy * c - dx * s) <= el.height / 2 + 2
        ) {
          hit = { group, id: el.customData!.rewireNode };
          best = radius;
        }
      }
    }
  }
  return hit;
}

export function construct(
  graph: Graph,
  mode: string,
  parents: string[],
  target: Hit | undefined,
  point: Point,
  options: Partial<NodeSpec>,
) {
  const g = new Geometry().load(graph);
  let id = target?.id;
  if (target?.crossing) {
    const { curves, branch } = target.crossing;
    id = g.add("intersection", curves, { branch });
  }
  if (!id) {
    if (mode === "extension" || !takesPoint(mode, parents.length))
      throw new Error("请选取已有的几何对象");
    id = g.add("point", [], point);
  }
  if (mode === "point")
    return { graph: target?.id ? graph : g.snapshot(), id, parents: [] };
  if (parents.at(-1) === id && mode !== "equalAngles")
    throw new Error("请选择不同的点");
  const p = [...parents, id];
  if (p.length < parentCount(mode))
    return { graph: target?.id ? graph : g.snapshot(), id: "", parents: p };
  if (mode === "intersection") {
    // The explicit two-curve tool fills in any remaining branches, even
    // when one intersection was already snapped in reverse selection order.
    const values = g.evaluate();
    const contacts = intersections(values.get(p[0])!, values.get(p[1])!);
    let result = "";
    let added = false;
    for (const [branch, contact] of contacts.entries()) {
      if (!contact) continue;
      const existing = graph.nodes.find((n) => {
        if (
          n.type !== "intersection" ||
          !p.every((k) => n.parents.includes(k)) ||
          (n.hidden ?? n.auxiliary)
        )
          return false;
        const v = values.get(n.id);
        return v && Math.hypot(v.x - contact.x, v.y - contact.y) < 1e-8;
      });
      if (!existing) added = true;
      const index = existing?.id ?? g.add(mode, p, { branch });
      result ||= index;
    }
    if (!result) throw new Error("这两个对象没有交点");
    return { graph: added ? g.snapshot() : graph, id: result, parents: [] };
  }
  const result = g.add(mode, p, options);
  if (!g.evaluate().get(result))
    throw new Error(
      mode === "rightAngle"
        ? "所选三点没有形成直角"
        : "请检查所选对象的位置和作图参数",
    );
  return { graph: g.snapshot(), id: result, parents: [] };
}
