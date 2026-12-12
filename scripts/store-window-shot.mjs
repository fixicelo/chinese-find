#!/usr/bin/env node

/**
 * Captures the browser-window shot: the demo article with the search window
 * open, inside a real Chrome window, browser chrome included.
 *
 * This is the one image the headless tool cannot make. The DevTools page
 * screenshot only sees page content, so the toolbar, the tab strip and the
 * window itself have to come from the OS. Chrome is therefore started with a
 * visible window, driven over the DevTools Protocol, and the window is
 * captured with `screencapture` at exactly 1280x800.
 *
 * macOS only. It needs Swift (to find the windows Chrome opened) and Screen
 * Recording permission for whatever runs it. A visible Chrome window appears
 * for a few seconds. The capture is the window's own surface, never a screen
 * region: a region capture would pick up whatever happens to be in front of
 * Chrome, and the screenshot must not contain anything else on the desktop.
 *
 * Usage:
 *   pnpm build && pnpm store:window
 *
 * The demo page is served to Chrome under https://example.com/article via
 * request interception, so the address bar looks like a normal page instead
 * of a local file server.
 */

import { execFileSync, spawn } from "node:child_process";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const EXTENSION = resolve(ROOT, ".output/chrome-mv3");
const DEMO = resolve(ROOT, "scripts/store-demo.html");
const OUT = resolve(ROOT, "listing/store-0-window.png");
const PORT = Number(process.env.CDP_PORT ?? 9422);
const PROFILE = process.env.PROFILE_DIR ?? "/tmp/chinese-find-window-shot";
const CHROME =
  process.env.CHROME_PATH ??
  "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome";
const WIDTH = 1280;
const HEIGHT = 800;
const POSITION = [12, 48];
const PAGE_URL = "https://example.com/article";

const SWIFT = `
import CoreGraphics
import Foundation

let pid = Int32(CommandLine.arguments[1])!
let options: CGWindowListOption = [.optionOnScreenOnly, .excludeDesktopElements]
let infos = CGWindowListCopyWindowInfo(options, kCGNullWindowID) as! [[String: Any]]
for info in infos {
    guard let owner = info[kCGWindowOwnerPID as String] as? NSNumber,
          owner.int32Value == pid,
          let layer = info[kCGWindowLayer as String] as? NSNumber, layer.intValue == 0,
          let bounds = info[kCGWindowBounds as String] as? [String: Any],
          let number = info[kCGWindowNumber as String] as? NSNumber,
          let width = bounds["Width"] as? NSNumber, width.intValue >= 200,
          let height = bounds["Height"] as? NSNumber, height.intValue >= 60,
          let x = bounds["X"] as? NSNumber,
          let y = bounds["Y"] as? NSNumber else { continue }
    print("\\(number.intValue) \\(x.intValue) \\(y.intValue) \\(width.intValue) \\(height.intValue)")
}
`;

const ACTIVATE = `
import AppKit
import Foundation

let pid = Int32(CommandLine.arguments[1])!
if let app = NSRunningApplication(processIdentifier: pid) {
    app.activate(options: [.activateAllWindows, .activateIgnoringOtherApps])
}
`;

const sleep = (ms) => new Promise((done) => setTimeout(done, ms));
const log = (message) => process.stdout.write(`${message}\n`);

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

function clearStale(profile) {
  try {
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
    // none running
  }
}

