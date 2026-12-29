import { Geometry } from "./chord-geometry.mjs";
import { contactFraction, inkBounds, lineStroke } from "./board-ink.mjs";
import { applyGeometryFrame, trackContact } from "./board-tracks.mjs";

import type {
  FrameFields,
  FrameValue,
  Graph,
  NodeSpec,
  Value,
} from "./chord-geometry.mjs";

export type View = { cx: number; cy: number; scale: number };
export const paper = { width: 760, height: 480 };
export const home: View = { cx: 0, cy: 0, scale: 40 };
export const blank = (): Graph => new Geometry().snapshot();
export const types: Record<string, string> = {
  point: "点",
  segment: "线段",
  line: "直线",
  midpoint: "中点",
  circle: "圆",
  arc: "圆弧",
  compass: "圆规",
  extension: "延长线",
  intersection: "交点",
  parallel: "平行线",
  perpendicular: "垂线",
  foot: "垂足",
  rotation: "旋转",
  translation: "平移",
  reflection: "轴对称",
  dilation: "位似",
  length: "长度",
  angle: "角度",
  ratio: "长度比",
  rightAngle: "直角",
  equalAngles: "等角",
  ticks: "等长",
  arrows: "平行标记",
};
export function normalize(value: unknown): Graph {
  const input = value as Graph;
  if (
    !input ||
    !Array.isArray(input.nodes) ||
    input.nodes.length > 240 ||
    input.nodes.some(
      (n) =>
        !n ||
        typeof n.type !== "string" ||
        typeof n.id !== "string" ||
        !Array.isArray(n.parents) ||
        n.parents.length > 6 ||
        (n.label != null &&
          (typeof n.label !== "string" || n.label.length > 36)) ||
        [n.x, n.y, n.factor, n.angle].some(
          (x) => x != null && (!Number.isFinite(x) || Math.abs(x) > 1e5),
        ),
    )
  ) {
    throw new Error("几何对象格式无效或数量超过 240 个");
  }
  const g = new Geometry().load(input);
  const result = g.snapshot();
  for (const v of g.evaluate().values()) {
    if (
      v &&
      Object.values(v).some(
        (x) =>
          typeof x === "number" && (!Number.isFinite(x) || Math.abs(x) > 1e8),
      )
    ) {
      throw new Error("几何构造超出显示范围");
    }
  }
  return result;
}
export function geometryOf(el?: {
  customData?: Record<string, unknown> | null;
}): Graph | undefined {
  const data = el?.customData?.rewireGeometry;
  if (!data) {
    return;
  }
  try {
    return normalize(data);
  } catch {}
}
export function sample(kind: string) {
  const g = new Geometry();
  const p = (x: number, y: number) => g.add("point", [], { x, y });
  const a = p(-3, kind === "bisector" ? 0 : -2);
  const b = p(3, kind === "bisector" ? 0 : -2);
  const base = g.add("segment", [a, b]);
  if (kind === "bisector") {
    const c = g.add("circle", [a, b], {
      color: "#6684b3",
      auxiliary: true,
      hidden: false,
    });
    const d = g.add("circle", [b, a], {
      color: "#6684b3",
      auxiliary: true,
      hidden: false,
    });
    const u = g.add("intersection", [c, d]);
    const v = g.add("intersection", [c, d], { branch: 1 });
    g.add("line", [u, v], { color: "#7252cb" });
    const m = g.add("intersection", [base, "g8"], { label: "M" });
    g.add("rightAngle", [b, m, u]);
  } else {
    const c = p(-1, 2);
    g.add("segment", [a, c]);
    g.add("segment", [c, b]);
    if (kind === "triangle") {
      const h = g.add("foot", [c, base], { label: "H", color: "#744bd0" });
      g.add("rightAngle", [b, h, c]);
      g.add("length", [base]);
      g.add("angle", [c, b, a]);
    } else {
      const m = g.add("midpoint", [a, b], { label: "M" });
      const n = g.add("midpoint", [a, c], { label: "N" });
      const mid = g.add("segment", [m, n], { color: "#744bd0" });
      g.add("ratio", [mid, "g6"]);
      g.add("arrows", ["g6"]);
      g.add("arrows", [mid]);
    }
  }
  return g.snapshot();
}
export function fit(graph: Graph): View {
  if (!graph.nodes.length) {
    return home;
  }
  const [l, b, r, t] = inkBounds({ geometry: graph }, []);
  return {
    cx: (l + r) / 2,
    cy: (t + b) / 2,
    scale: Math.min(85, 650 / Math.max(0.1, r - l), 374 / Math.max(0.1, t - b)),
  };
}
export const project = (v: View, x: number, y: number) =>
  [380 + (x - v.cx) * v.scale, 240 - (y - v.cy) * v.scale] as const;
