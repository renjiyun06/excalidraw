import { useEffect, useRef, useState } from "react";

import {
  captureVoice,
  durationLabel,
  maxSamples,
  maxSeconds,
  rate,
} from "./voice";
import workletURL from "./voice-worklet.js?url";
import { createVoiceMeter } from "./voiceMeter";
import "./VoiceInput.scss";

import type { Voice } from "./voice";

const icons = {
  mic: "M8 5a4 4 0 0 1 8 0v6a4 4 0 0 1-8 0ZM5 10v1a7 7 0 0 0 14 0v-1M12 18v4M9 22h6",
  stop: "M6 6h12v12H6Z",
  play: "M7 4l12 8-12 8Z",
  pause: "M7 5h3v14H7ZM14 5h3v14h-3Z",
  redo: "M3 10a9 9 0 1 1 2 8M3 4v6h6",
  trash: "M3 6h18M9 6V3h6v3M6 6l1 15h10l1-15M10 10v7M14 10v7",
  close: "M6 6l12 12M18 6 6 18",
};

function icon(name: keyof typeof icons) {
  return (
    <svg
      width="18"
      height="18"
      viewBox="0 0 24 24"
      aria-hidden="true"
      fill={["stop", "play", "pause"].includes(name) ? "currentColor" : "none"}
      stroke="currentColor"
      strokeWidth="1.9"
      strokeLinecap="round"
      strokeLinejoin="round"
    >
      <path d={icons[name]} />
    </svg>
  );
}

const clock = (value: number) => {
  const seconds = Math.floor(value);
  const pad = (n: number) => String(n).padStart(2, "0");
  const minutes = Math.floor(seconds / 60);
  const prefix =
    minutes >= 60
      ? `${Math.floor(minutes / 60)}:${pad(minutes % 60)}`
      : String(minutes);
  return `${prefix}:${pad(seconds % 60)}`;
};

type Capture = {
  stream?: MediaStream;
  context?: AudioContext;
  node?: AudioWorkletNode;
  stop?: () => void;
  clear?: () => void;
};

function release(job: Capture) {
  job.clear?.();
  job.clear = undefined;
  job.stop = undefined;
  job.node?.port.close();
  job.node?.disconnect();
  job.node = undefined;
  if (job.context) {
    void job.context.close().catch(() => {});
    job.context = undefined;
  }
  job.stream?.getTracks().forEach((t) => t.stop());
  job.stream = undefined;
}

