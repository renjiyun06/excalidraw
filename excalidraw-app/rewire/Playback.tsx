import {
  useEffect,
  useLayoutEffect,
  useCallback,
  useMemo,
  useRef,
  useState,
} from "react";
import { createPortal } from "react-dom";

import { arrayToMap } from "@excalidraw/common";
import { getCommonBounds, getElementAbsoluteCoords } from "@excalidraw/element";
import {
  useExcalidrawAppState,
  useExcalidrawContainer,
  useExcalidrawElements,
} from "@excalidraw/excalidraw/components/App.context";
import { CloseIcon } from "@excalidraw/excalidraw/components/icons";

import type { ExcalidrawElement } from "@excalidraw/element/types";

import { explain } from "./api";
import "./Playback.scss";

import { Stage } from "./Stage";
import { readTake } from "./lesson";

import type { Step, Take, Recording } from "./lesson";
type Choice = {
  turn: string;
  element: string;
  board: string;
  automatic?: boolean;
  sync?: Arrival["sync"];
};
type Phase = "loading" | "playing" | "paused" | "ended" | "error";

const turnOf = (el: ExcalidrawElement) => {
  const id = el.customData?.rewireEmbedTurn || el.customData?.rewireTurn;
  return typeof id === "string" && /^[0-9a-f]{32}$/.test(id) ? id : "";
};

function mark(name: "play" | "pause" | "back" | "forward" | "restart") {
  const paths = {
    play: "M6 4L20 12L6 20Z",
    pause: "M7 5V19M17 5V19",
    back: "M5 5V19M19 5L9 12L19 19Z",
    forward: "M19 5V19M5 5L15 12L5 19Z",
    restart: "M4 10a8 8 0 1 1 2 7M4 4v6h6",
  };
  return (
    <svg
      width="16"
      height="16"
      viewBox="0 0 24 24"
      fill={name === "play" ? "currentColor" : "none"}
      stroke="currentColor"
      strokeWidth={name === "pause" ? 3 : 2}
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
    >
      <path d={paths[name]} />
    </svg>
  );
}

const clock = (seconds: number) =>
  `${Math.floor(seconds / 60)}:${String(Math.floor(seconds % 60)).padStart(
    2,
    "0",
  )}`;

// Speech is timed per step. Prefer a pause near an even split, keeping short
// steps intact and leaving room for two lines on a narrow screen.
function subtitleCues(caption: string) {
  const chars = Array.from(caption.trim().replace(/\s+/g, " "));
  const offsets = [0];
  for (const char of chars) {
    offsets.push(offsets[offsets.length - 1] + (char <= "~" ? 0.6 : 1));
  }
  const total = offsets[chars.length];
  const cues = [];
  let start = 0;
  const limit = 22;
  while (start < chars.length) {
    const left = total - offsets[start];
    let end = chars.length;
    if (left > limit) {
      const target = left / Math.ceil(left / limit);
      let best = Infinity;
      for (let i = start + 1; i < chars.length; i++) {
        const width = offsets[i] - offsets[start];
        if (width > limit) {
          break;
        }
        // Prefer clauses over cutting a word, but avoid a tiny first or last cue.
        const pause = /[。！？；.!?]/.test(chars[i - 1])
          ? 0
          : /[，、：,;:\s]/.test(chars[i - 1])
          ? 2
          : 14;
        const score =
          Math.abs(width - target) +
          pause +
          (width < 5 || left - width < 5 ? limit : 0) +
          (/[。，、？！：；,.!?;:）”]/.test(chars[i]) ? limit : 0);
        if (score < best) {
          end = i;
          best = score;
        }
      }
    }
    cues.push({
      text: chars.slice(start, end).join("").trim(),
      until: offsets[end] / total,
    });
    start = end;
  }
  return cues;
}

// Request only the authenticated turn and step. The server selects the text.
async function fetchStep(
  win: Window,
  choice: Choice,
  signal: AbortSignal,
  index?: number,
) {
  const endpoint = `/api/canvas/turns/${choice.turn}/${
    index === undefined ? "playback" : `speech/${index}`
  }`;
  const end = Date.now() + 110000;
  do {
    const reply = await win.fetch(endpoint, {
      method: index === undefined ? "GET" : "POST",
      headers: { "X-Rewire-Canvas": "1", "X-Canvas-Board": choice.board },
      cache: "no-store",
      signal,
    });
    if (!reply.ok) {
      const data = await reply.json().catch(() => ({}));
      throw new Error(explain(data.error || "disconnected"));
    }
    if (reply.status !== 202) {
      return reply;
    }
    await reply.text();
    await new Promise<void>((resolve) => win.setTimeout(resolve, 850));
  } while (!signal.aborted && Date.now() < end);
  throw new Error("语音准备超时，请重试");
}

