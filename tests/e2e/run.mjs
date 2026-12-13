/**
 * End-to-end checks against the real extension in a real browser.
 *
 * The built extension is loaded into headless Chrome over the DevTools
 * Protocol (`Extensions.loadUnpacked`) — the same mechanism Playwright uses —
 * so nothing here is stubbed: the content script really runs on a real page,
 * the popup really opens, and the keys really travel through the browser.
 *
 * Usage:
 *   pnpm build && node tests/e2e/run.mjs
 *
 * Set CHROME_PATH if Chrome is not at the usual place on your system.
 */
/**
 * NOTE FOR ANYONE EDITING THIS FILE
 *
 * Chrome is started with `detached: true` so it leads its own process group,
 * and stopped with `process.kill(-pid, ...)`, which reaches that group and
 * nothing else. Do not replace this with a name-based kill such as
 * `pkill -f "Google Chrome"`: the pattern matches every Chrome on the machine,
 * including the browser window the person running this is looking at, and it
 * kills that too. Orphaned helpers from a SIGKILLed parent also pile up and
 * make the next run hang, which is what the group kill prevents.
 *
 * Chrome is also started with `--no-sandbox`, because inside a container or an
 * agent sandbox Chrome cannot initialise its own sandbox and aborts with
 * SIGTRAP before anything can be tested.
 */
import { spawn } from "node:child_process";
import { writeSync } from "node:fs";
import { createServer } from "node:http";
import { readFile } from "node:fs/promises";
import { dirname, extname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "../..");
const EXTENSION = resolve(ROOT, ".output/chrome-mv3");
const FIXTURE = "/tests/e2e/fixtures/article.html";
const PORT = Number(process.env.CDP_PORT ?? 9419);
const HTTP_PORT = Number(process.env.HTTP_PORT ?? 8741);
const PROFILE = process.env.PROFILE_DIR ?? "/tmp/chinese-find-e2e";

const CHROME =
  process.env.CHROME_PATH ??
  "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome";

const sleep = (ms) => new Promise((done) => setTimeout(done, ms));

/** How long a single DevTools call may take before the suite fails. */
const RPC_TIMEOUT_MS = Number(process.env.RPC_TIMEOUT_MS ?? 20000);

/**
 * Stops browsers left behind by an interrupted run of this script.
 *
 * The match is the script's own profile directory, never the browser's name:
 * a name-based kill takes the window the person running this is looking at.
 */
function clearStaleBrowsers(profile) {
  try {
    const { execFileSync } = require("node:child_process");
    const pids = execFileSync("pgrep", ["-f", `user-data-dir=${profile}`], {
      encoding: "utf8",
    })
      .trim()
      .split("\n")
      .filter(Boolean)
      .map(Number);
    for (const pid of pids) {
      try {
        process.kill(pid, "SIGKILL");
      } catch {
        // already gone
      }
    }
  } catch {
    // pgrep finds nothing, which is the normal case
  }
}

/** Stops the browser this script started, and only that one. */
function killProcessGroup(child) {
  if (!child.pid) return;
  try {
    process.kill(-child.pid, "SIGKILL");
  } catch {
    try {
      child.kill("SIGKILL");
    } catch {
      // already gone
    }
  }
}

// ---------------------------------------------------------------------------
// Test harness
// ---------------------------------------------------------------------------

const results = [];

async function check(name, run) {
  const started = Date.now();
  let entry;
  try {
    const detail = await run();
    entry = { ok: true, name, detail: detail ?? "" };
  } catch (error) {
    entry = { ok: false, name, detail: error.message };
  }
  entry.ms = Date.now() - started;
  results.push(entry);
  // Written synchronously: a check that hangs should not look like a silent
  // run because stdout was still in a buffer.
  writeSync(
    1,
    `${entry.ok ? "  ✓" : "  ✗"} ${name}${entry.detail ? ` — ${entry.detail}` : ""} (${entry.ms}ms)\n`,
  );
}

function assert(condition, message) {
  if (!condition) throw new Error(message);
}

function equal(actual, expected, what) {
  const a = JSON.stringify(actual);
  const b = JSON.stringify(expected);
  if (a !== b) throw new Error(`${what}: expected ${b}, got ${a}`);
}

// ---------------------------------------------------------------------------
// Static fixture server
// ---------------------------------------------------------------------------

const MIME = {
  ".html": "text/html; charset=utf-8",
  ".js": "text/javascript",
  ".css": "text/css",
  ".json": "application/json",
  ".png": "image/png",
};

function serveFixtures() {
  const server = createServer(async (request, response) => {
    try {
      const path = decodeURIComponent(new URL(request.url, "http://x").pathname);
      const body = await readFile(join(ROOT, path));
      response.writeHead(200, {
        "content-type": MIME[extname(path)] ?? "application/octet-stream",
      });
      response.end(body);
    } catch {
      response.writeHead(404);
      response.end("not found");
    }
  });
  return new Promise((ready) => server.listen(HTTP_PORT, "127.0.0.1", () => ready(server)));
}

// ---------------------------------------------------------------------------
// DevTools Protocol plumbing
// ---------------------------------------------------------------------------

async function attach(webSocketDebuggerUrl, onEvent) {
  const socket = new WebSocket(webSocketDebuggerUrl);
  await new Promise((open) => socket.addEventListener("open", open, { once: true }));

  let nextId = 1;
  const pending = new Map();
  socket.addEventListener("message", (event) => {
    const message = JSON.parse(event.data);
    if (message.method && onEvent) onEvent(message);
    const entry = pending.get(message.id);
    if (!entry) return;
    pending.delete(message.id);
    if (message.error) entry.reject(new Error(JSON.stringify(message.error)));
    else entry.resolve(message.result);
  });

  // Every call is bounded. Without this a browser that stops answering — an
  // MV3 worker that is not warm yet, say — hangs the suite instead of failing
  // it, and a hung suite is how the last pile of orphaned Chromes happened.
  const send = (method, params = {}) => {
    const call = new Promise((resolvePromise, rejectPromise) => {
      const id = nextId++;
      pending.set(id, { resolve: resolvePromise, reject: rejectPromise });
      socket.send(JSON.stringify({ id, method, params }));
    });
    return Promise.race([
      call,
      sleep(RPC_TIMEOUT_MS).then(() => {
        throw new Error(`${method} did not answer within ${RPC_TIMEOUT_MS}ms`);
      }),
    ]);
  };

  const evaluate = async (expression, userGesture = false, contextId) => {
    const result = await send("Runtime.evaluate", {
      expression,
      returnByValue: true,
      awaitPromise: true,
      userGesture,
      ...(contextId === undefined ? {} : { contextId }),
    });
    if (result.exceptionDetails) {
      throw new Error(
        result.exceptionDetails.exception?.description ??
          result.exceptionDetails.text,
      );
    }
    return result.result.value;
  };

  return { socket, send, evaluate };
}

const targetList = async () =>
  (await fetch(`http://127.0.0.1:${PORT}/json/list`)).json();

async function waitFor(checkFn, { attempts = 60, delay = 250 } = {}) {
  for (let attempt = 0; attempt < attempts; attempt += 1) {
    try {
      const value = await checkFn();
      if (value) return value;
    } catch {
      // not ready
    }
    await sleep(delay);
  }
  return null;
}

