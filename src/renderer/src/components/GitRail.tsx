/**
 * The git rail: pull requests of the repository this session works in,
 * stacked over the composer. One row stays visible; the rest fold behind
 * "Show N more". Each row carries the branch, the diffstat, and either its
 * CI verdict or its terminal state, and opens the PR in the integrated
 * browser. Data comes from the `gh` CLI signed in through Settings.
 */

import { timelineEnabled } from "../timeline.js";
import { isInlineApprovalCard, visibleOverlay } from "../typeToComposer.js";
import { useEffect, useMemo, useRef, useState, type ReactNode } from "react";

interface GitPr {
  readonly number: number;
  readonly title: string;
  readonly repo: string;
  readonly branch: string;
  readonly state: "open" | "draft" | "merged" | "closed";
  readonly additions: number;
  readonly deletions: number;
  readonly files: number;
  readonly author: string;
  readonly updatedAt: string;
  readonly url: string;
  readonly ci: {
    readonly passed: number;
    readonly failed: number;
    readonly pending: number;
  } | null;
}

const DISMISSED_KEY = "agenc-git-dismissed";
const COLLAPSED_ROWS = 1;

function loadDismissed(): Set<string> {
  try {
    const raw = window.localStorage.getItem(DISMISSED_KEY);
    if (raw === null) return new Set();
    const parsed: unknown = JSON.parse(raw);
    return new Set(Array.isArray(parsed) ? parsed.filter((k) => typeof k === "string") : []);
  } catch {
    return new Set();
  }
}

function saveDismissed(keys: Set<string>): void {
  try {
    // The list only ever grows; keep the tail so it cannot grow forever.
    window.localStorage.setItem(
      DISMISSED_KEY,
      JSON.stringify([...keys].slice(-400)),
    );
  } catch {
    /* storage full or blocked: dismissals just stop persisting */
  }
}

function prKey(pr: GitPr): string {
  return `${pr.repo}#${pr.number}`;
}

/** "just now" · "3h ago" · "yesterday" · "6d ago" · "Mar 2". */
function relativeAge(iso: string): string {
  const then = Date.parse(iso);
  if (Number.isNaN(then)) return "";
  const minutes = Math.round((Date.now() - then) / 60_000);
  if (minutes < 2) return "just now";
  if (minutes < 60) return `${minutes}m ago`;
  const hours = Math.round(minutes / 60);
  if (hours < 24) return `${hours}h ago`;
  const days = Math.round(hours / 24);
  if (days === 1) return "yesterday";
  if (days < 30) return `${days}d ago`;
  return new Date(then).toLocaleDateString("en-US", {
    month: "short",
    day: "numeric",
  });
}

const num = (value: number): string => value.toLocaleString("en-US");

function openInBrowserPane(url: string): void {
  void window.agenc.browserShow(true).catch(() => {});
  void window.agenc.browserNewTab(url).catch(() => {});
}

/** Octicon-style pull-request glyphs, tinted by row state. */
function StateIcon({ state }: { readonly state: GitPr["state"] }): ReactNode {
  const stroke = {
    fill: "none",
    stroke: "currentColor",
    strokeWidth: 1.5,
    strokeLinecap: "round" as const,
    strokeLinejoin: "round" as const,
  };
  if (state === "merged") {
    return (
      <svg viewBox="0 0 16 16" width="14" height="14">
        <circle cx="4" cy="3.4" r="1.7" {...stroke} />
        <circle cx="4" cy="12.6" r="1.7" {...stroke} />
        <circle cx="12" cy="8" r="1.7" {...stroke} />
        <path d="M4 5.1v5.8" {...stroke} />
        <path d="M4.2 5.4c.4 2 2.2 2.6 6 2.6" {...stroke} />
      </svg>
    );
  }
  return (
    <svg viewBox="0 0 16 16" width="14" height="14">
      <circle cx="4" cy="3.4" r="1.7" {...stroke} />
      <circle cx="4" cy="12.6" r="1.7" {...stroke} />
      <circle cx="12" cy="12.6" r="1.7" {...stroke} />
      <path d="M4 5.1v5.8" {...stroke} />
      <path d="M9.2 1.6 11 3.4 9.2 5.2M11 3.4c.7 0 1 .4 1 1.1v6.4" {...stroke} />
    </svg>
  );
}

