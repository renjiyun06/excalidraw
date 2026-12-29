import { useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { useTunnels } from "@excalidraw/excalidraw/context/tunnels";
import DropdownMenu from "@excalidraw/excalidraw/components/dropdownMenu/DropdownMenu";
import { CaptureUpdateAction } from "@excalidraw/history";
import {
  useExcalidrawAppState,
  useExcalidrawContainer,
  useExcalidrawElements,
} from "@excalidraw/excalidraw/components/App.context";

import type { ExcalidrawImperativeAPI as API } from "@excalidraw/excalidraw/types";

import { Geometry, parentCount } from "./chord-geometry.mjs";
import {
  blank,
  diagram,
  normalize,
  project,
  home,
  planGraph,
  replaySteps,
  sample,
  types,
} from "./model";
import { centered, constructions, materialize, toScene } from "./insert";
import { construct, hitTest, local, takesPoint } from "./interaction";
import { editable } from "../sketch";
import { GeometryIcon } from "./GeometryIcon";
import { GeometryPalette } from "./GeometryPalette";
import type { Page } from "./GeometryPalette";
import "./editor.scss";

import type { Graph, NodeSpec } from "./chord-geometry.mjs";
import type { Construction, Plane } from "./insert";

const hints: Record<string, string> = {
  hand: "拖蓝点调整图形，拖空白平移画布",
  point: "靠近交点自动吸附，按住 Alt 放置自由点",
  segment: "点选两个端点，或拖动画线段",
  line: "点选两点，或拖动确定直线",
  midpoint: "选两点求中点",
  circle: "点选圆心和圆上一点，或从圆心向外拖动",
  arc: "先选圆心，再选起点",
  compass: "先选圆心，再选线段作为半径",
  extension: "先选线段，再选要延长的一端",
  intersection: "依次选两条线、圆或弧",
  parallel: "先选点，再选参照线",
  perpendicular: "先选点，再选参照线",
  foot: "先选点，再选底边或直线",
  rotation: "先选对象，再选旋转中心",
  translation: "先选对象，再选平移的起点、终点",
  reflection: "先选对象，再选对称轴",
  dilation: "先选对象，再选位似中心",
  length: "选择一条线段",
  angle: "依次选三点，第二点是顶点",
  ratio: "依次选两条线段",
  rightAngle: "依次选三点，第二点是直角顶点",
  equalAngles: "依次选两组三点，各组中间点为顶点",
  ticks: "选择要标记的线段",
  arrows: "选择要标记的线段",
};
const parameters: Record<
  string,
  [string, "angle" | "factor" | "sweep" | "count", number]
> = {
  rotation: ["角度 °", "angle", 60],
  arc: ["弧度数 °", "sweep", 120],
  dilation: ["比例", "factor", 2],
  ticks: ["条数", "count", 1],
  arrows: ["个数", "count", 1],
  equalAngles: ["组号", "count", 1],
};

const toolName = "rewire-geometry";
const isGeometry = (api: API) =>
  api.getAppState().activeTool.customType === toolName;
type Props = { api: API; disabled: boolean; notice: (s: string) => void };
type Gesture = {
  pid: number;
  group?: Construction;
  node?: NodeSpec;
  start: { x: number; y: number };
  client: { x: number; y: number };
  scroll: { scrollX: number; scrollY: number };
  moved?: boolean;
  draft?: Graph;
};

export function GeometryButton({ api, disabled, notice }: Props) {
  const { container } = useExcalidrawContainer();
  const state = useExcalidrawAppState();
  const { ExtraToolsTunnel } = useTunnels();
  const items = useExcalidrawElements();
  const active = state.activeTool.customType === toolName;
  const blocked =
    disabled ||
    !!state.editingTextElement ||
    !!state.openDialog ||
    state.viewModeEnabled;
  const enabled = active && !blocked;
  const groupsOnCanvas = useMemo(() => constructions(items), [items]);
  const [target, focus] = useState("");
  const chosenGroup =
    !active &&
    groupsOnCanvas.find((g) =>
      g.members.some((e) => state.selectedElementIds[e.id]),
    );
  const current =
    chosenGroup || groupsOnCanvas.find((c) => c.anchor.id === target);
  const [mode, tool] = useState("hand");
  const [parents, pick] = useState<string[]>([]);
  const [selected, select] = useState("");
  const [error, issue] = useState("");
  const [param, number] = useState("");
  const [menu, show] = useState<Page | "">("");
  const [source, anchor] = useState<"extra" | "shortcut">("shortcut");
  const [preview, seek] = useState<number | null>(null);
  const [playing, play] = useState(false);
  const [draft, render] = useState<Graph | null>(null);
  const [guide, setGuide] = useState<number[] | null>(null);
  const twoPoints = ["segment", "circle", "line", "midpoint"].includes(mode);
  const [marker, setMarker] = useState<{
    x: number;
    y: number;
    text: string;
    kind: "intersection" | "existing" | "free";
    touch: boolean;
    placed?: boolean;
  } | null>(null);
  const cursor = useRef<PointerEvent | null>(null);
  const moving = useRef<Gesture | null>(null);
  const space = useRef(false);
  // Native one-shot tools automatically revert on pointer-up. Keep construction
  // active between parents, then restore the user's previous lock setting.
  const previousLock = useRef<boolean | null>(null);
  useLayoutEffect(() => {
    if (!active && previousLock.current !== null) {
      const locked = previousLock.current;
      previousLock.current = null;
      const t = api.getAppState().activeTool;
      if (t.locked !== locked)
        api.updateScene({ appState: { activeTool: { ...t, locked } } });
    }
  }, [api, active]);
  const fingers = useRef(new Set<number>());
  const graph = useMemo(() => current?.graph ?? blank(), [current]);
  const node = graph.nodes.find((n) => n.id === selected);
  const paramSpec = parameters[mode];
  const values = useMemo(() => new Geometry().load(graph).evaluate(), [graph]);
  const steps = useMemo(() => replaySteps(graph), [graph]);
  const frame = Math.min(steps.length - 1, Math.floor(preview ?? 0));
  const position = useRef(0);
  const previewing = preview != null;
  const plan = useMemo(
    () =>
      previewing
        ? planGraph(graph, undefined, steps, current?.plane.view)
        : null,
    [graph, steps, previewing, current],
  );
  const showFrame = useMemo(
    () => (plan && frame >= 0 ? plan(frame) : null),
    [plan, frame],
  );
  const ink = useRef<HTMLDivElement>(null);
  const live = useRef({
    down: (_e: PointerEvent) => {},
    move: (_e: PointerEvent) => {},
    end: (_e: PointerEvent) => {},
    key: (_e: KeyboardEvent) => {},
    dbl: (_e: MouseEvent) => {},
  });
  const keyboard = () => container?.focus({ preventScroll: true });

  function clearAim() {
    cursor.current = null;
    setMarker(null);
    setGuide(null);
  }
  function cancelDrag() {
    moving.current = null;
    render(null);
    clearAim();
  }
  function reset() {
    cancelDrag();
    pick([]);
    select("");
    issue("");
    show("");
    play(false);
    seek(null);
  }
  function choose(key: string) {
    reset();
    tool(key);
    number(String(parameters[key]?.[2] ?? ""));
    keyboard();
  }
  function close() {
    reset();
    if (isGeometry(api))
      api.setActiveTool({
        type: "selection",
        locked: previousLock.current ?? false,
      });
    keyboard();
  }
  function start(group?: Construction, action = "hand") {
    if (blocked) return;
    choose(action);
    focus(group?.anchor.id ?? "");
    previousLock.current ??= api.getAppState().activeTool.locked;
    api.setActiveTool({ type: "custom", customType: toolName, locked: true });
    api.selection.clear();
  }
  function writable(group?: Construction) {
    return (
      !group ||
      group.members.every((e) =>
        editable(e, api.getSceneElementsMapIncludingDeleted()),
      )
    );
  }
  function commit(
    next: Graph,
    plane: Plane,
    group?: Construction,
    id = "",
    pending: string[] = [],
  ) {
    if (!container || blocked) return;
    const result = materialize(
      api,
      container.ownerDocument,
      normalize(next),
      plane,
      group,
    );
    api.updateScene({
      elements: result.elements,
      captureUpdate: CaptureUpdateAction.IMMEDIATELY,
    });
    reset();
    focus(result.anchorId);
    select(id);
    pick(pending);
  }
  function update(change: Partial<NodeSpec> | null) {
    if (!node || !current) return;
    try {
      const g = new Geometry().load(graph);
      if (!change) g.remove(node.id);
      const next = change
        ? {
            ...graph,
            nodes: graph.nodes.map((n) =>
              n === node ? { ...n, ...change } : n,
            ),
          }
        : g.snapshot();
      commit(next, current.plane, current, change ? node.id : "");
    } catch (err) {
      issue(err instanceof Error ? err.message : "请检查构造参数");
    }
  }
  function at(e: MouseEvent) {
    const s = api.getAppState(),
      z = s.zoom.value;
    return {
      x: (e.clientX - s.offsetLeft) / z - s.scrollX,
      y: (e.clientY - s.offsetTop) / z - s.scrollY,
    };
  }
  function pickRadius(e: MouseEvent) {
    const px = "pointerType" in e && e.pointerType === "touch" ? 18 : 11;
    return px / api.getAppState().zoom.value;
  }
  function hit(e: MouseEvent, action: string, p: string[]) {
    return hitTest(groupsOnCanvas, at(e), pickRadius(e), action, p);
  }
  function resolve(e: PointerEvent, stroke?: Gesture, alt = e.altKey) {
    const point = at(e);
    const start = stroke && !parents.length ? stroke.start : undefined;
    const radius = pickRadius(e);
    const first = start
      ? hitTest(groupsOnCanvas, start, radius, mode, [])
      : undefined;
    const hitObject =
      mode === "point" && alt
        ? undefined
        : hitTest(
            groupsOnCanvas,
            point,
            radius,
            mode,
            first ? [first.id] : parents,
          );
    // A small finger movement within one magnet is still a tap.
    if (
      first?.location &&
      hitObject?.location &&
      first.group === hitObject.group &&
      Math.hypot(
        first.location.x - hitObject.location.x,
        first.location.y - hitObject.location.y,
      ) < 1e-7
    )
      return { point, start: undefined, first: undefined, hitObject };
    return { point, start, first, hitObject };
  }
  function previewPoint(e: PointerEvent, stroke?: Gesture, alt = e.altKey) {
    if (!takesPoint(mode, parents.length)) return;
    const { point, start, first, hitObject } = resolve(e, stroke, alt);
    const to = hitObject?.location ?? point;
    const owner = first?.group ?? (parents.length ? current : undefined);
    const group = hitObject?.group ?? owner ?? current;
    const invalid = (owner && owner !== group) || !writable(group);
    if (twoPoints) {
      const parent = parents.length && current ? values.get(parents[0]) : null;
      const from =
        parent && current
          ? toScene(
              current.plane,
              ...project(current.plane.view, parent.x, parent.y),
            )
          : first?.location ?? start;
      if (from) setGuide(invalid ? null : [from.x, from.y, to.x, to.y]);
    }
    if (invalid || (!hitObject?.location && mode !== "point")) {
      setMarker(null);
      return;
    }
    const matched = hitObject?.group.graph.nodes.find(
      (n) => n.id === hitObject.id,
    );
    const crossing = hitObject?.crossing || matched?.type === "intersection";
    const label = matched?.label ? " " + matched.label : "";
    setMarker({
      ...to,
      kind: crossing ? "intersection" : matched ? "existing" : "free",
      text: crossing
        ? matched
          ? "交点" + label
          : "吸附交点"
        : matched
        ? "已有点" + label
        : "自由点",
      touch: e.pointerType === "touch",
    });
  }
  function tap(e: PointerEvent, stroke?: Gesture) {
    const { point, start, first, hitObject } = resolve(e, stroke);
    if (
      (parents.length && hitObject && current !== hitObject.group) ||
      (first && hitObject && first.group !== hitObject.group)
    ) {
      issue("请选择同一组内的对象，或点「重选」开始另一组构造");
      return;
    }
    const group = first?.group ?? hitObject?.group ?? current;
    if (!writable(group)) {
      issue("请先解锁几何图");
      return;
    }
    if (mode === "hand") {
      focus(hitObject?.group.anchor.id ?? "");
      select(hitObject?.id ?? "");
      return;
    }
    const plane = group?.plane ?? {
      ...(start ?? point),
      angle: 0,
      view: home,
      unit: 1 / api.getAppState().zoom.value,
    };
    const input = group?.graph ?? blank();
    const opts = paramSpec ? { [paramSpec[1]]: Number(param) } : {};
    try {
      const head = start
        ? construct(input, mode, [], first, local(plane, start), {})
        : undefined;
      const result = construct(
        head?.graph ?? input,
        mode,
        head?.parents ?? parents,
        hitObject,
        local(plane, point),
        opts,
      );
      if (result.graph !== input)
        commit(result.graph, plane, group, result.id, result.parents);
      else {
        focus(group?.anchor.id ?? "");
        pick(result.parents);
        select(result.id);
      }
      if (mode === "point") {
        const placed = result.graph.nodes.find((n) => n.id === result.id)!;
        const linked = placed.type === "intersection";
        const existing = placed.type !== "point" && !linked;
        setMarker({
          ...(hitObject?.location ?? point),
          placed: true,
          touch: e.pointerType === "touch",
          kind: linked ? "intersection" : existing ? "existing" : "free",
          text:
            (linked ? "交点" : existing ? "已有点" : "自由点") +
            (placed.label ? " " + placed.label : ""),
        });
        cursor.current = e;
      }
    } catch (err) {
      issue(err instanceof Error ? err.message : "请检查构造条件");
      pick([]);
    }
  }

  // Excalidraw owns the interactive canvas, gesture recognizer, viewport and
  // tool switching. Only a click or a single blue-point drag edits the graph.
  function down(e: PointerEvent) {
    if (menu) {
      const t = e.target as Element;
      if (t.closest?.(".rw-geo-tools,.rw-geometry")) return;
      show("");
      if (t.matches?.("canvas.interactive")) {
        e.preventDefault();
        e.stopPropagation();
        keyboard();
      }
      return;
    }
    if (
      blocked ||
      !container ||
      e.button !== 0 ||
      space.current ||
      (e.altKey && !(active && mode === "point")) ||
      e.ctrlKey ||
      e.metaKey ||
      e.shiftKey
    )
      return;
    const el = e.target as HTMLElement;
    if (!el.matches?.("canvas.interactive") || !container.contains(el)) return;
    if (e.pointerType === "touch") {
      fingers.current.add(e.pointerId);
      if (fingers.current.size > 1) {
        cancelDrag();
        return;
      }
    }
    const s = api.getAppState();
    const direct = !active && s.activeTool.type === "selection";
    if (!direct && !active) return;
    if (previewing) return;
    const obj = direct || mode === "hand" ? hit(e, "hand", []) : undefined;
    const group = obj?.group;
    const point = group?.graph.nodes.find(
      (n) => n.id === obj?.id && n.type === "point",
    );
    if (direct) {
      if (
        !point ||
        !writable(group) ||
        s.editingGroupId ||
        s.selectedElementIds[group!.anchor.id]
      )
        return;
      e.preventDefault();
      e.stopPropagation();
      el.setPointerCapture(e.pointerId);
      start(group);
    }
    issue("");
    show("");
    if (point && writable(group)) {
      focus(group!.anchor.id);
      select(point.id);
    }
    moving.current = {
      pid: e.pointerId,
      group,
      node: point,
      start: at(e),
      client: { x: e.clientX, y: e.clientY },
      scroll: { scrollX: s.scrollX, scrollY: s.scrollY },
    };
    if (active && mode !== "hand") {
      cursor.current = e;
      previewPoint(e);
    }
  }
  function move(e: PointerEvent) {
    const m = moving.current;
    if (blocked || !enabled || menu) return;
    if (!m) {
      const el = e.target as Element;
      if (
        previewing ||
        space.current ||
        fingers.current.size ||
        e.buttons ||
        e.pointerType === "touch" ||
        !el.matches?.("canvas.interactive") ||
        !container?.contains(el)
      ) {
        clearAim();
        return;
      }
      if (takesPoint(mode, parents.length)) {
        cursor.current = e;
        previewPoint(e);
      }
      return;
    }
    if (m.pid !== e.pointerId) return;
    const dx = e.clientX - m.client.x,
      dy = e.clientY - m.client.y;
    if (!m.moved && Math.hypot(dx, dy) < (e.pointerType === "touch" ? 6 : 3)) {
      if (takesPoint(mode, parents.length)) {
        cursor.current = e;
        previewPoint(e);
      }
      return;
    }
    m.moved = true;
    if (takesPoint(mode, parents.length)) {
      cursor.current = e;
      previewPoint(e, twoPoints ? m : undefined);
      return;
    }
    if (!m.node || !m.group) {
      if (!m.group && mode === "hand") {
        const z = api.getAppState().zoom.value;
        api.updateScene({
          appState: {
            scrollX: m.scroll.scrollX + dx / z,
            scrollY: m.scroll.scrollY + dy / z,
          },
        });
      }
      return;
    }
    if (!writable(m.group)) return;
    const a = local(m.group.plane, m.start),
      b = local(m.group.plane, at(e));
    const g = new Geometry().load(m.group.graph);
    g.movePoint(m.node.id, m.node.x! + b.x - a.x, m.node.y! + b.y - a.y);
    try {
      m.draft = normalize(g.snapshot());
      render(m.draft);
    } catch {
      issue("超出构造范围");
    }
  }
  function end(e: PointerEvent) {
    fingers.current.delete(e.pointerId);
    const m = moving.current;
    if (!m || m.pid !== e.pointerId) return;
    cancelDrag();
    if (e.type !== "pointerup" || blocked || !isGeometry(api)) return;
    if (m.draft && m.group) {
      try {
        commit(m.draft, m.group.plane, m.group, m.node?.id);
      } catch (err) {
        issue(err instanceof Error ? err.message : "几何图发生变化");
      }
    } else if (m.moved && twoPoints) tap(e, m);
    else if (!m.moved || takesPoint(mode, parents.length)) tap(e);
  }
  function dbl(e: MouseEvent) {
    if (blocked || !(e.target as Element)?.matches?.("canvas.interactive"))
      return;
    if (active) {
      e.preventDefault();
      e.stopPropagation();
      return;
    }
    if (state.activeTool.type !== "selection") return;
    const obj = hit(e, "hand", []);
    const group =
      obj?.group ??
      groupsOnCanvas.find((g) => {
        if (g.anchor.type !== "image" || !state.selectedElementIds[g.anchor.id])
          return false;
        const pos = local(g.plane, at(e)),
          v = g.plane.view;
        return (
          Math.abs(pos.x - v.cx) * v.scale <= 380 &&
          Math.abs(pos.y - v.cy) * v.scale <= 240
        );
      });
    if (group) {
      e.preventDefault();
      e.stopPropagation();
      if (!writable(group)) {
        notice("请先解锁几何图");
        return;
      }
      start(group);
      select(obj?.id ?? "");
    }
  }
  function key(e: KeyboardEvent) {
    if (
      (e.target as Element)?.closest?.("input,textarea,[contenteditable=true]")
    )
      return;
    if (e.code === "Space") {
      space.current = e.type === "keydown";
      if (space.current) clearAim();
    }
    if (
      enabled &&
      !menu &&
      !previewing &&
      e.key === "Alt" &&
      mode === "point" &&
      cursor.current
    ) {
      e.preventDefault();
      previewPoint(cursor.current, undefined, e.type === "keydown");
    }
    if (e.type !== "keydown") return;
    if (menu) {
      if (e.key === "Escape") {
        e.preventDefault();
        e.stopPropagation();
        dismiss();
      }
      return;
    }
    if (!enabled) return;
    if (
      (e.target as Element)?.closest?.(".App-toolbar__extra-tools-dropdown") ||
      container?.querySelector(".App-toolbar__extra-tools-dropdown")
    )
      return;
    if ((e.metaKey || e.ctrlKey) && ["z", "y"].includes(e.key.toLowerCase())) {
      reset();
      return;
    }
    if (e.key === "Escape") {
      e.preventDefault();
      e.stopPropagation();
      if (parents.length || previewing || moving.current) reset();
      else close();
    } else if (
      (e.key === "Delete" || e.key === "Backspace") &&
      node &&
      !previewing
    ) {
      e.preventDefault();
      e.stopPropagation();
      update(null);
    }
  }
  useLayoutEffect(() => {
    live.current = { down, move, end, dbl, key };
    position.current = preview ?? 0;
  });
  useEffect(() => {
    if (!container) return;
    const win = container.ownerDocument.defaultView!;
    const onDown = (e: PointerEvent) => live.current.down(e);
    const onMove = (e: PointerEvent) => live.current.move(e);
    const onEnd = (e: PointerEvent) => live.current.end(e);
    const onKey = (e: KeyboardEvent) => live.current.key(e);
    const onDbl = (e: MouseEvent) => live.current.dbl(e);
    const blur = () => {
      fingers.current.clear();
      space.current = false;
      cancelDrag();
    };
    const leave = () => {
      if (!moving.current) clearAim();
    };
    container.addEventListener("pointerleave", leave);
    container.addEventListener("pointerdown", onDown, true);
    container.addEventListener("dblclick", onDbl, true);
    win.addEventListener("pointermove", onMove, true);
    win.addEventListener("pointerup", onEnd, true);
    win.addEventListener("pointercancel", onEnd, true);
    win.addEventListener("keydown", onKey, true);
    win.addEventListener("keyup", onKey, true);
    win.addEventListener("blur", blur);
    return () => {
      container.removeEventListener("pointerleave", leave);
      container.removeEventListener("pointerdown", onDown, true);
      container.removeEventListener("dblclick", onDbl, true);
      win.removeEventListener("pointermove", onMove, true);
      win.removeEventListener("pointerup", onEnd, true);
      win.removeEventListener("pointercancel", onEnd, true);
      win.removeEventListener("keydown", onKey, true);
      win.removeEventListener("keyup", onKey, true);
      win.removeEventListener("blur", blur);
      if (isGeometry(api))
        api.setActiveTool({
          type: "selection",
          locked: previousLock.current ?? false,
        });
    };
  }, [api, container]);
  useEffect(() => {
    if (!marker?.placed || !container) return;
    const win = container.ownerDocument.defaultView!;
    const timer = win.setTimeout(() => setMarker(null), 1050);
    return () => win.clearTimeout(timer);
  }, [marker, container]);
  useEffect(() => {
    clearAim();
  }, [state.zoom.value, state.scrollX, state.scrollY, mode, menu]);
  useEffect(() => {
    if (!enabled) reset();
  }, [enabled, blocked]);
  useEffect(() => {
    if (parents.some((id) => !values.has(id))) pick([]);
    if (!current && previewing) {
      play(false);
      seek(null);
    }
  }, [current, previewing, values, parents]);

  useEffect(() => {
    if (!playing || !container) {
      return;
    }
    const win = container.ownerDocument.defaultView!;
    let last = win.performance.now();
    let t = position.current;
    let r = 0;
    const tick = (at: number) => {
      t += Math.min(80, at - last) / 940;
      last = at;
      if (t >= steps.length) {
        seek(steps.length);
        play(false);
        return;
      }
      seek(t);
      r = win.requestAnimationFrame(tick);
    };
    r = win.requestAnimationFrame(tick);
    return () => win.cancelAnimationFrame(r);
  }, [playing, steps, container]);

  // Only the transient preview is drawn over the native canvas. It shares the
  // editor's viewport, never accepts input and never changes undo history.
  useLayoutEffect(() => {
    if (!enabled || !current || (!previewing && !draft)) return;
    api.setElementRenderOverrides(
      new Map(current.members.map((e) => [e.id, { opacity: 0 }])),
    );
    return () => api.setElementRenderOverrides(null);
  }, [api, enabled, current, previewing, !!draft]);
  useLayoutEffect(() => {
    const host = ink.current;
    if (!host || !current || !enabled) return;
    const chosen = [selected, ...parents].filter(Boolean);
    const related =
      mode === "hand" && node?.type === "intersection" && !showFrame && !draft
        ? node.parents.filter((id) => {
            const parent = graph.nodes.find((n) => n.id === id);
            return parent && !(parent.hidden ?? parent.auxiliary);
          })
        : [];
    const drawing = showFrame
      ? showFrame.sample(
          (preview ?? 0) - frame,
          host.ownerDocument.defaultView?.matchMedia(
            "(prefers-reduced-motion: reduce)",
          ).matches,
        )
      : {
          parts: draft
            ? undefined
            : new Map([...chosen, ...related].map((id) => [id, 1])),
        };
    const svg = diagram(
      host.ownerDocument,
      draft ?? graph,
      current.plane.view,
      {
        selected: showFrame ? [] : chosen,
        focus: showFrame?.moving ? steps[frame].focus : related,
        coverPoints:
          !showFrame &&
          !draft &&
          (related.length > 0 ||
            chosen.some((id) => {
              const value = values.get(id);
              return value && (value.kind !== "point" || !!value.normalFrom);
            })),
        ...drawing,
        helpers: true,
        infinite: true,
      },
    );
    svg.setAttribute("overflow", "visible");
    host.replaceChildren(svg);
  }, [
    current,
    enabled,
    parents,
    selected,
    graph,
    frame,
    showFrame,
    steps,
    preview,
    draft,
    node,
    mode,
    values,
  ]);
  const p = current?.plane;
  const z = state.zoom.value;
  function dismiss() {
    show("");
    if (!container) return;
    const q =
      source === "extra" ? ".App-toolbar__extra-tools-trigger" : ".rw-geometry";
    container.querySelector<HTMLElement>(q)?.focus({ preventScroll: true });
  }
  function openPalette(where: "extra" | "shortcut") {
    if (blocked) return;
    if (menu && source === where) {
      dismiss();
      return;
    }
    cancelDrag();
    issue("");
    if (previewing) play(false);
    anchor(where);
    show("tools");
  }
  function activate(k: string) {
    if (!writable(current)) {
      notice("请先解锁几何图");
      show("");
      return;
    }
    if (active) choose(k);
    else start(current, k);
  }
  function example(k: string) {
    try {
      const next = sample(k);
      if (!active) start();
      choose("hand");
      commit(next, centered(api, next));
    } catch {
      notice("暂时无法添加示例");
    }
  }
  function selectObject(id: string) {
    if (!id) {
      start(undefined, "point");
      return;
    }
    activate("hand");
    select(id);
  }
  const title = mode === "hand" ? "选择与移动" : types[mode];
  return (
    <>
      <ExtraToolsTunnel.In>
        <DropdownMenu.Item
          icon={<GeometryIcon name="compass" size={18} />}
          className="rw-geo-entry"
          aria-label="几何工具"
          disabled={blocked}
          selected={enabled}
          badge={<GeometryIcon name="next" size={15} />}
          onSelect={() => openPalette("extra")}
        >
          几何工具
        </DropdownMenu.Item>
      </ExtraToolsTunnel.In>
      <button
        type="button"
        className="rw-geometry"
        disabled={blocked}
        data-tool={enabled ? mode : undefined}
        aria-pressed={enabled}
        aria-expanded={!!menu}
        aria-haspopup="dialog"
        aria-label="几何工具"
        title={enabled ? title + " · " + hints[mode] : "几何工具"}
        onClick={() => openPalette("shortcut")}
      >
        <GeometryIcon name={enabled ? mode : "compass"} size={18} />
        <span>{enabled && mode !== "hand" ? title : "几何"}</span>
        <svg
          width="9"
          height="6"
          viewBox="0 0 10 6"
          className="geo-expand"
          aria-hidden="true"
        >
          <path
            d="m1 1 4 4 4-4"
            fill="none"
            stroke="currentColor"
            strokeWidth="1.5"
            strokeLinecap="round"
            strokeLinejoin="round"
          />
        </svg>
      </button>
      {enabled && (
        <button
          type="button"
          className="rw-geo-exit"
          title="退出几何工具 (Esc)"
          aria-label="退出几何工具"
          onClick={close}
        >
          <GeometryIcon name="close" size={15} />
        </button>
      )}
      {menu &&
        container &&
        !blocked &&
        createPortal(
          <GeometryPalette
            container={container}
            source={source}
            page={menu}
            change={show}
            mode={enabled ? mode : ""}
            hints={hints}
            graph={graph}
            selected={selected}
            defined={(id) => !!values.get(id)}
            select={selectObject}
            choose={activate}
            example={example}
            dismiss={dismiss}
            replay={() => {
              if (!active) start(current);
              reset();
              seek(0);
              play(true);
              keyboard();
            }}
          />,
          container,
        )}
      {enabled &&
        container &&
        createPortal(
          <>
            {guide && twoPoints && !previewing && (
              <svg className="rw-geo-guide" aria-hidden="true">
                <g
                  transform={`translate(${state.scrollX * z},${
                    state.scrollY * z
                  }) scale(${z})`}
                  strokeWidth={1.75 / z}
                  strokeDasharray={`${5 / z} ${4 / z}`}
                >
                  {mode === "circle" && (
                    <circle
                      cx={guide[0]}
                      cy={guide[1]}
                      r={Math.hypot(guide[2] - guide[0], guide[3] - guide[1])}
                    />
                  )}
                  <line
                    x1={guide[0]}
                    y1={guide[1]}
                    x2={guide[2]}
                    y2={guide[3]}
                  />
                  <circle
                    cx={guide[2]}
                    cy={guide[3]}
                    r={4 / z}
                    fill="currentColor"
                    stroke="none"
                  />
                </g>
              </svg>
            )}
            {p && (
              <div
                className="rw-geo-ink"
                aria-hidden="true"
                ref={ink}
                style={{
                  left: (p.x + state.scrollX) * z,
                  top: (p.y + state.scrollY) * z,
                  transform: `rotate(${p.angle}rad) scale(${
                    z * p.unit
                  }) translate(-380px,-240px)`,
                }}
              />
            )}
            {marker && !menu && !previewing && (
              <div
                className="rw-geo-snap"
                data-kind={marker.kind}
                data-touch={marker.touch || undefined}
                data-below={
                  (marker.y + state.scrollY) * z < (marker.touch ? 90 : 50) ||
                  undefined
                }
                style={{
                  left: (marker.x + state.scrollX) * z,
                  top: (marker.y + state.scrollY) * z,
                }}
              >
                <span
                  style={{
                    left:
                      Math.min(
                        state.width - 60,
                        Math.max(60, (marker.x + state.scrollX) * z),
                      ) -
                      (marker.x + state.scrollX) * z,
                  }}
                  role="status"
                >
                  {marker.text}
                </span>
              </div>
            )}
            {!menu &&
              (previewing ||
                error ||
                (node && mode === "hand") ||
                paramSpec ||
                parents.length > 0) && (
                <div
                  className="geo-line"
                  role="group"
                  aria-label="当前几何操作"
                  onPointerDown={(e) => e.stopPropagation()}
                  onKeyDown={(e) => {
                    if ((e.target as Element).tagName === "INPUT") {
                      e.stopPropagation();
                      if (e.key === "Escape")
                        (e.target as HTMLInputElement).blur();
                    }
                  }}
                >
                  {previewing ? (
                    <>
                      <span>
                        {frame + 1} / {steps.length} ·{" "}
                        {types[steps[frame]?.type]}
                      </span>
                      <input
                        type="range"
                        aria-label="作图进度"
                        min={0}
                        max={steps.length}
                        step={0.01}
                        value={preview ?? 0}
                        onChange={(e) => {
                          play(false);
                          seek(+e.target.value);
                        }}
                      />
                      <button
                        type="button"
                        onClick={() => {
                          if ((preview ?? 0) >= steps.length) seek(0);
                          play(!playing);
                        }}
                      >
                        <GeometryIcon
                          name={playing ? "pause" : "play"}
                          size={15}
                        />
                        {playing ? "暂停" : "播放"}
                      </button>
                      <button type="button" onClick={reset}>
                        <GeometryIcon name="close" size={15} />
                        退出回放
                      </button>
                    </>
                  ) : error ? (
                    <span className="error" role="status">
                      {error}
                    </span>
                  ) : node && mode === "hand" ? (
                    <>
                      <label>
                        <GeometryIcon name={node.type} size={17} />
                        {node.type === "point"
                          ? "自由点"
                          : types[node.type]}{" "}
                        <input
                          type="text"
                          aria-label="对象名称"
                          key={node.id + node.label}
                          maxLength={36}
                          placeholder="名称"
                          defaultValue={node.label}
                          onBlur={(e) => {
                            if (e.target.value !== node.label) {
                              update({ label: e.target.value });
                            }
                          }}
                          onKeyDown={(e) => {
                            if (e.key === "Enter") {
                              e.currentTarget.blur();
                            }
                          }}
                        />
                      </label>
                      {parameters[node.type] && (
                        <input
                          type="number"
                          aria-label={parameters[node.type][0]}
                          key={node.id + String(node[parameters[node.type][1]])}
                          defaultValue={node[parameters[node.type][1]]}
                          onBlur={(e) => {
                            const k = parameters[node.type][1];
                            if (+e.target.value !== node[k]) {
                              update({ [k]: +e.target.value });
                            }
                          }}
                        />
                      )}
                      <button
                        type="button"
                        onClick={() =>
                          update({ hidden: !node.hidden, auxiliary: false })
                        }
                      >
                        <GeometryIcon
                          name={node.hidden ? "visible" : "hide"}
                          size={16}
                        />
                        {node.hidden ? "显示" : "隐藏"}
                      </button>
                      <button
                        type="button"
                        aria-pressed={!!node.auxiliary}
                        onClick={() =>
                          update({
                            auxiliary: !node.auxiliary,
                            hidden: undefined,
                          })
                        }
                      >
                        <GeometryIcon name="auxiliary" size={16} />
                        辅助
                      </button>

                      <button
                        type="button"
                        title="删除对象及依赖它的构造"
                        onClick={() => update(null)}
                      >
                        <GeometryIcon name="delete" size={16} />
                        删除
                      </button>
                    </>
                  ) : (
                    <>
                      {paramSpec && (
                        <label>
                          <GeometryIcon name={mode} size={17} />
                          {paramSpec[0]}{" "}
                          <input
                            type="number"
                            aria-label={paramSpec[0]}
                            value={param}
                            onChange={(e) => number(e.target.value)}
                          />
                        </label>
                      )}
                      <span role="status">
                        {mode === "hand" && !current
                          ? "选几何工具，在画布上直接作图"
                          : hints[mode]}
                      </span>
                      {parents.length > 0 && (
                        <button type="button" onClick={() => pick([])}>
                          <GeometryIcon name="reset" size={16} />
                          重选 {parents.length}/{parentCount(mode)}
                        </button>
                      )}
                    </>
                  )}
                </div>
              )}
          </>,
          container,
        )}
    </>
  );
}
