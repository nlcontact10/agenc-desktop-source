/**
 * A page the agent finished, or a reference it handed over. The whole card
 * opens in the app's browser; "Open in" offers another browser or app.
 * Local pages read their title. When Link previews is on, the main process
 * fetches metadata for remote links and sends the card a safe preview.
 */

import { useEffect, useRef, useState, type ReactNode } from "react";
import { createPortal } from "react-dom";
import type { LinkPreview } from "../../../shared/linkPreview.js";
import { motionEnabled } from "../motion.js";
import { FileLinkIcon } from "./Markdown.js";

const stroke = {
  fill: "none",
  stroke: "currentColor",
  strokeWidth: 1.4,
  strokeLinecap: "round" as const,
  strokeLinejoin: "round" as const,
};

/** Compare web targets as URLs without changing the destination we open. */
export function linkTargetKey(target: string): string {
  if (/^https?:\/\//i.test(target)) {
    try {
      return new URL(target).href;
    } catch {
      // Keep malformed targets and local paths distinct.
    }
  }
  return target;
}

/** Host used as the fallback title for remote pages; local files retain their name. */
export function linkLabel(target: string): string {
  if (/^https?:\/\//i.test(target)) {
    try {
      return new URL(target).host.replace(/^www\./i, "");
    } catch {
      return target;
    }
  }
  return target.replace(/^file:\/\//, "").split("/").filter(Boolean).pop() ?? target;
}

function linkPath(target: string): string {
  try {
    const url = new URL(target);
    return `${url.pathname.replace(/^\//, "")}${url.search}` || "/";
  } catch {
    return target;
  }
}

function kindOf(target: string): "page" | "file" {
  return /^https?:\/\//i.test(target) || /\.x?html?$/i.test(target) ? "page" : "file";
}

export function shouldFetchPreview(target: string, linkPreviews: boolean): boolean {
  return linkPreviews && /^https?:\/\//i.test(target);
}

export function requestCardPreview(
  target: string,
  linkPreviews: boolean,
  fetcher: ((url: string) => Promise<LinkPreview | null>) | undefined,
): Promise<LinkPreview | null> {
  // A bridge without previews (an older preload, a test fixture) shows the
  // plain card.
  if (typeof fetcher !== "function" || !shouldFetchPreview(target, linkPreviews)) return Promise.resolve(null);
  return fetcher(target);
}

export function linkCardClass(preview: LinkPreview | null, menuOpen: boolean): string {
  return `link-card${preview ? ` link-card-${preview.kind}` : ""}${menuOpen ? " link-card-menu-open" : ""}`;
}

function Globe(): ReactNode {
  return (
    <svg viewBox="0 0 20 20" width="16" height="16" aria-hidden="true">
      <circle cx="10" cy="10" r="7.2" {...stroke} />
      <path
        d="M2.8 10h14.4M10 2.8c1.9 2 2.9 4.5 2.9 7.2S11.9 15.2 10 17.2C8.1 15.2 7.1 12.7 7.1 10S8.1 4.8 10 2.8Z"
        {...stroke}
      />
    </svg>
  );
}

export function LinkCard({
  target,
  onOpenInPane,
  linkPreviews = true,
  initialPreview,
}: {
  readonly target: string;
  readonly onOpenInPane: (target: string) => void;
  readonly linkPreviews?: boolean;
  /** Snapshot supplied by tests or a parent that already knows the metadata. */
  readonly initialPreview?: LinkPreview | null;
}): ReactNode {
  const remote = /^https?:\/\//i.test(target);
  const [title, setTitle] = useState<string | null>(null);
  const [preview, setPreview] = useState<LinkPreview | null>(initialPreview ?? null);
  const [loading, setLoading] = useState(remote && linkPreviews && initialPreview === undefined);
  // Portalled to the viewport so a later card cannot cover the menu.
  const [menuAt, setMenuAt] = useState<{ top: number; right: number } | null>(null);
  const menuRef = useRef<HTMLDivElement | null>(null);
  const openButton = useRef<HTMLButtonElement | null>(null);

  useEffect(() => {
    if (remote) {
      setTitle(null);
      return;
    }
    let live = true;
    void window.agenc.linkTitle(target)
      .then(found => { if (live) setTitle(found); })
      .catch(() => {});
    return () => { live = false; };
  }, [target, remote]);
  useEffect(() => {
    if (!shouldFetchPreview(target, linkPreviews) || initialPreview !== undefined) {
      setLoading(false);
      setPreview(initialPreview ?? null);
      return;
    }
    let live = true;
    setPreview(null);
    setLoading(true);
    void requestCardPreview(target, linkPreviews, window.agenc.linkPreview)
      .then(found => { if (live) setPreview(found); })
      .catch(() => {})
      .finally(() => { if (live) setLoading(false); });
    return () => { live = false; };
  }, [target, remote, linkPreviews, initialPreview]);
  useEffect(() => {
    if (menuAt === null) return;
    const onDown = (event: MouseEvent): void => {
      if (
        menuRef.current !== null &&
        event.target instanceof Node &&
        !menuRef.current.contains(event.target)
      ) {
        setMenuAt(null);
      }
    };
    const onKey = (event: KeyboardEvent) => {
      if (event.key !== "Escape" || event.defaultPrevented) return;
      event.preventDefault();
      setMenuAt(null);
      openButton.current?.focus();
    };
    window.addEventListener("mousedown", onDown);
    window.addEventListener("keydown", onKey);
    return () => {
      window.removeEventListener("mousedown", onDown);
      window.removeEventListener("keydown", onKey);
    };
  }, [menuAt]);

  const kind = kindOf(target);
  const shownPreview = linkPreviews ? preview : null;
  const site = shownPreview?.siteName || linkLabel(target);
  const name = shownPreview?.kind === "post"
    ? shownPreview.author || site
    : shownPreview?.title || title || linkLabel(target);
  const accessibleName = `${name}${site !== name ? `, ${site}` : ""}`;

  return (
    <div
      className={linkCardClass(shownPreview, menuAt !== null)}
      role="button"
      tabIndex={0}
      aria-label={accessibleName}
      title={target}
      onClick={() => onOpenInPane(target)}
      onKeyDown={event => {
        if (event.key === "Enter" || event.key === " ") {
          event.preventDefault();
          onOpenInPane(target);
        }
      }}
    >
      <div className="link-card-body">
        {loading && linkPreviews ? (
          <div className="link-card-skeleton" aria-hidden="true">
            <span />
            <span />
          </div>
        ) : shownPreview?.kind === "page" ? (
          <>
            <div className="link-card-copy">
              <span className="link-card-site">
                {shownPreview.favicon
                  ? <img src={shownPreview.favicon} alt="" className="link-card-favicon" />
                  : <Globe />}
                {site}
              </span>
              {shownPreview.title && (
                <span className="link-card-title clamp-2">{shownPreview.title}</span>
              )}
              {shownPreview.description && (
                <span className="link-card-description clamp-2">{shownPreview.description}</span>
              )}
            </div>
            {shownPreview.image && (
              <img src={shownPreview.image} alt="" className="link-card-thumbnail" />
            )}
          </>
        ) : shownPreview?.kind === "post" ? (
          <div className="link-card-copy">
            <span className="link-card-post-head">
              <span className="link-card-x" aria-hidden="true">𝕏</span>
              <strong>{shownPreview.author || site}</strong>
              {shownPreview.handle && <span>@{shownPreview.handle}</span>}
              {shownPreview.handle && shownPreview.date && <span aria-hidden="true">·</span>}
              {shownPreview.date && <span>{shownPreview.date}</span>}
            </span>
            {shownPreview.description && (
              <span className="link-card-post-text clamp-5">{shownPreview.description}</span>
            )}
          </div>
        ) : shownPreview?.kind === "video" ? (
          <>
            {shownPreview.image && (
              <span className="link-card-video-image">
                <img src={shownPreview.image} alt="" />
                <span aria-hidden="true">▶</span>
              </span>
            )}
            <span className="link-card-copy">
              <span className="link-card-title clamp-2">{shownPreview.title}</span>
              <span className="link-card-site">{site}</span>
            </span>
          </>
        ) : (
          <>
            <span className="link-card-icon">
              {/* The chat look draws a local page or file with its own file icon, the one its answers' file links carry. */}
              {!remote && motionEnabled() ? <FileLinkIcon /> : kind === "page" ? <Globe /> : (
                <svg viewBox="0 0 20 20" width="18" height="18" aria-hidden="true">
                  <path
                    d="M11.4 2.8H5.6c-.9 0-1.6.7-1.6 1.6v11.2c0 .9.7 1.6 1.6 1.6h8.8c.9 0 1.6-.7 1.6-1.6V7.4l-4.6-4.6Z"
                    {...stroke}
                  />
                  <path d="M11.4 2.8v4.6H16" {...stroke} />
                </svg>
              )}
            </span>
            <span className="link-card-copy">
              <span className="link-card-title">{title ?? linkLabel(target)}</span>
              <span className="link-card-path">{remote ? linkPath(target) : target}</span>
            </span>
          </>
        )}
      </div>
      <button
        className="link-card-open-btn"
        aria-label={`Open ${name} in another application`}
        ref={openButton}
        aria-expanded={menuAt !== null}
        onKeyDown={event => {
          // Only keep the activation keys from opening the parent card.
          if (event.key === "Enter" || event.key === " ") event.stopPropagation();
        }}
        onClick={event => {
          event.stopPropagation();
          const rect = event.currentTarget.getBoundingClientRect();
          setMenuAt(menuAt === null
            ? { top: rect.bottom + 6, right: window.innerWidth - rect.right }
            : null);
        }}
      >
        Open in
        <svg viewBox="0 0 16 16" width="12" height="12" aria-hidden="true">
          <path d="M4 6.4 8 10.4l4-4" {...stroke} />
        </svg>
      </button>
      {menuAt !== null && createPortal(
        <div
          className="cwd-menu link-card-menu"
          ref={menuRef}
          style={{ position: "fixed", top: menuAt.top, right: menuAt.right }}
          onClick={event => event.stopPropagation()}
        >
          <button
            className="cwd-menu-item"
            onClick={() => {
              setMenuAt(null);
              onOpenInPane(target);
            }}
          >
            This app
          </button>
          <button
            className="cwd-menu-item"
            onClick={() => {
              setMenuAt(null);
              void window.agenc.openExternal(target).catch(() => {});
            }}
          >
            {kind === "page" ? "Your browser" : "Default application"}
          </button>
        </div>,
        document.body,
      )}
    </div>
  );
}
