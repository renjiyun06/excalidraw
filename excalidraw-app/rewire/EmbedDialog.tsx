import { set } from "idb-keyval";
import { useRef, useState } from "react";

import { Dialog } from "@excalidraw/excalidraw/components/Dialog";
import { FilledButton } from "@excalidraw/excalidraw/components/FilledButton";
import {
  codeIcon,
  EmbedIcon,
  TrashIcon,
} from "@excalidraw/excalidraw/components/icons";

import { randomHex } from "./api";
import { webURL } from "./embed";

import type { Content } from "./embed";

const earth = "makeEarth({ equator: false, spin: 0.055 });";
const sample = `<style>
body{display:grid;place-content:center;text-align:center;gap:14px;background:#f1f0ff;color:#3a3460;font:500 19px system-ui}
output{font-size:64px;font-weight:700;font-variant-numeric:tabular-nums}
button{width:72px;border:0;padding:9px;color:white;background:#6057d9;border-radius:10px;font-size:24px;cursor:pointer}
</style>
<div>计数器</div><output id="n">0</output>
<div><button onclick="n.value--">−</button> <button onclick="n.value++">+</button></div>`;
const kinds = [
  ["url", "网址"],
  ["html", "HTML"],
  ["three", "3D 场景"],
  ["glb", "GLB 模型"],
] as const;