function CiDot({ ci }: { readonly ci: NonNullable<GitPr["ci"]> }): ReactNode {
  const tone = ci.failed > 0 ? "failed" : ci.pending > 0 ? "pending" : "passed";
  return <span className={`git-ci-dot ${tone}`} />;
}

function CiPopover({
  pr,
  cwd,
  onClose,
}: {
  readonly pr: GitPr;
  readonly cwd: string;
  readonly onClose: () => void;
}): ReactNode {
  const ref = useRef<HTMLDivElement | null>(null);
  const ci = pr.ci;
  useEffect(() => {
    if (timelineEnabled() && document.activeElement?.matches(".git-ci-chip:focus-visible")) ref.current?.querySelector("input")?.focus();
  }, []);
  // GitHub's native auto-merge: flipping the box runs `gh pr merge --auto`.
  // Optimistic and quiet; the switch snaps back if gh refuses (e.g. the
  // repo has auto-merge disabled), with the reason as the row's tooltip.
  const [auto, setAuto] = useState(false);
  const [autoErr, setAutoErr] = useState("");

  useEffect(() => {
    const onDown = (event: MouseEvent): void => {
      if (
        ref.current !== null &&
        event.target instanceof Node &&
        !ref.current.contains(event.target)
      ) {
        onClose();
      }
    };
    // Tab can leave the row without dismissing the popover. Keep focus
    // where the user moved it. The row handles Escape inside it first.
    const onKey = (event: KeyboardEvent): void => {
      if (event.key !== "Escape" || event.defaultPrevented) return;
      // A viewer above CI needs the browser's native dialog cancellation.
      const inDialog = event.composedPath().some(node =>
        node instanceof Element && node.matches('dialog,[role="dialog"]') && !isInlineApprovalCard(node));
      if (inDialog || visibleOverlay() || document.querySelector(".media-lightbox,.search-overlay")) return;
      event.preventDefault();
      onClose();
    };
    window.addEventListener("mousedown", onDown);
    window.addEventListener("keydown", onKey);
    return () => {
      window.removeEventListener("mousedown", onDown);
      window.removeEventListener("keydown", onKey);
    };
  }, [onClose]);

  if (ci === null) return null;
  return (
    <div className="git-ci-pop" ref={ref}>
      <div className="git-ci-pop-title">CI monitoring</div>
      <div className="git-ci-pop-line">
        <span className="git-ci-mark ok">✓</span>
        Passed
        <span className="git-ci-count">{ci.passed}</span>
      </div>
      {ci.failed > 0 && (
        <div className="git-ci-pop-line">
          <span className="git-ci-mark bad">✕</span>
          Failed
          <span className="git-ci-count">{ci.failed}</span>
        </div>
      )}
      {ci.pending > 0 && (
        <div className="git-ci-pop-line">
          <span className="git-ci-mark run">◌</span>
          Running
          <span className="git-ci-count">{ci.pending}</span>
        </div>
      )}
      <label className="git-ci-auto" title={autoErr}>
        <input
          type="checkbox"
          checked={auto}
          onChange={(event) => {
            const enable = event.currentTarget.checked;
            setAuto(enable);
            setAutoErr("");
            void window.agenc
              .gitAutoMerge(cwd, pr.number, enable)
              .then((result) => {
                if (!result.ok) {
                  setAuto(!enable);
                  setAutoErr(result.error ?? "auto-merge failed");
                }
              })
              .catch(() => setAuto(!enable));
          }}
        />
        Auto-merge when ready
      </label>
      <button
        className="git-ci-view"
        onClick={() => {
          openInBrowserPane(`${pr.url}/checks`);
          onClose();
        }}
      >
        View checks →
      </button>
    </div>
  );
}

function HoverCard({ pr }: { readonly pr: GitPr }): ReactNode {
  const stateLabel =
    pr.state === "open"
      ? "Open"
      : pr.state === "draft"
        ? "Draft"
        : pr.state === "merged"
          ? "Merged"
          : "Closed";
  return (
    <div className="git-hover-card">
      <div className="git-hover-head">
        <span className={`git-state-badge ${pr.state}`}>{stateLabel}</span>
        <span className="git-hover-repo">
          {pr.repo} #{pr.number}
        </span>
        <span className="git-hover-age">{relativeAge(pr.updatedAt)}</span>
      </div>
      <div className="git-hover-title">{pr.title}</div>
      <div className="git-hover-meta">
        {pr.author !== "" && <span>{pr.author}</span>}
        <span>
          <span className="git-add">+{num(pr.additions)}</span>{" "}
          <span className="git-del">−{num(pr.deletions)}</span>
        </span>
        <span>
          {pr.files} file{pr.files === 1 ? "" : "s"}
        </span>
      </div>
    </div>
  );
}

