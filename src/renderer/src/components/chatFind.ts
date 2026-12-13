import { visibleOverlay } from "../typeToComposer.js";

// Bind once for the active transcript, dispose on session changes and unmount.
// CSS ranges preserve React's nodes and the reader's selection.
const outside = ".terminal-pane,.browser-pane,.xterm,webview";
const ignored = 'input,textarea,select,[hidden],[inert],[aria-hidden="true"],script,style,' +
  ':is(button,[role="button"]):not(.message-file-link),.code-run-output';
const block = "p,li,pre,td,th,blockquote,h1,h2,h3,h4,h5,h6,div";
const allKey = "chat-find";
const oneKey = "chat-find-active";

function matchRanges(transcript: HTMLElement, query: string): Range[] {
  const found: Range[] = [];
  if (!query) return found;
  const re = new RegExp(query.replace(/[.*+?^{}$()|[\]\\]/g, "\\$&"), "giu");
  const elements = transcript.querySelectorAll<HTMLElement>(".msg-user-text,.msg-assistant > .md,.tl-note > .md");
  for (const root of elements) {
    // HistorySegment embeds another Transcript in the same chat after an agent switch.
    const owner = root.closest(".transcript");
    if (owner !== transcript && owner?.closest(".previous-chat-segment")?.closest(".transcript") !== transcript) continue;
    if (root.closest(ignored)) continue;
    const nodes: Text[] = [];
    let group: Element | null = null;
    function flush() {
      if (!nodes.length) return;
      const joined = nodes.map(n => n.data).join("");
      let i = 0, offset = 0;
      for (const hit of joined.matchAll(re)) {
        const start = hit.index!;
        const end = start + hit[0].length;
        while (offset + nodes[i]!.length <= start) offset += nodes[i++]!.length;
        const range = new Range();
        range.setStart(nodes[i]!, start - offset);
        while (offset + nodes[i]!.length < end) offset += nodes[i++]!.length;
        range.setEnd(nodes[i]!, end - offset);
        found.push(range);
      }
      nodes.length = 0;
    }
    const walker = document.createTreeWalker(root, NodeFilter.SHOW_ELEMENT | NodeFilter.SHOW_TEXT);
    for (let node = walker.nextNode(); node; node = walker.nextNode()) {
      if (node instanceof Element) {
        if (node.matches("br," + ignored)) flush();
        continue;
      }
      if (!(node instanceof Text) || !node.length) continue;
      const parent = node.parentElement;
      if (!parent || parent.closest(ignored) || !parent.checkVisibility({ visibilityProperty: true })) {
        flush();
        continue;
      }
      const current = parent.closest(block);
      if (current !== group) flush();
      group = current;
      nodes.push(node);
    }
    flush();
  }
  return found;
}

