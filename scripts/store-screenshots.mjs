#!/usr/bin/env node

/**
 * Captures the store listing screenshots from the real extension.
 *
 * Chrome is started headless, the unpacked build is loaded over the DevTools
 * Protocol, and every scene is driven the same way a person would: the demo
 * article is opened, a search runs, the side panel and the popup are opened
 * from the extension. Nothing is mocked, and nothing is captured from a
 * desktop window — the DevTools page screenshot only sees page content, so
 * these images deliberately contain no browser chrome.
 *
 * Every image is written at 1280x800, the size the Chrome Web Store accepts
 * (screenshots are captured at 2x for crisp type, then reduced).
 *
 * Usage:
 *   pnpm build && pnpm store:screenshots
 *
 * The images land in listing/. Expects `magick` (ImageMagick) for the panels
 * that are narrower than the canvas, and `sips` to resize on macOS; both are
 * only needed by whoever runs this, never by the extension.
 */

import { execFileSync, spawn } from "node:child_process";
import { createServer } from "node:http";
import { access, mkdir, readFile, rm, writeFile } from "node:fs/promises";
import { dirname, extname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const EXTENSION = resolve(ROOT, ".output/chrome-mv3");
const OUT_DIR = resolve(ROOT, "listing");
const DEMO = "/scripts/store-demo.html";
const PORT = Number(process.env.CDP_PORT ?? 9421);
const HTTP_PORT = Number(process.env.HTTP_PORT ?? 8743);
const PROFILE = process.env.PROFILE_DIR ?? "/tmp/chinese-find-shots";
const CHROME =
  process.env.CHROME_PATH ??
  "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome";
const WIDTH = 1280;
const HEIGHT = 800;
const SCALE = 2;

const MIME = {
  ".html": "text/html; charset=utf-8",
  ".js": "text/javascript",
  ".css": "text/css",
  ".json": "application/json",
  ".png": "image/png",
};

const sleep = (ms) => new Promise((done) => setTimeout(done, ms));

function log(message) {
  process.stdout.write(`${message}\n`);
}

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

function clearStaleBrowsers(profile) {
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
    // pgrep found nothing, which is the normal case
  }
}

function serve() {
  const server = createServer(async (request, response) => {
    try {
      const path = decodeURIComponent(new URL(request.url, "http://x").pathname);
      const body = await readFile(join(ROOT, path));
      response.writeHead(200, {
        "content-type": MIME[extname(path)] ?? "application/octet-stream",
        // A reused profile would otherwise serve last run's demo article.
        "cache-control": "no-store",
      });
      response.end(body);
    } catch {
      response.writeHead(404);
      response.end("not found");
    }
  });
  return new Promise((ready) =>
    server.listen(HTTP_PORT, "127.0.0.1", () => ready(server)),
  );
}