// ---------------------------------------------------------------------------
// Driving the extension
// ---------------------------------------------------------------------------

async function main() {
  const server = await serveFixtures();
  clearStaleBrowsers(PROFILE);
  const chrome = spawn(
    CHROME,
    [
      "--headless=new",
      "--disable-gpu",
      "--no-sandbox",
      "--no-first-run",
      "--no-default-browser-check",
      "--disable-crash-reporter",
      "--hide-scrollbars",
      `--user-data-dir=${PROFILE}`,
      `--remote-debugging-port=${PORT}`,
      "about:blank",
    ],
    { stdio: "ignore", detached: true },
  );
  const stop = () => {
    // Its own group only: `chrome.kill()` leaves the helpers behind, and a
    // name-based kill would take the user's browser with it.
    killProcessGroup(chrome);
    server.close();
  };
  process.on("exit", stop);
  // A killed run must not leave a browser behind: `exit` does not fire for a
  // signal, and the leftovers are what made the next run hang.
  for (const signal of ["SIGINT", "SIGTERM"]) {
    process.on(signal, () => {
      stop();
      process.exit(1);
    });
  }

  try {
    const version = await waitFor(async () =>
      (await fetch(`http://127.0.0.1:${PORT}/json/version`)).json(),
    );
    assert(version, "Chrome never opened its debugging port");
    const browser = await attach(version.webSocketDebuggerUrl);
    const { id: extensionId } = await browser.send("Extensions.loadUnpacked", {
      path: EXTENSION,
    });
    console.log(`extension ${extensionId} · ${version.Browser}\n`);
    // An MV3 worker appears in the target list before it will answer API
    // calls; `chrome.tabs.create` never settles if asked too early.
    await sleep(1500);

    const workerTarget = await waitFor(async () =>
      (await targetList()).find(
        (target) =>
          target.type === "service_worker" &&
          target.url.startsWith(`chrome-extension://${extensionId}`),
      ),
    );
    assert(workerTarget, "the extension's service worker never started");
    const worker = await attach(workerTarget.webSocketDebuggerUrl);

    const url = (page) => `chrome-extension://${extensionId}/${page}`;
    const fixtureUrl = `http://127.0.0.1:${HTTP_PORT}${FIXTURE}`;

    /**
     * Updates stored settings. The content script learns about them through
     * `storage.onChanged`, so a check must not search in the same tick.
     */
    const writeSettings = async (patch) => {
      await worker.evaluate(
        `(async () => {
          const key = "chineseFindSettings";
          const current = (await chrome.storage.local.get(key))[key] ?? {};
          await chrome.storage.local.set({ [key]: { ...current, ...${JSON.stringify(patch)} } });
          return true;
        })()`,
        true,
      );
      await sleep(600);
    };

    /** Opens a tab on one of the static fixtures and waits for its content script. */
    const openFixturePage = async (path, urlPart) => {
      const url = `http://127.0.0.1:${HTTP_PORT}${path}`;
      const tabId = await worker.evaluate(
        `(async () => (await chrome.tabs.create({ url: ${JSON.stringify(url)}, active: true })).id)()`,
        true,
      );
      const ready = await waitFor(async () => {
        try {
          await worker.evaluate(
            `chrome.tabs.sendMessage(${tabId}, { type: "ping" })`,
            true,
          );
          return true;
        } catch {
          return false;
        }
      });
      assert(ready, "the content script never answered on the fixture page");
      const target = await waitFor(async () =>
        (await targetList()).find(
          (item) => item.type === "page" && item.url.includes(urlPart),
        ),
      );
      assert(target, "the fixture tab has no page target");
      // The content script runs in its own world, and so does the highlight
      // registry it writes to: reading it needs that world's context id.
      const contexts = [];
      const page = await attach(target.webSocketDebuggerUrl, (message) => {
        if (message.method === "Runtime.executionContextCreated") {
          contexts.push(message.params.context);
        }
      });
      await page.send("Runtime.enable");
      await page.send("Page.enable");
      await sleep(400);
      const describe = () =>
        contexts
          .map((context) => `${context.name || "(unnamed)"}:${context.auxData?.type ?? "?"}`)
          .join(", ");
      const scriptWorld = contexts.find(
        (context) =>
          context.auxData?.isDefault === false && context.auxData?.type === "isolated",
      );
      if (process.env.E2E_DEBUG) console.log(`  [contexts] ${describe()}`);
      assert(
        scriptWorld,
        `the content script has no execution context (saw: ${describe()})`,
      );
      return { tabId, page, scriptWorld: scriptWorld.id, contexts };
    };

    const openArticle = () => openFixturePage(FIXTURE, "article.html");


    /** Searches over a popup-style port, exactly as the popup does. */
    const search = async (tabId, query, options = {}) => {
      const reply = await worker.evaluate(
        `(async () => {
          const port = chrome.tabs.connect(${tabId}, { name: "chinese-find-popup" });
          return await new Promise((done) => {
            port.onMessage.addListener((message) => {
              if (message.type === "search-result") done(JSON.stringify(message));
            });
            port.postMessage({ type: "search", query: ${JSON.stringify(query)}, options: ${JSON.stringify(options)} });
            setTimeout(() => done("timeout"), 6000);
          });
        })()`,
        true,
      );
      assert(reply !== "timeout", `search "${query}" timed out`);
      return JSON.parse(reply);
    };

    /** Moves the current match, exactly as Enter or F3 does. */
    const navigate = async (tabId, step) => {
      const reply = await worker.evaluate(
        `(async () => {
          const port = chrome.tabs.connect(${tabId}, { name: "chinese-find-popup" });
          return await new Promise((done) => {
            port.onMessage.addListener((message) => {
              if (message.type === "search-result") done(JSON.stringify(message));
            });
            port.postMessage({ type: "navigate", step: ${step} });
            setTimeout(() => done("timeout"), 6000);
          });
        })()`,
        true,
      );
      assert(reply !== "timeout", `navigate ${step} timed out`);
      return JSON.parse(reply);
    };

    /** Reads the post-search state (frame count lives here, not in search-result). */
    const getState = async (tabId) => {
      const reply = await worker.evaluate(
        `(async () => {
          const port = chrome.tabs.connect(${tabId}, { name: "chinese-find-popup" });
          return await new Promise((done) => {
            port.onMessage.addListener((message) => {
              if (message.type === "state") done(JSON.stringify(message));
            });
            port.postMessage({ type: "get-state" });
            setTimeout(() => done("timeout"), 6000);
          });
        })()`,
        true,
      );
      assert(reply !== "timeout", "get-state timed out");
      return JSON.parse(reply);
    };

    /**
     * Every mark on the page, sorted. The current result lives in its own
     * bucket, so counting only the match buckets would always be one short.
     */
    const allMarks = (page, world) =>
      page
        .evaluate(
          `JSON.stringify([...CSS.highlights.values()]
             .flatMap((highlight) => [...highlight])
             .map((range) => range.toString())
             .sort())`,
          false,
          world,
        )
        .then(JSON.parse);

    /**
     * Highlights are drawn in a `requestAnimationFrame` callback, and a
     * headless page that is never painted never runs one. Asking for a
     * screenshot forces a frame, the same way scrolling into view would.
     */
    const forceFrame = (page) =>
      page.send("Page.captureScreenshot", { format: "jpeg", quality: 1 });

    const markCount = (page, world) =>
      page.evaluate(
        `[...CSS.highlights.values()].reduce((total, h) => total + h.size, 0)`,
        false,
        world,
      );

    /** The rules the content script installed, wherever it put them. */
    const installedRules = (page, world) =>
      page.evaluate(
        `(() => {
           const sheets = [...document.adoptedStyleSheets]
             .map((sheet) => [...sheet.cssRules].map((rule) => rule.cssText).join("\\n"))
             .join("\\n");
           const element = document.getElementById("chinese-find-styles");
           return sheets + (element ? element.textContent : "");
         })()`,
        false,
        world,
      );

    const closeTab = (tabId) =>
      worker.evaluate(`chrome.tabs.remove(${tabId})`, true);

    // -----------------------------------------------------------------
    // 1. A plain search, and variant matching
    // -----------------------------------------------------------------

    const { tabId, page, scriptWorld } = await openArticle();

    await check("search matches the literal query", async () => {
      await writeSettings({ matchVariants: false });
      const result = await search(tabId, "線");
      equal(result.count, 4, "count for 線 without variants");
      await forceFrame(page);
      await sleep(300);
      equal(
        await allMarks(page, scriptWorld),
        ["線", "線", "線", "線"],
        "marks without variants",
      );
      return "4 marks, all 線";
    });

    await check("variant matching folds 綫 and 线 in", async () => {
      await writeSettings({ matchVariants: true });
      const result = await search(tabId, "線");
      equal(result.count, 6, "count for 線 with variants");
      await forceFrame(page);
      await sleep(300);
      equal(
        await allMarks(page, scriptWorld),
        ["綫", "線", "線", "線", "線", "线"],
        "marks with variants",
      );
      return "6 marks: 線 ×4, 綫, 线";
    });

    await check("the current result is tracked", async () => {
      await forceFrame(page);
      const first = await page.evaluate(
        `(() => { const h = CSS.highlights.get("chinese-find-current"); return h ? [...h][0].toString() : null; })()`,
        false,
        scriptWorld,
      );
      assert(first !== null, "no current match was registered");
      const moved = await worker.evaluate(
        `(async () => {
          const port = chrome.tabs.connect(${tabId}, { name: "chinese-find-popup" });
          return await new Promise((done) => {
            port.onMessage.addListener((m) => { if (m.type === "search-result") done(JSON.stringify(m)); });
            port.postMessage({ type: "navigate", step: 1 });
            setTimeout(() => done("timeout"), 4000);
          });
        })()`,
        true,
      );
      const parsed = JSON.parse(moved);
      equal(parsed.index, 1, "index after one step");
      const stillOne = await page.evaluate(
        `CSS.highlights.get("chinese-find-current").size`,
        false,
        scriptWorld,
      );
      equal(stillOne, 1, "exactly one current match");
      return "index 0 → 1, one current match";
    });

    await check("multi-term search colours each term separately", async () => {
      const result = await search(tabId, "兔子 草原");
      equal(result.count, 3, "count for two terms");
      await forceFrame(page);
      const buckets = await page.evaluate(
        `JSON.stringify({
           term0: [...(CSS.highlights.get("chinese-find-match") ?? [])].map((r) => r.toString()).sort(),
           current: [...(CSS.highlights.get("chinese-find-current") ?? [])].map((r) => r.toString()).sort(),
           term1: [...(CSS.highlights.get("chinese-find-match-1") ?? [])].map((r) => r.toString()).sort(),
         })`,
        false,
        scriptWorld,
      ).then(JSON.parse);
      // The active result is pulled out of its term's bucket, so the first
      // term's single mark is in `current` while it is selected.
      equal(buckets.term1, ["草原", "草原"], "second term's marks");
      equal(
        [...buckets.term0, ...buckets.current].sort(),
        ["兔子"],
        "first term's marks",
      );
      equal(
        await allMarks(page, scriptWorld),
        ["兔子", "草原", "草原"],
        "every mark on the page",
      );
      return "兔子 in slot 1, 草原 ×2 in slot 2";
    });

    await check("case sensitivity follows the setting", async () => {
      await writeSettings({ matchCase: false });
      const loose = await search(tabId, "line");
      await writeSettings({ matchCase: true });
      const strict = await search(tabId, "line");
      assert(
        loose.count > strict.count,
        `insensitive (${loose.count}) should exceed sensitive (${strict.count})`,
      );
      await writeSettings({ matchCase: false });
      return `insensitive ${loose.count} vs sensitive ${strict.count}`;
    });

    // -----------------------------------------------------------------
    // 2. In-page keys and the HUD
    // -----------------------------------------------------------------

    await check("Enter and Shift+Enter move through results on the page", async () => {
      await search(tabId, "線");
      await forceFrame(page);
      const currentMark = () =>
        page.evaluate(
          `(() => {
             const range = [...(CSS.highlights.get("chinese-find-current") ?? [])][0];
             if (!range) return "none";
             const parent = range.startContainer.parentElement;
             return (parent && parent.id ? parent.id : "?") + ":" + range.startOffset;
           })()`,
          false,
          scriptWorld,
        );
      const press = async (key, code, keyCode, modifiers = 0) => {
        for (const type of ["keyDown", "keyUp"]) {
          await page.send("Input.dispatchKeyEvent", {
            type,
            key,
            code,
            windowsVirtualKeyCode: keyCode,
            nativeVirtualKeyCode: keyCode,
            modifiers,
          });
        }
        await sleep(400);
      };

      const before = await page.evaluate(
        `CSS.highlights.get("chinese-find-current").size`,
        false,
        scriptWorld,
      );
      equal(before, 1, "one current match before Enter");
      await page.evaluate(
        `(() => { document.body.tabIndex = -1; document.body.focus(); return true; })()`,
      );
      const startMark = await currentMark();

      await press("Enter", "Enter", 13);
      const afterEnter = await currentMark();
      assert(
        afterEnter !== startMark,
        `Enter did not move the current match (still ${afterEnter})`,
      );

      await press("Enter", "Enter", 13, 8); // Shift+Enter
      const afterShift = await currentMark();
      assert(
        afterShift !== afterEnter,
        `Shift+Enter did not move the current match (still ${afterShift})`,
      );

      // Enter belongs to the page's own controls: a focused field keeps it.
      await page.evaluate(
        `(() => {
           const input = document.createElement("input");
           input.id = "e2e-enter-guard";
           document.body.append(input);
           input.focus();
           return document.activeElement.id === "e2e-enter-guard";
         })()`,
      );
      await press("Enter", "Enter", 13);
      const whileFocused = await currentMark();
      equal(whileFocused, afterShift, "Enter in a field moved the search");
      await page.evaluate(
        `(() => {
           document.getElementById("e2e-enter-guard")?.remove();
           document.body.focus();
           return true;
         })()`,
      );

      await press("Escape", "Escape", 27);
      const remaining = await markCount(page, scriptWorld);
      equal(remaining, 0, "marks remaining after Escape");
      return `Enter ${startMark} → ${afterEnter}, Shift+Enter → ${afterShift}, a field kept its Enter`;
    });

    await check("the in-page HUD appears when enabled", async () => {
      await writeSettings({ showHud: true });
      await search(tabId, "線");
      const hud = await page.evaluate(`(() => {
        const host = document.getElementById("chinese-find-hud");
        if (!host) return null;
        const root = host.shadowRoot;
        return root ? root.textContent : "closed";
      })()`);
      assert(hud !== null, "no HUD host was added to the page");
      await writeSettings({ showHud: false });
      return "HUD host present (shadow root is closed by design)";
    });

    await check("highlights use the configured colours", async () => {
      await writeSettings({
        matchHighlights: [{ hex: "#00ff00", alpha: 1 }],
        currentHighlight: { hex: "#ff0000", alpha: 1 },
      });
      await search(tabId, "線");
      await forceFrame(page);
      await sleep(400);
      const rules = await installedRules(page, scriptWorld);
      // The CSSOM drops an alpha of 1 when it serialises the colour back.
      assert(
        rules.includes("rgb(0, 255, 0)"),
        `the match colour was not applied; rules were: ${JSON.stringify(rules.slice(0, 300))}`,
      );
      assert(
        rules.includes("rgb(255, 0, 0)"),
        `the current colour was not applied; rules were: ${JSON.stringify(rules.slice(0, 300))}`,
      );
      assert(
        rules.includes("::highlight(chinese-find-match) { background-color: rgb(0, 255, 0); color: rgb(0, 0, 0); }"),
        "the contrasting text colour is missing",
      );
      // Later checks (and their screenshots) should see the shipped palette,
      // not this test's neon green. Keep this in sync with
      // DEFAULT_MATCH_COLORS / DEFAULT_CURRENT_COLOR in settings-logic.ts.
      await writeSettings({
        matchHighlights: [
          { hex: "#ffff00", alpha: 1 },
          { hex: "#50be6e", alpha: 1 },
          { hex: "#5aa0ff", alpha: 1 },
          { hex: "#ff78be", alpha: 1 },
          { hex: "#b482ff", alpha: 1 },
        ],
        currentHighlight: { hex: "#ff9632", alpha: 1 },
      });
      return "custom match + current colours, each with a contrasting ink";
    });

    await check("a zero-result search picks up content that loads later", async () => {
      // YouTube comments and similar lazy sections arrive after the first
      // pass. A zero build used to stop the observer immediately, so the page
      // could never recover without another keystroke.
      await worker.evaluate(`chrome.tabs.update(${tabId}, { active: true })`, true);
      const needle = "延遲載入測試字";
      const first = await search(tabId, needle);
      equal(first.count, 0, "initial count");

      const pendingState = worker.evaluate(
        `(async () => {
           const port = chrome.tabs.connect(${tabId}, { name: "chinese-find-popup" });
           return await new Promise((done) => {
             const timer = setTimeout(() => done("timeout"), 8000);
             port.onMessage.addListener((message) => {
               if (
                 message.type === "state" &&
                 message.keyword === ${JSON.stringify(needle)} &&
                 message.count > 0
               ) {
                 clearTimeout(timer);
                 done(JSON.stringify(message));
               }
             });
             port.postMessage({ type: "get-state" });
           });
         })()`,
        true,
      );
      await sleep(300);
      await page.evaluate(
        `(() => {
           const p = document.createElement("p");
           p.id = "late-content";
           p.textContent = ${JSON.stringify(needle)};
           document.body.append(p);
           return true;
         })()`,
      );

      const state = await pendingState;
      assert(state !== "timeout", "the late content was not searched");
      return "zero results recovered when the text appeared";
    });

    page.socket.close();
    await closeTab(tabId);
    await sleep(300);

    // -----------------------------------------------------------------
    // 3. The extension's own surfaces
    // -----------------------------------------------------------------

    await check("the guide opens on install and its buttons work", async () => {
      const targets = await targetList();
      const guide = targets.find(
        (item) => item.type === "page" && item.url.includes("onboarding.html"),
      );
      assert(guide, "the first-run guide did not open on install");
      const view = await attach(guide.webSocketDebuggerUrl);
      const heading = await view.evaluate(
        `document.querySelector("h1")?.textContent?.trim()`,
      );
      assert(heading === "繁簡易搜", `unexpected heading: ${heading}`);
      const cta = await view.evaluate(
        `document.querySelector("#finish")?.textContent?.trim()`,
      );
      assert(cta === "開始使用", `unexpected call to action: ${cta}`);
      view.socket.close();
      return `h1 "${heading}", button "${cta}"`;
    });

    await check("the options page shows the stored values", async () => {
      const tabId2 = await worker.evaluate(
        `(async () => (await chrome.tabs.create({ url: ${JSON.stringify(url("options.html"))}, active: true })).id)()`,
        true,
      );
      const target = await waitFor(async () =>
        (await targetList()).find(
          (item) => item.type === "page" && item.url.includes("options.html"),
        ),
      );
      const view = await attach(target.webSocketDebuggerUrl);
      await view.send("Runtime.enable");
      await waitFor(() =>
        view.evaluate(`!!document.querySelector(".card-title")`),
      );
      // The shortcut comes from commands.getAll(), so it lands a tick later.
      await waitFor(() =>
        view.evaluate(
          `document.getElementById("shortcut-keys")?.textContent !== "讀取中…"`,
        ),
      );
      const state = await view.evaluate(
        `(() => ({
           title: document.querySelector(".card-title")?.textContent?.trim(),
           sections: [...document.querySelectorAll(".card-title")].map((h) => h.textContent.trim()),
           colours: document.querySelectorAll("input[type=color]").length,
           toggles: document.querySelectorAll(".switch input").length,
           keys: document.getElementById("shortcut-keys")?.textContent?.trim(),
           replay: !!document.getElementById("replay-guide"),
         }))()`,
      );
      equal(state.colours, 6, "colour inputs");
      equal(state.toggles, 8, "toggles");
      assert(state.sections.length >= 5, `only ${state.sections.length} sections`);
      assert(state.replay, "the options page has no replay-guide control");

      // Close the guide the install opened, so the click below has to open one.
      await worker.evaluate(
        `(async () => {
           const tabs = await chrome.tabs.query({});
           for (const tab of tabs) {
             if ((tab.url ?? "").includes("onboarding.html")) {
               await chrome.tabs.remove(tab.id);
             }
           }
           return true;
         })()`,
        true,
      );
      await sleep(300);
      await view.evaluate(`document.getElementById("replay-guide")?.click()`);
      const reopened = await waitFor(async () =>
        (await targetList()).find(
          (item) =>
            item.type === "page" && item.url.includes("onboarding.html"),
        ),
      );
      assert(reopened, "the replay control did not open the guide");
      // The guide stays open: the check after this one compares its mock with
      // the real popup, and it expects the tab the install opened.
      view.socket.close();
      await closeTab(tabId2);
      return `${state.sections.length} sections, ${state.colours} colours, ${state.toggles} toggles, shortcut "${state.keys}"`;
    });

    await check("the popup opens and reports the search", async () => {
      const opened = await worker.evaluate(
        `(async () => { try { await chrome.action.openPopup(); return "ok"; } catch (e) { return e.message; } })()`,
        true,
      );
      equal(opened, "ok", "action.openPopup");
      const target = await waitFor(async () =>
        (await targetList()).find(
          (item) => item.type === "page" && item.url.includes("popup.html"),
        ),
      );
      assert(target, "no popup target appeared");
      const view = await attach(target.webSocketDebuggerUrl);
      await view.send("Runtime.enable");
      const hasInput = await view.evaluate(
        `!!document.querySelector("#popup-query, input[type=search], input")`,
      );
      assert(hasInput, "the popup has no query input");
      view.socket.close();
      return "popup opened with its query input";
    });

    await check("the popup and the side panel share one search bar", async () => {
      // Both surfaces render the same control; the styles live in
      // src/shared/ui/search-bar.css so they cannot drift apart again.
      const open = async (page) => {
        const id = await worker.evaluate(
          `(async () => (await chrome.tabs.create({ url: ${JSON.stringify(url(page))}, active: true })).id)()`,
          true,
        );
        const target = await waitFor(async () =>
          (await targetList()).find(
            (item) => item.type === "page" && item.url.includes(page),
          ),
        );
        const view = await attach(target.webSocketDebuggerUrl);
        await view.send("Runtime.enable");
        await waitFor(() => view.evaluate(`!!document.querySelector(".search-input")`));
        // A cold profile may still be loading the CJK fallback; measuring
        // before fonts settle makes the two surfaces differ by several px.
        await view.evaluate(`document.fonts.ready.then(() => true)`);
        return { id, view };
      };

      const probe = (view) =>
        view
          .evaluate(
            `(() => {
               const style = (el, props) =>
                 Object.fromEntries(props.map((p) => [p, getComputedStyle(el)[p]]));
               const field = document.querySelector(".search-input");
               const button = document.querySelector(".input-action-btn");
               const span = document.createElement("span");
               span.style.cssText =
                 "position:absolute;visibility:hidden;white-space:pre;font:" +
                 getComputedStyle(field).font;
               span.textContent = "繁簡易搜 0123";
               document.body.append(span);
               const textWidth = span.getBoundingClientRect().width;
               span.remove();
               return JSON.stringify({
                 field: style(field, ["height","paddingTop","paddingRight","paddingBottom","paddingLeft","borderRadius","borderWidth","backgroundColor","color","fontSize"]),
                 button: style(button, ["width","height","borderRadius","backgroundColor","color","fontSize","fontWeight"]),
                 actions: style(document.querySelector(".input-actions"), ["right","gap"]),
                 divider: style(document.querySelector(".input-divider"), ["width","height","marginLeft","marginRight"]),
                 bar: style(document.querySelector(".search-bar"), ["gap"]),
                 textWidth: Math.round(textWidth * 100) / 100,
               });
             })()`,
          )
          .then(JSON.parse);

      const popup = await open("popup.html");
      const side = await open("sidepanel.html");
      const a = await probe(popup.view);
      const b = await probe(side.view);
      popup.view.socket.close();
      side.view.socket.close();
      await closeTab(popup.id);
      await closeTab(side.id);

      const differences = [];
      for (const group of Object.keys(a)) {
        if (group === "textWidth") continue;
        for (const [property, value] of Object.entries(a[group])) {
          if (b[group][property] !== value) {
            differences.push(`${group}.${property}: ${value} vs ${b[group][property]}`);
          }
        }
      }
      // The surfaces name their font stacks differently, and Chrome reports
      // them differently, but they have to lay text out the same.
      const widthGap = Math.abs(a.textWidth - b.textWidth);
      assert(
        widthGap <= 1,
        `the same string measures ${a.textWidth}px in one surface and ${b.textWidth}px in the other`,
      );
      assert(
        differences.length === 0,
        `the two search bars differ:\n    ${differences.join("\n    ")}`,
      );
      const compared = Object.values(a).reduce(
        (total, group) => total + Object.keys(group).length,
        0,
      );
      return `${compared - 1} properties identical, text within ${widthGap.toFixed(2)}px`;
    });

    await check("the popup fits a phone-width panel", async () => {
      // Firefox Android gives the popup the screen (or the extension panel),
      // not the 392px the desktop window gets. The layout must not scroll
      // sideways, and the search field must keep its room by moving the
      // actions under it. The Android UA also has no sidebar to open.
      const before = new Set(
        (await targetList())
          .filter((item) => item.url.includes("popup.html"))
          .map((item) => item.id),
      );
      const id = await worker.evaluate(
        `(async () => (await chrome.tabs.create({ url: ${JSON.stringify(url("popup.html"))}, active: true })).id)()`,
        true,
      );
      const target = await waitFor(async () =>
        (await targetList()).find(
          (item) =>
            item.type === "page" &&
            item.url.includes("popup.html") &&
            !before.has(item.id),
        ),
      );
      assert(target, "no popup target appeared");
      const view = await attach(target.webSocketDebuggerUrl);
      await view.send("Page.enable");
      await view.send("Runtime.enable");
      await view.send("Emulation.setDeviceMetricsOverride", {
        width: 360,
        height: 780,
        deviceScaleFactor: 2,
        mobile: true,
      });
      await view.send("Emulation.setTouchEmulationEnabled", {
        enabled: true,
        maxTouchPoints: 5,
      });
      await view.send("Emulation.setUserAgentOverride", {
        userAgent:
          "Mozilla/5.0 (Android 14; Mobile; rv:143.0) Gecko/143.0 Firefox/143.0",
        platform: "Linux armv8l",
      });
      await view.send("Page.reload", { ignoreCache: true });
      await waitFor(() =>
        view.evaluate(
          `document.documentElement.classList.contains("search-bar-compact")`,
        ),
      );

      const layout = JSON.parse(
        await view.evaluate(
          `JSON.stringify((() => {
             const field = document.querySelector(".search-input").getBoundingClientRect();
             const actions = document.querySelector(".input-actions").getBoundingClientRect();
             const sidebar = document.getElementById("popup-sidebar");
             return {
               overflow:
                 document.documentElement.scrollWidth -
                 document.documentElement.clientWidth,
               compact: document.documentElement.classList.contains("search-bar-compact"),
               actionsBelow: actions.top >= field.bottom - 1,
               fieldWidth: field.width,
               sidebarDisplay: sidebar ? getComputedStyle(sidebar).display : "missing",
             };
           })())`,
        ),
      );
      view.socket.close();
      await closeTab(id);

      equal(layout.overflow, 0, "horizontal overflow");
      assert(layout.compact, "the two-row layout did not switch on");
      assert(layout.actionsBelow, "the action cluster did not move under the field");
      assert(
        layout.fieldWidth >= 280,
        `the query field is only ${layout.fieldWidth}px wide`,
      );
      equal(layout.sidebarDisplay, "none", "sidebar button");

      return `no overflow at 360px, query ${Math.round(layout.fieldWidth)}px, sidebar hidden`;
    });

    await check("the settings page fits a phone", async () => {
      // Firefox Android opens options.html in a tab. Before the phone layout
      // the colour row alone was wider than the card, so the page scrolled
      // sideways and the "100%" labels were clipped.
      const before = new Set(
        (await targetList())
          .filter((item) => item.url.includes("options.html"))
          .map((item) => item.id),
      );
      const id = await worker.evaluate(
        `(async () => (await chrome.tabs.create({ url: ${JSON.stringify(url("options.html"))}, active: true })).id)()`,
        true,
      );
      const target = await waitFor(async () =>
        (await targetList()).find(
          (item) =>
            item.type === "page" &&
            item.url.includes("options.html") &&
            !before.has(item.id),
        ),
      );
      assert(target, "no settings target appeared");
      const view = await attach(target.webSocketDebuggerUrl);
      await view.send("Page.enable");
      await view.send("Runtime.enable");
      await view.send("Emulation.setTouchEmulationEnabled", {
        enabled: true,
        maxTouchPoints: 5,
      });
      await view.send("Emulation.setUserAgentOverride", {
        userAgent:
          "Mozilla/5.0 (Android 14; Mobile; rv:143.0) Gecko/143.0 Firefox/143.0",
        platform: "Linux armv8l",
      });

      const probe = async (width) => {
        await view.send("Emulation.setDeviceMetricsOverride", {
          width,
          height: 760,
          deviceScaleFactor: 2,
          mobile: true,
        });
        await view.send("Page.reload", { ignoreCache: true });
        await waitFor(() =>
          view.evaluate(`document.querySelector(".options-card") !== null`),
        );
        return JSON.parse(
          await view.evaluate(
            `JSON.stringify((() => {
               const card = document.querySelector(".options-card").getBoundingClientRect();
               const alpha = document.querySelector(".color-alpha-value").getBoundingClientRect();
               const reset = document.getElementById("reset-all").getBoundingClientRect();
               const subtitle = document.querySelector(".app-subtitle");
               return {
                 overflow:
                   document.documentElement.scrollWidth -
                   document.documentElement.clientWidth,
                 alphaInsideCard: alpha.right <= card.right - 1,
                 resetHeight: reset.height,
                 subtitle: getComputedStyle(subtitle).display,
                 shortcut: getComputedStyle(document.getElementById("shortcut-card")).display,
               };
             })())`,
          ),
        );
      };

      const phone = await probe(360);
      const narrow = await probe(320);
      view.socket.close();
      await closeTab(id);

      equal(phone.overflow, 0, "horizontal overflow at 360px");
      equal(narrow.overflow, 0, "horizontal overflow at 320px");
      assert(phone.alphaInsideCard, "the opacity label is clipped at 360px");
      assert(narrow.alphaInsideCard, "the opacity label is clipped at 320px");
      assert(
        narrow.resetHeight < 48,
        `the reset button wrapped onto ${narrow.resetHeight}px`,
      );
      equal(phone.subtitle, "none", "header breadcrumb on a phone");
      equal(phone.shortcut, "none", "desktop shortcut card on Android");

      return "no overflow at 360/320px, palette rows inside the card, shortcut card hidden";
    });

    await check("the phone popup shows the whole result list in place", async () => {
      // The popup is the only results surface on Android. It must show the
      // sentences itself, with no "see all" tab: tapping a row returns to the
      // page, and the tap must not create another tab.
      const fresh = await openArticle();
      const before = new Set(
        (await targetList())
          .filter((item) => item.url.includes("popup.html"))
          .map((item) => item.id),
      );
      const popupId = await worker.evaluate(
        `(async () => (await chrome.tabs.create({ url: ${JSON.stringify(url("popup.html"))}, active: false })).id)()`,
        true,
      );
      const target = await waitFor(async () =>
        (await targetList()).find(
          (item) =>
            item.type === "page" &&
            item.url.includes("popup.html") &&
            !before.has(item.id),
        ),
      );
      assert(target, "no popup target appeared");
      const view = await attach(target.webSocketDebuggerUrl);
      await view.send("Page.enable");
      await view.send("Runtime.enable");
      await view.send("Emulation.setDeviceMetricsOverride", {
        width: 360,
        height: 760,
        deviceScaleFactor: 2,
        mobile: true,
      });
      await view.send("Emulation.setTouchEmulationEnabled", {
        enabled: true,
        maxTouchPoints: 5,
      });
      await view.send("Emulation.setUserAgentOverride", {
        userAgent:
          "Mozilla/5.0 (Android 14; Mobile; rv:143.0) Gecko/143.0 Firefox/143.0",
        platform: "Linux armv8l",
      });
      // The popup tab is still in the background, so its active-tab query
      // finds the article, exactly like the real panel.
      await view.send("Page.reload", { ignoreCache: true });
      // Let the popup's own tabs.query/connect finish while it is still in
      // the background; activating it earlier would make the query answer
      // with the popup tab itself.
      await sleep(1200);
      const activeId = await view.evaluate(
        `(async () => {
           const [tab] = await browser.tabs.query({ active: true, currentWindow: true });
           return tab?.id ?? null;
         })()`,
      );
      assert(
        activeId === fresh.tabId,
        `the popup attached to tab ${activeId}, not ${fresh.tabId}`,
      );
      // Bring it forward: the article is now hidden behind the panel.
      await worker.evaluate(`chrome.tabs.update(${popupId}, { active: true })`, true);
      await sleep(400);

      await view.evaluate(
        `(() => {
           const input = document.getElementById("popup-query");
           input.value = "線";
           input.dispatchEvent(new Event("input", { bubbles: true }));
           return true;
         })()`,
      );
      const rows = await waitFor(async () => {
        const count = await view.evaluate(
          `document.querySelectorAll("#popup-results-list .result-item").length`,
        );
        return count > 0 ? count : null;
      });
      assert(rows, "the phone popup showed no result sentences");
      const state = JSON.parse(
        await view.evaluate(
          `JSON.stringify({
             counter: document.getElementById("popup-counter").textContent,
             rows: document.querySelectorAll("#popup-results-list .result-item").length,
             marks: document.querySelectorAll("#popup-results-list mark").length,
             previewHidden: document.getElementById("popup-results-preview").hidden,
             button: document.getElementById("popup-results") !== null,
             overflow:
               document.documentElement.scrollWidth -
               document.documentElement.clientWidth,
           })`,
        ),
      );
      assert(/\d+\/\d+/.test(state.counter), `unexpected counter ${state.counter}`);
      const total = Number(state.counter.split("/")[1]);
      equal(state.rows, total, "the popup did not show every sentence");
      equal(state.previewHidden, false, "the result preview stayed hidden");
      equal(state.button, false, "the popup still has a see-all button");
      assert(state.marks > 0, "the preview has no highlighted matches");
      equal(state.overflow, 0, "horizontal overflow in the phone popup");

      // The sentence list belongs below every control: on a small screen the
      // buttons and the hint keep their place, and only the list scrolls.
      const order = JSON.parse(
        await view.evaluate(
          `JSON.stringify((() => {
             const ids = ["popup-convert-trad", "popup-convert-simp", "popup-hint", "popup-results-preview"];
             return {
               tops: Object.fromEntries(ids.map((id) => [id, document.getElementById(id)?.getBoundingClientRect().top ?? null])),
               missing: ids.filter((id) => !document.getElementById(id)),
             };
           })())`,
        ),
      );
      equal(order.missing.length, 0, `missing controls: ${order.missing.join(", ")}`);
      assert(
        order.tops["popup-results-preview"] > order.tops["popup-convert-trad"] &&
          order.tops["popup-results-preview"] > order.tops["popup-convert-simp"] &&
          order.tops["popup-results-preview"] > order.tops["popup-hint"],
        `the preview is not below the controls: ${JSON.stringify(order)}`,
      );

      for (const width of [320, 300]) {
        await view.send("Emulation.setDeviceMetricsOverride", {
          width,
          height: 700,
          deviceScaleFactor: 2,
          mobile: true,
        });
        await sleep(100);
        const overflow = await view.evaluate(
          `document.documentElement.scrollWidth - document.documentElement.clientWidth`,
        );
        equal(overflow, 0, `horizontal overflow in the phone popup at ${width}px`);
      }

      const tabsBeforeClick = await worker.evaluate(
        `(async () => (await chrome.tabs.query({})).map((tab) => tab.id))()`,
        true,
      );
      await view.evaluate(
        `(() => {
           document.querySelector("#popup-results-list .result-item").click();
           return true;
         })()`,
      );
      const activeAfterClick = await waitFor(async () => {
        const activeTab = await worker.evaluate(
          `(async () => (await chrome.tabs.query({ active: true, currentWindow: true }))[0]?.id ?? null)()`,
          true,
        );
        return activeTab === fresh.tabId ? activeTab : null;
      });
      assert(activeAfterClick, "tapping a sentence did not return to the page");
      const tabsAfterClick = await worker.evaluate(
        `(async () => (await chrome.tabs.query({})).map((tab) => tab.id))()`,
        true,
      );
      const opened = tabsAfterClick.filter((id) => !tabsBeforeClick.includes(id));
      equal(opened.length, 0, "tapping a sentence opened a tab");

      view.socket.close();
      await closeTab(popupId).catch(() => {});
      fresh.page.socket.close();
      await closeTab(fresh.tabId);
      return `${total} rows in the popup; no extra tab`;
    });

    await check("the guide adapts to Firefox Android", async () => {
      // The first-run guide is written for a desktop browser. On Android it
      // must drop the toolbar/pin/sidebar steps and the keyboard tour.
      const before = new Set(
        (await targetList())
          .filter((item) => item.url.includes("onboarding.html"))
          .map((item) => item.id),
      );
      const id = await worker.evaluate(
        `(async () => (await chrome.tabs.create({ url: ${JSON.stringify(url("onboarding.html"))}, active: true })).id)()`,
        true,
      );
      const target = await waitFor(async () =>
        (await targetList()).find(
          (item) =>
            item.type === "page" &&
            item.url.includes("onboarding.html") &&
            !before.has(item.id),
        ),
      );
      assert(target, "no guide target appeared");
      const view = await attach(target.webSocketDebuggerUrl);
      await view.send("Page.enable");
      await view.send("Runtime.enable");
      await view.send("Emulation.setDeviceMetricsOverride", {
        width: 360,
        height: 800,
        deviceScaleFactor: 2,
        mobile: true,
      });
      await view.send("Emulation.setTouchEmulationEnabled", {
        enabled: true,
        maxTouchPoints: 5,
      });
      await view.send("Emulation.setUserAgentOverride", {
        userAgent:
          "Mozilla/5.0 (Android 14; Mobile; rv:143.0) Gecko/143.0 Firefox/143.0",
        platform: "Linux armv8l",
      });
      await view.send("Page.reload", { ignoreCache: true });
      await waitFor(() =>
        view.evaluate(
          `document.documentElement.classList.contains("is-android-firefox")`,
        ),
      );

      const page = JSON.parse(
        await view.evaluate(
          `JSON.stringify((() => {
             const guide = document.getElementById("android-guide");
             const steps = document.getElementById("steps");
             const footer = document.querySelector(".onboarding-footer");
             const sidebarCard = [...document.querySelectorAll(".feature-card")]
               .find((card) => card.textContent.includes("側邊欄完整列表"));
             const convert = document.querySelector(".android-convert");
             const style = (el) => el ? getComputedStyle(el).display : "missing";
             return {
               overflow:
                 document.documentElement.scrollWidth -
                 document.documentElement.clientWidth,
               android: document.documentElement.classList.contains("is-android-firefox"),
               guide: guide ? !guide.hidden && style(guide) : "missing",
               steps: style(steps),
               footer: footer ? getComputedStyle(footer).position : "missing",
               sidebar: sidebarCard ? style(sidebarCard) : "missing",
               convert: style(convert),
             };
           })())`,
        ),
      );
      view.socket.close();
      await closeTab(id);

      equal(page.overflow, 0, "horizontal overflow");
      assert(page.android, "Android guide branch did not activate");
      equal(page.guide, "block", "Android guide card");
      equal(page.steps, "none", "desktop steps");
      equal(page.footer, "static", "footer position");
      equal(page.sidebar, "none", "sidebar feature card");
      equal(page.convert, "grid", "phone conversion mock");

      return "phone steps shown, desktop steps and sidebar card hidden, footer not sticky";
    });

    await check("both surfaces show the same recent searches, 清除 included", async () => {
      // The block is built by src/shared/recent-searches.ts, so the two
      // surfaces cannot drift apart again — the side panel used to be unable
      // to clear the list the popup could empty in one go.
      await worker.evaluate(
        `chrome.storage.local.set({ chineseFindRecentSearches: [
           { query: "線", createdAt: 1 },
           { query: "兔子", createdAt: 2 },
         ] }).then(() => true)`,
        true,
      );

      const open = async (page) => {
        const id = await worker.evaluate(
          `(async () => (await chrome.tabs.create({ url: ${JSON.stringify(url(page))}, active: true })).id)()`,
          true,
        );
        const target = await waitFor(async () =>
          (await targetList()).find(
            (item) => item.type === "page" && item.url.includes(page),
          ),
        );
        const view = await attach(target.webSocketDebuggerUrl);
        await view.send("Runtime.enable");
        await waitFor(() =>
          view.evaluate(`document.querySelector(".recent-clear") !== null`),
        );
        return { id, view };
      };

      const probe = (view) =>
        view
          .evaluate(
            `(() => {
               const style = (el, props) =>
                 Object.fromEntries(props.map((p) => [p, getComputedStyle(el)[p]]));
               const block = document.querySelector(".recent-searches");
               const clear = block?.querySelector(".recent-clear");
               const chip = block?.querySelector(".recent-item");
               return JSON.stringify({
                 visible: block !== null && block !== undefined,
                 title: block?.querySelector(".recent-header span")?.textContent,
                 clear: clear?.textContent,
                 clearLabel: clear?.getAttribute("aria-label"),
                 chips: [...(block?.querySelectorAll(".recent-query") ?? [])].map((n) => n.textContent),
                 header: style(block.querySelector(".recent-header"), ["fontSize","color","justifyContent"]),
                 chip: style(chip, ["borderRadius","paddingTop","paddingLeft","fontSize","backgroundColor"]),
               });
             })()`,
          )
          .then(JSON.parse);

      const popup = await open("popup.html");
      const side = await open("sidepanel.html");
      const a = await probe(popup.view);
      const b = await probe(side.view);
      popup.view.socket.close();
      side.view.socket.close();
      await closeTab(popup.id);
      await closeTab(side.id);

      assert(a.visible && b.visible, "a surface did not show the recent searches");
      equal(a.title, b.title, "the block title");
      equal(a.clear, "清除", "the popup's clear control");
      equal(b.clear, "清除", "the side panel's clear control");
      equal(a.clearLabel, b.clearLabel, "the clear control's label");
      equal(a.chips.join(","), b.chips.join(","), "the chips");
      equal(
        JSON.stringify(a.header),
        JSON.stringify(b.header),
        "the header styles",
      );
      equal(JSON.stringify(a.chip), JSON.stringify(b.chip), "the chip styles");
      return `both show 「${a.chips.join("」「")}」 with 清除`;
    });

    await check("the guide's popup mock matches the real popup", async () => {
      // The mock inlines the same stylesheet the popup uses, but it renders in
      // a shadow root on a different page, so anything the component borrows
      // from its surroundings — a theme class, a font, a line-height — shows up
      // as a difference. Compared in both themes: dark was where it broke.
      const styleProbe = (scope) => `(() => {
        const root = ${scope};
        const field = root.querySelector(".search-input") ?? root.querySelector("input[type=text]");
        const read = (element) => {
          if (!element) return null;
          const cs = getComputedStyle(element);
          return {
            background: cs.backgroundColor,
            color: cs.color,
            radius: cs.borderRadius,
            height: Math.round(element.getBoundingClientRect().height),
            lineHeight: cs.lineHeight,
            weight: cs.fontWeight,
          };
        };
        return JSON.stringify({
          field: read(field),
          buttons: [...root.querySelectorAll(".input-action-btn")]
            .filter((el) => el.getAttribute("hidden") === null)
            .map((el) => ({ text: el.textContent.trim(), ...read(el) })),
          iconButton: read(root.querySelector(".button.icon-button")),
        });
      })()`;

      const guideTarget = await waitFor(async () =>
        (await targetList()).find(
          (item) => item.type === "page" && item.url.includes("onboarding.html"),
        ),
      );
      const guide = await attach(guideTarget.webSocketDebuggerUrl);
      await guide.send("Runtime.enable");
      await guide.send("Page.enable");

      const popupTabId = await worker.evaluate(
        `(async () => (await chrome.tabs.create({ url: ${JSON.stringify(url("popup.html"))}, active: true })).id)()`,
        true,
      );
      const popupTarget = await waitFor(async () =>
        (await targetList()).find(
          (item) => item.type === "page" && item.url.includes("popup.html"),
        ),
      );
      const popup = await attach(popupTarget.webSocketDebuggerUrl);
      await popup.send("Runtime.enable");
      await popup.send("Page.enable");

      const differences = [];
      const compared = [];
      for (const scheme of ["light", "dark"]) {
        const media = {
          features: [{ name: "prefers-color-scheme", value: scheme }],
        };
        await guide.send("Emulation.setEmulatedMedia", media);
        await popup.send("Emulation.setEmulatedMedia", media);
        // Reloaded rather than nudged: the mount reads the colour scheme once,
        // so this checks the state each surface would actually start in.
        await guide.send("Page.navigate", { url: guideTarget.url });
        await popup.send("Page.navigate", { url: popupTarget.url });
        await waitFor(() =>
          guide.evaluate(`!!document.querySelector(".history-mock")?.shadowRoot`),
        );
        await waitFor(() =>
          popup.evaluate(`!!document.querySelector(".search-input")`),
        );
        await sleep(400);

        const mock = JSON.parse(
          await guide.evaluate(
            styleProbe(`document.querySelector(".history-mock").shadowRoot`),
          ),
        );
        const real = JSON.parse(await popup.evaluate(styleProbe("document")));
        const hostClass = await guide.evaluate(
          `document.querySelector(".history-mock").className`,
        );

        const expectedTheme = scheme === "dark" ? "theme-dark" : "theme-light";
        if (hostClass.includes(expectedTheme) === false) {
          differences.push(
            `${scheme}: the mock host carries "${hostClass}", not ${expectedTheme}`,
          );
        }
        for (const [what, left, right] of [
          ["field", mock.field, real.field],
          ["icon button", mock.iconButton, real.iconButton],
        ]) {
          if (JSON.stringify(left) !== JSON.stringify(right)) {
            differences.push(
              `${scheme} ${what}: mock ${JSON.stringify(left)} vs popup ${JSON.stringify(right)}`,
            );
          }
        }
        const byLabel = (probe) =>
          Object.fromEntries(probe.buttons.map((b) => [b.text, b]));
        const realButtons = byLabel(real);
        for (const [label, style] of Object.entries(byLabel(mock))) {
          const expected = realButtons[label];
          if (!expected) {
            differences.push(`${scheme}: the popup has no "${label}" button`);
            continue;
          }
          if (JSON.stringify(style) !== JSON.stringify(expected)) {
            differences.push(
              `${scheme} "${label}": mock ${JSON.stringify(style)} vs popup ${JSON.stringify(expected)}`,
            );
          }
        }
        compared.push(
          `${scheme} ${Object.keys(byLabel(mock)).join("")} ${mock.field.height}px`,
        );
      }

      guide.socket.close();
      popup.socket.close();
      await closeTab(popupTabId);

      assert(
        differences.length === 0,
        `the mock and the popup differ:\n    ${differences.join("\n    ")}`,
      );
      return compared.join(" · ");
    });

    await check("a search keyboard shortcut is assigned", async () => {
      const commands = await worker.evaluate(
        `(async () => JSON.stringify(await chrome.commands.getAll()))()`,
        true,
      ).then(JSON.parse);
      const action = commands.find((entry) =>
        ["_execute_action", "_execute_browser_action"].includes(entry.name),
      );
      assert(action, "no action command is registered");
      assert(
        action.shortcut,
        "the browser assigned no shortcut — the suggestion clashed or was dropped",
      );
      return `${action.name} → ${action.shortcut}`;
    });

    const frames = await openFixturePage(
      "/tests/e2e/fixtures/frames.html",
      "frames.html",
    );

    await check("same-origin iframe text is searched and marked", async () => {
      await writeSettings({ matchVariants: false });
      const result = await search(frames.tabId, "線");
      equal(result.count, 5, "top page + same-origin frame matches");
      equal(
        (await getState(frames.tabId)).frameCount,
        1,
        "cross-origin frame reported as unsearched",
      );
      await forceFrame(frames.page);
      await sleep(500);
      equal(
        await allMarks(frames.page, frames.scriptWorld),
        ["線"],
        "top-document marks",
      );
      const frameMarks = await frames.page.evaluate(
        `(() => {
           const doc = document.getElementById("same-frame").contentDocument;
           return JSON.stringify([...doc.defaultView.CSS.highlights.values()]
             .flatMap((highlight) => [...highlight])
             .map((range) => range.toString())
             .sort());
         })()`,
        false,
        frames.scriptWorld,
      ).then(JSON.parse);
      equal(frameMarks, ["線", "線", "線", "線"], "frame marks");

      // The first match is in the top document, so one step enters the frame.
      await navigate(frames.tabId, 1);
      await forceFrame(frames.page);
      await sleep(300);
      const topCurrent = await frames.page.evaluate(
        `CSS.highlights.get("chinese-find-current")?.size ?? 0`,
        false,
        frames.scriptWorld,
      );
      equal(topCurrent, 0, "top current after moving into the frame");
      const frameCurrent = await frames.page.evaluate(
        `(() => {
           const doc = document.getElementById("same-frame").contentDocument;
           return doc.defaultView.CSS.highlights.get("chinese-find-current")?.size ?? 0;
         })()`,
        false,
        frames.scriptWorld,
      );
      equal(frameCurrent, 1, "frame current after navigation");
      return "5 matches: 1 top + 4 frame; navigation crosses into frame; 1 cross-origin frame skipped";
    });

    await closeTab(frames.tabId);
  } finally {
    const passed = results.filter((entry) => entry.ok).length;
    console.log(`\n${passed}/${results.length} checks passed`);
    if (passed !== results.length) process.exitCode = 1;
    stop();
  }
}

main().catch((error) => {
  console.error(error);
  process.exit(1);
});
