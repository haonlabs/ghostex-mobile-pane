// node scripts/ui-check.mjs: pane lock/slot UI against a mock server and headless Chrome. ~30 s.
import assert from "node:assert/strict";
import { createServer } from "node:http";
import { readFile, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, extname, resolve, sep } from "node:path";
import { spawn } from "node:child_process";

const root = new URL("../src/public", import.meta.url).pathname;
const chrome = process.env.CHROME || "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome";
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

const state = {
  project: "/mock/project",
  devices: [],
  locks: {},
  locksDelay: 0,
  wifi: { phones: [], pairing: [], qr: null },
  runStates: [],
  runStarts: [],
  requests: [],
  pinned: null,
  flutterInstalled: true,
  installJob: null,
  installLines: [],
};
const readBody = (req) => new Promise((resolve, reject) => {
  const chunks = [];
  req.on("data", (chunk) => chunks.push(chunk));
  req.on("end", () => resolve(Buffer.concat(chunks).toString()));
  req.on("error", reject);
});
const json = (res, body, status = 200) => {
  res.writeHead(status, { "content-type": "application/json", "cache-control": "no-store" });
  res.end(JSON.stringify(body));
};

const server = createServer(async (req, res) => {
  const url = new URL(req.url, "http://127.0.0.1");
  state.requests.push(`${url.pathname}${url.search}`);
  if (url.pathname === "/devices") return json(res, state.devices);
  if (url.pathname === "/sims" || url.pathname === "/avds") return json(res, []);
  if (url.pathname === "/locks") {
    if (state.locksDelay) await sleep(state.locksDelay);
    return json(res, state.locks);
  }
  if (url.pathname === "/wifi") return json(res, state.wifi);
  if (url.pathname === "/settings") return json(res, { shutdownIdle: false });
  if (url.pathname === "/run/projects") return json(res, { recents: [], suggested: state.project, current: true });
  if (url.pathname === "/run/variants") return json(res, {
    project: { path: state.project, name: "MockApp", type: "flutter", flutterSdk: { pinned: state.pinned, installed: state.flutterInstalled } },
    variants: { flavors: [], modes: ["debug"], targets: [], presets: [] },
  });
  if (url.pathname === "/run/start") {
    const body = JSON.parse(await readBody(req));
    state.runStarts.push(body);
    return json(res, { job: { id: 1, serial: body.serial, phase: "running", kind: "flutter", canReload: true } });
  }
  if (url.pathname === "/run/state") {
    const serial = url.searchParams.get("serial");
    const since = Number(url.searchParams.get("since")) || 0;
    if (serial) state.runStates.push(serial);
    if (!serial) {
      return json(res, { job: state.installJob, lines: state.installLines.filter((line) => line.seq > since) });
    }
    const job = state.runStarts.some((start) => start.serial === serial)
      ? { id: 1, serial, phase: "running", kind: "flutter", canReload: true }
      : null;
    return json(res, { job, lines: [] });
  }
  if (url.pathname === "/run/install-flutter") {
    await readBody(req);
    state.installJob = { id: 99, serial: null, phase: "running", kind: "install", canReload: false };
    state.installLines = [{ seq: 1, text: "Installing Flutter 3.24.0…", stream: "info" }];
    return json(res, { ok: true, job: state.installJob });
  }
  if (url.pathname.startsWith("/run/")) return json(res, {});
  if (url.pathname === "/viewer-worker.js") {
    const stub = `self.onmessage = (e) => {
      if (e.data?.type !== "start") return;
      const serial = new URL(e.data.url).searchParams.get("serial");
      self.postMessage({ type: "session", deviceName: "Mock " + serial, width: 1080, height: 2400, orientation: "portrait" });
    };`;
    res.writeHead(200, { "content-type": "text/javascript" });
    return res.end(stub);
  }
  const file = resolve(root, `.${decodeURIComponent(url.pathname === "/" ? "/index.html" : url.pathname)}`);
  if (!file.startsWith(root + sep)) return res.writeHead(403).end();
  try {
    let body = await readFile(file);
    if (file.endsWith("/index.html")) {
      body = Buffer.from(body.toString().replace("</head>", `<script>
        if (window === top) window.__mockProject = location.hash.slice(1) || ${JSON.stringify(state.project)};
        try { if (window === top && new URLSearchParams(location.search).has("fresh")) localStorage.clear(); } catch {}
        window.ghostex = {
          __bridgeVersion: 1,
          context: async () => ({ project: { path: window.__mockProject || ${JSON.stringify(state.project)} } }),
          onContextChange: () => {},
        };
      </script></head>`));
    }
    res.writeHead(200, { "content-type": ({ ".html": "text/html", ".js": "text/javascript" })[extname(file)] || "application/octet-stream" });
    res.end(body);
  } catch {
    res.writeHead(404).end();
  }
});
await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
const port = server.address().port;

