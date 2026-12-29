import { useMemo, useRef, useState } from "react";

import { useExcalidrawSetAppState } from "@excalidraw/excalidraw/components/App.context";
import DropdownMenu from "@excalidraw/excalidraw/components/dropdownMenu/DropdownMenu";
import {
  DeviceDesktopIcon,
  LoadIcon,
  arrangeIcon,
  chevronDownIcon,
  chevronRight,
  emptyIcon,
  searchIcon,
  tablerCheckIcon,
} from "@excalidraw/excalidraw/components/icons";

import type { ReactNode } from "react";
import type { Session } from "./api";

export const available = (s: Session) => s.online && !s.paused && !s.busy;
const stateLabel = (s: Session) =>
  !s.online ? "离线" : s.paused ? "已暂停" : s.busy ? "忙碌" : "空闲";

export function focusCanvas(source: HTMLElement) {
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

type Branch = {
  id: string;
  name: string;
  kind: "host" | "project" | "folder";
  children: Map<string, Branch | Session>;
  total: number;
  idle: number;
};

function branch(id: string, name: string, kind: Branch["kind"]): Branch {
  return { id, name, kind, children: new Map(), total: 0, idle: 0 };
}

// The service walks Rewire's sibling order. Insertion order preserves
// interleaved folders and sessions without creating empty folders.
function groupSessions(sessions: Session[]) {
  const hosts = new Map<string, Branch>();
  for (const session of sessions) {
    const id = session.nodeId ?? "";
    let parent = hosts.get(id);
    if (!parent) {
      parent = branch(id, session.nodeName || "其他会话", "host");
      hosts.set(id, parent);
    }
    const idle = Number(available(session));
    parent.total++;
    parent.idle += idle;
    for (const group of session.trail ?? []) {
      let child: Branch | Session | undefined = parent.children.get(group.id);
      if (!child || !("children" in child)) {
        child = branch(
          group.id,
          group.name,
          group.project ? "project" : "folder",
        );
        parent.children.set(group.id, child);
      }
      child.total++;
      child.idle += idle;
      parent = child;
    }
    parent.children.set(session.id, session);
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

export function SessionMenu({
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
  const [folders, setFolders] = useState<Set<string>>(new Set());
  const [query, setQuery] = useState("");
  const hosts = useMemo(() => groupSessions(sessions), [sessions]);
  const grouped = hosts.length > 1 || !!hosts[0]?.id;
  const hostFor = (session: Session) =>
    hosts.find((host) => host.id === session.nodeId);
  const pathFor = (session: Session) =>
    [
      hostFor(session)?.name,
      ...(session.trail ?? []).map((group) => group.name),
    ]
      .filter(Boolean)
      .join(" / ");
  const parentName =
    selected && (selected.trail?.at(-1)?.name ?? hostFor(selected)?.name);
  const description = selected
    ? [pathFor(selected), selected.name, stateLabel(selected)]
        .filter(Boolean)
        .join(" · ")
    : "";
  const filter = query.trim().toLowerCase();
  const words = filter.split(/\s+/);
  const results = filter
    ? sessions.filter((session) => {
        const text = `${pathFor(session)} / ${session.name}`.toLowerCase();
        return words.every((word) => text.includes(word));
      })
    : [];
  const setAppState = useExcalidrawSetAppState();
  const control = useRef<HTMLDivElement>(null);
  const search = useRef<HTMLInputElement>(null);
  const toggle = () => {
    setQuery("");
    setExpanded(selected?.nodeId ?? (hosts.length === 1 ? hosts[0].id : null));
    setFolders(new Set(selected?.trail?.map((group) => group.id)));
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
    const path = pathFor(session);
    const current = session.id === selected?.id;
    return (
      <DropdownMenu.Item
        key={session.id}
        type="button"
        className={filter ? "rw-result" : "rw-leaf"}
        selected={current}
        aria-current={current || undefined}
        disabled={!available(session)}
        icon={current ? tablerCheckIcon : emptyIcon}
        badge={<SessionStatus session={session} />}
        title={[path, session.name, stateLabel(session)]
          .filter(Boolean)
          .join(" · ")}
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
        {filter && path && <span className="rw-result-path">{path}</span>}
      </DropdownMenu.Item>
    );
  };

  const branchItem = (item: Branch): ReactNode => {
    const { id, kind, name, idle, total } = item;
    const host = kind === "host";
    const show = host ? id === expanded : folders.has(id);
    const label = host ? "主机" : kind === "project" ? "项目" : "分组";
    return (
      <div key={id} className={host ? "rw-host-group" : "rw-branch"}>
        <DropdownMenu.Item
          type="button"
          className={host ? "rw-host" : `rw-folder rw-${kind}-row`}
          icon={
            host
              ? DeviceDesktopIcon
              : kind === "project"
              ? arrangeIcon
              : LoadIcon
          }
          aria-expanded={show}
          aria-label={`${label} ${name}，共 ${total} 个会话，${idle} 个空闲`}
          title={`${label} · ${name}`}
          badge={
            <span className={host ? "rw-host-count" : "rw-folder-count"}>
              {idle}/{total}
              {host ? " 空闲" : ""}
              {show ? chevronDownIcon : chevronRight}
            </span>
          }
          onSelect={(event) => {
            event.preventDefault();
            if (host) {
              setExpanded(show ? null : id);
            } else {
              const next = new Set(folders);
              if (show) {
                next.delete(id);
              } else {
                next.add(id);
              }
              setFolders(next);
            }
          }}
        >
          {name}
        </DropdownMenu.Item>
        {show && (
          <div
            ref={host ? revealSession : undefined}
            role="group"
            className={host ? "rw-host-sessions" : "rw-children"}
            aria-label={name}
          >
            {Array.from(item.children.values(), (child) =>
              "children" in child ? branchItem(child) : sessionItem(child),
            )}
          </div>
        )}
      </div>
    );
  };

  return (
    <div
      className="rw-control"
      ref={control}
      onKeyDownCapture={(event) => {
        if (
          open &&
          event.key === "/" &&
          search.current &&
          event.target !== search.current
        ) {
          event.preventDefault();
          event.stopPropagation();
          search.current.focus();
        }
      }}
    >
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
            {parentName && (
              <>
                <bdi className="rw-host-name">{parentName}</bdi>
                <span className="rw-path-divider" aria-hidden="true">
                  /
                </span>
              </>
            )}
            <bdi className="rw-name">{selected?.name ?? "选择会话"}</bdi>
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
          {grouped && (
            <label className="rw-search">
              {searchIcon}
              <input
                ref={search}
                type="search"
                aria-label="搜索主机、项目、分组或会话"
                placeholder="搜索主机、项目、分组或会话"
                value={query}
                autoComplete="off"
                onChange={(event) => setQuery(event.target.value)}
                onKeyDown={(event) => {
                  event.stopPropagation();
                  if (event.nativeEvent.isComposing) {
                    return;
                  }
                  if (
                    event.key === "ArrowDown" ||
                    event.key === "Enter" ||
                    event.key === "Tab"
                  ) {
                    event.preventDefault();
                    control.current
                      ?.querySelector<HTMLButtonElement>(
                        ".rw-directory button:not(:disabled)",
                      )
                      ?.focus();
                  }
                }}
              />
            </label>
          )}
          <div className="rw-directory" key={filter ? "results" : "tree"}>
            {filter ? (
              results.length ? (
                results.map(sessionItem)
              ) : (
                <div className="rw-empty" role="status">
                  没有匹配的会话
                </div>
              )
            ) : !sessions.length ? (
              <DropdownMenu.Item disabled>暂无会话</DropdownMenu.Item>
            ) : grouped ? (
              hosts.map(branchItem)
            ) : (
              sessions.map(sessionItem)
            )}
          </div>
        </DropdownMenu.Content>
      </DropdownMenu>
    </div>
  );
}
