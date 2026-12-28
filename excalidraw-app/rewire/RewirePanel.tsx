import { useCallback, useEffect, useRef, useState } from "react";

import { useExcalidrawSetAppState } from "@excalidraw/excalidraw/components/App.context";
import { ButtonSeparator } from "@excalidraw/excalidraw/components/ButtonSeparator";
import { FilledButton } from "@excalidraw/excalidraw/components/FilledButton";
import { Island } from "@excalidraw/excalidraw/components/Island";
import Spinner from "@excalidraw/excalidraw/components/Spinner";
import DropdownMenu from "@excalidraw/excalidraw/components/dropdownMenu/DropdownMenu";
import {
  DeviceDesktopIcon,
  chevronDownIcon,
  emptyIcon,
  tablerCheckIcon,
} from "@excalidraw/excalidraw/components/icons";

import type { ExcalidrawImperativeAPI as API } from "@excalidraw/excalidraw/types";

import { EmbedLayer } from "./EmbedLayer";
import { Playback, unlockPlayback } from "./Playback";
import { VoiceInput } from "./VoiceInput";
import { uploadVoice } from "./voice";
import { GeometryButton } from "./geometry/Editor";
import { sheet, saveTake } from "./lesson";

import { explain, randomHex, request } from "./api";
import rewireMark from "./rewire-mark.png";
import { applyReply, signature, snapshot, versions } from "./scene";
import "./RewirePanel.scss";

import type { Session, Result } from "./api";
import type { Voice } from "./voice";
import type { Versions } from "./scene";
import type { Take } from "./lesson";

const keys = {
  board: "rewire.board.v1",
  auto: "rewire.autoplay.v1",
  session: "rewire.session.v1",
  version: "rewire.versions.v1",
  turn: "rewire.pending.v1",
};
const available = (s: Session) => s.online && !s.paused && !s.busy;
const stateLabel = (s: Session) =>
  !s.online ? "离线" : s.paused ? "已暂停" : s.busy ? "忙碌" : "空闲";
type Pending = {
  id: string;
  sessionId: string;
  name: string;
  signature: string;
  started: number;
  owner?: string;
};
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

function focusCanvas(source: HTMLElement) {
  source
    .closest<HTMLElement>(".excalidraw[tabindex]")
    ?.focus({ preventScroll: true });
}

function SessionStatus({ session }: { session: Session }) {
  const state = !session.online
    ? "offline"
    : available(session)
    ? "idle"
    : "busy";
  return (
    <span className="rw-status">
      <span className={`rw-dot ${state}`} aria-hidden="true" />
      <span>{stateLabel(session)}</span>
    </span>
  );
}

function groupSessions(sessions: Session[]) {
  const hosts = new Map<
    string,
    { id: string; name: string; items: Session[] }
  >();
  for (const session of sessions) {
    // Older servers have no node fields. Keep those sessions accessible.
    const id = session.nodeId ?? "";
    if (!hosts.has(id)) {
      hosts.set(id, { id, name: session.nodeName || "其他会话", items: [] });
    }
    hosts.get(id)!.items.push(session);
  }
  const groups = Array.from(hosts.values());
  const names = groups.map((group) => group.name);
  for (const group of groups) {
    if (names.indexOf(group.name) !== names.lastIndexOf(group.name)) {
      group.name += ` · ${group.id.slice(-6)}`;
    }
  }
  return groups.sort((a, b) =>
    a.name.localeCompare(b.name, "zh-CN", { numeric: true }),
  );
}

// Reveal the current row once when a group opens, never during status polling.
function revealSession(list: HTMLDivElement | null) {
  list?.ownerDocument.defaultView?.requestAnimationFrame(() => {
    if (!list.isConnected) {
      return;
    }
    const item = list.querySelector("[aria-current]") ?? list.firstElementChild;
    item?.scrollIntoView({ block: "nearest" });
  });
}