function Row({
  pr,
  cwd,
  ciOpen,
  onToggleCi,
  onDismiss,
}: {
  readonly pr: GitPr;
  readonly cwd: string;
  readonly ciOpen: boolean;
  readonly onToggleCi: () => void;
  readonly onDismiss: () => void;
}): ReactNode {
  const look = timelineEnabled();
  const ciButton = useRef<HTMLButtonElement>(null);
  const [hover, setHover] = useState(false);
  const hoverTimer = useRef<number | null>(null);
  const repoName = pr.repo.split("/").pop() ?? pr.repo;
  const terminal = pr.state === "merged" || pr.state === "closed";

  return (
    <div
      className="git-row-wrap" onKeyDown={look && ciOpen ? event => {
        if (event.key === "Escape") { event.preventDefault(); onToggleCi(); ciButton.current?.focus(); }
      } : undefined}
      onMouseEnter={() => {
        hoverTimer.current = window.setTimeout(() => setHover(true), 420);
      }}
      onMouseLeave={() => {
        if (hoverTimer.current !== null) window.clearTimeout(hoverTimer.current);
        hoverTimer.current = null;
        setHover(false);
      }}
    >
      {hover && !ciOpen && <HoverCard pr={pr} />}
      <div
        className={`git-row ${pr.state}`}
        role={look ? undefined : "button"}
        tabIndex={look ? undefined : 0}
        onClick={look ? undefined : () => openInBrowserPane(pr.url)}
        onKeyDown={look ? undefined : event => {
          if (event.key === "Enter") openInBrowserPane(pr.url);
        }}
      >
        {look && <button type="button" className="git-row-open" aria-label={`Open pull request #${pr.number}, ${pr.title}`}
          onFocus={event => setHover(event.currentTarget.matches(":focus-visible"))} onBlur={() => setHover(false)}
          onClick={() => openInBrowserPane(pr.url)} />}
        <span className={`git-row-icon ${pr.state}`}>
          <StateIcon state={pr.state} />
        </span>
        <span className="git-row-number">#{pr.number}</span>
        <span className="git-row-repo">{repoName}</span>
        <span className="git-row-branch">{pr.branch}</span>
        <span className="spacer" />
        <span className="git-row-diff">
          <span className="git-add">+{num(pr.additions)}</span>
          <span className="git-del">−{num(pr.deletions)}</span>
        </span>
        {!terminal && pr.ci !== null ? (
          <button
            ref={ciButton} aria-expanded={look ? ciOpen : undefined} aria-label={look ? `CI checks for #${pr.number}` : undefined}
            className={`git-ci-chip${ciOpen ? " open" : ""}`}
            onClick={(event) => {
              event.stopPropagation();
              onToggleCi();
            }}
            title="CI checks"
          >
            <CiDot ci={pr.ci} />
            CI
            <svg viewBox="0 0 16 16" width="10" height="10" className="git-ci-caret">
              <path
                d="m4.5 6.5 3.5 3.5 3.5-3.5"
                fill="none"
                stroke="currentColor"
                strokeWidth="1.6"
                strokeLinecap="round"
                strokeLinejoin="round"
              />
            </svg>
          </button>
        ) : (
          <span className={`git-row-state ${pr.state}`}>
            {pr.state === "merged"
              ? "Merged"
              : pr.state === "closed"
                ? "Closed"
                : pr.state === "draft"
                  ? "Draft"
                  : ""}
          </span>
        )}
        <button
          className="git-row-x" aria-label={look ? `Dismiss pull request #${pr.number}` : undefined}
          title="Dismiss"
          onClick={(event) => {
            event.stopPropagation();
            onDismiss();
          }}
        >
          <svg viewBox="0 0 16 16" width="11" height="11">
            <path
              d="m4.5 4.5 7 7M11.5 4.5l-7 7"
              fill="none"
              stroke="currentColor"
              strokeWidth="1.5"
              strokeLinecap="round"
            />
          </svg>
        </button>
      </div>
      {ciOpen && <CiPopover pr={pr} cwd={cwd} onClose={onToggleCi} />}
    </div>
  );
}

