import { useCallback, useEffect, useRef, useState } from "react";

import { ButtonSeparator } from "@excalidraw/excalidraw/components/ButtonSeparator";
import { FilledButton } from "@excalidraw/excalidraw/components/FilledButton";
import { Island } from "@excalidraw/excalidraw/components/Island";
import Spinner from "@excalidraw/excalidraw/components/Spinner";

import type { ExcalidrawImperativeAPI as API } from "@excalidraw/excalidraw/types";

import { EmbedLayer } from "./EmbedLayer";
import { SessionMenu, available, focusCanvas } from "./SessionMenu";
import { Playback, unlockPlayback } from "./Playback";
import { VoiceInput } from "./VoiceInput";
import { uploadVoice, voiceBytes } from "./voice";
import { GeometryButton } from "./geometry/Editor";
import { sheet, saveTake, stageLesson } from "./lesson";

import { CanvasRequestError, explain, randomHex, request } from "./api";
import rewireMark from "./rewire-mark.png";
import { applyReply, signature, snapshot, versions } from "./scene";
import "./RewirePanel.scss";

import type { Session, Result } from "./api";
import type { Voice } from "./voice";
import type { Versions } from "./scene";
import type { Arrival } from "./Playback";

const keys = {
  board: "rewire.board.v1",
  auto: "rewire.autoplay.v1",
  session: "rewire.session.v1",
  version: "rewire.versions.v1",
  turn: "rewire.pending.v1",
};
// The playback-only gateway does not support voice uploads or direct drawing.
const playbackOnly = import.meta.env.VITE_APP_REWIRE_PLAYBACK_ONLY === "true";
type Pending = {
  id: string;
  sessionId: string;
  name: string;
  signature: string;
  started: number;
  hasVoice?: boolean;
  owner?: string;
  // Set only after the session responds with a plan that needs a receipt.
  task?: boolean;
  played?: string;
};
// The shared pending record lets other tabs observe/cancel. Only the
// submitting tab keeps the receipt ticket, including across a reload.
function taskTicket(win: Window, id: string, value?: string) {
  const key = `rewire.ticket.${id}`;
  try {
    if (value === "") {
      win.sessionStorage.removeItem(key);
    } else if (value) {
      win.sessionStorage.setItem(key, value);
    } else {
      return win.sessionStorage.getItem(key) ?? "";
    }
  } catch {
    // Private browsing can limit storage. Keep the in-memory copy.
  }
  return value ?? "";
}
const message = (error: unknown) =>
  error instanceof Error ? error.message : "请求失败，请重试";
function read<T>(win: Window, key: string, fallback: T): T {
  try {
    return JSON.parse(win.localStorage.getItem(key) || "null") ?? fallback;
  } catch {
    return fallback;
  }
}
function save(win: Window, key: string, value: unknown) {
  try {
    if (value == null) {
      win.localStorage.removeItem(key);
    } else {
      win.localStorage.setItem(key, JSON.stringify(value));
    }
  } catch {
    /* The current tab can still operate without browser persistence. */
  }
}
function preventWrites(e: Event) {
  e.preventDefault();
  e.stopImmediatePropagation();
}
function guardKeys(event: KeyboardEvent) {
  if (
    [
      "Tab",
      "Escape",
      " ",
      "Shift",
      "Control",
      "Meta",
      "Alt",
      "-",
      "=",
      "+",
      "0",
      "1",
      "2",
      "ArrowLeft",
      "ArrowRight",
      "ArrowUp",
      "ArrowDown",
    ].includes(event.key)
  ) {
    return;
  }
  if (
    (event.ctrlKey || event.metaKey) &&
    ["c", "r"].includes(event.key.toLowerCase())
  ) {
    return;
  }
  if (
    event.key === "Enter" &&
    (event.target as HTMLElement)?.closest?.(".rewire-bar")
  ) {
    return;
  }
  preventWrites(event);
}

