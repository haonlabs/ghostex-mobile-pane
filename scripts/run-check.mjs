// node scripts/run-check.mjs: two Run jobs at once against a fake adb/gradlew, Stop one leaves the other running. ~2 s.
import assert from "node:assert/strict";
import { chmod, mkdir, mkdtemp, readFile, readdir, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { runningSerials, runState, startRun, stopRun } from "../src/runner.mjs";

const root = await mkdtemp(join(tmpdir(), "run-check-"));
const [projectDir, sdk, javaHome, dataDir] = ["project", "sdk", "java", "data"].map((d) => join(root, d));
const tools = join(sdk, "platform-tools");
await mkdir(join(projectDir), { recursive: true });
await mkdir(join(tools), { recursive: true });
await mkdir(join(javaHome, "bin"), { recursive: true });
await mkdir(dataDir, { recursive: true });

const adbLog = join(root, "adb.log");
const gradleLog = join(root, "gradle.log");
process.env.ANDROID_HOME = sdk;
process.env.JAVA_HOME = javaHome;
process.env.ADB_LOG = adbLog;
process.env.GRADLE_LOG = gradleLog;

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
  "devices -l") printf 'List of devices attached\\nfake-1 device model:Fake\\nfake-2 device model:Fake\\n';;
  "shell getprop ro.serialno") printf '%s\\n' "$serial";;
  "shell am force-stop "*) echo "force-stop $serial" >> "$ADB_LOG";;
  "shell monkey "*) printf 'Events injected: 1\\n';;
  "shell pidof "*) if [ "$serial" = "fake-1" ]; then echo 1001; else echo 1002; fi;;
  "logcat "*) printf 'logcat %s\\n' "$serial"; exec sleep 60;;
esac`,
);
await writeFile(join(projectDir, "settings.gradle"), "rootProject.name = 'fake'\n");
await script(
  join(projectDir, "gradlew"),
  `case "$*" in
  *mobilePaneVariants*)
    printf 'MOBILE_PANE_VARIANT\\tapp\\tFake Debug\\t\\tdebug\\tcom.example.fake\\tinstallDebug\\n';;
  *)
    echo "gradle $ANDROID_SERIAL" >> "$GRADLE_LOG"
    printf 'building for %s\\n' "$ANDROID_SERIAL"
    sleep 0.3;;
esac`,
);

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
const adbLines = async () => (await readFile(adbLog, "utf8").catch(() => "")).split("\n").filter(Boolean);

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

clearTimeout(guard);
await new Promise((resolve) => process.stdout.write("run-check: ok\n", resolve));
process.exit(0);
