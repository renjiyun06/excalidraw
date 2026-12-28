import { useCallback, useEffect, useRef, useState } from "react";

import {
  useExcalidrawAppState,
  useExcalidrawContainer,
  useExcalidrawElements,
} from "@excalidraw/excalidraw/components/App.context";
import { Island } from "@excalidraw/excalidraw/components/Island";
import { EmbedIcon, codeIcon } from "@excalidraw/excalidraw/components/icons";

import type { ExcalidrawImperativeAPI as API } from "@excalidraw/excalidraw/types";

import { EmbedDialog } from "./EmbedDialog";
import { EmbedDocument } from "./EmbedDocument";
import {
  canEmbed,
  getContent,
  replaceContent,
  usesSketchBounds,
} from "./embed";
import { aperture, clipStyle } from "./embedGeometry";
import { isSketchFrame, sketchRegion } from "./sketch";
import "./EmbedLayer.scss";

export function EmbedLayer({
  api,
  locked,
  notice,
}: {
  api: API;
  locked: boolean;
  notice: (msg: string) => void;
}) {
  const { container } = useExcalidrawContainer();
  const elements = useExcalidrawElements();
  const state = useExcalidrawAppState();
  const [active, setActive] = useState("");
  const [editing, setEditing] = useState<string | string[] | null>(null);
  const layer = useRef<HTMLDivElement>(null);
  const consumedTap = useRef<EventTarget | null>(null);
  const selectedIds = Object.keys(state.selectedElementIds);
  const map = api.getSceneElementsMapIncludingDeleted();
  const selected =
    selectedIds.length === 1
      ? map.get(selectedIds[0])
      : selectedIds
          .map((id) => map.get(id))
          .find(
            (el) =>
              el &&
              isSketchFrame(el) &&
              el.groupIds.length &&
              selectedIds.every((id) =>
                map.get(id)?.groupIds.includes(el.groupIds[0]),
              ),
          );
  const chosen = selected && canEmbed(selected, map) ? selected : null;
  const sketch =
    !chosen && selectedIds.length > 1 && sketchRegion(selectedIds, map);
  const editTarget = typeof editing === "string" ? map.get(editing) : null;
  const activeTarget = map.get(active);
  const exit = useCallback(() => {
    setActive("");
    container?.focus({ preventScroll: true });
  }, [container]);
  const disabled = !!(
    locked ||
    state.editingTextElement ||
    state.openDialog ||
    state.viewModeEnabled
  );
  const inUse = !!(activeTarget && getContent(activeTarget) && !disabled);
  useEffect(() => {
    if (active && !inUse) {
      exit();
    }
    if (disabled && editing) {
      setEditing(null);
    }
  }, [active, inUse, exit, disabled, editing]);

  useEffect(() => {
    if (!container || disabled || editing) {
      return;
    }
    const doc = container.ownerDocument;
    const escape = (event: KeyboardEvent) => {
      if (active && event.key === "Escape") {
        event.preventDefault();
        event.stopPropagation();
        exit();
      }
    };
    const outside = (event: PointerEvent) => {
      if (active && !layer.current?.contains(event.target as Node)) {
        exit();
      }
    };
    // Let the drawing tools keep their normal pointer events. Only the
    // selection tool's double click (or a double tap) enters a live document.
    const hit = (event: MouseEvent) => {
      const canvas = event.target as HTMLElement;
      const s = api.getAppState();
      if (
        !canvas.matches("canvas.interactive") ||
        !["selection", "lasso", "hand"].includes(s.activeTool.type)
      ) {
        return;
      }
      const boxes =
        layer.current?.querySelectorAll<HTMLElement>(".rw-window") ?? [];
      for (let i = boxes.length - 1; i >= 0; i--) {
        const node = boxes[i];
        const item = api
          .getSceneElementsMapIncludingDeleted()
          .get(node.dataset.element!);
        if (!item) {
          continue;
        }
        const rect = node.getBoundingClientRect();
        const dx = event.clientX - rect.left - rect.width / 2;
        const dy = event.clientY - rect.top - rect.height / 2;
        const c = Math.cos(item.angle);
        const sin = Math.sin(item.angle);
        const w = Number(node.dataset.width);
        const h = Number(node.dataset.height);
        const u = (dx * c + dy * sin) / w + 0.5;
        const v = (dy * c - dx * sin) / h + 0.5;
        if (u < 0 || u > 1 || v < 0 || v > 1) {
          continue;
        }
        const box = aperture(item, api.getSceneElementsMapIncludingDeleted());
        if (!box || (box.ellipse && Math.hypot(u - 0.5, v - 0.5) > 0.5)) {
          continue;
        }
        if (box.polygon) {
          let inside = false;
          const path = box.polygon;
          path.forEach(([x, y], idx) => {
            const [bx, by] = path[(idx + 1) % path.length];
            const crosses = y > v ? by <= v : by > v;
            if (crosses && u < ((bx - x) * (v - y)) / (by - y) + x) {
              inside = !inside;
            }
          });
          if (!inside) {
            continue;
          }
        }
        event.preventDefault();
        event.stopPropagation();
        if (event.type === "pointerdown") {
          consumedTap.current = event.target;
        }
        setActive(item.id);
        return;
      }
    };
    let tap = { at: 0, x: 0, y: 0 };
    const touch = (event: PointerEvent) => {
      if (event.pointerType !== "touch") {
        return;
      }
      if (
        event.isPrimary &&
        event.timeStamp - tap.at < 340 &&
        Math.hypot(tap.x - event.clientX, tap.y - event.clientY) < 24
      ) {
        tap.at = 0;
        hit(event);
      } else {
        tap = { at: event.timeStamp, x: event.clientX, y: event.clientY };
      }
    };
    // Excalidraw also handles touchstart to insert text on a double tap.
    // Consume only the second tap that already opened this document.
    const touchStart = (event: TouchEvent) => {
      if (consumedTap.current === event.target) {
        event.preventDefault();
        event.stopPropagation();
      }
      consumedTap.current = null;
    };
    container.addEventListener("touchstart", touchStart, {
      capture: true,
      passive: false,
    });
    doc.addEventListener("keydown", escape, true);
    doc.addEventListener("pointerdown", outside, true);
    container.addEventListener("dblclick", hit, true);
    container.addEventListener("pointerdown", touch, true);
    return () => {
      container.removeEventListener("touchstart", touchStart, true);
      doc.removeEventListener("keydown", escape, true);
      doc.removeEventListener("pointerdown", outside, true);
      container.removeEventListener("dblclick", hit, true);
      container.removeEventListener("pointerdown", touch, true);
    };
  }, [container, api, active, disabled, editing, exit]);

  const scale = state.zoom.value;
  const panes = elements.map((el) => {
    const content = getContent(el);
    if (!content || !el.opacity) {
      return null;
    }
    const box = aperture(el, map);
    if (!box) {
      return null;
    }
    const { width, height, x, y, angle } = box;
    const left = (x + state.scrollX) * scale;
    const top = (y + state.scrollY) * scale;
    const radius = ((width + height) * scale) / 2 + 192;
    const onScreen =
      left + radius > 0 &&
      left - radius < state.width &&
      top + radius > 0 &&
      top - radius < state.height;
    if (!onScreen) {
      return null;
    }
    const interactive = inUse && el.id === active;
    const ratio = Math.min(
      4,
      Math.max(260 / width, 154 / height, 1),
      2048 / Math.max(width, height),
    );
    return (
      <div
        key={el.id}
        data-element={el.id}
        data-width={width * scale}
        data-height={height * scale}
        className={`rw-window${interactive ? " rw-interacting" : ""}`}
        inert={!interactive}
        style={{
          left,
          top,
          width: width * ratio,
          height: height * ratio,
          transform: `translate(-50%, -50%) rotate(${angle}rad) scale(${
            scale / ratio
          })`,
          clipPath: clipStyle(box),
          opacity: el.opacity / 100,
        }}
      >
        <EmbedDocument
          content={content}
          id={el.id}
          active={interactive}
          onExit={exit}
        />
      </div>
    );
  });

  const target = inUse ? activeTarget : chosen;
  const content = target && getContent(target);
  return (
    <div className="rw-embed-layer" ref={layer}>
      {panes}
      {!disabled && !editing && (target || sketch) && (
        <div className="rw-context" onKeyDown={(e) => e.stopPropagation()}>
          <Island padding={1}>
            {inUse ? (
              <button className="rw-leave" type="button" onClick={exit}>
                退出交互 <kbd>Esc</kbd>
              </button>
            ) : (
              <>
                {target && content && (
                  <button type="button" onClick={() => setActive(target.id)}>
                    {EmbedIcon}进入交互
                  </button>
                )}
                <button
                  type="button"
                  onClick={() => setEditing(target ? target.id : selectedIds)}
                >
                  {content ? codeIcon : EmbedIcon}
                  {content ? "编辑内容" : "嵌入内容"}
                </button>
              </>
            )}
          </Island>
        </div>
      )}
      {editing && (editTarget || Array.isArray(editing)) && !disabled && (
        <EmbedDialog
          current={editTarget ? getContent(editTarget) : null}
          byBounds={!editTarget || usesSketchBounds(editTarget)}
          close={() => setEditing(null)}
          apply={(value) => {
            const msg = replaceContent(api, editing, value);
            notice(msg);
          }}
        />
      )}
    </div>
  );
}
