// node scripts/agent-check.mjs: the agent CLI never hangs, against a fake adb and a temp data dir. ~20 s.
import assert from "node:assert/strict";
import { execFile, execFileSync } from "node:child_process";
import { chmod, mkdir, mkdtemp, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

const cli = new URL("../src/agent-cli.mjs", import.meta.url).pathname;
const root = await mkdtemp(join(tmpdir(), "agent-check-"));
const [repo, outside, other, tools, data] = ["repo", "outside", "other", "sdk/platform-tools", "data"].map((d) => join(root, d));
for (const d of [repo, outside, other, tools, data]) await mkdir(d, { recursive: true });
execFileSync("git", ["init", "-q"], { cwd: repo });

const script = async (name, body) => {
  await writeFile(join(tools, name), `#!/bin/sh\n${body}\n`);
  await chmod(join(tools, name), 0o755);
};
await script("adb", `case "$*" in
"devices -l") printf 'List of devices attached\\nfake-1 device model:Fake\\n';;
*"keyevent 3") exec sleep 60;;
esac`);
await script("xcrun", `echo '{"devices":{}}'`);

const env = { ...process.env, ANDROID_HOME: join(root, "sdk"), PATH: `${tools}:${process.env.PATH}`, GHOSTEX_EXTENSION_DATA_DIR: data };
const call = (cwd, session, action, args = {}) =>
  new Promise((resolve) => {
    const t0 = Date.now();
    execFile(process.execPath, [cli, action, JSON.stringify(args)], { cwd, env: { ...env, GHOSTEX_GLOBAL_SESSION_REF: session }, timeout: 40000 }, (error, stdout) =>
      resolve({ ...(error?.killed ? { hung: true } : JSON.parse(stdout)), ms: Date.now() - t0 }),
    );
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
assert.match((await call(other, "S1:P1:B", "key", { ...back, wait: "soon" })).error, /wait must be/);

// an adb that stops answering fails with a message saying so
assert.match((await call(repo, "S1:P1:A", "key", { key: "home" })).error, /timed out after 15 s/);

console.log("agent-check: ok");
