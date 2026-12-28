import { useLayoutEffect, useRef } from "react";
import type { KeyboardEvent } from "react";

import { GeometryIcon } from "./GeometryIcon";
import { types } from "./model";
import type { Graph } from "./chord-geometry.mjs";

export type Page = "tools" | "examples" | "objects";
const categories = [
  {
    label: "作图",
    tools: [
      "point",
      "segment",
      "line",
      "circle",
      "arc",
      "compass",
      "midpoint",
      "intersection",
      "extension",
      "parallel",
      "perpendicular",
      "foot",
    ],
  },
  {
    label: "变换",
    tools: ["rotation", "translation", "reflection", "dilation"],
  },
  {
    label: "测量与标记",
    tools: [
      "length",
      "angle",
      "ratio",
      "rightAngle",
      "equalAngles",
      "ticks",
      "arrows",
    ],
  },
];
const examples = [
  ["triangle", "三角形的高"],
  ["bisector", "垂直平分线"],
  ["mid", "中位线"],
];
export function GeometryPalette({
  container,
  source,
  page,
  change,
  mode,
  hints,
  choose,
  dismiss,
  graph,
  defined,
  selected,
  select,
  example,
  replay,
}: {
  container: HTMLElement;
  source: "extra" | "shortcut";
  page: Page;
  change: (p: Page) => void;
  mode: string;
  hints: Record<string, string>;
  choose: (k: string) => void;
  dismiss: () => void;
  graph: Graph;
  defined: (id: string) => boolean;
  selected: string;
  select: (id: string) => void;
  example: (k: string) => void;
  replay: () => void;
}) {
  const host = useRef<HTMLDivElement>(null);
  // Anchor to the actual trigger. A single surface can flip vertically, and
  // a phone uses its available width even when the toolbar has moved.
  useLayoutEffect(() => {
    const el = host.current!;
    const win = el.ownerDocument.defaultView!;
    const place = () => {
      const box = container.getBoundingClientRect();
      const anchor = Array.from(
        container.querySelectorAll<HTMLElement>(
          source === "extra"
            ? ".App-toolbar__extra-tools-trigger"
            : ".rw-geometry",
        ),
      ).find((b) => b.offsetWidth > 0);
      const rect = anchor?.getBoundingClientRect() ?? box;
      const up = rect.top - box.top > box.height / 2;
      const top = rect.bottom - box.top + 9;
      const bottom = box.bottom - rect.top + 9;
      const gap = 10;
      const x =
        source === "extra"
          ? rect.right - box.left - (up ? el.offsetWidth : 50)
          : rect.left - box.left + (rect.width - el.offsetWidth) / 2;
      const room = box.height - (up ? bottom : top) - gap;
      el.style.left =
        Math.max(gap, Math.min(x, box.width - el.offsetWidth - gap)) + "px";
      el.style.maxHeight = Math.max(120, room) + "px";
      el.style.top = up ? "auto" : top + "px";
      el.style.bottom = up ? bottom + "px" : "auto";
    };
    place();
    const ro = new win.ResizeObserver(place);
    ro.observe(container);
    const active = el.querySelector<HTMLElement>('[aria-pressed="true"]');
    (active ?? el).focus({ preventScroll: true });
    if (active && active.offsetTop + active.offsetHeight > el.clientHeight)
      active.scrollIntoView({ block: "nearest" });
    return () => ro.disconnect();
  }, [source, page, container]);
  const go = (e: KeyboardEvent<HTMLDivElement>) => {
    e.stopPropagation();
    const list = Array.from(
      e.currentTarget.querySelectorAll<HTMLButtonElement>(
        "button:not(:disabled)",
      ),
    );
    const focus = list.indexOf(e.target as HTMLButtonElement);
    if (e.key === "ArrowUp" || e.key === "ArrowDown") {
      e.preventDefault();
      const cur = list[focus];
      if (!cur) {
        (
          e.currentTarget.querySelector<HTMLButtonElement>(
            '[data-key="point"]',
          ) ?? list[0]
        )?.focus();
        return;
      }
      const dir = e.key === "ArrowDown" ? 1 : -1;
      const center = (b: HTMLButtonElement) => b.offsetLeft + b.offsetWidth / 2;
      const row = list.filter((b) => dir * (b.offsetTop - cur.offsetTop) > 8);
      row.sort(
        (a, b) =>
          dir * (a.offsetTop - b.offsetTop) ||
          Math.abs(center(a) - center(cur)) - Math.abs(center(b) - center(cur)),
      );
      row[0]?.focus();
      return;
    }
    const delta: Record<string, number> = {
      ArrowLeft: -1,
      ArrowRight: 1,
      Home: -focus,
      End: list.length - focus - 1,
    };
    if (Object.hasOwn(delta, e.key)) {
      e.preventDefault();
      list[
        Math.max(0, Math.min(list.length - 1, focus + delta[e.key]))
      ]?.focus();
    } else if (
      e.key === "Tab" &&
      ((focus <= 0 && e.shiftKey) || (focus === list.length - 1 && !e.shiftKey))
    ) {
      e.preventDefault();
      list[e.shiftKey ? list.length - 1 : 0]?.focus();
    }
  };
  const tools = page === "tools";
  const name = tools
    ? "几何工具"
    : page === "examples"
    ? "几何示例"
    : "几何对象";
  return (
    <div
      ref={host}
      tabIndex={-1}
      role="dialog"
      aria-label={name}
      className="rw-geo-tools"
      data-page={page}
      onPointerDown={(e) => e.stopPropagation()}
      onWheel={(e) => e.stopPropagation()}
      onKeyDown={go}
    >
      <header>
        {!tools && (
          <button
            type="button"
            className="geo-square"
            aria-label="返回几何工具"
            onClick={() => change("tools")}
          >
            <GeometryIcon name="back" size={17} />
          </button>
        )}
        <strong>{name}</strong>
        {tools && (
          <button
            type="button"
            className="geo-hand"
            aria-label="选择与移动"
            title={hints.hand}
            aria-pressed={mode === "hand"}
            onClick={() => choose("hand")}
          >
            <GeometryIcon name="hand" size={16} />
            选择与移动
          </button>
        )}
        <button
          type="button"
          className="geo-square"
          aria-label="收起几何工具"
          title="收起 (Esc)"
          onClick={dismiss}
        >
          <GeometryIcon name="close" size={16} />
        </button>
      </header>
      {tools ? (
        <>
          {categories.map(({ label, tools: keys }) => (
            <section key={label} aria-label={label}>
              <h4>{label}</h4>
              <div className="geo-grid">
                {keys.map((k) => (
                  <button
                    key={k}
                    aria-label={types[k]}
                    type="button"
                    title={hints[k]}
                    aria-pressed={mode === k}
                    data-key={k}
                    onClick={() => choose(k)}
                  >
                    <GeometryIcon name={k} size={22} />
                    <span>{types[k]}</span>
                  </button>
                ))}
              </div>
            </section>
          ))}
          <footer>
            <button type="button" onClick={() => change("examples")}>
              <GeometryIcon name="examples" size={17} />
              示例
            </button>
            <button
              type="button"
              aria-label="几何对象"
              onClick={() => change("objects")}
            >
              <GeometryIcon name="objects" size={17} />
              对象
            </button>
            <button
              type="button"
              disabled={!graph.nodes.length}
              title={
                graph.nodes.length ? "回放作图过程" : "请先选择一组几何图形"
              }
              onClick={replay}
            >
              <GeometryIcon name="play" size={16} />
              作图过程
            </button>
          </footer>
        </>
      ) : page === "examples" ? (
        <div className="geo-choices">
          {examples.map(([key, title]) => (
            <button type="button" key={key} onClick={() => example(key)}>
              <GeometryIcon name={key} size={25} />
              {title}
              <GeometryIcon name="add" size={16} />
            </button>
          ))}
        </div>
      ) : (
        <div className="geo-choices">
          <button type="button" onClick={() => select("")}>
            <GeometryIcon name="add" />
            新建一组
          </button>
          {graph.nodes.map((n) => (
            <button
              type="button"
              key={n.id}
              aria-pressed={n.id === selected}
              onClick={() => select(n.id)}
            >
              <GeometryIcon name={n.type} />
              <span>
                {types[n.type]} {n.label}{" "}
                {n.hidden ? "（已隐藏）" : !defined(n.id) ? "（未定义）" : ""}
              </span>
              <small>{n.id}</small>
            </button>
          ))}
        </div>
      )}
    </div>
  );
}