const clamp = (n: number) => Math.max(0, Math.min(1, n));
const fmt = (n: number) => String(Math.round(n * 100) / 100);
const ns = "http://www.w3.org/2000/svg";

// Static scene elements and animated strokes use the same construction layout.
export type Mark = { id: string; color: string; dashed?: boolean } & (
  | { kind: "line"; a: readonly number[]; b: readonly number[] }
  | { kind: "label"; x: number; y: number; size: number; text: string }
  | { kind: "point" | "circle"; x: number; y: number; radius: number }
  | {
      kind: "arc";
      x: number;
      y: number;
      radius: number;
      start: number;
      sweep: number;
    }
);
type Turn = {
  x: number;
  y: number;
  radius: number;
  start: number;
  sweep: number;
};
type Frame = {
  emit?: (mark: Mark) => void;
  infinite?: boolean;
  focus?: string[];
  parts?: Map<string, number>;
  values?: ReadonlyMap<string, FrameValue | null>;
  bounds?: number[];
  turns?: Turn[];
  selected?: string[];
  coverPoints?: boolean;
  interactive?: boolean;
  helpers?: boolean;
  grid?: boolean;
};
// The displayed extent of an unbounded line follows the construction rather
// than changing the viewport or covering unrelated writing across the canvas.
export function visibleLine(line: Value, bounds: number[], view: View) {
  const segment = lineStroke(line, bounds);
  if (line.segment) return segment;
  const [a, b, c, d] = segment;
  const pad = 44 / view.scale;
  const limits = [
    [bounds[0] - pad, bounds[2] + pad],
    [bounds[1] - pad, bounds[3] + pad],
  ];
  let left = 0,
    right = 1;
  for (const [i, start, delta] of [
    [0, a, c - a],
    [1, b, d - b],
  ]) {
    if (Math.abs(delta) < 1e-12) continue;
    const [u, v] = limits[i].map((n) => (n - start) / delta);
    left = Math.max(left, Math.min(u, v));
    right = Math.min(right, Math.max(u, v));
  }
  return left >= right
    ? segment
    : [
        a + left * (c - a),
        b + left * (d - b),
        a + right * (c - a),
        b + right * (d - b),
      ];
}
export function diagram(
  doc: Document,
  graph: Graph,
  view: View,
  opts: Frame = {},
) {
  const svg = doc.createElementNS(ns, "svg");
  const make = (
    parent: SVGElement,
    tag: string,
    attrs: Record<string, string | number>,
  ) => {
    const item = doc.createElementNS(ns, tag);
    for (const [key, val] of Object.entries(attrs)) {
      item.setAttribute(key, String(val));
    }
    parent.appendChild(item);
    return item;
  };
  svg.setAttribute("viewBox", "0 0 760 480");
  svg.setAttribute("width", "760");
  svg.setAttribute("height", "480");
  svg.setAttribute("fill", "none");
  svg.setAttribute("stroke-linecap", "round");
  svg.setAttribute("stroke-linejoin", "round");
  const pos = (x: number, y: number) => project(view, x, y);
  if (opts.grid) {
    const step = 10 ** Math.ceil(Math.log10(18 / view.scale));
    const unit = step * view.scale;
    const [u, v] = pos(0, 0);
    for (let x = ((u % unit) + unit) % unit; x < 760; x += unit) {
      make(svg, "line", {
        x1: x,
        y1: 0,
        x2: x,
        y2: 480,
        stroke: Math.abs(x - u) < 0.01 ? "#c9d6e1" : "#eff2f6",
      });
    }
    for (let y = ((v % unit) + unit) % unit; y < 480; y += unit) {
      make(svg, "line", {
        x1: 0,
        y1: y,
        x2: 760,
        y2: y,
        stroke: Math.abs(y - v) < 0.01 ? "#c9d6e1" : "#eff2f6",
      });
    }
  }
  const values = opts.values ?? new Geometry().load(graph).evaluate();
  const bounds = opts.bounds ?? inkBounds({ geometry: graph }, []);
  // Keep a moving point visible even on a rotationally symmetric object.
  // The guide belongs only to the replay overlay, never the editable marks.
  for (const turn of opts.turns ?? []) {
    const [x, y] = pos(turn.x, turn.y);
    const r = turn.radius * view.scale;
    if (r < 2) {
      continue;
    }
    const end = turn.start + turn.sweep;
    const at = (a: number) => [x + r * Math.cos(a), y - r * Math.sin(a)];
    const [tx, ty] = at(end);
    const guide = make(svg, "g", {
      "data-rotation-guide": "",
      stroke: "#7950d9",
      "stroke-width": 1.6,
    });
    make(guide, "circle", { cx: x, cy: y, r: 8, opacity: 0.55 });
    const trail = { "stroke-dasharray": "4 5", opacity: 0.65 };
    if (Math.abs(turn.sweep) >= Math.PI * 2) {
      make(guide, "circle", { cx: x, cy: y, r, ...trail });
    } else {
      make(guide, "path", {
        ...trail,
        d: `M${at(turn.start).join(" ")} A${r} ${r} 0 ${
          Math.abs(turn.sweep) > Math.PI ? 1 : 0
        } ${turn.sweep < 0 ? 1 : 0} ${tx} ${ty}`,
      });
    }
    make(guide, "circle", { cx: tx, cy: ty, r: 3, fill: "#7950d9" });
  }
  const curves = make(svg, "g", {});
  const points = make(svg, "g", {});
  const labels = make(svg, "g", {});
  const occupied: number[][] = [];
  // Keep centre labels clear of the angle and place the moving point's
  // label outside its orbit, without turning the lettering itself.
  const pivots = new Set(
    graph.nodes.filter((n) => n.type === "rotation").map((n) => n.parents[1]),
  );
  for (const val of values.values()) {
    if (val?.kind === "point") {
      const [x, y] = pos(val.x, val.y);
      occupied.push([x - 6, y - 6, x + 6, y + 6]);
    }
  }
  for (const n of graph.nodes) {
    const v = values.get(n.id);
    if (!v || ((n.hidden ?? n.auxiliary) && !(opts.helpers && n.auxiliary))) {
      continue;
    }
    const part = opts.parts ? opts.parts.get(n.id) ?? 0 : 1;
    // An isolated selection stroke sits above the native canvas. Paint the
    // visible point discs over it, without replaying hidden steps or labels.
    const discOnly =
      part <= 0 &&
      opts.coverPoints &&
      v.kind === "point" &&
      !(n.hidden ?? n.auxiliary);
    if (part <= 0 && !discOnly) {
      continue;
    }
    const selected = opts.selected?.includes(n.id);
    const color = selected
      ? "#d36118"
      : opts.focus?.includes(n.id)
      ? "#7950d9"
      : n.color ||
        (v.kind === "measure"
          ? "#147f77"
          : n.auxiliary
          ? "#8298ae"
          : "#273c58");
    const g = make(v.kind === "point" ? points : curves, "g", {
      "data-node": n.id,
      stroke: color,
      "stroke-width": selected ? 3.6 : 2.25,
    });
    // The projection of a foot belongs under all point markers, including
    // the endpoint it starts at. Keep its dashed style off the white rim.
    const stroke =
      v.kind === "point" && v.normalFrom && !discOnly
        ? make(curves, "g", {
            stroke: color,
            "stroke-width": selected ? 3.6 : 2.25,
          })
        : g;
    const draw = (
      tag: string,
      attrs: Record<string, string | number>,
      progress = part,
    ) => {
      const shape = make(stroke, tag, attrs);
      if (progress < 1) {
        shape.setAttribute("pathLength", "1");
        shape.setAttribute("stroke-dasharray", "1");
        shape.setAttribute("stroke-dashoffset", String(1 - progress));
      }
      if (opts.interactive) {
        const hit = make(stroke, tag, {
          ...attrs,
          "stroke-width": 17,
          stroke: "transparent",
          fill: "none",
          "pointer-events": "stroke",
        });
        hit.setAttribute("data-hit", n.id);
      }
    };
    const line = (a: readonly number[], b: readonly number[], p = part) => {
      opts.emit?.({
        id: n.id,
        color,
        kind: "line",
        a,
        b,
        dashed: stroke.hasAttribute("stroke-dasharray"),
      });
      draw("line", { x1: a[0], y1: a[1], x2: b[0], y2: b[1] }, p);
    };
    const label = (s: string, x: number, y: number, isPoint = false) => {
      if (!s || part < 0.8 || n.labelVisible === false) {
        return;
      }
      const w =
        Array.from(s).reduce(
          (a, c) => a + (c.charCodeAt(0) < 128 ? 10 : 17),
          0,
        ) + 6;
      const choices = isPoint
        ? [
            [14, -15],
            [14, 18],
            [-15, -15],
            [-15, 18],
            [0, -23],
            [0, 24],
          ]
        : [
            [0, 0],
            [0, -23],
            [0, 23],
            [25, 0],
            [-25, 0],
          ];
      if (isPoint && pivots.has(n.id)) {
        choices.unshift([-16, 17]);
      } else if (isPoint && n.type === "rotation") {
        const center = values.get(n.parents[1]);
        if (center?.kind === "point") {
          const [cx, cy] = pos(center.x, center.y);
          const direction = Math.atan2(y - cy, x - cx);
          const distance = Math.max(24, w / 2 + 12);
          choices.unshift([
            Math.cos(direction) * distance,
            Math.sin(direction) * distance,
          ]);
        }
      }
      const [dx, dy] =
        choices.find(
          ([a, b]) =>
            (opts.infinite ||
              (x + a - w / 2 >= 0 &&
                x + a + w / 2 < 760 &&
                y + b >= 11 &&
                y + b < 470)) &&
            !occupied.some(
              ([l, t, r, d]) =>
                l < x + a + w / 2 &&
                r > x + a - w / 2 &&
                t < y + b + 11 &&
                d > y + b - 11,
            ),
        ) || choices[0];
      occupied.push([x + dx - w / 2, y + dy - 11, x + dx + w / 2, y + dy + 11]);
      const text = make(labels, "text", {
        "data-node": n.id,
        x: x + dx,
        y: y + dy,
        fill: color,
        stroke: "white",
        "stroke-width": 4,
        "paint-order": "stroke",
        "text-anchor": "middle",
        "dominant-baseline": "central",
        "font-size": isPoint ? 19 : 17,
        "font-weight": 550,
        "font-family": "system-ui,sans-serif",
      });
      text.textContent = s;
      opts.emit?.({
        id: n.id,
        color,
        kind: "label",
        x: x + dx,
        y: y + dy,
        size: isPoint ? 19 : 17,
        text: s,
      });
    };
    // A circle or arc seen edge-on during a fold isn't circular. Keep its
    // projected outline visible even at the instant it lies on the axis.
    if (v.kind === "polyline") {
      const path = v.points.map((p) => pos(p.x, p.y));
      if (path.length === 2) {
        line(path[0], path[1]);
      } else {
        draw("polyline", { points: path.map((p) => p.join(",")).join(" ") });
      }
      continue;
    }
    const [x, y] = pos(v.x, v.y);
    if (v.kind === "ellipse") {
      const rx = v.rx * view.scale;
      const ry = v.ry * view.scale;
      if (ry < 0.01) {
        line([x - rx * v.ux, y + rx * v.uy], [x + rx * v.ux, y - rx * v.uy]);
      } else {
        draw("ellipse", {
          cx: x,
          cy: y,
          rx,
          ry,
          transform: `rotate(${
            (-Math.atan2(v.uy, v.ux) * 180) / Math.PI
          } ${x} ${y})`,
        });
      }
      continue;
    }
    const arc = (
      x: number,
      y: number,
      r: number,
      start: number,
      sweep: number,
    ) => {
      opts.emit?.({
        id: n.id,
        color,
        kind: "arc",
        x,
        y,
        radius: r,
        start,
        sweep,
      });
      const at = (a: number) => [x + r * Math.cos(a), y - r * Math.sin(a)];
      draw("path", {
        d: `M${at(start).join(" ")} A${r} ${r} 0 ${
          Math.abs(sweep) > Math.PI ? 1 : 0
        } ${sweep < 0 ? 1 : 0} ${at(start + sweep).join(" ")}`,
      });
    };
    if (v.kind === "point") {
      if (v.normalFrom && !discOnly) {
        if (v.extensionFrom) {
          stroke.setAttribute("stroke-dasharray", "5 4");
          line(pos(...v.extensionFrom), [x, y], clamp(part * 3));
        }
        if (!v.extensionFrom || part > 1 / 3) {
          line(
            pos(...v.normalFrom),
            [x, y],
            v.extensionFrom ? clamp(1.5 * part - 0.5) : part,
          );
        }
        if (part < 1) {
          continue;
        }
      }
      if (opts.interactive || selected) {
        make(g, "circle", {
          cx: x,
          cy: y,
          r: selected ? 11 : 9,
          fill: color,
          "fill-opacity": selected ? 0.18 : 0.08,
          stroke: "none",
        });
      }
      make(g, "circle", {
        cx: x,
        cy: y,
        r: n.type === "point" ? 5 : 4,
        fill: n.type === "point" ? "#3973d1" : color,
        stroke: "white",
        "stroke-width": 1.6,
      });
      opts.emit?.({
        id: n.id,
        color,
        kind: "point",
        x,
        y,
        radius: n.type === "point" ? 5 : 4,
      });
      label(n.label, x, y, true);
    } else if (v.kind === "line") {
      const [x1, y1, x2, y2] = opts.infinite
        ? visibleLine(v, bounds, view)
        : lineStroke(v, bounds);
      line(pos(x1, y1), pos(x2, y2));
      const c = pos((v.x1 + v.x2) / 2, (v.y1 + v.y2) / 2);
      label(n.label, c[0], c[1] - 16);
    } else if (v.kind === "circle" || v.kind === "arc") {
      const r = v.r * view.scale;
      if (v.kind === "circle") {
        opts.emit?.({ id: n.id, color, kind: "circle", x, y, radius: r });
        draw("circle", { cx: x, cy: y, r });
      } else {
        arc(x, y, r, v.start, v.sweep);
      }
      label(n.label, x + r + 13, y);
    } else if (v.kind === "measure") {
      if (n.type === "ticks" || n.type === "arrows") {
        const count = n.count ?? 1;
        for (let i = 0; i < count; i++) {
          const shift = (i - (count - 1) / 2) * 6;
          const l = x + shift * v.ux;
          const t = y - shift * v.uy;
          const side = (d: number) => [l + d * v.uy, t + d * v.ux];
          if (n.type === "ticks") {
            line(side(-6), side(6));
          } else {
            const tip = [l + 7 * v.ux, t - 7 * v.uy];
            line(side(-5), tip);
            line(tip, side(5));
          }
        }
      } else if (
        n.type === "angle" ||
        n.type === "rightAngle" ||
        n.type === "equalAngles"
      ) {
        for (const m of v.angles ?? [v]) {
          const [a, b] = pos(m.x, m.y);
          const radial = (angle: number, d: number) => [
            Math.cos(angle) * d,
            -Math.sin(angle) * d,
          ];
          const z = m.start + m.sweep;
          if (n.type === "rightAngle") {
            const [p, q] = radial(m.start, 14);
            const [s, t] = radial(z, 14);
            line([a + p, b + q], [a + p + s, b + q + t]);
            line([a + s, b + t], [a + p + s, b + q + t]);
          } else {
            for (let i = 0; i < (n.count ?? 1); i++) {
              arc(a, b, 24 + i * 5, m.start, m.sweep);
            }
            const [p, q] = radial(m.start + m.sweep / 2, 53);
            label(
              n.label || (n.type === "angle" ? `${fmt(m.value)}°` : ""),
              a + p,
              b + q,
            );
          }
        }
      } else {
        label(n.label || fmt(v.value), x + 18 * v.uy, y + 18 * v.ux);
      }
    }
  }
  return svg;
}

