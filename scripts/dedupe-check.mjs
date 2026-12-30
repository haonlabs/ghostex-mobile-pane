// node scripts/dedupe-check.mjs: one physical phone on two adb transports is one device,
// and both transports join the same stream instead of starting a second scrcpy encoder.
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { chmod, mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import WebSocket from "ws";

const guard = setTimeout(() => {
  console.error("dedupe-check: timed out");
  process.exit(1);
}, 60000);

const dir = await mkdtemp(join(tmpdir(), "dedupe-check-"));
const sdk = join(dir, "sdk");
const tools = join(sdk, "platform-tools");
const stateDir = join(dir, "state");
const dataDir = join(dir, "data");
await mkdir(tools, { recursive: true });
await mkdir(stateDir, { recursive: true });
await mkdir(dataDir, { recursive: true });

const IP = "192.0.2.137:44017";
const MDNS = "adb-SERIAL-A-x._adb-tls-connect._tcp";
const MDNS_SPACE = "adb-SERIAL-C-Ab3dEf (2)._adb-tls-connect._tcp";
const adbScript = `#!/usr/bin/env node
import { appendFileSync, readFileSync, writeFileSync } from "node:fs";
import { createServer } from "node:net";
import { join } from "node:path";
const state = process.env.FAKE_ADB_STATE;
const args = process.argv.slice(2);
const serialAt = args[0] === "-s" ? args[1] : "";
const rest = args[0] === "-s" ? args.slice(2) : args;
const joined = rest.join(" ");
if (joined === "devices -l") {
  process.stdout.write("List of devices attached\\n${IP} device product:a23 model:SM_A235F device:a23\\n${MDNS} device product:a23 model:SM_A235F device:a23\\nSERIAL-B device product:x model:SM_X306B device:x\\n${MDNS_SPACE} device product:a23nsxx model:SM_A235F device:a23 transport_id:1\\n");
} else if (joined === "mdns services") {
  process.stdout.write("List of discovered mdns services\\nadb-SERIAL-C-Ab3dEf (2)\\t_adb-tls-connect._tcp\\t192.0.2.138:40001\\n");
} else if (joined === "shell getprop ro.serialno") {
  const ids = { "${IP}": "SERIAL-A", "${MDNS}": "SERIAL-A", "${MDNS_SPACE}": "SERIAL-C" };
  process.stdout.write((ids[serialAt] ?? serialAt) + "\\n");
} else if (joined.startsWith("shell md5sum")) {
  process.stdout.write("00000000000000000000000000000000  /data/local/tmp/mobile-pane-scrcpy-5.0.1.jar\\n");
} else if (joined === "forward tcp:0 " + rest.at(-1) && rest[0] === "forward") {
  const scid = rest.at(-1).match(/scrcpy_([0-9a-f]+)/)?.[1];
  const probe = createServer();
  await new Promise((resolve) => probe.listen(0, "127.0.0.1", resolve));
  const port = probe.address().port;
  await new Promise((resolve) => probe.close(resolve));
  writeFileSync(join(state, "fwd-" + scid), String(port));
  process.stdout.write(String(port) + "\\n");
} else if (joined.startsWith("shell ") && joined.includes("app_process")) {
  const scid = args.find((a) => a.startsWith("scid="))?.slice(5);
  appendFileSync(join(state, "scrcpy.log"), serialAt + " " + scid + "\\n");
  const port = Number(readFileSync(join(state, "fwd-" + scid), "utf8").trim());
  const name = Buffer.alloc(64); name.write("SM A235F");
  const codec = Buffer.from("h264");
  const session = Buffer.alloc(12); session[0] = 0x80; session.writeUInt32BE(1080, 4); session.writeUInt32BE(2400, 8);
  const packet = (flags, data) => { const h = Buffer.alloc(12); h[0] = flags; h.writeUInt32BE(data.length, 8); return Buffer.concat([h, data]); };
  const head = Buffer.concat([Buffer.from([0]), name, codec, session, packet(0x40, Buffer.from("cfg!")), packet(0x20, Buffer.from("key!"))]);
  let first = true;
  const server = createServer((socket) => { if (first) { first = false; socket.write(head); } });
  server.listen(port, "127.0.0.1");
  await new Promise((resolve) => setTimeout(resolve, 3600000));
}
`;
await writeFile(join(tools, "adb"), adbScript);
await chmod(join(tools, "adb"), 0o755);

const portServer = createServer();
await new Promise((resolve) => portServer.listen(0, "127.0.0.1", resolve));
const { port } = portServer.address();
await new Promise((resolve) => portServer.close(resolve));

await writeFile(join(dir, "adb_known_hosts.pb"), "adb-SERIAL-C-Ab3dEf\n");
const server = spawn(process.execPath, [new URL("../src/server.mjs", import.meta.url).pathname, String(port)], {
  env: { ...process.env, ANDROID_HOME: sdk, ANDROID_USER_HOME: dir, GHOSTEX_EXTENSION_DATA_DIR: dataDir, FAKE_ADB_STATE: stateDir },
  stdio: ["ignore", "ignore", "inherit"],
});
const sockets = [];
try {
  for (let i = 0; i < 100; i++) {
    try {
      if ((await fetch(`http://127.0.0.1:${port}/health`)).ok) break;
    } catch {}
    if (i === 99) throw new Error("server did not start");
    await new Promise((r) => setTimeout(r, 50));
  }

  const { parseAdbDevices } = await import("../src/android.mjs");
  const parsed = parseAdbDevices([
    "* daemon not running; starting now at tcp:5037",
    "* daemon started successfully",
    "List of devices attached",
    "adb-RKX12345678-Ab3dEf (2)._adb-tls-connect._tcp device product:a23nsxx model:SM_A235F device:a23 transport_id:1",
    "adb-RKX12345678-Ab3dEf (2)._adb-tls-connect._tcp offline transport_id:2",
    "RKX12345678\tunauthorized usb:1-2 transport_id:3",
    "RKX12345678            no permissions (verify udev rules); see [http://example.com] usb:1-2 transport_id:4",
  ].join("\n"));
  assert.deepEqual(parsed, [
    { serial: "adb-RKX12345678-Ab3dEf (2)._adb-tls-connect._tcp", state: "device", model: "SM A235F" },
    { serial: "adb-RKX12345678-Ab3dEf (2)._adb-tls-connect._tcp", state: "offline", model: "adb-RKX12345678-Ab3dEf (2)._adb-tls-connect._tcp" },
    { serial: "RKX12345678", state: "unauthorized", model: "RKX12345678" },
    { serial: "RKX12345678", state: "no permissions (verify udev rules); see [http://example.com]", model: "RKX12345678" },
  ]);

  const devices = await (await fetch(`http://127.0.0.1:${port}/devices`)).json();
  const phone = devices.filter((d) => d.serial === MDNS || d.aliases?.includes(IP));
  assert.equal(phone.length, 1, `duplicate phone listed still: ${JSON.stringify(devices)}`);
  assert.equal(phone[0].serial, MDNS);
  assert.deepEqual([...phone[0].aliases].sort(), [IP, MDNS].sort());
  const spaced = devices.find((d) => d.serial === MDNS_SPACE);
  assert.ok(spaced, `mDNS serial with space missing: ${JSON.stringify(devices)}`);
  assert.equal(spaced.state, "device");
  assert.equal(spaced.model, "SM A235F");
  assert.equal(devices.length, 3, `expected 3 distinct devices: ${JSON.stringify(devices)}`);

  const runStateResp = await fetch(`http://127.0.0.1:${port}/run/state?serial=${encodeURIComponent(MDNS_SPACE)}`);
  assert.equal(runStateResp.status, 200, `/run/state rejected mDNS serial with space: ${await runStateResp.text()}`);

  const wifi = await (await fetch(`http://127.0.0.1:${port}/wifi`)).json();
  const wifiPhone = wifi.phones.find((p) => p.name === "adb-SERIAL-C-Ab3dEf (2)");
  assert.ok(wifiPhone, `adb mdns service with space missing from /wifi: ${JSON.stringify(wifi.phones)}`);
  assert.equal(wifiPhone.paired, true);
  assert.equal(wifiPhone.serial, MDNS_SPACE);

  const joinStream = (serial) => new Promise((resolve, reject) => {
    const ws = new WebSocket(`ws://127.0.0.1:${port}/video?serial=${encodeURIComponent(serial)}`, { headers: { origin: `http://127.0.0.1:${port}` } });
    sockets.push(ws);
    const got = { session: false, binary: 0, closed: false };
    ws.on("message", (data, isBinary) => {
      if (isBinary) got.binary++;
      else {
        const msg = JSON.parse(String(data));
        if (msg.type === "session") got.session = true;
        if (msg.type === "closed") { got.closed = true; got.error = msg.error; }
      }
      if (got.session && got.binary && !got.closed) resolve(got);
    });
    ws.on("error", reject);
    setTimeout(() => reject(new Error(`stream via ${serial} never produced a frame: ${JSON.stringify(got)}`)), 15000).unref?.();
  });
  const first = await joinStream(MDNS);
  const second = await joinStream(IP);
  assert.equal(first.closed || second.closed, false);
  await new Promise((r) => setTimeout(r, 300));
  const encoders = (await readFile(join(stateDir, "scrcpy.log"), "utf8").catch(() => "")).trim().split("\n").filter(Boolean);
  assert.equal(encoders.length, 1, `one physical phone must run one scrcpy encoder, got: ${encoders.join(", ")}`);

  const spacedStream = await joinStream(MDNS_SPACE);
  assert.equal(spacedStream.closed, false);
} finally {
  for (const ws of sockets) ws.terminate();
  server.kill();
  clearTimeout(guard);
  await rm(dir, { recursive: true, force: true });
}
console.log("dedupe-check: ok");
