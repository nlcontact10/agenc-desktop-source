import { execFile } from "node:child_process";
import { createRequire } from "node:module";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { promisify } from "node:util";
import { build } from "esbuild";
import { afterAll, beforeAll, it } from "vitest";

const root = resolve(import.meta.dirname, "..");
const electron = createRequire(import.meta.url)("electron") as string;

let dir: string;

beforeAll(async () => {
  dir = await mkdtemp(join(tmpdir(), "agenc-chat-keyboard-"));
  await build({
    entryPoints: [join(root, "tests/fixtures/chat-accessibility.ts")], outfile: join(dir, "app.js"),
    bundle: true, platform: "browser", format: "esm", target: "chrome130", logLevel: "silent",
    define: { "import.meta.env.DEV": "true" },
    loader: { ".svg": "dataurl", ".png": "dataurl", ".woff2": "dataurl", ".ttf": "dataurl" },
    plugins: [{ name: "unused-audio-worklet", setup(builder) {
      builder.onResolve({ filter: /\?worker&url$/ }, () => ({ path: "audio", namespace: "fixture" }));
      builder.onLoad({ filter: /.*/, namespace: "fixture" }, () => ({ contents: 'export default "about:blank"' }));
    } }],
  });
  await writeFile(join(dir, "index.html"), '<!doctype html><html><head><meta charset="utf-8"><link rel="stylesheet" href="app.css"></head><body><div id="root"></div><script type="module" src="app.js"></script></body></html>');
});

afterAll(async () => { if (dir) await rm(dir, { force: true, recursive: true }); });

it.each(["themes", "git", "browser", "terminal", "sidebar and Market", "turns", "find", "find details", "find approval", "find queue", "find notes", "find chart", "find links", "legacy"])("drives %s with the keyboard in Chromium", async scenario => {
  const profile = join(dir, "profile-" + scenario);
  await promisify(execFile)(electron, ["--no-sandbox", "--use-mock-keychain", `--user-data-dir=${profile}`,
    join(root, "tests/fixtures/chat-accessibility-main.cjs")], {
    cwd: root, env: { ...process.env, ELECTRON_RUN_AS_NODE: "", AGENC_A11Y_TEST_DIR: dir, AGENC_A11Y_PROFILE: profile, AGENC_A11Y_SCENARIO: scenario }, timeout: 50_000,
  });
}, 60_000);