export function VoiceInput({
  value,
  onChange,
  onBusy,
  notice,
}: {
  value: Voice | null;
  onChange: (voice: Voice | null) => void;
  onBusy: (busy: boolean) => void;
  notice: (msg: string, failed?: boolean) => void;
}) {
  const button = useRef<HTMLButtonElement>(null);
  const meter = useRef<HTMLSpanElement>(null);
  const current = useRef<Capture | null>(null);
  const [phase, setPhase] = useState<"idle" | "request" | "record" | "decode">(
    "idle",
  );
  const [elapsed, setElapsed] = useState(0);
  const recording = phase === "record";
  const draft = phase === "idle" ? value : null;
  const audio = useRef<HTMLAudioElement>(null);
  const [playing, play] = useState(false);
  const [time, seek] = useState(0);

  useEffect(() => {
    const node = audio.current;
    if (!node || !draft) {
      return;
    }
    const win = node.ownerDocument.defaultView!;
    const url = win.URL.createObjectURL(draft.wav);
    node.src = url;
    play(false);
    seek(0);
    return () => {
      node.pause();
      node.removeAttribute("src");
      win.URL.revokeObjectURL(url);
    };
  }, [draft]);

  useEffect(
    () => () => {
      const job = current.current;
      current.current = null;
      if (job) {
        release(job);
        onBusy(false);
      }
    },
    [onBusy],
  );

  function finish(job: Capture, error?: string) {
    if (job !== current.current) {
      return;
    }
    current.current = null;
    release(job);
    setPhase("idle");
    onBusy(false);
    if (error) {
      notice(error, true);
    }
  }

  async function start() {
    const win = button.current?.ownerDocument.defaultView;
    if (!win || current.current) {
      return;
    }
    if (!win.isSecureContext) {
      notice(
        "录音需要受信任的 HTTPS 地址，画板本机也可用 127.0.0.1 打开",
        true,
      );
      return;
    }
    if (
      !win.navigator.mediaDevices?.getUserMedia ||
      !win.AudioContext ||
      !win.AudioWorkletNode
    ) {
      notice("当前浏览器不支持录音，请换用新版浏览器", true);
      return;
    }
    const job: Capture = {};
    current.current = job;
    setPhase("request");
    onBusy(true);
    notice("");
    let stoppedBecause = "";
    const hide = () => {
      if (job === current.current && win.document.hidden) {
        if (job.stop) {
          stoppedBecause = "页面切到后台";
          job.stop();
        } else if (!job.node) {
          finish(job);
        }
      }
    };
    let tick = 0;
    let limit = 0;
    let flushTimeout = 0;
    const monitor = createVoiceMeter(win, () => meter.current);
    job.clear = () => {
      monitor?.close();
      win.clearInterval(tick);
      win.clearTimeout(limit);
      win.clearTimeout(flushTimeout);
      win.document.removeEventListener("visibilitychange", hide);
    };
    win.document.addEventListener("visibilitychange", hide);
    try {
      const context = new win.AudioContext({ sampleRate: rate });
      job.context = context;
      await context.resume();
      if (job !== current.current) {
        return;
      }
      await context.audioWorklet.addModule(workletURL);
      if (job !== current.current) {
        return;
      }
      if (context.sampleRate !== rate) {
        throw new Error("Unsupported sample rate");
      }
      const stream = await win.navigator.mediaDevices.getUserMedia({
        audio: {
          channelCount: 1,
          echoCancellation: true,
          noiseSuppression: true,
        },
      });
      job.stream = stream;
      if (current.current !== job) {
        release(job);
        return;
      }
      const source = context.createMediaStreamSource(stream);
      const node = new win.AudioWorkletNode(context, "canvas-microphone", {
        channelCount: 1,
        channelCountMode: "explicit",
        processorOptions: { maxSamples },
      });
      job.node = node;
      const buffer = captureVoice(win);
      const active = () => job === current.current;
      const interrupted = () => finish(job, "录音中断，请检查麦克风后重试");
      node.onprocessorerror = interrupted;
      stream.getAudioTracks().forEach((track) =>
        track.addEventListener("ended", () => {
          stoppedBecause = "麦克风已断开";
          job.stop?.();
        }),
      );
      const began = win.performance.now();
      node.port.onmessage = async (
        event: MessageEvent<Int16Array<ArrayBuffer> | null>,
      ) => {
        if (!active()) {
          return;
        }
        try {
          if (event.data !== null) {
            buffer.append(event.data);
            return;
          }
          const elapsedSeconds = (win.performance.now() - began) / 1000;
          release(job);
          setPhase("decode");
          const voice = await buffer.finish(active);
          if (active()) {
            onChange(voice);
            finish(job);
            if (stoppedBecause || elapsedSeconds - voice.seconds > 3) {
              notice(
                `${stoppedBecause || "录音曾中断"}，实际录到 ${clock(
                  voice.seconds,
                )}，请先试听`,
                true,
              );
            } else if (voice.seconds >= maxSeconds - 0.5) {
              notice(`已录满 ${durationLabel}，请试听后提交`);
            }
          }
        } catch (e) {
          finish(
            job,
            e instanceof Error && e.name === "Error"
              ? e.message
              : "未能保存录音，请检查可用空间",
          );
        }
      };
      job.stop = () => {
        if (!active() || !job.stop) {
          return;
        }
        job.stop = undefined;
        setPhase("decode");
        win.clearInterval(tick);
        win.clearTimeout(limit);
        node.port.postMessage("stop");
        flushTimeout = win.setTimeout(interrupted, 10000);
      };
      source.connect(node).connect(context.destination);
      monitor?.connect(stream);
      setElapsed(0);
      setPhase("record");
      tick = win.setInterval(
        () => setElapsed((win.performance.now() - began) / 1000),
        250,
      );
      limit = win.setTimeout(job.stop, maxSeconds * 1000);
    } catch (error) {
      const name = (error as Error).name;
      finish(
        job,
        name === "NotAllowedError"
          ? "未获得麦克风权限，请在浏览器的站点设置中允许录音"
          : name === "NotFoundError"
          ? "未找到麦克风，请连接后重试"
          : "无法使用麦克风，请检查设备和录音权限",
      );
    }
  }

  const mode = draft ? "ready" : phase;
  const label = recording
    ? "停止录音"
    : draft
    ? playing
      ? "暂停试听"
      : "试听录音"
    : phase === "idle"
    ? "语音输入"
    : "取消录音";

  function toggle() {
    const job = current.current;
    if (job) {
      if (recording) {
        job.stop?.();
      } else {
        finish(job);
      }
    } else if (draft && audio.current) {
      const node = audio.current;
      if (node.paused) {
        void node.play().catch((error) => {
          if (error.name !== "AbortError" && node === audio.current) {
            notice("无法试听，请重试", true);
          }
        });
      } else {
        node.pause();
      }
    } else {
      void start();
    }
  }

  return (
    <div
      className="rw-voice"
      data-mode={mode}
      role="group"
      aria-label={draft ? "待提交的语音" : "语音输入"}
    >
      {recording ? (
        <>
          <button
            type="button"
            title="放弃本次录音"
            aria-label="放弃本次录音"
            onClick={() => current.current && finish(current.current)}
          >
            {icon("close")}
          </button>
          <div className="rw-recording">
            <span
              className="rw-meter"
              ref={meter}
              role="meter"
              aria-label="麦克风输入音量"
              aria-valuemin={0}
              aria-valuemax={100}
              aria-valuenow={0}
            >
              <svg aria-hidden="true">
                <path />
              </svg>
              <span className="rw-silence" aria-hidden="true">
                无声
              </span>
              <span
                className="rw-no-meter"
                aria-hidden="true"
                title="无法显示音量"
              >
                —
              </span>
            </span>
            <span
              className="rw-duration"
              role="timer"
              title={`最长录制 ${durationLabel}`}
            >
              {clock(Math.min(elapsed, maxSeconds))}
              <span> / {clock(maxSeconds)}</span>
            </span>
          </div>
        </>
      ) : draft ? (
        <>
          <audio
            hidden
            ref={audio}
            onPlay={() => play(true)}
            onPause={() => play(false)}
            onTimeUpdate={(e) => seek(e.currentTarget.currentTime)}
            onEnded={() => seek(0)}
          />
          <button
            type="button"
            aria-label="删除录音"
            title="删除录音"
            onClick={() => {
              onChange(null);
              button.current?.focus({ preventScroll: true });
            }}
          >
            {icon("trash")}
          </button>
          <button
            type="button"
            aria-label="重录"
            title="重新录音"
            onClick={() => {
              button.current?.focus({ preventScroll: true });
              void start();
            }}
          >
            {icon("redo")}
            <span>重录</span>
          </button>
        </>
      ) : phase !== "idle" ? (
        <span role="status">{phase === "request" ? "授权中" : "处理中"}</span>
      ) : null}
      <button
        type="button"
        ref={button}
        className={recording ? "rw-mic rw-stop" : "rw-mic"}
        aria-label={label}
        data-mode={mode}
        title={
          mode === "idle"
            ? `语音输入 · 最长 ${durationLabel}，提交时上传`
            : label
        }
        onClick={toggle}
      >
        {draft && (
          <>
            <svg
              aria-hidden="true"
              className="rw-clip-wave"
              viewBox={`0 0 ${draft.waveform.length * 4} 22`}
              preserveAspectRatio="none"
              stroke="currentColor"
              strokeWidth="2.5"
              strokeLinecap="round"
            >
              {draft.waveform.map((level, i) => {
                const radius = Math.max(0.25, Math.round(level * 9));
                const played =
                  i < (time / draft.seconds) * draft.waveform.length;
                return (
                  <path
                    key={i}
                    opacity={time > 0 && !played ? 0.35 : 1}
                    d={`M${i * 4 + 2} ${11 - radius}v${radius * 2}`}
                  />
                );
              })}
            </svg>
            <span className="rw-duration">
              {clock(
                playing || time > 0
                  ? time
                  : Math.max(1, Math.round(draft.seconds)),
              )}
            </span>
          </>
        )}
        {icon(
          recording
            ? "stop"
            : draft
            ? playing
              ? "pause"
              : "play"
            : phase === "idle"
            ? "mic"
            : "close",
        )}
      </button>
    </div>
  );
}