export function RewirePanel({
  api,
  onLock,
}: {
  api: API;
  onLock: (v: boolean) => void;
}) {
  const bar = useRef<HTMLDivElement>(null);
  const runtime = useRef<{ win: Window; board: string } | null>(null);
  const active = useRef<Pending | null>(null);
  const [automatic, auto] = useState(true);
  const [fresh, arrive] = useState<Arrival | null>(null);
  const ticket = useRef("");
  // Only text actually edited in this tab is a candidate for a new request.
  // Imported scenes, moving labels and opening older replies are context.
  const authored = useRef(new Map<string, string>());
  const [watching, watch] = useState(false);
  const origin = useRef("");
  const [sessions, setSessions] = useState<Session[] | null>(null);
  const [chosen, setChosen] = useState("");
  const [pending, setPending] = useState<Pending | null>(null);
  const [phase, setPhase] = useState("");
  const [voice, setVoice] = useState<Voice | null>(null);
  const [capturing, setCapturing] = useState(false);
  const [progress, setProgress] = useState("");
  const [offline, setOffline] = useState("");
  const [notice, setNotice] = useState("");
  const [error, setError] = useState(false);
  const [refresh, setRefresh] = useState(0);
  const statusTimer = useRef<number | undefined>(undefined);
  const selected = sessions?.find((s) => s.id === chosen);
  const announce = useCallback((text: string, failed = false) => {
    setNotice(text);
    setError(failed);
    const win = runtime.current?.win;
    if (win) {
      win.clearTimeout(statusTimer.current);
      statusTimer.current = win.setTimeout(
        () => setNotice(""),
        failed ? 6500 : 2400,
      );
    }
  }, []);
  const lock = useCallback(
    (next: Pending | null) => {
      if (active.current !== next) {
        arrive((last) => (last?.sync ? null : last));
      }
      active.current = next;
      setPending(next);
      onLock(!!next);
    },
    [onLock],
  );
  const finish = useCallback(
    (turn: Pending, text: string, failed = false) => {
      if (active.current !== turn || !runtime.current) {
        return;
      }
      const { win } = runtime.current;
      ticket.current = taskTicket(win, turn.id, "");
      if (read<Pending | null>(win, keys.turn, null)?.id === turn.id) {
        save(win, keys.turn, null);
      }
      // Return shortcuts to the canvas after submitting or cancelling.
      if (bar.current?.contains(win.document.activeElement)) {
        focusCanvas(bar.current);
      }
      lock(null);
      setPhase("");
      setProgress("");
      announce(text, failed);
      setRefresh((n) => n + 1);
    },
    [announce, lock],
  );

  useEffect(() => {
    const win = bar.current!.ownerDocument.defaultView!;
    let board = read(win, keys.board, "");
    if (!/^[a-f0-9]{64}$/.test(board)) {
      board = randomHex(win, 32);
      save(win, keys.board, board);
    }
    runtime.current = { win, board };
    origin.current = randomHex(win, 10);
    auto(read<boolean>(win, keys.auto, true) !== false);
    setChosen(read(win, keys.session, ""));
    const initial = read<Pending | null>(win, keys.turn, null);
    if (initial && /^[0-9a-f]{32}$/.test(initial.id)) {
      ticket.current = taskTicket(win, initial.id);
      lock(initial);
      setPhase(initial.task && !ticket.current ? "请在发起页继续" : "处理中");
    }
    const sync = (e: StorageEvent) => {
      if (e.key === keys.auto) {
        auto(read<boolean>(win, keys.auto, true) !== false);
      }
      if (e.key !== keys.turn) {
        return;
      }
      const other = read<Pending | null>(win, keys.turn, null);
      if (!other || /^[0-9a-f]{32}$/.test(other.id)) {
        if (other && other.id === active.current?.id && ticket.current) {
          return;
        }
        if (active.current && ticket.current) {
          taskTicket(win, active.current.id, "");
        }
        ticket.current = "";
        lock(other);
        setPhase(other?.task ? "请在发起页继续" : other ? "处理中" : "");
      }
    };
    const editor = bar.current!.closest(".excalidraw");
    const rememberInput = (event: Event) => {
      const target = event.target;
      if (
        !event.isTrusted ||
        !(target instanceof win.HTMLTextAreaElement) ||
        !target.matches(".excalidraw-wysiwyg") ||
        !editor?.contains(target)
      ) {
        return;
      }
      const text = api.getAppState().editingTextElement;
      if (text && !text.customData?.rewireTurn) {
        authored.current.set(text.id, target.value);
      }
    };
    win.addEventListener("input", rememberInput, true);
    win.addEventListener("storage", sync);
    return () => {
      win.removeEventListener("input", rememberInput, true);
      win.removeEventListener("storage", sync);
      win.clearTimeout(statusTimer.current);
      active.current = null;
      runtime.current = null;
      onLock(false);
    };
  }, [api, lock, onLock]);

  useEffect(() => {
    const { win, board } = runtime.current!;
    let disposed = false;
    let timer: number;
    const refreshSessions = async () => {
      try {
        const response = await request<{ sessions: Session[] }>(
          win,
          "sessions",
          board,
        );
        if (!disposed) {
          setSessions(response.sessions);
          setOffline("");
        }
      } catch (e) {
        if (!disposed) {
          setOffline(message(e));
        }
      }
      if (!disposed) {
        timer = win.setTimeout(
          refreshSessions,
          win.document.hidden ? 30000 : 6500,
        );
      }
    };
    refreshSessions();
    return () => {
      disposed = true;
      win.clearTimeout(timer);
    };
  }, [refresh]);

  useEffect(() => {
    // A session can be archived on another client between polls. Never switch
    // to a namesake or remove a newer selection made in another tab.
    if (sessions && chosen && !selected && !pending && !offline) {
      const { win } = runtime.current!;
      if (read(win, keys.session, "") === chosen) {
        save(win, keys.session, null);
      }
      setChosen("");
      announce("原会话已归档或移出列表，请重新选择会话");
    }
  }, [sessions, chosen, selected, pending, offline, announce]);

  useEffect(() => {
    if (!pending && !watching) {
      return;
    }
    const { win } = runtime.current!;
    for (const name of ["paste", "cut", "drop", "dragover", "beforeinput"]) {
      win.addEventListener(name, preventWrites, true);
    }
    win.addEventListener("keydown", guardKeys, true);
    return () => {
      for (const name of ["paste", "cut", "drop", "dragover", "beforeinput"]) {
        win.removeEventListener(name, preventWrites, true);
      }
      win.removeEventListener("keydown", guardKeys, true);
    };
  }, [pending, watching]);

  const cancel = useCallback(() => {
    const turn = active.current;
    if (!turn || !runtime.current) {
      return;
    }
    const { win, board } = runtime.current;
    finish(turn, turn.task ? "已停止任务" : "本轮已取消");
    void request(win, `turns/${turn.id}/cancel`, board, {}).catch(() => {
      if (!active.current) {
        announce("本地已取消，服务端尚未确认", true);
      }
    });
  }, [finish, announce]);

  useEffect(() => {
    if (
      !pending?.task ||
      !pending.played ||
      phase !== "正在同步" ||
      !ticket.current
    ) {
      return;
    }
    const { win, board } = runtime.current!;
    const turn = pending;
    const marker = pending.played;
    let stopped = false;
    const send = async () => {
      try {
        const data = await snapshot(
          api,
          read<Versions>(win, keys.version, {}),
          win.document,
        );
        if (stopped || active.current !== turn) {
          return;
        }
        if (signature(api) !== turn.signature) {
          throw new Error("画布已变化，任务暂停");
        }
        const receipt = await request<{ id: string; accepted: string }>(
          win,
          `turns/${turn.id}/played/${marker}`,
          board,
          { ticket: ticket.current, ...data },
        );
        if (receipt.id !== turn.id || receipt.accepted !== marker) {
          throw new Error("未能确认播放进度");
        }
        if (!stopped && active.current === turn) {
          setProgress("正在执行");
          setPhase("处理中");
        }
      } catch (e) {
        if (!stopped && active.current === turn) {
          const code = e instanceof CanvasRequestError ? e.code : "";
          if (
            [
              "stale-presentation",
              "not-found",
              "cancelled",
              "expired",
            ].includes(code)
          ) {
            finish(turn, message(e), true);
            return;
          }
          announce(
            code === "unavailable"
              ? "讲解已播完，请等原会话空闲后重试同步"
              : message(e),
            true,
          );
          setPhase("同步中断");
        }
      }
    };
    void send();
    return () => {
      stopped = true;
    };
  }, [api, pending, phase, announce, finish]);

  useEffect(() => {
    if (!pending || phase !== "处理中") {
      return;
    }
    const { win, board } = runtime.current!;
    const turn = pending;
    let stopped = false;
    let failures = 0;
    let timer: number;
    const current = () => !stopped && active.current === turn;
    const poll = async () => {
      if (!current()) {
        return;
      }
      // The service times task execution and paused presentations separately.
      // The relay owns the six-hour speech deadline. Leave time for the
      // following canvas response and keep the shorter non-voice timeout.
      if (
        !turn.task &&
        Date.now() - turn.started > (turn.hasVoice ? 7 * 3600000 : 610000)
      ) {
        void request(win, `turns/${turn.id}/cancel`, board, {}).catch(() => {});
        finish(turn, explain("expired"), true);
        return;
      }
      if (api.getAppState().isLoading) {
        timer = win.setTimeout(poll, 500);
        return;
      }
      try {
        const reply = await request<Result>(win, `turns/${turn.id}`, board);
        if (!current()) {
          return;
        }
        if (reply.id !== turn.id) {
          throw new Error("回复编号不匹配");
        }
        if (reply.status === "running") {
          if (reply.phase === "presenting") {
            const segment = reply.presentation;
            if (
              !segment?.playable ||
              !/^[a-f0-9]{32}$/.test(segment.id) ||
              segment.operation.type !== "lesson"
            ) {
              throw new Error("未能载入任务讲解");
            }
            if (!ticket.current) {
              setProgress("");
              setPhase("请在发起页继续");
              return;
            }
            if (!turn.task) {
              turn.task = true;
              save(win, keys.turn, turn);
            }
            if (turn.played === segment.id) {
              // The last receipt was lost. Retry that same ID only on demand.
              setProgress("");
              setPhase("同步中断");
              return;
            }
            if (signature(api) !== turn.signature) {
              throw new Error("画布已变化，任务已停止");
            }
            const preview = stageLesson(
              api,
              win.document,
              segment.id,
              segment.operation,
            );
            if (turn.owner === origin.current) {
              setVoice(null);
              authored.current.clear();
            }
            setProgress("");
            setPhase("讲解中");
            arrive({
              board,
              turn: segment.id,
              take: preview.take,
              auto:
                turn.owner === origin.current &&
                read<boolean>(win, keys.auto, true) !== false,
              sync: {
                stop: cancel,
                played: () => {
                  if (active.current !== turn || turn.played === segment.id) {
                    return;
                  }
                  try {
                    if (signature(api) !== turn.signature) {
                      throw new Error("画布已变化，任务已停止");
                    }
                    preview.commit();
                    saveTake(api, board, segment.id, preview.take.before);
                    turn.signature = signature(api);
                    turn.played = segment.id;
                    turn.started = Date.now();
                    save(win, keys.turn, turn);
                    arrive(null);
                    setPhase("正在同步");
                  } catch (e) {
                    cancel();
                    announce(message(e), true);
                  }
                },
              },
            });
            return;
          }
          setProgress(
            reply.phase === "transcribing"
              ? "转写中"
              : reply.phase === "executing"
              ? "正在执行"
              : "",
          );
          failures = 0;
          timer = win.setTimeout(
            poll,
            reply.phase === "transcribing" && Date.now() - turn.started > 60000
              ? 5000
              : 1400,
          );
          return;
        }
        if (reply.status !== "completed" || !reply.operation) {
          finish(turn, explain(reply.status), true);
          return;
        }
        if (turn.owner === origin.current) {
          setVoice(null);
          authored.current.clear();
        }
        if (signature(api) !== turn.signature) {
          finish(turn, "画布已变化，未写入旧回复", true);
          return;
        }
        try {
          const before = sheet(api);
          const result = applyReply(
            api,
            turn.id,
            reply.operation,
            win.document,
          );
          if (
            reply.playable &&
            reply.operation.type !== "clearInside" &&
            reply.operation.type !== "draw"
          ) {
            try {
              const take = saveTake(api, board, turn.id, before);
              // Fallback narration for plain text and embeds is available on demand.
              if (
                turn.owner === origin.current &&
                "steps" in reply.operation &&
                Array.isArray(reply.operation.steps) &&
                reply.operation.steps.length
              ) {
                arrive({
                  board,
                  turn: turn.id,
                  take,
                  auto: read<boolean>(win, keys.auto, true) !== false,
                });
              }
            } catch {
              announce("未能保存本轮回放，可继续编辑", true);
            }
          }
          save(win, keys.version, versions(api.getSceneElements()));
          finish(turn, result);
        } catch (e) {
          finish(turn, message(e), true);
        }
      } catch (e) {
        if (!current()) {
          return;
        }
        if (++failures < 3) {
          timer = win.setTimeout(poll, 2000);
          return;
        }
        void request(win, `turns/${turn.id}/cancel`, board, {}).catch(() => {});
        finish(turn, message(e), true);
      }
    };
    timer = win.setTimeout(poll, 500);
    return () => {
      stopped = true;
      win.clearTimeout(timer);
    };
  }, [api, pending, phase, finish, announce, cancel]);

  async function submit() {
    if (
      capturing ||
      watching ||
      !runtime.current ||
      active.current ||
      !selected ||
      !available(selected) ||
      offline
    ) {
      return;
    }
    const { win, board } = runtime.current;
    const state = api.getAppState();
    if (
      state.isLoading ||
      state.viewModeEnabled ||
      state.editingTextElement ||
      state.newElement
    ) {
      announce("请先完成当前编辑并退出查看模式", true);
      return;
    }
    if (!voice && !api.getSceneElements().length) {
      announce("请先录音，或在画布上写字、绘图", true);
      return;
    }
    if (automatic && bar.current) {
      unlockPlayback(bar.current);
    }
    const turn = {
      owner: origin.current,
      id: randomHex(win, 16),
      sessionId: selected.id,
      name: selected.name,
      signature: signature(api),
      started: Date.now(),
      hasVoice: !!voice,
    };
    ticket.current = taskTicket(win, turn.id, randomHex(win, 32));
    setNotice("");
    lock(turn);
    const isCurrent = () => active.current === turn;
    setPhase("准备中");
    setProgress("");
    try {
      const data = await snapshot(
        api,
        read<Versions>(win, keys.version, {}),
        voice ? win.document : undefined,
      );
      if (!isCurrent()) {
        return;
      }
      if (signature(api) !== turn.signature) {
        throw new Error("画布已变化，请重新提交");
      }
      const response = await request<Result>(
        win,
        voice ? "turns/voice" : "turns",
        board,
        {
          preview: data.preview,
          scene: playbackOnly
            ? data.scene
            : { ...data.scene, directDraw: true },
          ...(voice && { voiceBytes: voiceBytes(voice) }),
          ticket: ticket.current,
          authored: api
            .getSceneElements()
            .flatMap((el) =>
              el.type === "text" &&
              !el.customData?.rewireTurn &&
              authored.current.get(el.id) === el.originalText
                ? [el.id]
                : [],
            ),
          id: turn.id,
          sessionId: turn.sessionId,
        },
      );
      if (!isCurrent()) {
        return;
      }
      if (response.id !== turn.id) {
        throw new Error("提交编号不匹配");
      }
      if (voice) {
        if (response.phase !== "uploading") {
          throw new Error(explain("invalid-voice"));
        }
        await uploadVoice(win, board, turn.id, voice, isCurrent, setProgress);
        if (!isCurrent()) {
          return;
        }
        turn.started = Date.now();
        setProgress("转写中");
      }
      save(win, keys.turn, turn);
      setPhase("处理中");
    } catch (e) {
      if (!isCurrent()) {
        return;
      }
      void request(win, `turns/${turn.id}/cancel`, board, {}).catch(() => {});
      finish(turn, message(e), true);
    }
  }
  const canSubmit = selected && available(selected) && !offline;
  return (
    <>
      <EmbedLayer api={api} locked={!!pending || watching} notice={announce} />
      <div
        className="rewire-bar"
        ref={bar}
        role="group"
        aria-label="Rewire 画布问答"
        onKeyDown={(e) => e.stopPropagation()}
      >
        {notice && (
          <div role="status" className={`rewire-toast${error ? " error" : ""}`}>
            {notice}
          </div>
        )}
        <Island className="rw-toolbar" padding={1}>
          <div className="rw-brand" title="Rewire 画布问答">
            <img
              src={rewireMark}
              alt=""
              width={24}
              height={24}
              draggable={false}
            />
            <span>Rewire</span>
          </div>
          <ButtonSeparator />
          {pending ? (
            <div className="rw-running" role="status">
              {phase !== "同步中断" && <Spinner />}
              <span className="rw-name" title={pending.name}>
                {pending.name}
              </span>
              <span>{progress || phase}</span>
              {phase === "同步中断" && (
                <button
                  type="button"
                  className="rw-retry"
                  onClick={() => setPhase("正在同步")}
                >
                  重试同步
                </button>
              )}
            </div>
          ) : offline ? (
            <button
              type="button"
              className="rw-retry"
              onClick={() => setRefresh((n) => n + 1)}
              title={offline}
            >
              连接失败 · 重试
            </button>
          ) : (
            <SessionMenu
              sessions={sessions ?? []}
              selected={selected}
              onChoose={(id) => {
                setChosen(id);
                save(runtime.current!.win, keys.session, id);
              }}
            />
          )}
          {!pending && (
            <GeometryButton api={api} disabled={watching} notice={announce} />
          )}
          <div
            className={
              !pending && !watching ? "rw-audio-tools" : "rw-audio-pass"
            }
          >
            <Playback
              boardKey={() => runtime.current?.board ?? ""}
              fresh={fresh}
              pending={!!pending || capturing || !!voice}
              automatic={automatic}
              onView={watch}
              toggleAuto={() => {
                auto(!automatic);
                save(runtime.current!.win, keys.auto, !automatic);
                announce(
                  automatic
                    ? "分步讲解将准备语音，点播放后开始"
                    : "分步讲解将自动播放，普通回复直接显示",
                );
              }}
            />
            {!playbackOnly && !pending && !watching && (
              <VoiceInput
                value={voice}
                onChange={setVoice}
                onBusy={setCapturing}
                notice={announce}
              />
            )}
          </div>
          <FilledButton
            className={pending ? "rw-action cancel" : "rw-action"}
            variant={pending ? "outlined" : "filled"}
            label={pending ? "取消" : "提交"}
            disabled={watching || (!pending && (capturing || !canSubmit))}
            onClick={pending ? cancel : () => void submit()}
            title={
              pending
                ? "取消本轮提交"
                : capturing
                ? "请先停止录音"
                : voice
                ? "录音经讯飞转写后与画布一起提交。需要实际操作时，先讲方案，播完再执行"
                : "提交当前画布。需要实际操作时，先讲方案，播完再执行"
            }
          />
        </Island>
      </div>
    </>
  );
}
