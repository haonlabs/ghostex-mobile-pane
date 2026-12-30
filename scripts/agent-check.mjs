// node scripts/agent-check.mjs: the agent CLI never hangs, against a fake adb and a temp data dir. ~20 s.
import assert from "node:assert/strict";
import { execFile, execFileSync } from "node:child_process";
import { chmod, mkdir, mkdtemp, readFile, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { acquire, projectOf } from "../src/device-lock.mjs";

const cli = new URL("../src/agent-cli.mjs", import.meta.url).pathname;
const root = await mkdtemp(join(tmpdir(), "agent-check-"));
const [repo, outside, other, otherRepo, tools, data] = ["repo", "outside", "other", "other-repo", "sdk/platform-tools", "data"].map((d) => join(root, d));
for (const d of [repo, outside, other, otherRepo, tools, data]) await mkdir(d, { recursive: true });
execFileSync("git", ["init", "-q"], { cwd: repo });
execFileSync("git", ["init", "-q"], { cwd: otherRepo });

const devicesFile = join(root, "devices");
await writeFile(devicesFile, "List of devices attached\nfake-1 device model:Fake\n");
const log = join(root, "adb.log");
const rotation = join(root, "rotation");
await writeFile(rotation, "0");
const script = async (name, body) => {
  await writeFile(join(tools, name), `#!/bin/sh\n${body}\n`);
  await chmod(join(tools, name), 0o755);
};
await script("adb", `case "$*" in
"devices -l") cat "${devicesFile}";;
*"wm size") printf 'Physical size: 1080x2400\\n';;
*"usb-phone shell getprop ro.serialno"*) printf 'PHONE1\\n';;
*"wifi-phone shell getprop ro.serialno"*) printf 'PHONE1\\n';;
*"dumpsys window displays") printf 'mRotation=%s\\n' "$(cat ${rotation})";;
*"input swipe"*) printf '%s\\n' "$*" >> "${log}";;
*"keyevent 3") exec sleep 60;;
esac`);
await script("xcrun", `echo '{"devices":{}}'`);

const env = { ...process.env, ANDROID_HOME: join(root, "sdk"), PATH: `${tools}:${process.env.PATH}`, GHOSTEX_EXTENSION_DATA_DIR: data };
const call = (cwd, session, action, args = {}) =>
  new Promise((resolve) => {
    const t0 = Date.now();
    execFile(process.execPath, [cli, action, JSON.stringify(args)], { cwd, env: { ...env, GHOSTEX_GLOBAL_SESSION_REF: session }, timeout: 40000 }, (error, stdout) => {
      const answer = error?.killed ? { hung: true } : JSON.parse(stdout);
      resolve(Array.isArray(answer) ? answer : { ...answer, ms: Date.now() - t0 });
    });
  });
const back = { key: "back" };

assert.equal((await call(repo, "S1:P1:A", "key", back)).ok, true);
// the same session after a `cd` out of its repository is still the owner
const moved = await call(outside, "S1:P1:A", "key", { ...back, wait: 20 });
assert.equal(moved.ok, true, JSON.stringify(moved));
assert.ok(moved.ms < 5000, `waited ${moved.ms} ms on its own lock`);
assert.deepEqual((await call(outside, "S1:P1:A", "release")).released, ["fake-1"]);

// another session of another project is refused, naming both sides
assert.equal((await call(repo, "S1:P1:A", "key", back)).ok, true);
assert.match((await call(other, "S1:P1:B", "key", { ...back, wait: 1 })).error, /busy: in use by project repo since .*this call is from other/);

// a `wait` that is not a number of seconds must not wait forever
for (const bad of ["soon", "", false, true, []]) {
  assert.match((await call(other, "S1:P1:B", "key", { ...back, wait: bad })).error, /wait must be/);
}
await assert.rejects(acquire(data, "fake-1", await projectOf(other, { session: null }), { wait: null }), /wait must be/);

// a second session in the same repo must not lock the first session out after a `cd`
assert.equal((await call(repo, "S1:P1:B", "key", back)).ok, true);
const stillMine = await call(outside, "S1:P1:A", "key", { ...back, wait: 1 });
assert.equal(stillMine.ok, true, JSON.stringify(stillMine));
assert.ok(stillMine.ms < 5000, `waited ${stillMine.ms} ms on its own lock`);
assert.deepEqual((await call(outside, "S1:P1:A", "release")).released, ["fake-1"]);

// a Run panel lock (or a subagent sharing the session ref) must not cross into another git repo
const runOwner = await projectOf(repo, { session: null });
assert.equal(runOwner.session, undefined);
assert.equal(await acquire(data, "fake-1", runOwner, { wait: 0 }), true);
assert.equal((await call(repo, "S1:P1:A", "key", back)).ok, true);
assert.equal(await acquire(data, "fake-1", runOwner, { wait: 0 }), true);
assert.match((await call(otherRepo, "S1:P1:A", "key", { ...back, wait: 0 })).error, /busy: in use by project repo/);
assert.deepEqual((await call(otherRepo, "S1:P1:A", "release")).released, []);
assert.deepEqual((await call(repo, "S1:P1:A", "release")).released, ["fake-1"]);

assert.equal((await call(repo, "S1:P1:A", "key", back)).ok, true);
assert.match((await call(otherRepo, "S1:P1:A", "key", { ...back, wait: 0 })).error, /busy: in use by project repo/);
assert.deepEqual((await call(otherRepo, "S1:P1:A", "release")).released, []);

// an adb that stops answering fails with a message saying so
assert.match((await call(repo, "S1:P1:A", "key", { key: "home" })).error, /timed out after 15 s/);

// swipe reaches adb in current-orientation pixels (the 0.9.12 assignment-to-const crash issued nothing)
const swipes = async () => (await readFile(log, "utf8").catch(() => "")).split("\n").filter((l) => l.includes("input swipe"));
assert.equal((await call(repo, "S1:P1:A", "swipe", { x1: 0.5, y1: 0.8, x2: 0.5, y2: 0.2 })).ok, true);
assert.ok((await swipes()).at(-1).endsWith("input swipe 540 1920 540 480 300"), (await swipes()).at(-1));
assert.equal((await call(repo, "S1:P1:A", "swipe", { x1: 0, y1: 0, x2: 1, y2: 1, ms: 10 })).ok, true);
assert.ok((await swipes()).at(-1).endsWith("input swipe 0 0 1080 2400 50"), (await swipes()).at(-1));
await writeFile(rotation, "1"); // landscape swaps width and height
assert.equal((await call(repo, "S1:P1:A", "swipe", { x1: 0.5, y1: 0.8, x2: 0.5, y2: 0.2 })).ok, true);
assert.ok((await swipes()).at(-1).endsWith("input swipe 1200 864 1200 216 300"), (await swipes()).at(-1));
await writeFile(rotation, "0");
const issued = (await swipes()).length;
assert.match((await call(repo, "S1:P1:A", "swipe", { x1: 1.5, y1: 0, x2: 0, y2: 0 })).error, /x1 must be a number from 0 to 1/);
assert.equal((await swipes()).length, issued);

// two projects, two phones and an emulator: picking, sharing and per-device locks
assert.deepEqual((await call(repo, "S1:P1:A", "release")).released, ["fake-1"]);
await writeFile(devicesFile, "List of devices attached\nfake-1 device model:Fake\nfake-2 device model:Fake\n");
assert.match((await call(repo, "S1:P1:A", "key", { ...back, device: "Fake" })).error, /several devices match/);
assert.equal((await call(repo, "S1:P1:A", "key", { ...back, device: "fake-1" })).ok, true);
const picksFree = await call(other, "S1:P1:B", "key", { ...back, wait: 0 });
// names no device: takes the phone project A does not hold
assert.equal(picksFree.ok, true, JSON.stringify(picksFree));
assert.equal((await call(other, "S1:P1:B", "key", back)).ok, true);
const seen = await call(other, "S1:P1:B", "devices");
assert.equal(seen.find((d) => d.device === "fake-1").lock.mine, false);
assert.equal(seen.find((d) => d.device === "fake-2").lock.mine, true);
assert.match((await call(other, "S1:P1:B", "key", { ...back, device: "fake-1", wait: 0 })).error, /busy: in use by project repo/);
await writeFile(devicesFile, "List of devices attached\nfake-1 device model:Fake\nfake-2 device model:Fake\nemulator-5554 device model:Pixel\n");
assert.equal((await call(repo, "S1:P1:A", "key", { ...back, device: "emulator-5554", wait: 0 })).ok, true);
assert.deepEqual((await call(other, "S1:P1:B", "release")).released, ["fake-2"]);
assert.equal((await call(repo, "S1:P1:A", "key", { ...back, device: "emulator-5554" })).ok, true);
assert.equal((await call(other, "S1:P1:B", "key", { ...back, device: "fake-2", wait: 0 })).ok, true);
assert.match((await call(other, "S1:P1:B", "key", { ...back, device: "emulator-5554", wait: 0 })).error, /busy: in use by project repo/);
assert.match((await call(repo, "S1:P1:A", "key", { ...back, device: "fake-2", wait: 0 })).error, /already holds 2 devices/);
const twoHeld = await call(repo, "S1:P1:A", "key", { ...back, wait: 0 });
assert.match(twoHeld.error, /this project holds 2 devices, pass "device":/);
assert.ok(twoHeld.error.includes("fake-1") && twoHeld.error.includes("emulator-5554"), twoHeld.error);
await writeFile(devicesFile, "List of devices attached\nfake-2 device model:Fake\nemulator-5554 device model:Pixel\n");
assert.deepEqual((await call(repo, "S1:P1:A", "release", { device: "fake-1" })).released, ["fake-1"]);
assert.equal((await call(repo, "S1:P1:A", "key", { ...back, wait: 0 })).ok, true);
assert.deepEqual((await call(repo, "S1:P1:A", "release")).released, ["emulator-5554"]);
assert.deepEqual((await call(other, "S1:P1:B", "release")).released, ["fake-2"]);
assert.match((await call(repo, "S1:P1:A", "key", { ...back, wait: 0 })).error, /several devices are ready, pass "device":/);

// one phone on USB and Wi-Fi is one device when picking and when counting held locks
await writeFile(devicesFile, "List of devices attached\nusb-phone device model:Phone\nwifi-phone device model:Phone\n");
assert.equal((await call(repo, "S1:P1:A", "key", back)).ok, true);
const seenOne = await call(repo, "S1:P1:A", "devices");
const onePhone = seenOne.filter((d) => d.platform === "android");
assert.equal(onePhone.length, 1, JSON.stringify(seenOne));
assert.equal(onePhone[0].device, "usb-phone");
assert.deepEqual([...onePhone[0].aliases].sort(), ["usb-phone", "wifi-phone"]);
assert.equal(onePhone[0].lock.mine, true);
const again = await call(repo, "S1:P1:A", "key", { ...back, wait: 0 });
assert.equal((await call(repo, "S1:P1:A", "key", { ...back, device: "wifi-phone", wait: 0 })).ok, true);
assert.equal(again.ok, true, JSON.stringify(again));
assert.ok(again.ms < 5000, `waited ${again.ms} ms on its own lock`);
assert.match((await call(other, "S1:P1:B", "key", { ...back, wait: 0 })).error, /busy: in use by project repo/);
assert.deepEqual((await call(repo, "S1:P1:A", "release")).released, ["PHONE1"]);
assert.equal((await call(other, "S1:P1:B", "key", back)).ok, true);
assert.deepEqual((await call(other, "S1:P1:B", "release")).released, ["PHONE1"]);

console.log("agent-check: ok");