/** Open and draft first, then the newest. */
function prOrder(a: GitPr, b: GitPr): number {
  const rank = (pr: GitPr): number => pr.state === "open" || pr.state === "draft" ? 0 : 1;
  return rank(a) - rank(b) || Date.parse(b.updatedAt) - Date.parse(a.updatedAt) || b.number - a.number;
}

/**
 * The repository's pull requests as a section of the workspace and git panel, the rail's own rows
 * (CI, auto-merge, open in the pane, dismiss): open ones first. Nothing when there are none.
 */
export function PullRequestRows({ cwd, prs, ciFor, onToggleCi, onDismiss }: {
  readonly cwd: string;
  readonly prs: readonly GitPr[];
  readonly ciFor: number | null;
  readonly onToggleCi: (number: number) => void;
  readonly onDismiss: (pr: GitPr) => void;
}): ReactNode {
  if (prs.length === 0) return null;
  return (
    <section className="gitp-section gitp-prs" aria-label="Pull requests">
      <div className="gitp-section-head"><span>Pull requests</span><span className="gitp-count">{prs.length}</span></div>
      <div className="git-rail-rows">
        {[...prs].sort(prOrder).map((pr) => (
          <Row key={prKey(pr)} pr={pr} cwd={cwd} ciOpen={ciFor === pr.number}
            onToggleCi={() => onToggleCi(pr.number)} onDismiss={() => onDismiss(pr)} />
        ))}
      </div>
    </section>
  );
}

/** The panel's pull requests, read like the rail reads them. The chat look has no rail in the chat. */
export function PullRequests({ cwd }: { readonly cwd: string }): ReactNode {
  const [prs, setPrs] = useState<readonly GitPr[]>([]);
  const [dismissed, setDismissed] = useState<Set<string>>(loadDismissed);
  const [ciFor, setCiFor] = useState<number | null>(null);
  useEffect(() => {
    let alive = true;
    setPrs([]);
    setCiFor(null);
    const load = (): void => {
      void window.agenc.gitPrs(cwd).then((result) => { if (alive) setPrs(result.prs); }).catch(() => {});
    };
    load();
    const timer = window.setInterval(load, 60_000);
    return () => { alive = false; window.clearInterval(timer); };
  }, [cwd]);
  const kept = useMemo(() => prs.filter((pr) => !dismissed.has(prKey(pr))), [prs, dismissed]);
  return <PullRequestRows cwd={cwd} prs={kept} ciFor={ciFor}
    onToggleCi={(number) => setCiFor((open) => (open === number ? null : number))}
    onDismiss={(pr) => setDismissed((old) => {
      const next = new Set(old);
      next.add(prKey(pr));
      saveDismissed(next);
      return next;
    })} />;
}

