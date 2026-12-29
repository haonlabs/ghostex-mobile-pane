import assert from "node:assert/strict";
import { chmod, mkdir, mkdtemp, realpath, rm, writeFile } from "node:fs/promises";
import { basename, join } from "node:path";
import { tmpdir } from "node:os";
import { spawn, execFileSync } from "node:child_process";
import { createServer } from "node:net";
import { projectOf } from "../src/device-lock.mjs";

const dir = await mkdtemp(join(tmpdir(), "server-lock-check-"));
const sdk = join(dir, "sdk");
const adb = join(sdk, "platform-tools", "adb");
const repo = join(dir, "project");
const pane = join(dir, "other-pane");
const runProject = join(dir, "run-project");
const javaHome = join(dir, "java");
const data = join(dir, "data");
await mkdir(join(sdk, "platform-tools"), { recursive: true });
await mkdir(join(repo, "pane"), { recursive: true });
await mkdir(pane, { recursive: true });
await mkdir(runProject, { recursive: true });
await mkdir(join(javaHome, "bin"), { recursive: true });
await mkdir(join(data, "locks"), { recursive: true });
await writeFile(adb, '#!/bin/sh\nif [ "$1" = devices ]; then printf "List of devices attached\\nadb-alias device model:fake\\n"; else printf "SERIAL-1\\n"; fi\n');
await chmod(adb, 0o755);
await writeFile(join(javaHome, "bin", "java"), "#!/bin/sh\nexit 0\n");
await chmod(join(javaHome, "bin", "java"), 0o755);
await writeFile(join(runProject, "settings.gradle"), "rootProject.name = 'fake'\n");
await writeFile(join(runProject, "gradlew"), "#!/bin/sh\nexit 0\n");
await chmod(join(runProject, "gradlew"), 0o755);
await writeFile(join(data, "run-variants.json"), JSON.stringify({
  [await realpath(runProject)]: { cachedAt: new Date().toISOString(), variants: [{ module: "app", name: "Fake Debug", flavor: "", buildType: "debug", applicationId: "com.example.fake", installTask: "installDebug" }] },
}));
execFileSync("git", ["init", "-q"], { cwd: repo });
const project = await realpath(repo);
assert.equal((await projectOf(join(repo, "pane"), { session: null })).id, project);
await writeFile(join(data, "locks", "SERIAL-1.json"), JSON.stringify({
  device: "SERIAL-1",
  serial: "adb-alias",
  project: { id: project, name: basename(repo), inGit: true },
  since: new Date().toISOString(),
  used: Date.now(),
}));

const portServer = createServer();
await new Promise((resolve) => portServer.listen(0, "127.0.0.1", resolve));
const { port } = portServer.address();
await new Promise((resolve) => portServer.close(resolve));
const server = spawn(process.execPath, [new URL("../src/server.mjs", import.meta.url).pathname, String(port)], {
  env: { ...process.env, ANDROID_HOME: sdk, JAVA_HOME: javaHome, GHOSTEX_EXTENSION_DATA_DIR: data },
  stdio: "ignore",
});

try {
  let response;
  for (let i = 0; i < 100; i++) {
    try {
      response = await fetch(`http://127.0.0.1:${port}/locks?path=${encodeURIComponent(join(repo, "pane"))}`);
      break;
    } catch {
      await new Promise((resolve) => setTimeout(resolve, 20));
    }
  }
  assert.equal(response?.status, 200);
  const locks = await response.json();
  assert.deepEqual(Object.keys(locks), ["SERIAL-1", "adb-alias"]);
  for (const lock of Object.values(locks)) assert.deepEqual(lock, { project: "project", since: lock.since, mine: true });

  const locksOf = async (path) => await (await fetch(`http://127.0.0.1:${port}/locks?path=${encodeURIComponent(path)}`)).json();
  for (const lock of Object.values(await locksOf(pane))) assert.equal(lock.mine, false);
  const started = await fetch(`http://127.0.0.1:${port}/run/start`, {
    method: "POST",
    headers: { origin: `http://127.0.0.1:${port}`, "content-type": "application/json" },
    body: JSON.stringify({ path: runProject, serial: "adb-alias", panePath: pane, gradle: { installTask: "installDebug" } }),
  });
  assert.equal(started.status, 200, await started.text());
  const paneLocks = await locksOf(pane);
  assert.deepEqual(Object.keys(paneLocks), ["SERIAL-1", "adb-alias"]);
  for (const lock of Object.values(paneLocks)) assert.equal(lock.mine, true);
} finally {
  server.kill();
  await rm(dir, { recursive: true, force: true });
}

console.log("server-lock-check: ok");