function Highlight({ ids, progress }: { ids: string[]; progress: number }) {
  const { container } = useExcalidrawContainer();
  const elements = useExcalidrawElements();
  const { scrollX, scrollY, zoom } = useExcalidrawAppState();
  if (!container) {
    return null;
  }
  const map = arrayToMap(elements);
  const chosen = ids
    .map((id) => map.get(id))
    .filter((el) => el && !el.isDeleted);
  return createPortal(
    <svg className="rw-speaking-focus" aria-hidden="true">
      {chosen.map((el, i) => {
        if (!el) {
          return null;
        }
        const portion = Math.max(0, Math.min(1, progress * chosen.length - i));
        if (el.type === "freedraw" || el.type === "line") {
          const [, , , , cx, cy] = getElementAbsoluteCoords(el, map);
          return (
            <polyline
              key={el.id}
              points={el.points.map(([x, y]) => `${x},${y}`).join(" ")}
              transform={`scale(${
                zoom.value
              }) translate(${scrollX} ${scrollY}) rotate(${
                (el.angle * 180) / Math.PI
              } ${cx} ${cy}) translate(${el.x} ${el.y})`}
              pathLength={1}
              strokeDasharray="1"
              strokeDashoffset={1 - portion}
              stroke="currentColor"
              strokeWidth={el.strokeWidth + 3 / zoom.value}
              fill="none"
              strokeLinecap="round"
              strokeLinejoin="round"
              opacity=".8"
            />
          );
        }
        const [x, y, x2, y2] = getCommonBounds([el], map);
        const x1 = (x + scrollX) * zoom.value - 6;
        const y1 = (y + scrollY) * zoom.value - 6;
        const width = (x2 - x) * zoom.value + 12;
        const height = (y2 - y) * zoom.value + 12;
        return (
          <g key={el.id}>
            <rect
              x={x1}
              y={y1}
              width={width}
              height={height}
              rx="7"
              fill="currentColor"
              fillOpacity=".05"
              stroke="currentColor"
              strokeOpacity=".38"
              strokeWidth="1.5"
            />
            <path
              d={`M${x1 + 5} ${y1 + height} h${(width - 10) * portion}`}
              fill="none"
              stroke="currentColor"
              strokeWidth="3"
              strokeLinecap="round"
            />
          </g>
        );
      })}
    </svg>,
    container,
  );
}

// A tiny silent wave lets mobile browsers unlock this very audio element
// during the initiating gesture, before the first cloud response arrives.
const primer =
  "data:audio/wav;base64,UklGRiYAAABXQVZFZm10IBAAAAABAAEAQB8AAEAfAAABAAgAZGF0YQIAAACAgA==";
const rates = [1, 1.25, 1.5, 2, 0.75];

export type Arrival = {
  board: string;
  turn: string;
  take: Take;
  auto: boolean;
  sync?: { played: () => void; stop: () => void };
};
type Clip =
  | { blob: Blob; error?: never }
  | { error: string; blob?: never }
  | undefined;
type Package = {
  steps: Step[];
  take?: Take;
  retryClip: (index: number) => void;
};

const speechError = (e: unknown) =>
  e instanceof TypeError || !(e instanceof Error)
    ? "暂时无法连接语音服务"
    : e.message;

// Two independent requests, including their 202 polls. A slow first request
// must not allow later arrivals to count toward the opening pair.
function prepareClips(
  win: Window,
  choice: Choice,
  signal: AbortSignal,
  steps: Step[],
  publish: (clips: Clip[]) => void,
) {
  const queue = steps.map((_, i) => i);
  const slots: Clip[] = new Array(steps.length).fill(undefined);
  let running = 0;
  async function load(i: number) {
    try {
      const res = await fetchStep(win, choice, signal, i);
      if (!res.headers.get("content-type")?.startsWith("audio/mpeg")) {
        throw new Error("语音格式无效");
      }
      const blob = await res.blob();
      if (!blob.size) {
        throw new Error("未收到语音");
      }
      slots[i] = { blob };
    } catch (e) {
      if (signal.aborted) {
        return;
      }
      slots[i] = { error: speechError(e) };
    } finally {
      running--;
      if (!signal.aborted) {
        publish(slots.slice());
        pump();
      }
    }
  }
  function pump() {
    while (!signal.aborted && running < 2 && queue.length) {
      running++;
      void load(queue.shift()!);
    }
  }
  pump();
  return (i: number) => {
    if (signal.aborted || !slots[i]) {
      return;
    }
    slots[i] = undefined;
    queue.unshift(i);
    publish(slots.slice());
    pump();
  };
}

