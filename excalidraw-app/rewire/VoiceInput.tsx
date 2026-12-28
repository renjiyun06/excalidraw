import { useEffect, useRef, useState } from "react";

import { decodeVoice, maxSeconds } from "./voice";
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
  return `${Math.floor(seconds / 60)}:${String(seconds % 60).padStart(2, "0")}`;
};

type Capture = {
  stream?: MediaStream;
  recorder?: MediaRecorder;
  clear?: () => void;
};

function release(job: Capture) {
  job.clear?.();
  job.clear = undefined;
  if (job.recorder?.state === "recording") {
    job.recorder.stop();
  }
  job.stream?.getTracks().forEach((t) => t.stop());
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
    const url = win.URL.createObjectURL(
      new win.Blob([draft.wav], { type: "audio/wav" }),
    );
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
      !win.MediaRecorder ||
      !win.OfflineAudioContext
    ) {
      notice("当前浏览器不支持录音，请换用新版浏览器", true);
      return;
    }
    const job: Capture = {};
    current.current = job;
    setPhase("request");
    onBusy(true);
    notice("");
    const hide = () => {
      if (job === current.current && win.document.hidden) {
        if (job.recorder?.state === "recording") {
          release(job);
        } else if (!job.recorder) {
          finish(job);
        }
      }
    };
    let tick = 0;
    let limit = 0;
    const monitor = createVoiceMeter(win, () => meter.current);
    job.clear = () => {
      monitor?.close();
      win.clearInterval(tick);
      win.clearTimeout(limit);
      win.document.removeEventListener("visibilitychange", hide);
    };
    win.document.addEventListener("visibilitychange", hide);
    try {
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
      const recorder = new win.MediaRecorder(stream);
      job.recorder = recorder;
      const parts: Blob[] = [];
      recorder.ondataavailable = (e) => {
        if (e.data.size) {
          parts.push(e.data);
        }
      };
      recorder.onerror = () => finish(job, "录音中断，请检查麦克风后重试");
      recorder.onstop = async () => {
        if (job !== current.current) {
          return;
        }
        release(job);
        setPhase("decode");
        try {
          const voice = await decodeVoice(
            win,
            new win.Blob(parts, { type: recorder.mimeType }),
          );
          if (job === current.current) {
            onChange(voice);
            finish(job);
          }
        } catch (e) {
          finish(
            job,
            e instanceof Error && e.name === "Error"
              ? e.message
              : "未能读取录音，请重新录制",
          );
        }
      };
      recorder.start();
      monitor?.connect(stream);
      setElapsed(0);
      setPhase("record");
      const began = win.performance.now();
      tick = win.setInterval(
        () => setElapsed((win.performance.now() - began) / 1000),
        250,
      );
      limit = win.setTimeout(() => release(job), maxSeconds * 1000);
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
        release(job);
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
            <span className="rw-duration" role="timer" title="最长录制 60 秒">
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
        title={mode === "idle" ? "语音输入 · 最长 60 秒，提交时上传" : label}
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