// Each step names its constructions. Supply missing dependencies no later than
// their first child, and keep unassigned changes for the final step.
export function constructionSchedule(
  graph: Graph,
  initial: Graph | undefined,
  steps: { focus?: string[] }[],
) {
  const old = new Map(initial?.nodes.map((n) => [n.id, n]));
  const targets = new Map(graph.nodes.map((n) => [n.id, n]));
  const when = new Map<string, number>();
  const end = steps.length - 1;
  const at = (id: string) => {
    const i = steps.findIndex((step) => step.focus?.includes(id));
    return i < 0 ? end : i;
  };
  for (const n of graph.nodes) {
    when.set(
      n.id,
      JSON.stringify(n) === JSON.stringify(old.get(n.id)) ? -1 : at(n.id),
    );
  }
  for (const n of [...graph.nodes].reverse()) {
    for (const p of n.parents) {
      const step = when.get(n.id)!;
      if (step >= 0 && !old.has(p)) {
        when.set(p, Math.min(when.get(p)!, step));
      }
    }
  }
  return { when, at, old, targets };
}

type Change = { from: FrameFields; to: FrameFields };

// Use one outer point per rotating group so the sides of a triangle do
// not each leave a separate trail. All angles here are in math coordinates.
function turnGuide(
  object: Value,
  center: Value,
  from: number,
  current: number,
): Turn {
  const dx = object.x - center.x;
  const dy = object.y - center.y;
  let edge = [dx, dy];
  if (object.kind === "line") {
    const a = [object.x1 - center.x, object.y1 - center.y];
    const b = [object.x2 - center.x, object.y2 - center.y];
    edge = Math.hypot(...a) > Math.hypot(...b) ? a : b;
  } else if (object.kind === "circle" || object.kind === "arc") {
    const angle = object.kind === "arc" ? object.start : Math.atan2(dy, dx);
    edge = [dx + object.r * Math.cos(angle), dy + object.r * Math.sin(angle)];
  }
  return {
    x: center.x,
    y: center.y,
    radius: Math.hypot(...edge),
    start: Math.atan2(edge[1], edge[0]) + (from * Math.PI) / 180,
    sweep: ((current - from) * Math.PI) / 180,
  };
}