export function EmbedDialog({
  current,
  byBounds,
  close,
  apply,
}: {
  current: Content | null;
  byBounds: boolean;
  close: () => void;
  apply: (data: Content | null) => void;
}) {
  const [kind, setKind] = useState<Content["kind"]>(current?.kind ?? "url");
  const [texts, setTexts] = useState<Record<Content["kind"], string>>({
    url: "",
    html: "",
    three: earth,
    glb: "",
    ...(current ? { [current.kind]: current.source } : {}),
  });
  const [fileName, setFileName] = useState(
    current?.kind === "glb" ? current.title : "",
  );
  const [fit, setFit] = useState(current?.fit ?? "inside");
  const [error, setError] = useState("");
  const [loading, setLoading] = useState(false);
  const input = useRef<HTMLInputElement>(null);
  const change = (source: string) => {
    setTexts((prev) => ({ ...prev, [kind]: source }));
    setError("");
  };
  const submit = (remove = false) => {
    try {
      const source = texts[kind].trim();
      if (!remove && kind === "url" && !webURL(source)) {
        throw new Error("请输入以 https:// 或 http:// 开头的完整网址");
      }
      if (!remove && !source) {
        throw new Error(kind === "glb" ? "请选择模型文件" : "请先填写内容");
      }
      if (remove) {
        apply(null);
        close();
        return;
      }
      const title =
        kind === "glb"
          ? fileName
          : kind === "url"
          ? new URL(source).hostname
          : kind === "three"
          ? "3D 场景"
          : "交互网页";
      apply({ kind, source, fit, title: title.slice(0, 160) });
      close();
    } catch (e) {
      setError(e instanceof Error ? e.message : "无法放入当前外框");
    }
  };
  const loadFile = async (file: File) => {
    const win = input.current!.ownerDocument.defaultView!;
    setLoading(true);
    setError("");
    try {
      if (kind === "glb") {
        if (file.size > 32 * 1024 * 1024) {
          throw new Error("请选择 32 MB 以内的 GLB 模型");
        }
        const bytes = await file.arrayBuffer();
        const header = new DataView(bytes);
        if (
          bytes.byteLength < 20 ||
          header.getUint32(0, true) !== 0x46546c67 ||
          header.getUint32(4, true) !== 2 ||
          header.getUint32(8, true) !== bytes.byteLength
        ) {
          throw new Error("请选择有效的 GLB 2.0 模型");
        }
        const key = randomHex(win, 16);
        await set(`rewire.glb.${key}`, bytes);
        setFileName(file.name);
        change(key);
      } else {
        if (file.size > 131072) {
          throw new Error("请选择 128 KB 以内的 HTML 文件");
        }
        change(await file.text());
      }
    } catch (e) {
      setError(e instanceof Error ? e.message : "未能读取文件");
    } finally {
      setLoading(false);
    }
  };
  return (
    <Dialog
      title={current ? "编辑框内内容" : "嵌入内容"}
      size={536}
      onCloseRequest={close}
      showCloseButton
    >
      <div
        className="rw-compose"
        onKeyDown={(e) => {
          if (e.key !== "Escape") {
            e.stopPropagation();
          }
        }}
      >
        <div className="rw-tabs" role="group" aria-label="内容类型">
          {kinds.map(([value, label]) => (
            <button
              type="button"
              key={value}
              disabled={loading}
              aria-pressed={value === kind}
              onClick={() => {
                if (kind !== value) {
                  setKind(value);
                  setFit(
                    value === current?.kind
                      ? current.fit
                      : value === "three" || value === "glb"
                      ? "mask"
                      : "inside",
                  );
                  setError("");
                }
              }}
            >
              {label}
            </button>
          ))}
        </div>
        {kind === "url" ? (
          <>
            <input
              className="rw-field"
              type="url"
              aria-label="网页地址"
              placeholder="https://…"
              value={texts.url}
              onChange={(e) => change(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === "Enter") {
                  submit();
                }
              }}
            />
            <small>
              双击后加载。仅支持允许嵌入的网页，登录和第三方资源可能受限。
            </small>
          </>
        ) : (
          <>
            {(kind === "html" || kind === "glb") && (
              <input
                hidden
                ref={input}
                type="file"
                accept={kind === "glb" ? ".glb" : ".html,.htm"}
                onChange={(e) => {
                  const file = e.target.files?.[0];
                  if (file) {
                    void loadFile(file);
                  }
                  e.target.value = "";
                }}
              />
            )}
            {kind === "glb" ? (
              <>
                <button
                  type="button"
                  className="rw-file"
                  disabled={loading}
                  onClick={() => input.current?.click()}
                >
                  {EmbedIcon}
                  <strong>{fileName || "选择 GLB 模型"}</strong>
                  <small>
                    {loading ? "读取中…" : "资源内嵌的 GLB 2.0 · 最大 32 MB"}
                  </small>
                </button>
                <small>
                  模型保存在当前浏览器。换设备或浏览器后需要重新选择文件。
                </small>
              </>
            ) : (
              <>
                <div className="rw-code-actions">
                  {codeIcon}
                  <span>{kind === "three" ? "Three.js" : "独立网页"}</span>
                  {kind === "html" ? (
                    <>
                      <button
                        type="button"
                        onClick={() => input.current?.click()}
                      >
                        打开 HTML
                      </button>
                      <button type="button" onClick={() => change(sample)}>
                        计数器示例
                      </button>
                    </>
                  ) : (
                    <>
                      <button type="button" onClick={() => change(earth)}>
                        地球
                      </button>
                      <button
                        type="button"
                        onClick={() => change(earth.replace("false", "true"))}
                      >
                        显示赤道
                      </button>
                    </>
                  )}
                </div>
                <textarea
                  className="rw-field"
                  aria-label={kind === "html" ? "HTML 源码" : "3D 场景代码"}
                  value={texts[kind]}
                  spellCheck={false}
                  placeholder="<h1>你好，画板</h1>"
                  onChange={(e) => change(e.target.value)}
                />
                <small>
                  {kind === "three"
                    ? "内置 THREE、root、scene、camera、controls 和 animate。拖动旋转，滚轮缩放。"
                    : "可包含内联 CSS 和 JavaScript。仅放入可信内容，外部资源加载受限。"}
                </small>
              </>
            )}
          </>
        )}
        {byBounds ? (
          <small>按笔迹占据的矩形范围放置，保留原线条。</small>
        ) : (
          <label className="rw-fit">
            <input
              type="checkbox"
              checked={fit === "mask"}
              onChange={(e) => setFit(e.target.checked ? "mask" : "inside")}
            />
            沿外框轮廓裁剪
          </label>
        )}
        {error && <div role="alert">{error}</div>}
        <div className="rw-compose-actions">
          {current && (
            <button
              type="button"
              className="rw-remove"
              onClick={() => submit(true)}
            >
              {TrashIcon}移除内容
            </button>
          )}
          <FilledButton label="取消" variant="outlined" onClick={close} />
          <FilledButton
            label={current ? "更新内容" : "放入框内"}
            disabled={loading}
            onClick={() => submit()}
          />
        </div>
      </div>
    </Dialog>
  );
}