async function attach(webSocketDebuggerUrl) {
  const socket = new WebSocket(webSocketDebuggerUrl);
  await new Promise((open) =>
    socket.addEventListener("open", open, { once: true }),
  );

  let nextId = 1;
  const pending = new Map();
  socket.addEventListener("message", (event) => {
    const message = JSON.parse(event.data);
    const entry = pending.get(message.id);
    if (!entry) return;
    pending.delete(message.id);
    if (message.error) entry.reject(new Error(JSON.stringify(message.error)));
    else entry.resolve(message.result);
  });

  const send = (method, params = {}) =>
    new Promise((resolvePromise, rejectPromise) => {
      const id = nextId++;
      pending.set(id, { resolve: resolvePromise, reject: rejectPromise });
      socket.send(JSON.stringify({ id, method, params }));
    });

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

/**
 * Captures one target at 2x and writes the PNG. The returned file is still
 * 2560x1600; `finish()` reduces it and, for the narrow panels, pads it.
 */
async function shoot(view, name, size = {}) {
  const width = size.width ?? WIDTH;
  const height = size.height ?? HEIGHT;
  const dpr = size.dpr ?? SCALE;
  await view.send("Emulation.setDeviceMetricsOverride", {
    width,
    height,
    deviceScaleFactor: dpr,
    mobile: false,
  });
  // The surfaces follow the system theme; force light so a run at night does
  // not produce a dark set while the browser-window shot stays light.
  await view.send("Emulation.setEmulatedMedia", {
    features: [{ name: "prefers-color-scheme", value: "light" }],
  });
  await view.evaluate(`document.fonts.ready.then(() => true)`);
  await sleep(250);
  const { data } = await view.send("Page.captureScreenshot", {
    format: "png",
    fromSurface: true,
  });
  const raw = join(OUT_DIR, `.${name}.raw.png`);
  await writeFile(raw, Buffer.from(data, "base64"));
  return { raw, name };
}

function has(command) {
  try {
    execFileSync("which", [command], { stdio: "ignore" });
    return true;
  } catch {
    return false;
  }
}

const hasMagick = has("magick");
const hasSips = has("sips");

/** Reduces the 2x capture to exactly 1280x800. */
function finishFull(raw, name) {
  const out = join(OUT_DIR, `${name}.png`);
  if (!hasSips) {
    log(`  ! sips missing; ${name}.png stays at 2x`);
    execFileSync("mv", [raw, out]);
    return out;
  }
  execFileSync("sips", ["-z", String(HEIGHT), String(WIDTH), raw, "--out", out], {
    stdio: "ignore",
  });
  execFileSync("rm", [raw]);
  return out;
}

/** Centres a panel on the canvas, with a soft shadow, then reduces it. */
function finishPanel(raw, name) {
  if (!hasMagick || !hasSips) {
    throw new Error(
      "the side panel and popup shots need ImageMagick and sips to be padded",
    );
  }
  const canvas = join(OUT_DIR, `.${name}.canvas.png`);
  const out = join(OUT_DIR, `${name}.png`);
  // Fit the panel inside the canvas with a margin, drop it on a flat surface,
  // and give it a shadow so it reads as a separate surface.
  execFileSync("magick", [
    raw,
    "-resize",
    "x1480>",
    "(",
    "+clone",
    "-background",
    "#0f172a",
    "-shadow",
    "60x18+0+24",
    ")",
    "+swap",
    "-background",
    "none",
    "-layers",
    "merge",
    "+repage",
    "-gravity",
    "center",
    "-background",
    "#edf1f6",
    "-extent",
    `${WIDTH * SCALE}x${HEIGHT * SCALE}`,
    // The store wants a flat 24-bit PNG; the shadow leaves an alpha channel.
    "-alpha",
    "remove",
    "-alpha",
    "off",
    canvas,
  ]);
  execFileSync("sips", ["-z", String(HEIGHT), String(WIDTH), canvas, "--out", out], {
    stdio: "ignore",
  });
  execFileSync("rm", [raw, canvas]);
  return out;
}

async function main() {
  try {
    await access(join(EXTENSION, "manifest.json"));
  } catch {
    throw new Error("No build at .output/chrome-mv3; run `pnpm build` first.");
  }
  await mkdir(OUT_DIR, { recursive: true });
  clearStaleBrowsers(PROFILE);
  // Start from a clean profile: stored settings and the HTTP cache would
  // otherwise make a run depend on the previous one.
  await rm(PROFILE, { recursive: true, force: true });

  const server = await serve();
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
    killProcessGroup(chrome);
    server.close();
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
    log(`extension ${extensionId} · ${version.Browser}`);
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

    const url = (page) => `chrome-extension://${extensionId}/${page}`;
    const openTab = async (pageUrl, active = true) => {
      const tabId = await worker.evaluate(
        `(async () => (await chrome.tabs.create({ url: ${JSON.stringify(pageUrl)}, active: ${active} })).id)()`,
        true,
      );
      const target = await waitFor(async () =>
        (await targetList()).find(
          (item) => item.type === "page" && item.url === pageUrl,
        ),
      );
      if (!target) throw new Error(`no target for ${pageUrl}`);
      const view = await attach(target.webSocketDebuggerUrl);
      await view.send("Runtime.enable");
      await view.send("Page.enable");
      return { tabId, view, target };
    };

    // --- The demo page, with a two-term variant search running -------------
    const demoUrl = `http://127.0.0.1:${HTTP_PORT}${DEMO}`;
    const page = await openTab(demoUrl);
    await waitFor(async () => {
      await worker.evaluate(
        `chrome.tabs.sendMessage(${page.tabId}, { type: "ping" })`,
        true,
      );
      return true;
    });
    await page.view.evaluate(`window.scrollTo(0, 0)`);

    const reply = await worker.evaluate(
      `(async () => {
        const port = chrome.tabs.connect(${page.tabId}, { name: "chinese-find-popup" });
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
    const results = JSON.parse(reply);
    log(`  search 線·裡 → ${results.count} results`);

    await waitFor(() =>
      page.view
        .evaluate(`CSS.highlights.size > 0`)
        .then(Boolean),
    );
    await sleep(400);
    const searchShot = await shoot(page.view, "store-1-search");
    log(`  ✓ ${finishFull(searchShot.raw, searchShot.name)}`);

    // --- The side panel, docked to the same page ---------------------------
    // Created in the background so it connects to the demo page (the active
    // tab), exactly as it would when someone opens the panel from the toolbar.
    const sidePanel = await openTab(url("sidepanel.html"), false);
    const sideReady = await waitFor(() =>
      sidePanel.view
        .evaluate(
          `document.querySelectorAll(".result-item").length > 0 &&
           document.getElementById("sidebar-query")?.value.length > 0`,
        )
        .then(Boolean),
    );
    if (!sideReady) throw new Error("the side panel never rendered results");
    const sideWidth = 480;
    const sideShot = await shoot(sidePanel.view, "store-2-side-panel", {
      width: sideWidth,
      height: HEIGHT,
    });
    log(`  ✓ ${finishPanel(sideShot.raw, sideShot.name)}`);

    // --- The popup, connected to the same search ---------------------------
    // `chrome.action.openPopup()` opens a real popup window, but that target
    // refuses a metrics override, so capture the same document in a background
    // tab instead. It connects to the still-active demo page and shows the
    // search exactly as the popup window does.
    const popupTab = await openTab(url("popup.html"), false);
    const popupReady = await waitFor(() =>
      popupTab.view
        .evaluate(
          `document.getElementById("popup-query")?.value.length > 0 &&
           !document.getElementById("popup-counter")?.hasAttribute("hidden")`,
        )
        .then(Boolean),
    );
    if (!popupReady) throw new Error("the popup never showed the search");
    const popupHeight = await popupTab.view.evaluate(
      `Math.ceil(document.body.getBoundingClientRect().height)`,
    );
    // 3x so the popup can sit larger on the canvas without upscaling.
    const popupShot = await shoot(popupTab.view, "store-3-popup", {
      width: 392,
      height: popupHeight,
      dpr: 3,
    });
    log(`  ✓ ${finishPanel(popupShot.raw, popupShot.name)}`);

    // --- The settings page and the first-run guide -------------------------
    const options = await openTab(url("options.html"));
    await waitFor(() =>
      options.view
        .evaluate(`document.querySelectorAll(".card-title").length >= 5`)
        .then(Boolean),
    );
    await sleep(300);
    const optionsShot = await shoot(options.view, "store-4-options");
    log(`  ✓ ${finishFull(optionsShot.raw, optionsShot.name)}`);

    const guide = await openTab(url("onboarding.html"));
    await waitFor(() =>
      guide.view.evaluate(`!!document.querySelector("h1")`).then(Boolean),
    );
    await sleep(600);
    const guideShot = await shoot(guide.view, "store-5-guide");
    log(`  ✓ ${finishFull(guideShot.raw, guideShot.name)}`);

    log("\nScreenshots are 1280x800, in listing/.");
  } finally {
    stop();
  }
}

main().catch((error) => {
  process.stderr.write(`\n${error.stack ?? error.message}\n`);
  process.exitCode = 1;
});