// New images depart from the identity. For a revision of the same object,
// resume at the previous value, including signed and multi-turn angles.
function changeFor(
  node: NodeSpec,
  previous?: NodeSpec,
): Change | "fold" | undefined {
  const prior =
    previous?.type === node.type &&
    node.parents.length === previous.parents.length &&
    node.parents.every((id, i) => id === previous.parents[i])
      ? previous
      : undefined;
  switch (node.type) {
    case "point":
      if (prior && (node.x !== prior.x || node.y !== prior.y)) {
        return {
          from: { x: prior.x, y: prior.y },
          to: { x: node.x, y: node.y },
        };
      }
      break;
    case "rotation":
      if (node.angle !== (prior?.angle ?? 0)) {
        return {
          from: { angle: prior?.angle ?? 0 },
          to: { angle: node.angle },
        };
      }
      break;
    case "dilation":
      if (node.factor !== (prior?.factor ?? 1)) {
        return {
          from: { factor: prior?.factor ?? 1 },
          to: { factor: node.factor },
        };
      }
      break;
    case "translation":
      if (!prior) {
        return {
          from: { translationProgress: 0 },
          to: { translationProgress: 1 },
        };
      }
      break;
    case "reflection":
      return prior ? undefined : "fold";
  }
}

// Manual replay has no narration to group related actions. Consecutive
// copies using the same transform can share one step, just like a lesson.
export function replaySteps(graph: Graph) {
  const steps: { type: string; focus: string[] }[] = [];
  let group = "";
  for (const node of graph.nodes) {
    const step = steps.at(-1);
    const key = changeFor(node)
      ? [node.type, ...node.parents.slice(1), node.angle, node.factor].join(":")
      : "";
    if (
      step &&
      group &&
      (key === group ||
        (node.type === "segment" &&
          node.parents.every((id) => step.focus.includes(id))))
    ) {
      step.focus.push(node.id);
    } else {
      steps.push({ type: node.type, focus: [node.id] });
      group = key;
    }
  }
  return steps;
}