function SessionMenu({
  sessions,
  selected,
  onChoose,
}: {
  sessions: Session[];
  selected?: Session;
  onChoose: (id: string) => void;
}) {
  const [open, setOpen] = useState(false);
  const [expanded, setExpanded] = useState<string | null>(null);
  const hosts = groupSessions(sessions);
  const grouped = hosts.length > 1 || !!hosts[0]?.id;
  const currentHost = hosts.find((host) => host.id === selected?.nodeId);
  const description = selected
    ? [currentHost?.name, selected.name, stateLabel(selected)]
        .filter(Boolean)
        .join(" · ")
    : "";
  const setAppState = useExcalidrawSetAppState();
  const control = useRef<HTMLDivElement>(null);
  const toggle = () => {
    setExpanded(currentHost?.id ?? (hosts.length === 1 ? hosts[0].id : null));
    setOpen(!open);
    setAppState({ openMenu: null, openPopup: null });
  };
  const close = () => {
    const node = control.current;
    if (node?.contains(node.ownerDocument.activeElement)) {
      node
        .querySelector<HTMLButtonElement>(".rw-session")
        ?.focus({ preventScroll: true });
    }
    setOpen(false);
  };
  const sessionItem = (session: Session) => {
    const current = session.id === selected?.id;
    return (
      <DropdownMenu.Item
        key={session.id}
        type="button"
        selected={current}
        aria-current={current || undefined}
        disabled={!available(session)}
        icon={current ? tablerCheckIcon : emptyIcon}
        badge={<SessionStatus session={session} />}
        title={`${session.name} · ${stateLabel(session)}`}
        onClickCapture={(event) => {
          // Keep shortcuts on the canvas after a pointer selection.
          if (event.detail > 0) {
            focusCanvas(event.currentTarget);
          }
        }}
        onSelect={() => {
          if (available(session)) {
            onChoose(session.id);
          }
        }}
      >
        {session.name}
      </DropdownMenu.Item>
    );
  };
  return (
    <div className="rw-control" ref={control}>
      <DropdownMenu open={open}>
        <DropdownMenu.Trigger
          className="rw-session"
          data-testid="rewire-session-trigger"
          aria-label={
            selected
              ? `选择 Rewire 会话，当前为 ${description}`
              : "选择 Rewire 会话"
          }
          title={description || "选择 Rewire 会话"}
          onToggle={toggle}
          onKeyDown={(event) => {
            if (["Enter", " ", "ArrowDown"].includes(event.key)) {
              event.preventDefault();
              toggle();
            }
          }}
        >
          <span className="rw-selection">
            <span className="rw-name">{selected?.name ?? "选择会话"}</span>
            {currentHost && (
              <span className="rw-host-name">{currentHost.name}</span>
            )}
          </span>
          {selected && <SessionStatus session={selected} />}
          {chevronDownIcon}
        </DropdownMenu.Trigger>
        <DropdownMenu.Content
          className="rw-session-menu"
          align="center"
          side="top"
          sideOffset={12}
          collisionPadding={12}
          onClickOutside={close}
          onSelect={close}
        >
          {sessions.length === 0 && (
            <DropdownMenu.Item disabled>暂无会话</DropdownMenu.Item>
          )}
          {!grouped
            ? sessions.map(sessionItem)
            : hosts.map((host) => {
                const show = host.id === expanded;
                const count = host.items.filter(available).length;
                return (
                  <div key={host.id} className="rw-host-group">
                    <DropdownMenu.Item
                      type="button"
                      className="rw-host"
                      icon={DeviceDesktopIcon}
                      aria-expanded={show}
                      aria-label={`主机 ${host.name}，共 ${host.items.length} 个会话，${count} 个空闲`}
                      title={host.name}
                      badge={
                        <span className="rw-host-count">
                          {count}/{host.items.length} 空闲
                          {chevronDownIcon}
                        </span>
                      }
                      onSelect={(event) => {
                        event.preventDefault();
                        setExpanded(show ? null : host.id);
                      }}
                    >
                      {host.name}
                    </DropdownMenu.Item>
                    {show && (
                      <div
                        ref={revealSession}
                        role="group"
                        className="rw-host-sessions"
                        aria-label={host.name}
                      >
                        {host.items.map(sessionItem)}
                      </div>
                    )}
                  </div>
                );
              })}
        </DropdownMenu.Content>
      </DropdownMenu>
    </div>
  );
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
  const [fresh, arrive] = useState<{
    turn: string;
    board: string;
    take: Take;
    auto: boolean;
  } | null>(null);
  const [watching, watch] = useState(false);
  const origin = useRef("");
  const [sessions, setSessions] = useState<Session[]>([]);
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
  const selected = sessions.find((s) => s.id === chosen);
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
      lock(initial);
      setPhase("处理中");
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
        lock(other);
        setPhase(other ? "处理中" : "");
      }
    };
    win.addEventListener("storage", sync);
    return () => {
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

  useEffect(() => {
    if (!pending || phase === "准备中") {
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
      if (Date.now() - turn.started > 610000) {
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
          setProgress(reply.phase === "transcribing" ? "转写中" : "");
          failures = 0;
          timer = win.setTimeout(poll, 1400);
          return;
        }
        if (reply.status !== "completed" || !reply.operation) {
          finish(turn, explain(reply.status), true);
          return;
        }
        if (turn.owner === origin.current) {
          setVoice(null);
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
  }, [api, pending, phase, finish, announce]);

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
    };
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
          scene: { ...data.scene, directDraw: true },
          ...(voice && { voiceBytes: voice.wav.length }),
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
  function cancel() {
    const turn = active.current;
    if (!turn || !runtime.current) {
      return;
    }
    const { win, board } = runtime.current;
    finish(turn, "本轮已取消");
    void request(win, `turns/${turn.id}/cancel`, board, {}).catch(() => {
      if (!active.current) {
        announce("本地已取消，服务端尚未确认", true);
      }
    });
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
              <Spinner />
              <span className="rw-name" title={pending.name}>
                {pending.name}
              </span>
              <span>{progress || phase}</span>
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
              sessions={sessions}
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
            {!pending && !watching && (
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
                ? "上传录音进行讯飞转写，与当前画布一起提交给所选会话"
                : "将整张画布和图形数据提交给所选会话"
            }
          />
        </Island>
      </div>
    </>
  );
}
