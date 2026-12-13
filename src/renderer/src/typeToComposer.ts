import { useEffect, type RefObject } from "react";

/**
 * Typing anywhere in the window writes into the message box (product decision, 2026-11-22),
 * as in Codex's app: a character typed while nothing that takes typing has focus
 * moves focus to the box first, so the key lands there. Shortcuts, Enter, Tab,
 * arrows, a text selection being read or copied, and an open dialog or menu are
 * left alone. Settings has no message box: there the same rule writes into its
 * search (useTypeToBox).
 */
export interface TypingScene {
  readonly key: string;
  readonly modified: boolean;
  readonly composing: boolean;
  readonly handled: boolean;
  /** Focus is on something that takes typing of its own (a field, an editor, a terminal). */
  readonly focusTakesTyping: boolean;
  readonly focusIsBox: boolean;
  /** Focus is on a control that Space presses (a button, a radio, a checkbox, a tab, a link, a menu item). */
  readonly focusIsControl: boolean;
  readonly boxUsable: boolean;
  readonly overlayOpen: boolean;
  readonly textSelected: boolean;
}

export function typeGoesToComposer(scene: TypingScene): boolean {
  if (scene.handled || scene.composing || scene.modified) return false;
  if (scene.key.length !== 1) return false;
  // Space presses the focused control; it only goes to the box when nothing is focused.
  if (scene.key === " " && scene.focusIsControl) return false;
  if (!scene.boxUsable || scene.focusIsBox) return false;
  return !scene.focusTakesTyping && !scene.overlayOpen && !scene.textSelected;
}

const TAKES_TYPING = "input, textarea, select, [contenteditable=''], [contenteditable='true'], [role='textbox'], [role='combobox'], [role='searchbox'], .xterm, [role='listbox'], [role='menu'], [role='tree'], [role='grid'], [role='tablist']";
const CONTROL = "button, a[href], summary, [role='button'], [role='radio'], [role='checkbox'], [role='switch'], [role='tab'], [role='menuitem'], [role='menuitemradio'], [role='menuitemcheckbox'], [role='option'], [tabindex]:not([tabindex='-1'])";

type Focusable = { readonly isContentEditable?: boolean; closest?: (selector: string) => unknown; matches?: (selector: string) => boolean };
// Duck-typed so the rule also holds where the page has no HTMLElement (tests run without a full DOM).
const asFocusable = (value: unknown): Focusable | null =>
  value !== null && typeof value === "object" && typeof (value as Focusable).closest === "function" ? value as Focusable : null;
const OVERLAY = "[role='dialog'], dialog[open], [role='menu'], [role='listbox']";

// Inline approval and plan cards have a dialog role but sit in the conversation.
export function isInlineApprovalCard(element: Element): boolean {
  return element.matches(".tl-ask .perm-sheet");
}

// Non-modal dialogs such as Restore can leave focus on the trigger.
// Menus can stay in the page while closed (the permission menu does), so only a shown one counts.
export function visibleOverlay(): boolean {
  for (const element of document.querySelectorAll<HTMLElement>(OVERLAY)) {
    if (isInlineApprovalCard(element)) continue;
    if (element.getClientRects().length === 0) continue;
    if (element.closest("[hidden], [inert], [aria-hidden='true']") !== null) continue;
    const style = getComputedStyle(element);
    if (style.visibility === "hidden" || style.display === "none" || Number(style.opacity) === 0) continue;
    return true;
  }
  return false;
}

type TypingBox = HTMLTextAreaElement | HTMLInputElement;

/**
 * Moves a character typed while nothing that takes typing has focus into
 * `box`, by the rule above. `onTake` runs once focus is there, before the
 * key lands; pass a stable function.
 */
export function useTypeToBox(
  box: RefObject<TypingBox | null>,
  enabled: boolean,
  onTake?: (box: TypingBox, from: Element | null) => void,
): void {
  useEffect(() => {
    if (!enabled) return undefined;
    const onKey = (event: KeyboardEvent): void => {
      // The cheap checks first: most keys (Escape, arrows, shortcuts) never touch the page.
      if (event.defaultPrevented || event.isComposing || event.metaKey || event.ctrlKey || event.altKey) return;
      if (event.key.length !== 1) return;
      try { moveIfTyping(event); } catch { /* a page that cannot answer a query keeps its keys */ }
    };
    const moveIfTyping = (event: KeyboardEvent): void => {
      const target = box.current;
      const active = document.activeElement;
      const focused = asFocusable(active);
      const selection = window.getSelection();
      const go = typeGoesToComposer({
        key: event.key,
        modified: event.metaKey || event.ctrlKey || event.altKey,
        composing: event.isComposing,
        handled: event.defaultPrevented,
        focusTakesTyping: focused !== null && active !== target
          && (focused.isContentEditable === true || focused.closest?.(TAKES_TYPING) != null),
        focusIsBox: active === target,
        focusIsControl: focused !== null && active !== target && focused.matches?.(CONTROL) === true,
        boxUsable: target !== null && target.isConnected && !target.disabled && !target.readOnly
          && target.getClientRects().length > 0,
        overlayOpen: visibleOverlay(),
        textSelected: selection !== null && !selection.isCollapsed && selection.toString().length > 0,
      });
      if (!go || target === null) return;
      target.focus({ preventScroll: true });
      onTake?.(target, active);
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [box, enabled, onTake]);
}

export function useTypeToComposer(box: RefObject<HTMLTextAreaElement | null>, enabled: boolean): void {
  useTypeToBox(box, enabled);
}