export function attachFind(transcript: HTMLElement, host: HTMLElement, onJump: () => void) {
  const bar = document.createElement("div");
  bar.className = "scoped-find";
  bar.setAttribute("role", "search");
  bar.setAttribute("aria-label", "Find in this chat");
  const field = document.createElement("input");
  field.type = "search";
  field.placeholder = "Find in chat";
  field.setAttribute("aria-label", "Find in chat");
  const count = document.createElement("output");
  count.setAttribute("aria-live", "polite");
  bar.append(field, count);
  const listeners = new AbortController();
  let hits: Range[] = [];
  let index = 0;
  let last: HTMLElement | null = null;
  let timer = 0;
  const observer = new MutationObserver(() => {
    if (!timer && field.value) timer = window.setTimeout(() => update(false), 90);
  });

  let frame = 0;
  function cancelJump() {
    if (frame) cancelAnimationFrame(frame);
    frame = 0;
  }

  // Work from the innermost scrolling box out. An expanded chart has its own
  // vertical viewport, and moving it changes the target in the transcript.
  function revealNested(hit: Range) {
    for (let el = hit.startContainer.parentElement; el && el !== transcript; el = el.parentElement) {
      if (el.scrollWidth <= el.clientWidth && el.scrollHeight <= el.clientHeight) continue;
      const style = getComputedStyle(el);
      const box = el.getBoundingClientRect();
      const rect = hit.getBoundingClientRect();
      const dx = el.scrollWidth > el.clientWidth && /^(auto|scroll)$/.test(style.overflowX);
      const dy = el.scrollHeight > el.clientHeight && /^(auto|scroll)$/.test(style.overflowY);
      if (dx) el.scrollLeft += revealDelta(rect.left, rect.right, box.left, box.width / el.offsetWidth, el.clientLeft, el.clientWidth);
      if (dy) {
        // Only the body scrolls behind the sticky column headings.
        const header = el.matches(".rich-chart-table-scroll") && hit.startContainer.parentElement?.closest("tbody")
          ? el.querySelector("thead th") : null;
        const inset = header?.getBoundingClientRect().height ?? 0;
        el.scrollTop += revealDelta(rect.top, rect.bottom, box.top, box.height / el.offsetHeight, el.clientTop, el.clientHeight, inset);
      }
    }
  }

  function revealDelta(start: number, end: number, origin: number, scale: number, border: number, size: number, inset = 0) {
    if (!scale || !size || end <= start) return 0;
    const low = origin + border * scale + inset;
    const high = origin + (border + size) * scale;
    if (start >= low && end <= high) return 0;
    // Use the whole range, including fragments across Markdown formatting.
    return (end - start > high - low ? start - low : (start + end - low - high) / 2) / scale;
  }

  // Long timelines use content-visibility:auto. Scrolling into a set of
  // previously skipped rows replaces their estimated heights over several paints.
  function jump(to: Range) {
    let moved = false;
    let remaining = 10;
    function align() {
      frame = 0;
      if (!transcript.contains(to.startContainer)) return;
      revealNested(to);
      const view = transcript.getBoundingClientRect();
      const glyph = to.getBoundingClientRect();
      if (glyph.height > 0 && view.height > 0) {
        const delta = (glyph.top + glyph.bottom - view.top - view.bottom) / 2;
        if (Math.abs(delta) > 1 && transcript.scrollHeight > transcript.clientHeight) {
          const before = transcript.scrollTop;
          transcript.scrollTop += delta * transcript.clientHeight / view.height;
          if (!moved && transcript.scrollTop !== before) {
            moved = true;
            onJump();
          }
        }
      }
      if (--remaining) frame = requestAnimationFrame(align);
    }
    align();
  }
  for (const event of ["wheel", "touchstart", "pointerdown"]) {
    transcript.addEventListener(event, cancelJump, { passive: true, signal: listeners.signal });
  }

  function show(move: boolean) {
    cancelJump();
    CSS.highlights.delete(oneKey);
    const current = hits[index];
    count.textContent = current ? (index + 1) + " of " + hits.length : field.value ? "No matches" : "";
    if (!current) return;
    const highlight = new Highlight(current);
    highlight.priority = 1;
    CSS.highlights.set(oneKey, highlight);
    if (move) jump(current);
  }

  function update(move: boolean) {
    window.clearTimeout(timer);
    timer = 0;
    CSS.highlights.delete(allKey);
    const old = hits[index];
    hits = matchRanges(transcript, field.value);
    if (hits.length) {
      const highlight = new Highlight();
      for (const range of hits) highlight.add(range);
      CSS.highlights.set(allKey, highlight);
    }
    const same = old && hits.findIndex(hit => hit.startContainer === old.startContainer &&
      hit.startOffset === old.startOffset);
    if (move || !hits.length) index = 0;
    else if (same !== undefined && same >= 0) index = same;
    else index = Math.min(index, hits.length - 1);
    show(move);
  }

  function next(step: number) {
    if (timer) update(false);
    if (!hits.length) return;
    index = (index + step + hits.length) % hits.length;
    show(true);
  }

  function close(restore = true) {
    cancelJump();
    observer.disconnect();
    window.clearTimeout(timer);
    timer = 0;
    hits = [];
    field.value = "";
    count.textContent = "";
    CSS.highlights?.delete(allKey);
    CSS.highlights?.delete(oneKey);
    bar.remove();
    if (restore && last?.isConnected) last.focus({ preventScroll: true });
    last = null;
  }

  function button(label: string, title: string, run: () => void) {
    const btn = document.createElement("button");
    btn.textContent = label;
    btn.type = "button";
    btn.title = title;
    btn.setAttribute("aria-label", title);
    btn.addEventListener("click", run);
    bar.append(btn);
  }
  button("↑", "Previous match", () => next(-1));
  button("↓", "Next match", () => next(1));
  button("×", "Close find", () => close());
  field.addEventListener("input", () => update(true));

  // A popup can unmount in its own key handler before the event reaches window.
  // Remember which keys it owned without cancelling them or moving focus.
  const popupKeys = new WeakSet<KeyboardEvent>();
  function onCapture(e: KeyboardEvent) {
    if (!bar.isConnected || e.key !== "Escape") return;
    if (popupOpen()) popupKeys.add(e);
  }

  function popupOpen() {
    return visibleOverlay() || document.querySelector(".search-overlay,.queue-menu,.media-lightbox,.git-ci-pop,.composer-add-menu,.link-card-menu") ||
      document.activeElement?.closest('[aria-modal="true"],[role="menu"],[role="listbox"],.overlay');
  }

  function onKey(e: KeyboardEvent) {
    if (e.defaultPrevented || e.isComposing || e.composedPath().some(el => el instanceof Element && el.matches(outside))) return;
    const primary = window.agenc?.platform === "darwin" ? e.metaKey && !e.ctrlKey : e.ctrlKey && !e.metaKey;
    const open = primary && !e.shiftKey && !e.altKey && e.key.toLowerCase() === "f";
    if (!open && !(bar.isConnected && (e.key === "Escape" || e.key === "Enter"))) return;
    if (e.key === "Escape" ? popupKeys.has(e) : popupOpen()) return;
    if (open) {
      if (!transcript.isConnected || !transcript.checkVisibility() || !CSS.highlights) return;
      if (document.activeElement?.closest(outside)) return;
      e.preventDefault();
      if (!bar.isConnected) {
        last = document.activeElement instanceof HTMLElement ? document.activeElement : null;
        host.append(bar);
        observer.observe(transcript, {
          subtree: true, childList: true, characterData: true, attributeFilter: ["hidden", "inert", "aria-hidden", "open"],
        });
      }
      field.focus();
      field.select();
    } else if (bar.isConnected && e.key === "Escape") {
      e.preventDefault();
      e.stopPropagation();
      close();
    } else if (document.activeElement === field && e.key === "Enter") {
      e.preventDefault();
      e.stopPropagation();
      next(e.shiftKey ? -1 : 1);
    }
  }
  // Let focused controls handle the key first. In particular, restoring focus
  // during capture would commit a queued edit through its blur handler.
  window.addEventListener("keydown", onCapture, { capture: true, signal: listeners.signal });
  window.addEventListener("keydown", onKey, { signal: listeners.signal });
  return () => { listeners.abort(); close(false); };
}
