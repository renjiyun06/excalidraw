import { useCallback, useEffect, useRef, useState } from "react";

import { useExcalidrawSetAppState } from "@excalidraw/excalidraw/components/App.context";
import { ButtonSeparator } from "@excalidraw/excalidraw/components/ButtonSeparator";
import { FilledButton } from "@excalidraw/excalidraw/components/FilledButton";
import { Island } from "@excalidraw/excalidraw/components/Island";
import Spinner from "@excalidraw/excalidraw/components/Spinner";
import DropdownMenu from "@excalidraw/excalidraw/components/dropdownMenu/DropdownMenu";
import {
  chevronDownIcon,
  emptyIcon,
  tablerCheckIcon,
} from "@excalidraw/excalidraw/components/icons";

import type { ExcalidrawImperativeAPI as API } from "@excalidraw/excalidraw/types";

import { EmbedLayer } from "./EmbedLayer";
import { explain, randomHex, request } from "./api";
import rewireMark from "./rewire-mark.png";
import { applyReply, signature, snapshot, versions } from "./scene";
import "./RewirePanel.scss";

import type { Session, Result } from "./api";
import type { Versions } from "./scene";

const keys = {
  board: "rewire.board.v1",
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
  const setAppState = useExcalidrawSetAppState();
  const control = useRef<HTMLDivElement>(null);
  const toggle = () => {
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
  return (
    <div className="rw-control" ref={control}>
      <DropdownMenu open={open}>
        <DropdownMenu.Trigger
          className="rw-session"
          data-testid="rewire-session-trigger"
          aria-label={
            selected
              ? `选择 Rewire 会话，当前为 ${selected.name}，${stateLabel(
                  selected,
                )}`
              : "选择 Rewire 会话"
          }
          title={
            selected
              ? `${selected.name} · ${stateLabel(selected)}`
              : "选择 Rewire 会话"
          }
          onToggle={toggle}
          onKeyDown={(event) => {
            if (["Enter", " ", "ArrowDown"].includes(event.key)) {
              event.preventDefault();
              toggle();
            }
          }}
        >
          <span className="rw-name">{selected?.name ?? "选择会话"}</span>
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
          {sessions.map((session) => {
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
  const [sessions, setSessions] = useState<Session[]>([]);
  const [chosen, setChosen] = useState("");
  const [pending, setPending] = useState<Pending | null>(null);
  const [phase, setPhase] = useState("");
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
    setChosen(read(win, keys.session, ""));
    const initial = read<Pending | null>(win, keys.turn, null);
    if (initial && /^[0-9a-f]{32}$/.test(initial.id)) {
      lock(initial);
      setPhase("处理中");
    }
    const sync = (e: StorageEvent) => {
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
    if (!pending) {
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
  }, [pending]);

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
          failures = 0;
          timer = win.setTimeout(poll, 1400);
          return;
        }
        if (reply.status !== "completed" || !reply.operation) {
          finish(turn, explain(reply.status), true);
          return;
        }
        if (signature(api) !== turn.signature) {
          finish(turn, "画布已变化，未写入旧回复", true);
          return;
        }
        try {
          const result = applyReply(api, turn.id, reply.operation);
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
  }, [api, pending, phase, finish]);

  async function submit() {
    if (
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
    if (!api.getSceneElements().length) {
      announce("请先在画布上写字或绘图", true);
      return;
    }
    const turn = {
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
    try {
      const data = await snapshot(api, read<Versions>(win, keys.version, {}));
      if (!isCurrent()) {
        return;
      }
      if (signature(api) !== turn.signature) {
        throw new Error("画布已变化，请重新提交");
      }
      const response = await request<Result>(win, "turns", board, {
        ...data,
        id: turn.id,
        sessionId: turn.sessionId,
      });
      if (!isCurrent()) {
        return;
      }
      if (response.id !== turn.id) {
        throw new Error("提交编号不匹配");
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
      <EmbedLayer api={api} locked={!!pending} notice={announce} />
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
              <span>{phase}</span>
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
          <FilledButton
            className={pending ? "rw-action cancel" : "rw-action"}
            variant={pending ? "outlined" : "filled"}
            label={pending ? "取消" : "提交"}
            disabled={!pending && !canSubmit}
            onClick={pending ? cancel : () => void submit()}
            title={
              pending ? "取消本轮提交" : "将整张画布和图形数据提交给所选会话"
            }
          />
        </Island>
      </div>
    </>
  );
}
