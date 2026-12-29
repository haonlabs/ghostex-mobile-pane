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
const data = join(dir, "data");
await mkdir(join(sdk, "platform-tools"), { recursive: true });
await mkdir(join(repo, "pane"), { recursive: true });
await mkdir(join(data, "locks"), { recursive: true });
await writeFile(adb, '#!/bin/sh\nif [ "$1" = devices ]; then printf "List of devices attached\\nadb-alias device model:fake\\n"; else printf "SERIAL-1\\n"; fi\n');
await chmod(adb, 0o755);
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
  env: { ...process.env, ANDROID_HOME: sdk, GHOSTEX_EXTENSION_DATA_DIR: data },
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
} finally {
  server.kill();
  await rm(dir, { recursive: true, force: true });
}

console.log("server-lock-check: ok");