export function planGraph(
  graph: Graph,
  initial: Graph | undefined,
  steps: { focus?: string[] }[],
  view?: View,
) {
  const { when, at, old, targets } = constructionSchedule(
    graph,
    initial,
    steps,
  );
  return (index: number) => {
    const nodes = graph.nodes.map(
      (n) => (when.get(n.id)! > index && old.get(n.id)) || n,
    );
    if (initial) {
      for (const n of initial.nodes) {
        if (!targets.has(n.id) && at(n.id) > index) {
          nodes.push(n);
        }
      }
    }
    let shown = { ...graph, nodes, nextId: undefined };
    try {
      new Geometry().load(shown);
    } catch {
      shown = { ...shown, nodes: graph.nodes };
    }
    const kernel = new Geometry().load(shown);
    const values = kernel.evaluate();
    const bounds = inkBounds({ geometry: shown }, []);
    const timing = new Map<string, [number, number]>();
    const moves = new Map<string, Change | "fold">();
    const layers = new Map<string, number>();
    let last = 0;
    for (const n of shown.nodes) {
      const phase = when.get(n.id) ?? -1;
      // Finish the source drawing first. All sibling transforms (even a
      // mix of points and sides) move together. Only a transform of another
      // moving image needs a later interval. Dependent edges, measurements
      // and labels follow their parents throughout the same interval.
      const move = phase === index && changeFor(n, old.get(n.id));
      if (move) {
        moves.set(n.id, move);
      }
      const layer =
        Math.max(0, ...n.parents.map((p) => layers.get(p) ?? 0)) +
        (move ? 1 : 0);
      if (layer && (phase <= index || old.has(n.id))) {
        layers.set(n.id, layer);
        continue;
      }
      if (phase !== index) {
        if (phase < index || old.has(n.id)) {
          timing.set(n.id, [-1, -1]);
        }
        continue;
      }
      const v = values.get(n.id);
      let start = 0;
      for (const id of n.parents) {
        const [from, to] = timing.get(id) ?? [0, 0];
        let parent = values.get(id);
        if (view && parent?.kind === "line" && !parent.segment) {
          const [x1, y1, x2, y2] = visibleLine(parent, bounds, view);
          parent = { ...parent, segment: true, x1, y1, x2, y2 };
        }
        // Contact is measured along the same stroke the viewer sees, including
        // infinite lines and clockwise circles. Two circles can share a clock.
        const f =
          n.type === "intersection" && v && parent
            ? contactFraction(parent, v, bounds)
            : null;
        const hit =
          f == null
            ? to
            : trackContact({ objects: [id], startMs: from, endMs: to }, id, f);
        start = Math.max(start, hit);
      }
      const stop =
        start +
        (v?.kind === "point" && !v.normalFrom
          ? 0.17
          : v?.kind === "measure"
          ? 0.25
          : 1);
      timing.set(n.id, [start, stop]);
      last = Math.max(last, stop);
    }
    const start = last;
    const span = Math.max(1.25, start * 1.5);
    const changes: (Change & { id: string; startMs: number; endMs: number })[] =
      [];
    const folds = new Map<string, { startMs: number; endMs: number }>();
    const begins = (layer: number) => start + span * (layer - 1);
    for (const [id, move] of moves) {
      const layer = layers.get(id)!;
      const interval = {
        startMs: begins(layer) * 1000,
        endMs: begins(layer + 1) * 1000,
      };
      if (move === "fold") {
        folds.set(id, interval);
      } else {
        changes.push({ id, ...move, ...interval });
      }
      last = Math.max(last, begins(layer + 1));
    }
    const progress = (fraction: number) => {
      const parts = new Map<string, number>();
      for (const [id, [from, to]] of timing) {
        parts.set(
          id,
          to < 0 ? 1 : clamp((fraction * last - from) / (to - from)),
        );
      }
      for (const [id, layer] of layers) {
        // Move a complete copy. A partial stroke here would shorten a
        // rotating segment and reveal only part of a polygon.
        if (old.has(id) || fraction * last > begins(layer)) {
          parts.set(id, 1);
        }
      }
      return parts;
    };
    const sample = (fraction: number, reduced = false) => {
      const t = clamp(fraction);
      const frame = { parts: progress(t), bounds, values };
      if (!moves.size || t === 1) {
        return frame;
      }
      const state = new Map<string, FrameFields>();
      const duration = last * 1000;
      applyGeometryFrame(
        changes,
        folds,
        t * duration,
        duration,
        state,
        reduced,
      );
      const turns = new Map<string, Turn>();
      for (const { id, from, to } of changes) {
        const angle = state.get(id)?.angle;
        if (angle == null || angle === from.angle || angle === to.angle) {
          continue;
        }
        const node = targets.get(id)!;
        const [source, pivot] = node.parents;
        const object = values.get(source);
        const center = values.get(pivot);
        if (!object || !center || (node.hidden ?? node.auxiliary)) {
          continue;
        }
        const guide = turnGuide(object, center, from.angle!, angle);
        const key = `${pivot}:${from.angle}:${to.angle}`;
        if ((turns.get(key)?.radius ?? 0) < guide.radius) {
          turns.set(key, guide);
        }
      }
      return {
        ...frame,
        values: kernel.evaluate(state),
        turns: [...turns.values()],
      };
    };
    return {
      graph: shown,
      progress,
      sample,
      moving: moves.size > 0,
      seconds: Math.max(1.1, last * 1.25),
    };
  };
}