async function attach(webSocketDebuggerUrl, onEvent) {
  const socket = new WebSocket(webSocketDebuggerUrl);
  await new Promise((open) =>
    socket.addEventListener("open", open, { once: true }),
  );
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
  const send = (method, params = {}) =>
    Promise.race([
      new Promise((resolvePromise, rejectPromise) => {
        const id = nextId++;
        pending.set(id, { resolve: resolvePromise, reject: rejectPromise });
        socket.send(JSON.stringify({ id, method, params }));
      }),
      sleep(10000).then(() => {
        throw new Error(`${method} did not answer within 10s`);
      }),
    ]);
  const evaluate = async (expression, userGesture = false) => {
    const result = await send("Runtime.evaluate", {
      expression,
      returnByValue: true,
      awaitPromise: true,
      userGesture,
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

async function waitFor(checkFn, { attempts = 80, delay = 200 } = {}) {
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

/** Every visible window this Chrome process opened, in screen points. */
function windowList(pid, moduleCache) {
  const script = join(moduleCache, "..", "window-bounds.swift");
  const output = execFileSync(
    "swift",
    ["-module-cache-path", moduleCache, script, String(pid)],
    { encoding: "utf8" },
  ).trim();
  return output
    .split("\n")
    .filter(Boolean)
    .map((line) => {
      const [id, x, y, width, height] = line.split(" ").map(Number);
      return { id, x, y, width, height };
    });
}

/** Brings the Chrome process to the front so page clicks reach it. */
function activateApplication(pid, work, moduleCache) {
  const script = join(work, "activate.swift");
  execFileSync(
    "swift",
    ["-module-cache-path", moduleCache, script, String(pid)],
    { stdio: "ignore" },
  );
}

async function main() {
  if (process.platform !== "darwin") {
    throw new Error("the window shot needs macOS (screencapture + Swift)");
  }
  await readFile(join(EXTENSION, "manifest.json")).catch(() => {
    throw new Error("No build at .output/chrome-mv3; run `pnpm build` first.");
  });
  const html = await readFile(DEMO);

  clearStale(PROFILE);
  await rm(PROFILE, { recursive: true, force: true });

  const work = await mkdtemp(join(tmpdir(), "chinese-find-window-"));
  const moduleCache = join(work, "module-cache");
  await mkdir(moduleCache, { recursive: true });
  await writeFile(join(work, "window-bounds.swift"), SWIFT.trim() + "\n");
  await writeFile(join(work, "activate.swift"), ACTIVATE.trim() + "\n");

  const chrome = spawn(
    CHROME,
    [
      `--user-data-dir=${PROFILE}`,
      "--no-sandbox",
      "--disable-gpu",
      "--no-first-run",
      "--no-default-browser-check",
      "--disable-crash-reporter",
      // The demo page is Chinese and this Chrome speaks English, which is
      // enough for Chrome to offer a translation. The offer is a bubble over
      // the page, and it would sit behind the extension popup in the shot.
      "--disable-translate",
      "--disable-features=Translate,TranslateUI",
      `--remote-debugging-port=${PORT}`,
      `--window-size=${WIDTH},${HEIGHT}`,
      `--window-position=${POSITION[0]},${POSITION[1]}`,
      "about:blank",
    ],
    { stdio: "ignore", detached: true },
  );

  const stop = () => {
    killProcessGroup(chrome);
  };
  process.on("exit", stop);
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
    if (!version) throw new Error("Chrome never opened its debugging port");
    const browser = await attach(version.webSocketDebuggerUrl);
    const { id: extensionId } = await browser.send("Extensions.loadUnpacked", {
      path: EXTENSION,
    });
    await sleep(1500);

    const workerTarget = await waitFor(async () =>
      (await targetList()).find(
        (target) =>
          target.type === "service_worker" &&
          target.url.startsWith(`chrome-extension://${extensionId}`),
      ),
    );
    if (!workerTarget) throw new Error("the extension worker never started");
    const worker = await attach(workerTarget.webSocketDebuggerUrl);

    // Reuse the blank tab Chrome started with, so the tab strip never shows a
    // second one. A tab first, then interception, then navigation: enabling
    // Fetch after the URL has loaded would be too late to answer the document
    // request.
    const tabId = await worker.evaluate(
      `(async () => {
         const tabs = await chrome.tabs.query({});
         const blank = tabs.find((tab) => (tab.url ?? "") === "about:blank");
         if (blank) return blank.id;
         return (await chrome.tabs.create({ url: "about:blank", active: true })).id;
       })()`,
      true,
    );
    const pageTarget = await waitFor(async () =>
      (await targetList()).find(
        (item) => item.type === "page" && item.url === "about:blank",
      ),
    );
    if (!pageTarget) throw new Error("the demo tab never appeared");

    let page;
    page = await attach(pageTarget.webSocketDebuggerUrl, async (message) => {
      if (message.method !== "Fetch.requestPaused") return;
      const { requestId } = message.params;
      await page.send("Fetch.fulfillRequest", {
        requestId,
        responseCode: 200,
        responseHeaders: [
          { name: "content-type", value: "text/html; charset=utf-8" },
        ],
        body: html.toString("base64"),
      });
    });
    await page.send("Runtime.enable");
    await page.send("Page.enable");
    await page.send("Fetch.enable", {
      patterns: [{ urlPattern: "https://example.com/*" }],
    });
    await page.send("Page.navigate", { url: PAGE_URL });

    const rendered = await waitFor(() =>
      page
        .evaluate(`document.querySelector("h1")?.textContent?.length > 0`)
        .then(Boolean),
    );
    if (!rendered) throw new Error("the demo article never rendered");

    // One tab only: the tab strip in the shot must show this page and nothing
    // else, so every other tab is closed by id.
    await worker.evaluate(
      `(async () => {
         const tabs = await chrome.tabs.query({});
         for (const tab of tabs) {
           if (tab.id !== ${tabId}) await chrome.tabs.remove(tab.id);
         }
         await chrome.tabs.update(${tabId}, { active: true });
         return true;
       })()`,
      true,
    );
    await sleep(600);

    const reply = await worker.evaluate(
      `(async () => {
         const port = chrome.tabs.connect(${tabId}, { name: "chinese-find-popup" });
         return await new Promise((done) => {
           port.onMessage.addListener((message) => {
             if (message.type === "search-result") done(JSON.stringify(message));
           });
           port.postMessage({ type: "search", query: "線 裡" });
           setTimeout(() => done("timeout"), 6000);
         });
       })()`,
      true,
    );
    if (reply === "timeout") throw new Error("the demo search timed out");
    log(`  search 線·裡 → ${JSON.parse(reply).count} results`);

    // Chrome offers to translate the Chinese demo page because its own UI is
    // English, and this version ignores --disable-translate. The offer is a
    // bubble behind the extension popup; clicking the page dismisses it, and
    // has to happen before the popup opens or it would close that instead.
    await page.send("Input.dispatchMouseEvent", {
      type: "mousePressed",
      x: 24,
      y: 24,
      button: "left",
      clickCount: 1,
    });
    await page.send("Input.dispatchMouseEvent", {
      type: "mouseReleased",
      x: 24,
      y: 24,
      button: "left",
      clickCount: 1,
    });
    await sleep(500);

    // The popup is captured as a page, not as Chrome's popup window. Chrome
    // draws that window above the browser surface, so anything else on screen
    // — a translate bubble, a menu — can sit behind it and show in the shot.
    // The same document in a background tab connects to the demo page and
    // renders identically, with no extra surface involved.
    const popupUrl = `chrome-extension://${extensionId}/popup.html`;
    const popupTabId = await worker.evaluate(
      `(async () => (await chrome.tabs.create({ url: ${JSON.stringify(popupUrl)}, active: false })).id)()`,
      true,
    );
    const popupTarget = await waitFor(async () =>
      (await targetList()).find(
        (item) => item.type === "page" && item.url === popupUrl,
      ),
    );
    if (!popupTarget) throw new Error("the popup page never opened");

    const popup = await attach(popupTarget.webSocketDebuggerUrl);
    await popup.send("Runtime.enable");
    await popup.send("Page.enable");
    const popupReady = await waitFor(() =>
      popup
        .evaluate(`document.getElementById("popup-query")?.value.length > 0`)
        .then(Boolean),
    );
    if (!popupReady) throw new Error("the popup never showed the search");

    const popupHeight = await popup.evaluate(
      `Math.ceil(document.body.getBoundingClientRect().height)`,
    );
    // 3x keeps the type crisp at the popup's real size on the 2x canvas.
    await popup.send("Emulation.setDeviceMetricsOverride", {
      width: 392,
      height: popupHeight,
      deviceScaleFactor: 3,
      mobile: false,
    });
    await popup.evaluate(`document.fonts.ready.then(() => true)`);
    const { data: popupData } = await popup.send("Page.captureScreenshot", {
      format: "png",
      fromSurface: true,
    });
    const popupPage = join(work, "popup-page.png");
    await writeFile(popupPage, Buffer.from(popupData, "base64"));

    // Close the tab before the window is captured: the tab strip must show
    // only the demo page.
    await worker.evaluate(
      `(async () => { await chrome.tabs.remove(${popupTabId}); return true; })()`,
      true,
    );
    await sleep(500);

    const windows = windowList(chrome.pid, moduleCache);
    const main = windows.reduce(
      (largest, window) =>
        window.width * window.height > largest.width * largest.height
          ? window
          : largest,
      windows[0],
    );
    if (!main) {
      throw new Error(
        "could not find the Chrome window; grant Screen Recording permission",
      );
    }

    // Click the page so the omnibox is not left focused (a blue ring) and any
    // browser bubble is dismissed before the window is captured. Chrome has
    // to be the active application for that click to move focus.
    activateApplication(chrome.pid, work, moduleCache);
    await page.send("Page.bringToFront");
    await sleep(400);
    await page.send("Input.dispatchMouseEvent", {
      type: "mousePressed",
      x: 24,
      y: 300,
      button: "left",
      clickCount: 1,
    });
    await page.send("Input.dispatchMouseEvent", {
      type: "mouseReleased",
      x: 24,
      y: 300,
      button: "left",
      clickCount: 1,
    });
    await sleep(400);

    const mainShot = join(work, "main.png");
    execFileSync("screencapture", ["-l", String(main.id), "-o", "-x", mainShot]);

    const main2x = join(work, "main-2x.png");
    execFileSync("magick", [
      mainShot,
      "-resize",
      `${WIDTH * 2}x${HEIGHT * 2}!`,
      main2x,
    ]);

    const popupWidth = 392 * 2;
    const popupScaled = join(work, "popup-scaled.png");
    execFileSync("magick", [
      popupPage,
      "-resize",
      `${popupWidth}x`,
      popupScaled,
    ]);

    // A page screenshot is a rectangle; Chrome's popup has rounded corners and
    // a shadow. Round it and add the shadow so it reads as a window rather
    // than a pasted panel.
    const popupHeightPx = Math.round((popupHeight * popupWidth) / 392);
    const rounded = join(work, "popup-rounded.png");
    execFileSync("magick", [
      popupScaled,
      "(",
      "-size",
      `${popupWidth}x${popupHeightPx}`,
      "xc:none",
      "-fill",
      "white",
      "-draw",
      `roundrectangle 0,0,${popupWidth - 1},${popupHeightPx - 1},20,20`,
      ")",
      "-alpha",
      "off",
      "-compose",
      "CopyOpacity",
      "-composite",
      rounded,
    ]);
    const shadowed = join(work, "popup-shadowed.png");
    execFileSync("magick", [
      rounded,
      "(",
      "+clone",
      "-background",
      "#0f172a",
      "-shadow",
      "60x20+0+0",
      ")",
      "+swap",
      "-background",
      "none",
      "-layers",
      "merge",
      "+repage",
      shadowed,
    ]);
    const [shadowWidth, shadowHeight] = execFileSync(
      "magick",
      ["identify", "-format", "%w %h", shadowed],
      { encoding: "utf8" },
    )
      .trim()
      .split(" ")
      .map(Number);
    const marginX = (shadowWidth - popupWidth) / 2;
    const marginY = (shadowHeight - popupHeightPx) / 2;

    // Place the popup where Chrome anchors it: under the toolbar, right edge
    // near the extension icons.
    const popupLeft = Math.round(WIDTH * 0.8) * 2 - popupWidth;
    const popupTop = 76 * 2;
    const combined = join(work, "combined.png");
    execFileSync("magick", [
      main2x,
      shadowed,
      "-geometry",
      `+${Math.round(popupLeft - marginX)}+${Math.round(popupTop - marginY)}`,
      "-composite",
      combined,
    ]);
    execFileSync(
      "sips",
      ["-z", String(HEIGHT), String(WIDTH), combined, "--out", OUT],
      { stdio: "ignore" },
    );
    log(`  ✓ ${OUT}`);
  } finally {
    stop();
    await rm(work, { recursive: true, force: true });
  }
}

main().catch((error) => {
  process.stderr.write(`\n${error.stack ?? error.message}\n`);
  process.exitCode = 1;
});
