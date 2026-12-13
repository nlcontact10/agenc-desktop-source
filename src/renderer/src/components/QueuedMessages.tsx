/**
 * Messages typed while a turn is still running. They wait in order in one
 * panel above the composer and go out as the session frees up. Steer sends
 * one immediately, stopping whatever is running; the overflow menu edits
 * it, moves it to its own chat, or turns queueing off for this session.
 * A held queue sends nothing until the user resumes it or sends: after Stop,
 * and when a prompt comes back because it may not have reached Core.
 */

import {
  useEffect,
  useRef,
  useState,
  type PointerEvent as ReactPointerEvent,
  type ReactNode,
} from "react";
import { createPortal } from "react-dom";

import { stripModePrefixes } from "./composerModes.js";
import { imageAttachmentPathsFromContent } from "../audioNotes.js";
import type { TranscriptItem } from "../sessionProjection.js";

export interface QueuedMessage {
  readonly id: string;
  readonly text: string;
  readonly textAttachments?: readonly string[];
  readonly imageAttachments?: readonly string[];
  /** Admission-failure identity to reuse only if this exact retry drains. */
  readonly retryItem?: Extract<TranscriptItem, { kind: "user" }>;
  /**
   * The message id it already went out under, when a reload left that send
   * unanswered. Sending it again under the same id lets Core deduplicate.
   */
  readonly clientMessageId?: string;
}

/**
 * Why a queue is held: the user stopped the turn, a prompt came back because
 * it never reached Core, or one came back because a reload left no way to
 * check whether it had.
 */
export type QueueHold = "stop" | "failed" | "unverified";

const HOLD_TEXT: Readonly<Record<QueueHold, string>> = {
  stop: "Paused after stop.",
  failed: "Paused. The first message was not sent.",
  unverified: "Paused. The first message may not have been sent.",
};

/**
 * Editing changes the transport payload too: only previously approved images
 * whose Markdown remains in the edited prompt may still be uploaded. Changed
 * words are a new message, so no earlier message id carries over.
 */
export function editQueuedMessage(
  item: QueuedMessage,
  text: string,
): QueuedMessage {
  const referenced = new Set(imageAttachmentPathsFromContent(text));
  const retained = (item.imageAttachments ?? []).filter((path) =>
    referenced.has(path),
  );
  const {
    textAttachments,
    imageAttachments: _previous,
    retryItem: previousRetry,
    clientMessageId: previousClientMessageId,
    ...rest
  } = item;
  const retryItem = previousRetry?.text === text ? previousRetry : undefined;
  const clientMessageId = item.text === text ? previousClientMessageId : undefined;
  const lines = new Set(text.split("\n"));
  const files = textAttachments?.filter(path => lines.has(`Attached file: ${path}`));
  return {
    ...rest,
    ...(files?.length ? { textAttachments: files } : {}),
    text,
    ...(retained.length > 0 ? { imageAttachments: retained } : {}),
    ...(retryItem !== undefined ? { retryItem } : {}),
    ...(clientMessageId !== undefined ? { clientMessageId } : {}),
  };
}

/** The glyph that marks a row as queued, and Steer's own arrow. */
function QueueGlyph(): ReactNode {
  return (
    <svg viewBox="0 0 16 16" width="14" height="14" aria-hidden="true">
      <path
        d="M3 3v6.5h7M7.5 7 10 9.5 7.5 12M3 13h1.5"
        fill="none"
        stroke="currentColor"
        strokeWidth="1.3"
        strokeLinecap="round"
        strokeLinejoin="round"
      />
    </svg>
  );
}