export function GitRail({ cwd }: { readonly cwd: string }): ReactNode {
  const [prs, setPrs] = useState<readonly GitPr[] | null>(null);
  const [local, setLocal] = useState<{
    readonly branch: string;
    readonly dirty: number;
  } | null>(null);
  const [expanded, setExpanded] = useState(false);
  const [dismissed, setDismissed] = useState<Set<string>>(loadDismissed);
  const [ciFor, setCiFor] = useState<number | null>(null);

  useEffect(() => {
    if (cwd === "") return;
    let alive = true;
    setPrs(null);
    setLocal(null);
    setExpanded(false);
    setCiFor(null);
    const load = (): void => {
      void window.agenc
        .gitPrs(cwd)
        .then((result) => {
          if (!alive) return;
          setPrs(result.prs);
          setLocal(result.local ?? null);
        })
        .catch(() => {});
    };
    load();
    const timer = window.setInterval(load, 60_000);
    return () => {
      alive = false;
      window.clearInterval(timer);
    };
  }, [cwd]);

  const visible = useMemo(() => {
    if (prs === null) return [];
    return prs.filter((pr) => !dismissed.has(prKey(pr))).sort(prOrder);
  }, [prs, dismissed]);

  if (visible.length === 0) {
    // No pull requests, but a repo with a live branch still gets its row:
    // a freshly made or cloned repo is git work too.
    if (local === null) return null;
    return (
      <div className="git-rail-anchor">
        <div className="git-rail">
          <div className="git-rail-rows">
            <div className="git-row local">
              <span className="git-row-icon open">
                <svg viewBox="0 0 16 16" width="14" height="14">
                  <circle cx="4" cy="3.4" r="1.7" fill="none" stroke="currentColor" strokeWidth="1.5" />
                  <circle cx="4" cy="12.6" r="1.7" fill="none" stroke="currentColor" strokeWidth="1.5" />
                  <circle cx="12" cy="6.4" r="1.7" fill="none" stroke="currentColor" strokeWidth="1.5" />
                  <path d="M4 5.1v5.8M4.2 9.6c.4-2 2.2-2.6 6-2.6" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" />
                </svg>
              </span>
              <span className="git-row-branch">{local.branch}</span>
              <span className="spacer" />
              <span className="git-row-state">
                {local.dirty > 0
                  ? `${local.dirty} uncommitted`
                  : "clean"}
              </span>
            </div>
          </div>
        </div>
      </div>
    );
  }
  const shown = expanded ? visible : visible.slice(0, COLLAPSED_ROWS);
  const hidden = visible.length - COLLAPSED_ROWS;

  return (
    // A reserved strip between the header and the transcript: collapsed
    // rows take layout space so they never sit on message text, and the
    // expansion drops over the transcript as its own sheet. Down on the
    // composer this fought goal/plan/todo tabs for the input's room.
    <div className="git-rail-anchor">
      <GitRailBody
        expanded={expanded}
        shown={shown}
        hidden={hidden}
        cwd={cwd}
        ciFor={ciFor}
        setCiFor={setCiFor}
        setExpanded={setExpanded}
        onDismiss={(pr) => {
          setDismissed((old) => {
            const next = new Set(old);
            next.add(prKey(pr));
            saveDismissed(next);
            return next;
          });
        }}
      />
    </div>
  );
}

function GitRailBody({
  expanded,
  shown,
  hidden,
  cwd,
  ciFor,
  setCiFor,
  setExpanded,
  onDismiss,
}: {
  readonly expanded: boolean;
  readonly shown: readonly GitPr[];
  readonly hidden: number;
  readonly cwd: string;
  readonly ciFor: number | null;
  readonly setCiFor: (updater: (open: number | null) => number | null) => void;
  readonly setExpanded: (updater: (open: boolean) => boolean) => void;
  readonly onDismiss: (pr: GitPr) => void;
}): ReactNode {
  const rowsOf = (list: readonly GitPr[]): ReactNode =>
    list.map((pr) => (
      <Row
        key={prKey(pr)}
        pr={pr}
        cwd={cwd}
        ciOpen={ciFor === pr.number}
        onToggleCi={() =>
          setCiFor((open) => (open === pr.number ? null : pr.number))
        }
        onDismiss={() => onDismiss(pr)}
      />
    ));
  const moreButton = (
    <button className="git-rail-more" onClick={() => setExpanded((open) => !open)}>
      <svg
        viewBox="0 0 16 16"
        width="10"
        height="10"
        style={{ transform: expanded ? "rotate(180deg)" : "none" }}
      >
        <path
          d="m4.5 6.5 3.5 3.5 3.5-3.5"
          fill="none"
          stroke="currentColor"
          strokeWidth="1.6"
          strokeLinecap="round"
          strokeLinejoin="round"
        />
      </svg>
      {expanded ? "Show less" : `Show ${hidden} more`}
    </button>
  );
  return (
    <div className="git-rail">
      {/* The strip keeps its button even while the sheet covers it, so
          expanding does not change the rail's height and shift the chat. */}
      <div className="git-rail-rows">{rowsOf(shown.slice(0, COLLAPSED_ROWS))}</div>
      {hidden > 0 && moreButton}
      {expanded && (
        /* The full list as a dropdown sheet over the transcript; the
           in-flow strip underneath keeps the layout still. */
        <div className="git-rail-sheet">
          <div className="git-rail-sheet-rows">{rowsOf(shown)}</div>
          {moreButton}
        </div>
      )}
    </div>
  );
}