const prime = (media: HTMLAudioElement) => {
  media.src = primer;
  void media.play().catch(() => {});
};
export function unlockPlayback(root: HTMLElement) {
  const media = root.querySelector<HTMLAudioElement>("audio");
  if (media) {
    prime(media);
  }
}
// The submission gesture can unlock the same audio element that will play later.
// Never re-open a completed turn merely because a tab was reloaded.
export function Playback({
  boardKey,
  fresh,
  pending,
  automatic,
  toggleAuto,
  onView,
}: {
  boardKey: () => string;
  fresh: Arrival | null;
  pending: boolean;
  automatic: boolean;
  toggleAuto: () => void;
  onView: (v: boolean) => void;
}) {
  const elements = useExcalidrawElements();
  const state = useExcalidrawAppState();
  const { container } = useExcalidrawContainer();
  const audio = useRef<HTMLAudioElement>(null);
  const [choice, choose] = useState<Choice | null>(null);
  const [pack, loaded] = useState<Package | null>(null);
  const [take, setTake] = useState<Take | undefined>();
  const [stage, setStage] = useState<"paint" | "ready" | "failed">("paint");
  const [index, move] = useState(0);
  const [rate, setRate] = useState(1);
  const [phase, setPhase] = useState<Phase>("loading");
  const [time, setTime] = useState(0);
  const [duration, setDuration] = useState(0);
  const [speechDuration, setSpeechDuration] = useState(0);
  const [error, setError] = useState("");
  const [status, info] = useState("");
  const [attempt, retry] = useState(0);
  const [silent, mute] = useState(false);
  const [warming, warm] = useState(false);
  const playOnLoad = useRef(true);
  const effect = useRef<{
    toggle: () => void;
    seek: (t: number) => void;
  } | null>(null);
  const prepared = useRef<{
    key: string;
    task: AbortController;
    data: Promise<Package>;
  } | null>(null);
  const lastAuto = useRef("");
  const watched = useRef<number[]>([]);
  const steps = pack?.steps ?? [];
  const step = steps[index];
  const [clips, setClips] = useState<Clip[]>([]);
  // Only the first step needs a lookahead. Subsequent steps wait for their
  // own audio, and later failures are surfaced only when they matter.
  const opening = index === 0 && steps.length > 1;
  const failedIndex = silent
    ? -1
    : clips[index]?.error
    ? index
    : opening && clips[1]?.error
    ? 1
    : -1;
  const clipError = failedIndex >= 0 ? clips[failedIndex]?.error : undefined;
  const clip =
    silent || (opening && !clips[1]?.blob) ? undefined : clips[index]?.blob;
  const waiting = !!step && !silent && !clip;
  const preparing = waiting
    ? opening
      ? `准备语音 ${Number(!!clips[0]?.blob) + Number(!!clips[1]?.blob)} / 2`
      : `正在准备第 ${index + 1} 段语音…`
    : "";
  let latest: ExcalidrawElement | undefined;
  let selected: ExcalidrawElement | undefined;
  for (const el of elements) {
    if (el.isDeleted || !turnOf(el)) {
      continue;
    }
    if (!latest || (el.updated ?? 0) >= (latest.updated ?? 0)) {
      latest = el;
    }
    if (state.selectedElementIds[el.id]) {
      selected = el;
    }
  }
  // A new, silent drawing must not replay an unrelated older lesson.
  const candidate = selected ?? latest;
  const direct =
    candidate?.customData?.rewireDirect &&
    !candidate.customData.rewireEmbedTurn;
  const target = direct ? undefined : candidate;
  const progress = duration ? Math.min(1, time / duration) : 0;
  const cues = useMemo(() => subtitleCues(step?.caption ?? ""), [step]);
  // A drawing may continue after speech ends. Hold the last cue during that tail.
  const spoken = speechDuration ? time / speechDuration : progress;
  const cue = cues.find((part) => spoken < part.until) ?? cues.at(-1);
  const fraction = phase === "ended" ? 1 : Math.min(1, progress * 1.08);
  const ready = useCallback(
    (ok: boolean) => setStage(ok ? "ready" : "failed"),
    [],
  );
  function preload(c: Choice, frozen?: Take) {
    const key = c.board + c.turn;
    if (prepared.current?.key === key) {
      return prepared.current.data;
    }
    prepared.current?.task.abort();
    const task = new AbortController();
    const { signal } = task;
    const win = audio.current!.ownerDocument.defaultView!;
    setClips([]);
    warm(true);
    const data = (async () => {
      const record: Recording = await (await fetchStep(win, c, signal)).json();
      if (
        record.id !== c.turn ||
        !record.steps?.length ||
        !record.steps.every(
          (s) =>
            typeof s.caption === "string" &&
            s.caption.trim() &&
            (!s.focus || Array.isArray(s.focus)),
        )
      ) {
        throw new Error("未找到这条回复的讲解");
      }
      signal.throwIfAborted();
      const retryClip = prepareClips(win, c, signal, record.steps, (next) => {
        setClips(next);
        warm(!next[0] || (next.length > 1 && !next[1]));
      });
      // Audio can be fetched while IndexedDB restores the frozen drawing.
      const snapshot = frozen ?? (await readTake(c.board, c.turn));
      signal.throwIfAborted();
      return { steps: record.steps, take: snapshot, retryClip };
    })().catch((e) => {
      if (prepared.current?.task === task) {
        prepared.current = null;
        task.abort();
        warm(false);
      }
      throw e;
    });
    prepared.current = { key, task, data };
    return data;
  }
  function open(c: Choice, frozen?: Take) {
    info("");
    watched.current = [];
    playOnLoad.current = !c.sync || !!c.automatic;
    setStage("paint");
    setTake(frozen);
    loaded(null);
    setError("");
    mute(false);
    move(0);
    setTime(0);
    setDuration(0);
    setPhase(playOnLoad.current ? "loading" : "paused");
    choose(c);
  }
  const close = useCallback(() => {
    setClips([]);
    prepared.current?.task.abort();
    prepared.current = null;
    warm(false);
    choose(null);
    loaded(null);
    setTake(undefined);
  }, []);
  const dismiss = useCallback(() => {
    choice?.sync?.stop();
    close();
  }, [choice, close]);
  useLayoutEffect(() => {
    if ((pending || choice?.sync) && !fresh?.sync) {
      close();
      return;
    }
    if (!fresh || fresh.turn === lastAuto.current) {
      return;
    }
    lastAuto.current = fresh.turn;
    const c = {
      board: fresh.board,
      turn: fresh.turn,
      element: "",
      automatic: fresh.auto,
      sync: fresh.sync,
    };
    if (fresh.auto || fresh.sync) {
      open(c, fresh.take);
    } else {
      void preload(c, fresh.take).catch(() => {});
    }
  }, [fresh, pending, choice?.sync, close]);
  useEffect(
    () => () => {
      prepared.current?.task.abort();
    },
    [],
  );
  useEffect(() => {
    if (!choice || !container) {
      return;
    }
    const doc = container.ownerDocument;
    const esc = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        e.preventDefault();
        e.stopPropagation();
        dismiss();
      }
    };
    doc.addEventListener("keydown", esc, true);
    return () => doc.removeEventListener("keydown", esc, true);
  }, [choice, container, dismiss]);
  useLayoutEffect(() => {
    onView(!!choice && !!take);
  }, [choice, take, onView]);
  useEffect(() => {
    if (!choice) {
      return;
    }
    let live = true;
    setError("");
    setPhase(playOnLoad.current ? "loading" : "paused");
    void preload(choice, choice.turn === fresh?.turn ? fresh.take : undefined)
      .then((data) => {
        if (!live) {
          return;
        }
        loaded(data);
        setTake(data.take);
      })
      .catch((e) => {
        if (live) {
          setError(speechError(e));
          setPhase("error");
        }
      });
    return () => {
      live = false;
    };
  }, [choice, attempt, fresh]);
  function jump(i: number, play = true) {
    playOnLoad.current = play;
    setError("");
    info("");
    setPhase(play ? "loading" : "paused");
    setTime(0);
    setDuration(0);
    move(i);
  }
  useEffect(() => {
    const media = audio.current;
    const win = media?.ownerDocument.defaultView;
    if (!choice || !media || !win || !step || (take && stage === "paint")) {
      return;
    }
    if (choice.sync && (!take || stage === "failed")) {
      setError("画面加载失败，任务已暂停");
      setPhase("error");
      return;
    }
    if (clipError) {
      setError(`第 ${failedIndex + 1} 段语音准备失败，${clipError}`);
      setPhase("error");
      return;
    }
    if (!silent && !clip) {
      return;
    }
    let stopped = false;
    let frame = 0;
    let pos = 0;
    let last = 0;
    let run = false;
    let started = false;
    let clipTime = 0;
    const planned =
      Math.min(120, Math.max(0, (step.durationMs ?? 0) / 1000)) ||
      (take ? Math.min(6, Math.max(1.5, step.caption.length * 0.12)) : 0);
    let total = planned || 2.4;
    const url = clip ? win.URL.createObjectURL(clip) : "";
    const end = () => {
      run = false;
      if (index < steps.length - 1) {
        jump(index + 1);
      } else if (!choice.sync && choice.automatic && take) {
        close();
      } else {
        setPhase("ended");
      }
    };
    const tick = (now: number) => {
      if (stopped || !run) {
        return;
      }
      if (choice.sync && win.document.hidden) {
        pause();
        return;
      }
      if (!silent && pos < clipTime && !media.ended) {
        pos = media.currentTime;
      } else if (!silent && pos < clipTime) {
        pos = clipTime;
      } else {
        pos = Math.min(
          total,
          pos + (Math.min(100, now - last) * media.defaultPlaybackRate) / 1000,
        );
      }
      last = now;
      setTime(pos);
      if (choice.sync) {
        watched.current[index] = Math.max(watched.current[index] ?? 0, pos);
      }
      if (
        pos >= total &&
        (choice.sync ? media.ended : silent || media.ended || pos >= clipTime)
      ) {
        end();
        return;
      }
      frame = win.requestAnimationFrame(tick);
    };
    const pause = () => {
      playOnLoad.current = false;
      run = false;
      win.cancelAnimationFrame(frame);
      media.pause();
      setPhase("paused");
    };
    const offline = () => {
      pause();
      info("网络已断开，恢复后请继续播放");
    };
    const start = () => {
      if (stopped || run) {
        return;
      }
      if (choice.sync && !win.navigator.onLine) {
        offline();
        return;
      }
      if (choice.sync && win.document.hidden) {
        pause();
        return;
      }
      playOnLoad.current = true;
      if (pos >= total) {
        pos = 0;
        setTime(0);
        if (!silent) {
          media.currentTime = 0;
        }
      }
      const begin = () => {
        if (stopped || !playOnLoad.current || run) {
          return;
        }
        run = true;
        last = win.performance.now();
        setPhase("playing");
        frame = win.requestAnimationFrame(tick);
      };
      if (silent || pos >= clipTime) {
        begin();
        return;
      }
      void media
        .play()
        .then(begin)
        .catch(() => {
          if (!stopped && !media.error) {
            pause();
            info("浏览器需要点一下继续播放");
          }
        });
    };
    effect.current = {
      toggle: () => {
        info("");
        if (run) {
          pause();
        } else if (started) {
          start();
        } else {
          playOnLoad.current = !playOnLoad.current;
          setPhase(playOnLoad.current ? "loading" : "paused");
        }
      },
      seek: (t: number) => {
        // Scrubbing can revisit a watched span, never manufacture an end
        // event by jumping over unheard speech or the tail of an animation.
        if (choice.sync) {
          const limit = watched.current[index] ?? 0;
          t = Math.min(
            t,
            !media.ended && limit >= clipTime
              ? Math.max(0, clipTime - 0.05)
              : limit,
          );
        }
        pos = t;
        last = win.performance.now();
        setTime(t);
        if (!silent) {
          if (pos >= clipTime) {
            media.pause();
          } else {
            media.currentTime = t;
            if (run && media.paused) {
              void media.play().catch(pause);
            }
          }
        }
        if (!run) {
          setPhase("paused");
        }
      },
    };
    const init = () => {
      if (stopped || started) {
        return;
      }
      started = true;
      if (!silent) {
        clipTime = Number.isFinite(media.duration) ? media.duration : 0;
      }
      if (choice.sync && !clipTime) {
        setError("未能读取语音时长，任务已暂停");
        setPhase("error");
        return;
      }
      total = Math.max(planned, clipTime) || 2.4;
      setSpeechDuration(clipTime);
      setDuration(total);
      setTime(0);
      if (playOnLoad.current) {
        start();
      } else {
        setPhase("paused");
      }
    };
    const visibility = () => {
      if (win.document.hidden) {
        pause();
      }
    };
    if (choice.sync) {
      win.document.addEventListener("visibilitychange", visibility);
      win.addEventListener("offline", offline);
    }
    if (silent) {
      init();
    } else {
      media.onloadedmetadata = init;
      media.onerror = () => {
        if (!stopped) {
          setError("浏览器未能解码语音");
          setPhase("error");
        }
      };
      media.src = url;
      media.playbackRate = media.defaultPlaybackRate;
    }
    return () => {
      stopped = true;
      win.document.removeEventListener("visibilitychange", visibility);
      win.removeEventListener("offline", offline);
      effect.current = null;
      win.cancelAnimationFrame(frame);
      media.onloadedmetadata = media.onerror = null;
      media.pause();
      media.removeAttribute("src");
      media.load();
      if (url) {
        win.URL.revokeObjectURL(url);
      }
    };
  }, [
    choice,
    step,
    index,
    // Keep the current media element and clock running when a later
    // request publishes its clip. Only this step's blob can restart it.
    clip,
    clipError,
    failedIndex,
    stage,
    take,
    silent,
    close,
    steps.length,
  ]);
  // Only a live task can issue a receipt. Wait for React's final frame to
  // paint. Closing, unmounting, loading errors and historical replays never
  // call played(), even if they display exactly the same lesson.
  useEffect(() => {
    const sync = choice?.sync;
    const win = audio.current?.ownerDocument.defaultView;
    if (!sync || !win || phase !== "ended" || stage !== "ready" || silent) {
      return;
    }
    let frame = win.requestAnimationFrame(() => {
      frame = win.requestAnimationFrame(() => {
        if (!win.document.hidden && win.navigator.onLine) {
          sync.played();
          close();
        }
      });
    });
    return () => win.cancelAnimationFrame(frame);
  }, [choice, phase, stage, silent, close]);
  const toggle = () => {
    if (phase === "error") {
      if (choice?.sync && stage === "failed") {
        open(choice, take);
        return;
      }
      setError("");
      mute(false);
      playOnLoad.current = true;
      info("");
      setPhase("loading");
      if (pack) {
        pack.retryClip(failedIndex >= 0 ? failedIndex : index);
      } else {
        retry((n) => n + 1);
      }
      return;
    }
    if (phase === "ended" && index > 0) {
      jump(0);
      return;
    }
    if (effect.current) {
      effect.current.toggle();
    } else {
      playOnLoad.current = !playOnLoad.current;
      setPhase(playOnLoad.current ? "loading" : "paused");
    }
  };
  const manual = () => {
    const board = boardKey();
    if (!board || !target || !audio.current) {
      return;
    }
    prime(audio.current);
    open({ turn: turnOf(target), board, element: target.id });
  };
  const playing = phase === "playing" || phase === "loading";
  const action =
    phase === "error"
      ? "重试"
      : phase === "ended"
      ? "从头播放"
      : playing
      ? "暂停"
      : "继续播放";
  const label = direct
    ? "直接作图，没有播放内容"
    : !target
    ? "收到画板回复后可播放"
    : selected
    ? "播放所选回复"
    : "播放最近的回复";
  const autoSwitch = (
    <button
      type="button"
      className="rw-auto"
      role="switch"
      aria-checked={automatic}
      aria-label="自动播放分步讲解"
      title={
        automatic
          ? "分步讲解自动播放，普通回复直接显示"
          : "分步讲解手动播放，普通回复直接显示"
      }
      onClick={toggleAuto}
    >
      <span>自动播放</span>
      <b aria-hidden="true">自动</b>
      <i aria-hidden="true" />
    </button>
  );
  const message = error || status || preparing;
  return (
    <>
      <audio ref={audio} hidden preload="auto" />
      {!pending && !choice && (
        <>
          {autoSwitch}
          <button
            type="button"
            className="rw-listen"
            data-preparing={warming || undefined}
            aria-label={label}
            title={label}
            disabled={!target}
            onClick={manual}
          >
            {mark("play")}
            <span>{warming ? "准备中" : "播放"}</span>
          </button>
        </>
      )}
      {choice && (
        <>
          {take &&
            stage !== "failed" &&
            container &&
            createPortal(
              <Stage
                take={take}
                id={choice.turn}
                index={index}
                time={time}
                duration={duration}
                fraction={fraction}
                steps={steps}
                ready={ready}
              />,
              container,
            )}
          {step && (!take || stage === "failed") && (
            <Highlight
              ids={step.focus?.length ? step.focus : [choice.element]}
              progress={progress}
            />
          )}
          <section
            className="rw-playback"
            aria-label="画板讲解"
            onPointerDown={(e) => e.stopPropagation()}
          >
            <div className="rw-subtitles" aria-live="polite" aria-atomic="true">
              <div
                className="rw-caption"
                data-notice={!!message || !step || undefined}
              >
                <span dir="auto">
                  {message || cue?.text || "正在读取本轮讲解…"}
                </span>
                {error && step && !choice.sync && (
                  <button
                    type="button"
                    onClick={() => {
                      playOnLoad.current = true;
                      setError("");
                      info("");
                      mute(true);
                    }}
                  >
                    只看画面
                  </button>
                )}
              </div>
            </div>
            <div className="rw-transport">
              <button
                type="button"
                aria-label="上一步"
                title="上一步"
                disabled={!index}
                onClick={() => jump(index - 1, !choice.sync || playing)}
              >
                {mark("back")}
              </button>
              <button
                type="button"
                className="rw-play-main"
                aria-label={action}
                title={action}
                onClick={toggle}
              >
                {mark(
                  playing
                    ? "pause"
                    : phase === "ended" || phase === "error"
                    ? "restart"
                    : "play",
                )}
              </button>
              <button
                type="button"
                aria-label="下一步"
                title="下一步"
                disabled={
                  !!choice.sync ||
                  index + 1 >= steps.length ||
                  (index === 0 && waiting && !error)
                }
                onClick={() => jump(index + 1)}
              >
                {mark("forward")}
              </button>
              <span className="rw-step" title="当前步骤 / 总步数">
                {steps.length ? `${index + 1} / ${steps.length}` : "…"}
              </span>
              <div className="rw-timeline">
                <input
                  aria-label="当前步骤播放进度"
                  type="range"
                  style={{
                    backgroundSize: `${progress * 100}% 0.25rem, 100% 0.25rem`,
                  }}
                  min="0"
                  max={duration || 1}
                  value={time}
                  step="0.05"
                  disabled={!duration}
                  onChange={(e) => {
                    effect.current?.seek(Number(e.target.value));
                  }}
                />
                <span className="rw-time">
                  {phase === "loading"
                    ? "准备语音…"
                    : phase === "error"
                    ? "点击重试"
                    : `${clock(time)} / ${clock(duration)}`}
                </span>
              </div>
              <button
                type="button"
                title="切换播放速度"
                aria-label={`切换语速，当前 ${rate} 倍`}
                onClick={() => {
                  const next = rates[(rates.indexOf(rate) + 1) % rates.length];
                  setRate(next);
                  if (audio.current) {
                    audio.current.defaultPlaybackRate =
                      audio.current.playbackRate = next;
                  }
                }}
              >
                {rate}×
              </button>
            </div>
            {choice.sync ? (
              <span className="rw-waiting" role="status">
                播完再执行
              </span>
            ) : (
              autoSwitch
            )}
            <div className="rw-play-head">
              <button
                type="button"
                aria-label={
                  choice.sync
                    ? "停止任务"
                    : choice.automatic
                    ? "查看结果"
                    : "关闭播放器"
                }
                title={
                  choice.sync
                    ? "停止任务 (Esc)"
                    : choice.automatic
                    ? "查看结果 (Esc)"
                    : "退出讲解 (Esc)"
                }
                onClick={dismiss}
              >
                {(choice.sync || choice.automatic) && (
                  <span className="rw-skip">
                    {choice.sync ? "停止任务" : "查看结果"}
                  </span>
                )}
                {CloseIcon}
              </button>
            </div>
          </section>
        </>
      )}
    </>
  );
}
