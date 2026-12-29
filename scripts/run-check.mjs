// node scripts/run-check.mjs: two Run jobs at once against a fake adb/gradlew, Stop one leaves the other running. ~2 s.
import assert from "node:assert/strict";
import { chmod, mkdir, mkdtemp, readFile, readdir, realpath, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { acquire, release, projectOf } from "../src/device-lock.mjs";

const root = await mkdtemp(join(tmpdir(), "run-check-"));
const [projectDir, projectDir2, paneDir, sdk, javaHome, dataDir, binDir] = ["project", "project2", "pane", "sdk", "java", "data", "bin"].map((d) => join(root, d));
const tools = join(sdk, "platform-tools");
await mkdir(join(projectDir), { recursive: true });
await mkdir(join(projectDir2), { recursive: true });
await mkdir(paneDir, { recursive: true });
await mkdir(binDir, { recursive: true });
await mkdir(join(tools), { recursive: true });
await mkdir(join(javaHome, "bin"), { recursive: true });
await mkdir(dataDir, { recursive: true });

const adbLog = join(root, "adb.log");
const gradleLog = join(root, "gradle.log");
process.env.ANDROID_HOME = sdk;
process.env.JAVA_HOME = javaHome;
process.env.ADB_LOG = adbLog;
process.env.GRADLE_LOG = gradleLog;
process.env.PATH = `${binDir}:${process.env.PATH ?? ""}`;
const realSetInterval = globalThis.setInterval;
globalThis.setInterval = (fn, ms, ...args) => realSetInterval(fn, ms === 60000 ? 40 : ms, ...args);
const { installFlutter, runningSerials, runPanePath, runState, startRun, stopRun } = await import("../src/runner.mjs");

const script = async (path, body) => {
  await writeFile(path, `#!/bin/sh\n${body}\n`);
  await chmod(path, 0o755);
};
await script(join(javaHome, "bin", "java"), "exit 0");
await script(
  join(tools, "adb"),
  `serial=""
if [ "$1" = "-s" ]; then serial="$2"; shift 2; fi
echo "adb $serial $*" >> "$ADB_LOG"
case "$*" in
  "devices -l") printf 'List of devices attached\\nfake-1 device model:Fake\\nfake-1-wifi device model:Fake\\nfake-2 device model:Fake\\n';;
  "shell getprop ro.serialno") if [ "$serial" = "fake-1-wifi" ]; then echo fake-1; else printf '%s\\n' "$serial"; fi;;
  "shell am force-stop "*) echo "force-stop $serial" >> "$ADB_LOG";;
  "shell monkey "*) printf 'Events injected: 1\\n';;
  "shell pidof "*) if [ "$serial" = "fake-1" ]; then echo 1001; else echo 1002; fi;;
  "logcat "*) printf 'logcat %s\\n' "$serial"; exec sleep 60;;
esac`,
);
const gradleScript = `case "$*" in
  *mobilePaneVariants*)
    printf 'MOBILE_PANE_VARIANT\\tapp\\tFake Debug\\t\\tdebug\\tcom.example.fake\\tinstallDebug\\n';;
  *)
    echo "gradle $ANDROID_SERIAL" >> "$GRADLE_LOG"
    printf 'building for %s\\n' "$ANDROID_SERIAL"
    sleep 0.3;;
esac`;
await writeFile(join(projectDir, "settings.gradle"), "rootProject.name = 'fake'\n");
await script(join(projectDir, "gradlew"), gradleScript);
await writeFile(join(projectDir2, "settings.gradle"), "rootProject.name = 'fake2'\n");
await script(join(projectDir2, "gradlew"), gradleScript);
await script(join(binDir, "fvm"), 'echo "fake fvm $*"');

const guard = setTimeout(() => {
  console.error("run-check: timed out");
  process.exit(1);
}, 30000);

const state = (serial) => runState(0, serial);
const waitRunning = async (serials) => {
  const deadline = Date.now() + 10000;
  while (Date.now() < deadline) {
    const jobs = serials.map(state);
    if (jobs.every((s, i) => s.job?.phase === "running" && s.lines.some((l) => l.text === `logcat ${serials[i]}`))) return jobs;
    if (jobs.some((s) => s.job?.phase === "failed")) throw new Error(`job failed: ${JSON.stringify(jobs.map((s) => s.job))}`);
    await new Promise((r) => setTimeout(r, 50));
  }
  throw new Error(`jobs did not start: ${JSON.stringify(serials.map((s) => state(s).job))}`);
};
const lockFiles = () => readdir(join(dataDir, "locks")).then((names) => names.filter((n) => n.endsWith(".json")).sort());
const lockPath = (serial) => join(dataDir, "locks", `${serial}.json`);
const readLock = async (serial) => JSON.parse(await readFile(lockPath(serial), "utf8"));
const adbLines = async () => (await readFile(adbLog, "utf8").catch(() => "")).split("\n").filter(Boolean);
const waitTerminal = async (serial) => {
  const deadline = Date.now() + 10000;
  while (Date.now() < deadline) {
    const current = state(serial);
    if (current.job && ["stopped", "failed"].includes(current.job.phase)) return current;
    await new Promise((r) => setTimeout(r, 20));
  }
  throw new Error(`job did not finish: ${JSON.stringify(state(serial).job)}`);
};

const body = (serial) => ({ path: projectDir, serial, gradle: { installTask: "installDebug" } });
const [started1, started2] = await Promise.all([startRun(body("fake-1"), dataDir), startRun(body("fake-2"), dataDir)]);
assert.equal(started1.ok, true);
assert.equal(started2.ok, true);

const [running1, running2] = await waitRunning(["fake-1", "fake-2"]);
assert.equal(running1.job.serial, "fake-1");
assert.equal(running2.job.serial, "fake-2");
assert.notEqual(running1.job.id, running2.job.id);
assert.deepEqual(runningSerials().sort(), ["fake-1", "fake-2"]);
assert.deepEqual(await lockFiles(), ["fake-1.json", "fake-2.json"]);

const text1 = running1.lines.map((l) => l.text).join("\n");
const text2 = running2.lines.map((l) => l.text).join("\n");
assert.match(text1, /Launching com\.example\.fake on fake-1\./);
assert.match(text1, /logcat fake-1/);
assert.doesNotMatch(text1, /fake-2/);
assert.match(text2, /Launching com\.example\.fake on fake-2\./);
assert.match(text2, /logcat fake-2/);
assert.doesNotMatch(text2, /fake-1/);
assert.deepEqual((await readFile(gradleLog, "utf8")).trim().split("\n").sort(), ["gradle fake-1", "gradle fake-2"]);

await stopRun("fake-1");
const stopped1 = state("fake-1");
const still2 = state("fake-2");
assert.equal(stopped1.job.phase, "stopped");
assert.equal(still2.job.phase, "running");
assert.equal(still2.job.id, running2.job.id);
assert.equal(still2.lines.length, running2.lines.length);
assert.deepEqual(runningSerials(), ["fake-2"]);
assert.deepEqual(await lockFiles(), ["fake-2.json"]);
let calls = await adbLines();
assert.equal(calls.filter((l) => l === "force-stop fake-1").length, 2);
assert.equal(calls.filter((l) => l === "force-stop fake-2").length, 1);

await stopRun("fake-2");
assert.equal(state("fake-2").job.phase, "stopped");
assert.deepEqual(runningSerials(), []);
assert.deepEqual(await lockFiles(), []);
calls = await adbLines();
assert.equal(calls.filter((l) => l === "force-stop fake-2").length, 2);

const owner = await projectOf(projectDir, { session: null });
const paneReal = await realpath(paneDir);
const started = await startRun({ ...body("fake-1"), panePath: paneDir }, dataDir);
assert.equal(started.ok, true);
await waitRunning(["fake-1"]);
assert.equal(runPanePath("fake-1"), paneReal);
assert.equal(await acquire(dataDir, "fake-2", owner, { wait: 0 }), true);
const backdated = Date.now() - 120000;
await writeFile(lockPath("fake-2"), JSON.stringify({ ...(await readLock("fake-2")), used: backdated }));
await new Promise((r) => setTimeout(r, 250));
assert.equal((await readLock("fake-2")).used, backdated);
assert.deepEqual(await release(dataDir, owner), ["fake-2"]);
assert.equal((await readLock("fake-1")).run, true);
assert.equal(state("fake-1").job.phase, "running");
await stopRun("fake-1");
assert.equal(state("fake-1").job.phase, "stopped");
assert.equal(runPanePath("fake-1"), null);
assert.deepEqual(await lockFiles(), []);

const installed = await installFlutter("3.24.0");
assert.equal(installed.job.kind, "install");
const installState = await waitTerminal("fake-1");
assert.equal(installState.job.id, installed.job.id);
assert.equal(installState.job.kind, "install");
assert.equal(installState.job.phase, "stopped");
assert.ok(installState.lines.some((line) => line.text.includes("Flutter 3.24.0 installed.")));

const startedAgain = await startRun({ ...body("fake-1"), panePath: paneDir }, dataDir);
assert.equal(state("fake-1").job.id, startedAgain.job.id);
await waitRunning(["fake-1"]);
assert.equal(runPanePath("fake-1"), paneReal);
await assert.rejects(
  startRun({ path: projectDir2, serial: "fake-1", gradle: { installTask: "installDebug" } }, dataDir),
  /running a job for project/,
);
assert.equal(state("fake-1").job.id, startedAgain.job.id);
assert.equal(state("fake-1").job.phase, "running");
assert.deepEqual(await lockFiles(), ["fake-1.json"]);
const replaced = await startRun({ ...body("fake-1"), panePath: paneDir }, dataDir);
assert.notEqual(replaced.job.id, startedAgain.job.id);
await waitRunning(["fake-1"]);
await stopRun("fake-1");
assert.deepEqual(await lockFiles(), []);
assert.equal(runPanePath("fake-1"), null);

// a Run started through the Wi-Fi alias runs on the one physical device
const viaAlias = await startRun(body("fake-1-wifi"), dataDir);
assert.equal(viaAlias.ok, true);
assert.equal(viaAlias.job.serial, "fake-1");
await waitRunning(["fake-1"]);
await stopRun("fake-1");
assert.deepEqual(await lockFiles(), []);

clearTimeout(guard);
await new Promise((resolve) => process.stdout.write("run-check: ok\n", resolve));
process.exit(0);