export function QueuedMessages({
  items,
  onSteer,
  onEdit,
  onRemove,
  onSideChat,
  onDisableQueueing,
  onReorder,
  compact = false,
  hold,
  unsaved = false,
  onResume,
}: {
  readonly items: readonly QueuedMessage[];
  /** The task list below is open and wants the room: show three and scroll. */
  readonly compact?: boolean;
  /** Nothing goes out until the user says so, and this is why. */
  readonly hold?: QueueHold;
  /** Storage refused this queue, so a reload would lose what it holds. */
  readonly unsaved?: boolean;
  /** Let a held queue go out again, in order. */
  readonly onResume?: () => void;
  /** Stop the running turn and send this one next. */
  readonly onSteer: (id: string) => void;
  readonly onEdit: (id: string, text: string) => void;
  readonly onRemove: (id: string) => void;
  readonly onSideChat: (id: string) => void;
  readonly onDisableQueueing: () => void;
  /** Drop the message at a new position in the queue. */
  readonly onReorder: (id: string, toIndex: number) => void;
}): ReactNode {
  const [editing, setEditing] = useState<string | null>(null);
  const [draft, setDraft] = useState("");
  const [menu, setMenu] = useState<{
    readonly id: string;
    readonly top: number;
    readonly right: number;
  } | null>(null);
  const inputRef = useRef<HTMLInputElement | null>(null);
  const menuRef = useRef<HTMLDivElement | null>(null);
  const menuTriggerRef = useRef<HTMLButtonElement | null>(null);
  const listRef = useRef<HTMLDivElement | null>(null);
  /** The bottom fade belongs to a list that actually runs past its box. */
  const [overflowing, setOverflowing] = useState(false);
  const [dragging, setDragging] = useState<string | null>(null);

  /**
   * Reorder by pointer rather than HTML5 drag: the rows carry buttons and
   * an input, and this keeps the drag to the parts that are not those.
   * Position comes from the rows' own boxes, so it survives any row height.
   */
  const startDrag = (event: ReactPointerEvent, id: string): void => {
    if (
      event.button !== 0 ||
      (event.target instanceof Element &&
        event.target.closest("button, input") !== null)
    ) {
      return;
    }
    event.preventDefault();
    setDragging(id);
    let current = id;
    const onMove = (move: PointerEvent): void => {
      const list = listRef.current;
      if (list === null) return;
      const rows = [...list.querySelectorAll<HTMLElement>(".queue-row")];
      const target = rows.findIndex((row) => {
        const rect = row.getBoundingClientRect();
        return move.clientY < rect.top + rect.height / 2;
      });
      const toIndex = target === -1 ? rows.length - 1 : target;
      onReorder(current, toIndex);
      current = id;
    };
    const onUp = (): void => {
      setDragging(null);
      window.removeEventListener("pointermove", onMove);
      window.removeEventListener("pointerup", onUp);
      document.body.classList.remove("row-dragging");
    };
    document.body.classList.add("row-dragging");
    window.addEventListener("pointermove", onMove);
    window.addEventListener("pointerup", onUp);
  };

  useEffect(() => {
    const list = listRef.current;
    if (list === null) return;
    const measure = (): void =>
      setOverflowing(list.scrollHeight > list.clientHeight + 1);
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(list);
    return () => observer.disconnect();
  }, [items.length]);

  useEffect(() => {
    if (editing !== null) inputRef.current?.focus();
  }, [editing]);

  useEffect(() => {
    if (menu === null) return;
    const onDown = (event: MouseEvent): void => {
      if (
        menuRef.current !== null &&
        event.target instanceof Node &&
        !menuRef.current.contains(event.target) &&
        !menuTriggerRef.current?.contains(event.target)
      ) {
        setMenu(null);
      }
    };
    const onKey = (event: KeyboardEvent): void => {
      if (event.key !== "Escape") return;
      event.preventDefault();
      setMenu(null);
      menuTriggerRef.current?.focus();
    };
    const onBlur = (): void => setMenu(null);
    // Capture outside interactions even when the clicked control stops bubbling.
    window.addEventListener("pointerdown", onDown, true);
    window.addEventListener("mousedown", onDown, true);
    window.addEventListener("click", onDown, true);
    window.addEventListener("keydown", onKey);
    window.addEventListener("blur", onBlur);
    return () => {
      window.removeEventListener("pointerdown", onDown, true);
      window.removeEventListener("mousedown", onDown, true);
      window.removeEventListener("click", onDown, true);
      window.removeEventListener("keydown", onKey);
      window.removeEventListener("blur", onBlur);
    };
  }, [menu]);

  // A queue that cannot be saved says so even while its only prompt is in
  // flight and no row is left to show.
  if (items.length === 0 && !unsaved) return null;

  const commit = (id: string): void => {
    const text = draft.trim();
    // The row edits the user's words; whatever mode instruction the
    // message was queued with rides back out with the edit.
    const original = items.find((item) => item.id === id)?.text ?? "";
    const prefix = original.slice(
      0,
      Math.max(0, original.length - stripModePrefixes(original).length),
    );
    if (text.length > 0) onEdit(id, `${prefix}${text}`);
    setEditing(null);
  };

  return (
    <div
      className={`queue ${compact ? "compact" : ""} ${overflowing ? "overflowing" : ""}`}
      ref={listRef}
    >
      {(hold !== undefined || unsaved) && (
        <div className="queue-head">
          {hold !== undefined && (
            <div className="queue-paused" role="status">
              <span className="queue-paused-text">{HOLD_TEXT[hold]}</span>
              {onResume !== undefined && (
                <button
                  className="queue-resume"
                  title="Send these in order"
                  onClick={onResume}
                >
                  Resume
                </button>
              )}
            </div>
          )}
          {unsaved && (
            <div className="queue-unsaved" role="status">
              These messages will not survive a reload.
            </div>
          )}
        </div>
      )}
      {items.map((item) => (
        <div
          className={`queue-row ${dragging === item.id ? "dragging" : ""}`}
          key={item.id}
          onPointerDown={(event) => startDrag(event, item.id)}
        >
          <span className="queue-grip" aria-hidden="true">
            <svg viewBox="0 0 10 16" width="10" height="16">
              <circle cx="3" cy="4" r="1" fill="currentColor" />
              <circle cx="7" cy="4" r="1" fill="currentColor" />
              <circle cx="3" cy="8" r="1" fill="currentColor" />
              <circle cx="7" cy="8" r="1" fill="currentColor" />
              <circle cx="3" cy="12" r="1" fill="currentColor" />
              <circle cx="7" cy="12" r="1" fill="currentColor" />
            </svg>
          </span>
          <span className="queue-glyph">
            <QueueGlyph />
          </span>
          {editing === item.id ? (
            <input
              ref={inputRef}
              className="queue-input"
              value={draft}
              onChange={(event) => setDraft(event.target.value)}
              onBlur={() => commit(item.id)}
              onKeyDown={(event) => {
                if (event.key === "Enter") commit(item.id);
                if (event.key === "Escape") {
                  event.preventDefault();
                  setEditing(null);
                }
              }}
            />
          ) : (
            <span
              className="queue-text"
              title={stripModePrefixes(item.text)}
            >
              {/* The mode's instruction rides along with the message but is
                  not what the user wrote, and showing it first made the
                  queue look like it had swallowed their text. */}
              {stripModePrefixes(item.text)}
            </span>
          )}
          <button
            className="queue-steer"
            title={
              // A held queue has no turn left to steer.
              hold !== undefined ? "Send this now" : "Send this now and stop the current turn"
            }
            onClick={() => onSteer(item.id)}
          >
            <svg viewBox="0 0 16 16" width="15" height="15" aria-hidden="true">
              <path d="M3 4v4.5h8M8.5 6 11 8.5 8.5 11" fill="none" stroke="currentColor" strokeWidth="1.35" strokeLinecap="round" strokeLinejoin="round" />
            </svg>
            {hold !== undefined ? "Send" : "Steer"}
          </button>
          <button
            className="queue-act"
            title="Remove from the queue"
            onClick={() => onRemove(item.id)}
          >
            <svg viewBox="0 0 16 16" width="17" height="17" aria-hidden="true">
              <path
                d="M3.5 4.5h9M6.5 4.5V3h3v1.5M5 4.5l.6 8h4.8l.6-8M6.8 6.8v3.6M9.2 6.8v3.6"
                fill="none"
                stroke="currentColor"
                strokeWidth="1.25"
                strokeLinecap="round"
                strokeLinejoin="round"
              />
            </svg>
          </button>
          <button
            className="queue-act"
            title="More"
            aria-expanded={menu?.id === item.id}
            onClick={(event) => {
              menuTriggerRef.current = event.currentTarget;
              const rect = event.currentTarget.getBoundingClientRect();
              setMenu(
                menu?.id === item.id
                  ? null
                  : {
                      id: item.id,
                      top: rect.bottom + 6,
                      right: window.innerWidth - rect.right,
                    },
              );
            }}
          >
            <svg viewBox="0 0 16 16" width="17" height="17" aria-hidden="true">
              <circle cx="3.2" cy="8" r="1.45" fill="currentColor" />
              <circle cx="8" cy="8" r="1.45" fill="currentColor" />
              <circle cx="12.8" cy="8" r="1.45" fill="currentColor" />
            </svg>
          </button>
        </div>
      ))}

      {menu !== null &&
        createPortal(
          <div
            className="queue-menu"
            ref={menuRef}
            style={{ top: menu.top, right: menu.right }}
          >
            <button
              className="queue-menu-item"
              onClick={() => {
                const item = items.find((entry) => entry.id === menu.id);
                setDraft(stripModePrefixes(item?.text ?? ""));
                setEditing(menu.id);
                setMenu(null);
              }}
            >
              <svg viewBox="0 0 16 16" width="14" height="14" aria-hidden="true">
                <path d="M11.2 2.6 13.4 4.8 5.6 12.6 2.6 13.4l.8-3 7.8-7.8Z" fill="none" stroke="currentColor" strokeWidth="1.3" strokeLinejoin="round" />
              </svg>
              Edit message
            </button>
            <button
              className="queue-menu-item"
              onClick={() => {
                onSideChat(menu.id);
                setMenu(null);
              }}
            >
              <svg viewBox="0 0 16 16" width="14" height="14" aria-hidden="true">
                <circle cx="8" cy="8" r="5.6" fill="none" stroke="currentColor" strokeWidth="1.3" />
                <path d="M8 5.4v5.2M5.4 8h5.2" stroke="currentColor" strokeWidth="1.3" strokeLinecap="round" />
              </svg>
              Open in side chat
            </button>
            <button
              className="queue-menu-item"
              onClick={() => {
                onDisableQueueing();
                setMenu(null);
              }}
            >
              <QueueGlyph />
              Turn off queueing
            </button>
          </div>,
          document.body,
        )}
    </div>
  );
}