const profile = await mkdtemp(join(tmpdir(), "ui-check-"));
const proc = spawn(chrome, [
  "--headless=new", "--disable-gpu", "--no-first-run", "--no-default-browser-check",
  "--remote-debugging-port=0", `--user-data-dir=${profile}`, "about:blank",
], { stdio: ["ignore", "ignore", "ignore"] });

let ws;
try {
  let devtoolsPort;
  for (let i = 0; i < 100; i++) {
    try {
      devtoolsPort = Number((await readFile(join(profile, "DevToolsActivePort"), "utf8")).split("\n")[0]);
      if (devtoolsPort) break;
    } catch {}
    await sleep(50);
  }
  assert.ok(devtoolsPort, "Chrome DevTools port");
  let target;
  for (let i = 0; i < 100; i++) {
    const list = await fetch(`http://127.0.0.1:${devtoolsPort}/json/list`).then((r) => r.json()).catch(() => []);
    target = list.find((item) => item.type === "page");
    if (target) break;
    await sleep(50);
  }
  assert.ok(target, "Chrome page target");
  ws = new WebSocket(target.webSocketDebuggerUrl);
  await new Promise((resolve, reject) => {
    ws.addEventListener("open", resolve, { once: true });
    ws.addEventListener("error", reject, { once: true });
  });
  let msgId = 0;
  const pending = new Map();
  ws.addEventListener("message", (event) => {
    const message = JSON.parse(event.data);
    if (!message.id || !pending.has(message.id)) return;
    const { resolve, reject } = pending.get(message.id);
    pending.delete(message.id);
    if (message.error) reject(new Error(message.error.message));
    else resolve(message.result);
  });
  const send = (method, params = {}) => new Promise((resolve, reject) => {
    const id = ++msgId;
    pending.set(id, { resolve, reject });
    ws.send(JSON.stringify({ id, method, params }));
  });
  const evaluate = async (expression) => {
    const result = await send("Runtime.evaluate", { expression, awaitPromise: true, returnByValue: true });
    if (result.exceptionDetails) throw new Error(result.exceptionDetails.exception?.description ?? result.exceptionDetails.text);
    return result.result.value;
  };
  const waitFor = async (expression, timeout = 12000) => {
    const deadline = Date.now() + timeout;
    for (;;) {
      try {
        const value = await evaluate(expression);
        if (value) return value;
      } catch {}
      if (Date.now() >= deadline) throw new Error(`timeout waiting for ${expression}`);
      await sleep(50);
    }
  };
  const open = async (fresh = true) => {
    await send("Emulation.setDeviceMetricsOverride", { width: 1650, height: 962, deviceScaleFactor: 1, mobile: false });
    const url = `http://127.0.0.1:${port}/?t=${Date.now()}${fresh ? "&fresh=1" : ""}`;
    await send("Page.navigate", { url });
    await waitFor(`location.port === ${JSON.stringify(String(port))} && document.readyState === "complete" && !!document.getElementById("stage")`);
  };
  const frameKeys = () => evaluate(`[...document.querySelectorAll("#stage iframe")].map((f) => new URL(f.src).searchParams.get("embed"))`);
  const lock = (project, keys, mine = true) => Object.fromEntries(keys.map((key) => [key, { project, since: "2026-12-29T00:00:00.000Z", mine }]));
  const shot = async (name) => {
    if (!process.env.UI_CHECK_SHOTS) return;
    const result = await send("Page.captureScreenshot", { format: "png" });
    await writeFile(join(process.env.UI_CHECK_SHOTS, `${name}.png`), Buffer.from(result.data, "base64"));
  };

  // 1. Two slots keep Run, menu and status; Run follows focused slot; refresh reloads; close stays closed.
  state.devices = [
    { serial: "PHONE1", model: "Pixel A", state: "device" },
    { serial: "PHONE2", model: "Pixel B", state: "device" },
  ];
  state.locks = lock("Mock", ["PHONE1", "PHONE2"]);
  state.locksDelay = 0;
  state.runStates = [];
  state.runStarts = [];
  await open();
  await waitFor(`document.querySelectorAll("#stage iframe").length === 2`);
  assert.equal(await evaluate(`getComputedStyle(document.getElementById("runToggle")).display !== "none"`), true);
  assert.equal(await evaluate(`getComputedStyle(document.getElementById("moreButton")).display !== "none"`), true);
  assert.equal(await evaluate(`(() => {
    const status = document.getElementById("status");
    status.textContent = "Status test";
    const display = getComputedStyle(document.getElementById("statusStrip")).display;
    status.textContent = "";
    return display !== "none";
  })()`), true);
  assert.equal(await evaluate(`getComputedStyle(document.getElementById("keys")).display`), "none");
  await evaluate(`document.getElementById("runToggle").click()`);
  await waitFor(`!document.getElementById("runPanel").hidden && !document.getElementById("runRun").disabled`);
  assert.equal(state.runStates.at(-1), "PHONE1");
  await shot("w33-two-slots-run-panel");
  await evaluate(`document.getElementById("deviceSwitch").click()`);
  await waitFor(`document.getElementById("devicesPanel").matches(":popover-open")`);
  await shot("w33-two-slots-menu");
  await evaluate(`document.getElementById("devicesPanel").hidePopover()`);
  await evaluate(`(() => {
    const f = document.querySelectorAll("#stage iframe")[1];
    f.contentWindow.document.dispatchEvent(new f.contentWindow.PointerEvent("pointerdown", { bubbles: true }));
  })()`);
  await waitFor(`[...document.querySelectorAll("#stage iframe")][1].getAttribute("aria-current") === "true"`);
  for (let i = 0; i < 40 && state.runStates.at(-1) !== "PHONE2"; i++) await sleep(100);
  assert.equal(state.runStates.at(-1), "PHONE2");
  await evaluate(`document.getElementById("runRun").click()`);
  await waitFor(`true`);
  for (let i = 0; i < 40 && !state.runStarts.length; i++) await sleep(100);
  assert.equal(state.runStarts.at(-1)?.serial, "PHONE2");
  assert.equal(state.runStarts.at(-1)?.panePath, "/mock/project");
  const beforeReload = state.requests.filter((path) => path.includes("embed=android%3APHONE1") || path.includes("embed=android%3APHONE2")).length;
  await evaluate(`document.getElementById("refresh").click()`);
  await sleep(1500);
  const afterReload = state.requests.filter((path) => path.includes("embed=android%3APHONE1") || path.includes("embed=android%3APHONE2")).length;
  assert.ok(afterReload > beforeReload, "refresh reloads slot frames");
  await evaluate(`document.querySelector('[aria-label="Close slot Pixel B"]').click()`);
  await waitFor(`document.getElementById("switchName").textContent === "Pixel A"`);
  assert.equal(await evaluate(`document.documentElement.classList.contains("slots")`), false);
  assert.deepEqual(await frameKeys(), []);
  await sleep(2500);
  assert.equal(await evaluate(`document.documentElement.classList.contains("slots")`), false);
  assert.deepEqual(await frameKeys(), []);
  state.locks = { ...lock("Mock", ["PHONE1", "PHONE2"]), ...lock("Other", ["PHONE9"], false) };
  await sleep(2000);
  assert.equal(await evaluate(`document.documentElement.classList.contains("slots")`), false);
  assert.deepEqual(await frameKeys(), []);

  // 2. Wi-Fi phone alias counts once; two own devices mount two distinct slots.
  state.devices = [
    { serial: "192.0.2.5:5555", model: "Pixel A", state: "device" },
    { serial: "PHONE2", model: "Pixel B", state: "device" },
  ];
  state.locks = {
    ...lock("Mock", ["PHONE1"]),
    ...lock("Mock", ["192.0.2.5:5555"]),
    ...lock("Mock", ["PHONE2"]),
  };
  await open();
  await waitFor(`document.querySelectorAll("#stage iframe").length === 2`);
  assert.deepEqual((await frameKeys()).sort(), ["android:192.0.2.5:5555", "android:PHONE2"]);

  // 3. Project holding one device shows that device, not the first ready one.
  state.devices = [
    { serial: "PHONE1", model: "Pixel A", state: "device" },
    { serial: "PHONE2", model: "Pixel B", state: "device" },
  ];
  state.locks = lock("Mock", ["PHONE2"]);
  await open();
  await waitFor(`document.getElementById("switchName").textContent === "Pixel B"`);

  // 4. Lock changes re-pick a free phone; release clears "In use by"; a locked slot stays visible, marked in use and not selectable.
  state.devices = [
    { serial: "PHONE1", model: "Pixel A", state: "device" },
    { serial: "PHONE2", model: "Pixel B", state: "device" },
  ];
  state.locks = lock("Other", ["PHONE1"], false);
  state.locksDelay = 120;
  await open();
  await waitFor(`document.getElementById("switchName").textContent === "Pixel B"`);
  state.locks = lock("Mock", ["PHONE1"]);
  await waitFor(`document.getElementById("switchName").textContent === "Pixel A"`, 6000);
  state.locksDelay = 0;

  state.locks = lock("Mock", ["PHONE1", "PHONE2"]);
  state.devices = [
    { serial: "PHONE1", model: "Pixel A", state: "device" },
    { serial: "PHONE2", model: "Pixel B", state: "device" },
  ];
  await open();
  await waitFor(`document.querySelectorAll("#stage iframe").length === 2`);
  state.locks = { ...lock("Other", ["PHONE1"], false), ...lock("Mock", ["PHONE2"]) };
  const lockedSlot = await waitFor(`(() => {
    const frames = [...document.querySelectorAll("#stage iframe")];
    const find = (key) => frames.find((f) => new URL(f.src).searchParams.get("embed") === key);
    const phone1 = find("android:PHONE1");
    const phone2 = find("android:PHONE2");
    if (phone1?.contentWindow?.document.getElementById("status")?.textContent !== "In use by Other") return null;
    if (phone1.getAttribute("aria-current") !== "false" || phone2?.getAttribute("aria-current") !== "true") return null;
    return {
      phone1Title: phone1.title,
      phone1InUse: phone1.contentWindow.document.querySelector("#stage .inUse")?.textContent ?? "",
      phone2Canvas: Boolean(phone2?.contentWindow?.document.querySelector("#stage canvas")),
    };
  })()`, 6000);
  assert.match(lockedSlot.phone1Title, /in use by Other/);
  assert.match(lockedSlot.phone1InUse, /Pixel A/);
  assert.match(lockedSlot.phone1InUse, /In use by Other/);
  assert.equal(lockedSlot.phone2Canvas, true);
  await evaluate(`document.getElementById("deviceSwitch").click()`);
  await waitFor(`document.getElementById("devicesPanel").matches(":popover-open")`);
  const runningRows = await waitFor(`(() => {
    const rows = [...document.querySelectorAll("#runningList .row.run")].map((el) => ({ text: el.textContent, disabled: el.disabled }));
    return rows.some((r) => r.text.includes("In use by Other")) ? rows : null;
  })()`);
  const rowA = runningRows.find((r) => r.text.includes("Pixel A"));
  const rowB = runningRows.find((r) => r.text.includes("Pixel B"));
  assert.equal(rowA?.disabled, true);
  assert.match(rowA?.text ?? "", /In use by Other/);
  assert.equal(rowB?.disabled, false);
  assert.equal(await evaluate(`Boolean(document.querySelector('[aria-label="Close slot Pixel A"]'))`), true);
  assert.equal(await evaluate(`Boolean(document.querySelector('[aria-label="Show beside Pixel A"]'))`), false);
  await evaluate(`document.getElementById("devicesPanel").hidePopover()`);
  await evaluate(`(() => {
    const f = [...document.querySelectorAll("#stage iframe")].find((f) => new URL(f.src).searchParams.get("embed") === "android:PHONE1");
    f.contentWindow.document.dispatchEvent(new f.contentWindow.PointerEvent("pointerdown", { bubbles: true }));
  })()`);
  await sleep(100);
  assert.equal(await evaluate(`[...document.querySelectorAll("#stage iframe")].find((f) => new URL(f.src).searchParams.get("embed") === "android:PHONE1").getAttribute("aria-current")`), "false");
  assert.equal(await evaluate(`[...document.querySelectorAll("#stage iframe")].find((f) => new URL(f.src).searchParams.get("embed") === "android:PHONE2").getAttribute("aria-current")`), "true");
  state.locks = lock("Mock", ["PHONE1", "PHONE2"]);
  await waitFor(`(() => {
    const f = [...document.querySelectorAll("#stage iframe")].find((f) => new URL(f.src).searchParams.get("embed") === "android:PHONE1");
    return f?.contentWindow?.document.querySelector("#stage canvas") && f.title === "Device PHONE1";
  })()`, 6000);
  await shot("w33-after-foreign-lock");

  // 5. Foreign Wi-Fi lock is recognized through its alias and stays visible in both Running and Wi-Fi rows.
  state.devices = [
    { serial: "192.0.2.5:5555", model: "Pixel A", state: "device" },
    { serial: "PHONE2", model: "Pixel B", state: "device" },
  ];
  state.locks = {
    ...lock("Other", ["PHONE1"], false),
    ...lock("Other", ["192.0.2.5:5555"], false),
  };
  state.wifi = {
    phones: [
      { name: "studio-other", model: "Pixel A", address: "192.0.2.5:5555", paired: true, serial: "192.0.2.5:5555" },
      { name: "studio-free", model: "Pixel B", address: "192.0.2.6:5556", paired: true, serial: "192.0.2.6:5556" },
    ],
    pairing: [],
    qr: null,
  };
  await open();
  await waitFor(`document.getElementById("switchName").textContent === "Pixel B"`);
  const wifiRow = await evaluate(`(() => {
    const row = [...document.querySelectorAll("#runningList .row.run")].find((el) => el.textContent.includes("Pixel A"));
    return row ? { disabled: row.disabled, text: row.textContent } : null;
  })()`);
  assert.equal(wifiRow?.disabled, true);
  assert.match(wifiRow?.text ?? "", /In use by Other/);
  await evaluate(`document.getElementById("deviceSwitch").click()`);
  await waitFor(`document.getElementById("devicesPanel").matches(":popover-open")`);
  const wifiRows = await waitFor(`(() => {
    const rows = [...document.querySelectorAll("#wifiList .row")].map((el) => ({ text: el.textContent, disabled: el.querySelector("button")?.disabled }));
    return rows.some((r) => /In use by Other/.test(r.text)) ? rows : null;
  })()`);
  const lockedWifi = wifiRows.find((r) => r.text.includes("Pixel A"));
  const freeWifi = wifiRows.find((r) => r.text.includes("Pixel B"));
  assert.equal(lockedWifi?.disabled, true);
  assert.match(lockedWifi?.text ?? "", /In use by Other/);
  assert.equal(freeWifi?.disabled, false);
  await shot("w33-foreign-wifi-locked");

  // 5b. With only a locked device the stage keeps showing it as in use.
  state.devices = [{ serial: "PHONE1", model: "Pixel A", state: "device" }];
  state.locks = lock("Other", ["PHONE1"], false);
  state.wifi = { phones: [], pairing: [], qr: null };
  await open();
  await waitFor(`(() => {
    const el = document.querySelector("#stage .inUse");
    return el?.textContent.includes("Pixel A") && el.textContent.includes("In use by Other");
  })()`);
  assert.equal(await evaluate(`Boolean(document.querySelector("#stage canvas"))`), false);
  assert.match(await evaluate(`document.getElementById("status").textContent`), /In use by Other/);
  assert.equal(await evaluate(`document.getElementById("switchName").textContent`), "Pixel A");
  assert.equal(await evaluate(`document.getElementById("switchKind").textContent`), "in use");
  await evaluate(`document.getElementById("devicesPanel").hidePopover()`);
  await shot("w33-in-use-stage");

  // 6. Flutter install polls and finishes with no device selected.
  state.devices = [];
  state.locks = {};
  state.pinned = "3.24.0";
  state.flutterInstalled = false;
  state.installJob = null;
  state.installLines = [];
  await open();
  await evaluate(`document.getElementById("runToggle").click()`);
  await waitFor(`!document.getElementById("runInstallRow").hidden`);
  await evaluate(`document.getElementById("runInstall").click()`);
  await waitFor(`document.getElementById("runLog").textContent.includes("Installing Flutter")`);
  assert.equal(await evaluate(`document.getElementById("runInstall").disabled`), true);
  state.flutterInstalled = true;
  state.installJob = { ...state.installJob, phase: "stopped" };
  state.installLines = [...state.installLines, { seq: 2, text: "Flutter 3.24.0 installed.", stream: "info" }];
  await waitFor(`document.getElementById("runLog").textContent.includes("Flutter 3.24.0 installed.")`);
  await waitFor(`document.getElementById("runInstallRow").hidden`);
  console.log("ui-check: ok");
} finally {
  ws?.close();
  proc.kill();
  if (proc.exitCode === null) await Promise.race([new Promise((resolve) => proc.once("exit", resolve)), sleep(2000)]);
  await new Promise((resolve) => server.close(resolve));
  await rm(profile, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
}
