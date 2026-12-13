/** Real renderer entry point with an offline Desktop bridge for the keyboard tests. */
import { installDevMock } from "../../src/renderer/src/devMock.js";
import type { BrowserPaneState, IpcEvent, UiTurnEvent } from "../../src/shared/types.js";

installDevMock();
const api = window.agenc;
const query = new URLSearchParams(location.search);
const details = query.get("find") === "details";
const sessionId = "mock-session-1";
const cwd = "/home/demo/projects/agenc-desktop";
for (const [key, value] of Object.entries({
  "app-theme": query.get("theme") === "light" ? "light" : "dark",
  "theme-glass": query.get("theme") === "glass" ? "1" : "0",
  "session-meta": JSON.stringify({
    [sessionId]: { title: "Check the reading order", continuedChat: details, pinned: true, provider: "anthropic", model: "claude-sonnet-5" },
  }),
  "last-cwd": cwd, "default-project-mode": "project", "last-provider": "anthropic", "default-model": "claude-sonnet-5",
})) localStorage.setItem("agenc-desktop:" + key, value);

if (details) {
  api.checkpointList = async () => ({ points: [{ turn: "restore-me", at: 1 }], undo: null });
  api.checkpointPreview = async () => ({ ok: true, conversation: true, files: [], skipped: [] });
  api.chatHistory = async () => [{ snapshot: { schemaVersion: 2, sessionId: "previous", entries: [
    { id: "old-user", role: "user", text: "Archived question" },
    { id: "old-answer", role: "assistant", text: "Archived answer" },
  ] } }];
  api.resolveMessagePaths = async () => ({ "report.csv": { path: cwd + "/report.csv", media: false } });
}
api.workspaceTrusted = async () => true;
api.transcript = async () => ({ schemaVersion: 2, sessionId, entries: [
  ...(query.get("find") === "1" ? Array.from({ length: 120 }, (_, i) => [
    { id: "question-" + i, role: "user" as const, text: i === 1 ? "Where is the receipt?" : "Question " + i },
    { id: "answer-" + i, role: "assistant" as const, text: i === 62 ? "Re**ce**ipt number" : i === 118 ? "RECEIPT" : "Answer " + i },
  ]).flat() : []),
  { id: "earlier-user", role: "user", clientMessageId: "restore-me", text: query.get("picture") === "1" ? "Look at /tmp/preview.png" : "Where did we leave off?" },
  { id: "earlier-answer", role: "assistant", text: details
    ? "See `report.csv`.\n\n" + "| Region ".repeat(24) + "| Value |\n" +
      "| --- ".repeat(25) + "|\n" + "| Melbourne ".repeat(24) + "| far**col**umn |"
    : query.get("timeline") === "0" ? "See https://example.test/guide" : "A previous reply in this chat." },
] });
const emit = (window as unknown as { __mockEmit: (event: IpcEvent) => void }).__mockEmit;
let count = 0;
let ids = { sessionId, operationId: "", clientMessageId: "", turnId: "" };
const event = (event: UiTurnEvent) => emit({ kind: "turn-event", ...ids, event: { ...event, turnId: ids.turnId } });
const decisions: unknown[] = [];
api.prompt = async request => {
  ids = { sessionId, operationId: request.operationId!, clientMessageId: request.clientMessageId!, turnId: "test-" + ++count };
  emit({ kind: "turn-state", turn: { ...ids, phase: "streaming", startedAt: new Date().toISOString(), permissionRequestIds: [], elicitationRequestIds: [] } });
  event({ type: "user_message_committed", messageId: ids.clientMessageId, text: request.content });
  return { accepted: true, acceptedAt: new Date().toISOString(), operationId: ids.operationId, clientMessageId: ids.clientMessageId };
};
api.permissionRespond = async (pendingId, decision) => {
  decisions.push(decision); emit({ kind: "permission-resolved", pendingId, decision }); return true;
};
api.elicitationRespond = async (pendingId, response) => {
  decisions.push(response); emit({ kind: "elicitation-resolved", pendingId }); return true;
};
api.gitPrs = async () => ({ repo: "demo/example", prs: [{ number: 7, title: "Update project notes", repo: "demo/example",
  branch: "notes", state: "open", additions: 2, deletions: 1, files: 1, author: "demo", updatedAt: new Date().toISOString(),
  url: "https://example.test/pr/7", ci: { passed: 1, failed: 0, pending: 0 }, mergeable: "clean" }] });
const page = (id: string, title: string) => ({ id, title, url: "https://example.test/" + id, loading: false });
let browser: BrowserPaneState = { ...await api.browserState(), tabs: [page("a", "Guide"), page("b", "Reference")],
  activeTabId: "a", title: "Guide", url: "https://example.test/a" };
const listeners = new Set<(value: BrowserPaneState) => void>();
const changed = (patch: Partial<BrowserPaneState>) => {
  browser = { ...browser, ...patch };
  listeners.forEach(listener => listener(browser));
};
api.browserState = async () => browser;
api.onBrowserState = listener => { listeners.add(listener); return () => listeners.delete(listener); };
api.browserShow = async visible => { changed({ visible }); };
api.browserSelectTab = async id => {
  const tab = browser.tabs.find(tab => tab.id === id)!;
  changed({ activeTabId: id, url: tab.url, title: tab.title });
};
api.browserCloseTab = async id => {
  const tabs = browser.tabs.filter(tab => tab.id !== id);
  changed({ tabs, activeTabId: tabs[0]?.id ?? "", title: tabs[0]?.title ?? "", url: tabs[0]?.url ?? "" });
};
const sites = new Set<() => void>();
api.onBrowserSites = listener => { sites.add(listener); return () => sites.delete(listener); };
api.browserMenu = async kind => { if (kind === "options") sites.forEach(show => show()); };
api.browserNavigate = async url => { changed({ url }); };

const failure = "The provider could not finish the answer.";
Object.assign(window, { fixture: {
  decisions, calls: () => count, browser: () => browser,
  backoff: () => event({ type: "provider_wait", wait: { provider: "anthropic", limited: true, retryAt: Date.now() + 15_000 } }),
  note: () => event({ type: "message_committed", messageId: "note", text: "Checking the waypoint." }),
  read: () => {
    event({ type: "tool_call", toolName: "FileRead", requestId: "read", input: { file_path: cwd + "/notes.md" } });
    event({ type: "tool_result", requestId: "read", toolName: "FileRead", output: "Project notes", isError: false });
  },
  write: (delta: string) => event({ type: "text_delta", delta, messageId: ids.turnId + "-answer" }),
  finish: (text: string) => {
    event({ type: "message_committed", text, messageId: ids.turnId + "-answer" });
    emit({ kind: "turn-result", ...ids, result: { exitCode: 0, stopReason: "completed", finalMessage: text } });
  },
  fail: (message = failure) => emit({ kind: "turn-error", ...ids, message }),
  approve: () => emit({ kind: "permission-request", permission: { ...ids, pendingId: "approve", requestId: "approve",
    toolName: "Edit", permissions: [], input: { file_path: cwd + "/notes.md", old_string: "one", new_string: "two" } } }),
  ask: () => emit({ kind: "elicitation-request", elicitation: { ...ids, pendingId: "question", kind: "request_user_input",
    questions: [{ id: "format", question: "Which format?", options: [{ label: "List" }, { label: "Table" }] }] } }),
} });
await import("../../src/renderer/index.js");
