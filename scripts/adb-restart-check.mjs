// node scripts/adb-restart-check.mjs: Restart adb against a fake adb whose dying server keeps the
// port briefly after kill-server returns, so ungated clients auto-start (and lose) the server mid-restart.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { createServer } from "node:net";
import { chmod, mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

const dir = await mkdtemp(join(tmpdir(), "adb-restart-check-"));
const state = join(dir, "state");
const sdk = join(dir, "sdk");
const adb = join(sdk, "platform-tools", "adb");
await mkdir(state, { recursive: true });
await mkdir(join(sdk, "platform-tools"), { recursive: true });
await writeFile(
  adb,
  `#!/usr/bin/env node
import { appendFileSync, existsSync, readFileSync, unlinkSync, writeFileSync } from "node:fs";
import { spawn } from "node:child_process";
const S = ${JSON.stringify(state)};
const has = (f) => existsSync(S + "/" + f);
const rm = (f) => { try { unlinkSync(S + "/" + f); } catch {} };
const log = (m) => appendFileSync(S + "/log", Date.now() + " " + m + "\\n");
const starts = () => Number(readFileSync(S + "/starts", "utf8").trim() || 0);
const bumpStarts = () => { const n = starts() + 1; writeFileSync(S + "/starts", String(n)); return n; };
const args = process.argv.slice(2);
if (args[0] === "kill-server") {
  log("kill-server");
  rm("up"); // the dying server stops answering but keeps the port for a bit
  spawn(process.execPath, ["-e", "setTimeout(()=>{try{require('fs').unlinkSync(" + JSON.stringify(S + "/held") + ")}catch{}},350)"], { detached: true, stdio: "ignore" }).unref();
  process.exit(0);
}
if (args[0] === "start-server") {
  if (has("up")) { log("start-server already"); process.exit(0); }
  if (has("held")) { log("start-server address-in-use"); process.stderr.write("error: cannot connect to daemon: Address already in use\\n"); process.exit(1); }
  const n = bumpStarts();
  writeFileSync(S + "/up", ""); writeFileSync(S + "/held", "");
  log("start-server ok-" + n);
  process.exit(0);
}
if (args[0] === "devices") {
  log("devices");
  if (!has("up")) {
    if (has("held")) { log("devices auto-start-failed"); process.stderr.write("could not read ok from ADB Server: Address already in use\\n"); process.exit(1); }
    const n = bumpStarts();
    writeFileSync(S + "/up", ""); writeFileSync(S + "/held", "");
    log("devices auto-start-" + n);
  }
  const missTablet = process.env.FAKE_ADB_MISS_USB === "2" && starts() === 2;
  process.stdout.write("List of devices attached\\n");
  if (!missTablet) process.stdout.write("RR2X600937R\\tdevice usb:1-2 product:x model:SM_X306B device:x transport_id:1\\n");
  process.stdout.write("adb-RR8T90839EL-abc._adb-tls-connect._tcp\\tdevice product:y model:SM_A235F device:y transport_id:2\\n");
  process.exit(0);
}
if (args[0] === "mdns") process.exit(0);
if (args[0] === "-s" && args.includes("getprop")) { process.stdout.write(args[1] + "\\n"); process.exit(0); }
log("other " + args.join(" "));
process.exit(0);
`,
);
await chmod(adb, 0o755);

process.env.ANDROID_HOME = sdk;
process.env.FAKE_ADB_STATE = state;
process.env.ANDROID_ADB_SERVER_PORT = String(
  await new Promise((resolve, reject) => {
    const s = createServer();
    s.once("error", reject);
    s.listen(0, "127.0.0.1", () => {
      const port = s.address().port;
      s.close(() => resolve(port));
    });
  }),
);

const { listDevices, run } = await import("../src/android.mjs");
const { restartAdb } = await import("../src/wifi.mjs");

const reset = async (up) => {
  await rm(join(state, "log"), { force: true });
  await rm(join(state, "starts"), { force: true });
  await rm(join(state, "up"), { force: true });
  await rm(join(state, "held"), { force: true });
  if (up) {
    await writeFile(join(state, "up"), "");
    await writeFile(join(state, "held"), "");
    await writeFile(join(state, "starts"), "1");
  } else {
    await writeFile(join(state, "starts"), "0");
  }
};
const events = async () => (await readFile(join(state, "log"), "utf8").catch(() => "")).trim().split("\n").filter(Boolean).map((line) => {
  const [t, ...rest] = line.split(" ");
  return { t: Number(t), what: rest.join(" ") };
});

// Pollers running through the restart: none may invoke adb between kill and the new server answering.
await reset(true);
delete process.env.FAKE_ADB_MISS_USB;
const restarting = restartAdb();
const polls = [listDevices(), listDevices(), run(adb, ["devices", "-l"]), listDevices()];
await restarting;
const polled = await Promise.all(polls);
assert.ok(polled.slice(0, 2).every((devices) => devices.some((d) => d.serial === "RR2X600937R")), "tablet back after restart");
assert.ok(polled[2].ok && polled[2].stdout.includes("RR2X600937R"), "concurrent adb devices answered after restart");
let log = await events();
const killAt = log.find((e) => e.what === "kill-server")?.t;
const startAt = log.find((e) => e.what.startsWith("start-server ok"))?.t;
assert.ok(killAt && startAt && startAt > killAt, "restart killed and started the server");
assert.equal(log.some((e) => e.what === "devices auto-start-failed"), false, "no client raced the dying server");
assert.equal(log.some((e) => e.t > killAt && e.t < startAt && e.what.startsWith("devices")), false, "no poller invoked adb during kill/start");
assert.ok((await listDevices()).some((d) => d.serial === "RR2X600937R"), "tablet listed at the end");

// A first server that starts too early and misses the USB tablet is restarted once more.
await reset(true);
process.env.FAKE_ADB_MISS_USB = "2";
await restartAdb();
delete process.env.FAKE_ADB_MISS_USB;
log = await events();
assert.equal(log.filter((e) => e.what === "kill-server").length, 2, "missing USB tablet triggers one more cycle");
assert.ok((await listDevices()).some((d) => d.serial === "RR2X600937R"), "tablet back after the second cycle");

// Restart with no server running at all still works.
await reset(false);
await restartAdb();
assert.ok((await listDevices()).some((d) => d.serial === "RR2X600937R"), "tablet listed after cold restart");

await rm(dir, { recursive: true, force: true });
console.log("adb-restart-check: ok");
for (const pid of execFileSync("pgrep", ["-P", String(process.pid)]).toString().trim().split("\n").filter(Boolean)) {
  try { process.kill(Number(pid)); } catch {}
}
process.exit(0); // dns-sd browsers from wifi discovery would hold the loop open
