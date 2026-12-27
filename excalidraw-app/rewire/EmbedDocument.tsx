import { get, set } from "idb-keyval";
import { memo, useEffect, useRef, useState } from "react";

import { allowProgram, wasOpened } from "./embed";

import type { Content } from "./embed";

// The sandbox receives no editor state, storage handles or privileged commands.
// Its only replies are exit, loading a locally chosen model, and a camera pose.
const policy =
  "default-src 'none'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; img-src data: blob:; media-src data: blob:; font-src data:; connect-src blob: data:; base-uri 'none'; form-action 'none'; frame-src 'none'; object-src 'none'";

const header = `<!doctype html><html lang="zh"><head><meta charset="utf-8">
<meta http-equiv="Content-Security-Policy" content="${policy}">
<meta name="referrer" content="no-referrer">
<style>html,body{margin:0;width:100%;height:100%;font-family:system-ui,sans-serif}
body{background:white}#rw-view{width:100%;height:100%;display:block;touch-action:none}</style>
<script>
addEventListener("keydown",e=>{if(e.key==="Escape"){e.preventDefault();parent.postMessage({rewire:"exit"},"*")}},true)
</script>`;

const validPose = (v: unknown): v is number[] =>
  Array.isArray(v) &&
  v.length === 3 &&
  v.every((n) => Number.isFinite(n) && Math.abs(n) <= 12) &&
  Math.hypot(...v) > 0.001;

async function sourceDocument(content: Content, id: string) {
  if (content.kind === "html") {
    return header + content.source;
  }
  const [viewer, pose] = await Promise.all([
    import("virtual:rewire-viewer"),
    get(`rewire.pose.${id}`).catch(() => undefined),
  ]);
  const setup =
    content.kind === "glb"
      ? `
    addEventListener("message",event=>{
      if(event.source===parent && event.data instanceof ArrayBuffer){
        window.__rwViewer.loadModel(event.data).catch(showError);
      }
    });
    parent.postMessage({rewire:"model"},"*");
  `
      : `
    (({THREE,root,scene,controls,camera,renderer,animate,makeEarth,fit})=>{
      ${content.source}
    })(window.__rwViewer);
    window.__rwViewer.fit();
  `;
  return `${header}<style>body{overflow:hidden;background:radial-gradient(ellipse at center,#fefefe,#e1e5f0);color:#494761}p{padding:1rem;font-size:14px}</style></head>
  <body><canvas id="rw-view"></canvas>
  <script>
  function showError(){
    const p=document.createElement("p");
    p.textContent="无法显示 3D 内容，请检查模型、程序或浏览器的 WebGL 支持。";
    document.body.style.background="#f5f4fb";
    document.body.replaceChildren(p);
  }
  window.__rwPose=${validPose(pose) ? JSON.stringify(pose) : "null"};
  addEventListener("error",event=>{if(event.filename==="about:srcdoc"){showError();}});
  </script>
  <script>try {${viewer.default.replace(
    /<\/script/gi,
    "<\\/script",
  )}\n} catch(error){showError();}</script>
  <script>try {${setup.replace(
    /<\/script/gi,
    "<\\/script",
  )}\n} catch(error){showError();}</script></body></html>`;
}

export const EmbedDocument = memo(
  ({
    content,
    id,
    active,
    onExit,
  }: {
    content: Content;
    id: string;
    active: boolean;
    onExit: () => void;
  }) => {
    const frame = useRef<HTMLIFrameElement>(null);
    const [source, setSource] = useState("");
    const [error, setError] = useState("");
    const [enabled, setEnabled] = useState<Content | null>(null);
    const [untrusted, setUntrusted] = useState(false);
    const remote = content.kind === "url";

    useEffect(() => {
      let cancelled = false;
      setEnabled(null);
      setUntrusted(false);
      if (!remote) {
        void wasOpened(content).then((known) => {
          if (!cancelled) {
            if (known) {
              setEnabled(content);
            } else {
              setUntrusted(true);
            }
          }
        });
      }
      return () => {
        cancelled = true;
      };
    }, [content, remote]);

    useEffect(() => {
      let cancelled = false;
      setSource("");
      setError("");
      if (!remote && enabled === content) {
        sourceDocument(content, id)
          .then((html) => {
            if (!cancelled) {
              setSource(html);
            }
          })
          .catch(() => {
            if (!cancelled) {
              setError("无法加载，请刷新后重试");
            }
          });
      }
      return () => {
        cancelled = true;
      };
    }, [id, content, remote, enabled]);

    useEffect(() => {
      if (active && enabled !== content) {
        allowProgram(content);
        setEnabled(content);
        setUntrusted(false);
      }
    }, [active, enabled, content]);

    useEffect(() => {
      const el = frame.current;
      const win = el?.ownerDocument.defaultView;
      if (!win || !el || remote) {
        return;
      }
      let cancelled = false;
      const receive = async (event: MessageEvent) => {
        if (event.source !== el.contentWindow || event.origin !== "null") {
          return;
        }
        const message = event.data;
        if (message?.rewire === "exit" && active) {
          onExit();
        }
        if (content.kind === "html") {
          return;
        }
        if (message?.rewire === "pose" && validPose(message.pose)) {
          void set(`rewire.pose.${id}`, message.pose).catch(() => {});
        }
        if (message?.rewire === "model" && content.kind === "glb") {
          const data = await get<ArrayBuffer>(
            `rewire.glb.${content.source}`,
          ).catch(() => undefined);
          if (cancelled) {
            return;
          }
          if (!data) {
            setError("这台设备上没有模型文件，请重新选择 GLB");
            return;
          }
          el.contentWindow?.postMessage(data, "*", [data]);
        }
      };
      win.addEventListener("message", receive);
      return () => {
        cancelled = true;
        win.removeEventListener("message", receive);
      };
    }, [active, content, id, onExit, remote, source]);

    if (error) {
      return <div className="rw-placeholder">{error}</div>;
    }
    if (!remote && enabled !== content && untrusted) {
      return (
        <div className="rw-placeholder">
          <strong>外部嵌入内容</strong>
          <small>确认来源可信后，双击运行</small>
        </div>
      );
    }
    if (remote && enabled !== content) {
      return (
        <div className="rw-placeholder">
          <strong>{new URL(content.source).hostname}</strong>
          <small>双击加载网页</small>
        </div>
      );
    }
    if (!remote && !source) {
      return <div className="rw-placeholder">载入中…</div>;
    }
    return (
      <iframe
        ref={frame}
        tabIndex={active ? 0 : -1}
        title={content.title || "嵌入内容"}
        referrerPolicy="no-referrer"
        sandbox="allow-scripts"
        src={remote ? content.source : undefined}
        srcDoc={remote ? undefined : source || undefined}
      />
    );
  },
);
