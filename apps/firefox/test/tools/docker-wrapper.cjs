#!/usr/bin/env node
// The fake docker as the host runs it (test/tools/docker on macOS and Linux, docker.exe on Windows): logs each call to
// $FAKE_DOCKER_LOG, then maps the Firefox container name back to the one fake-docker.cjs knows (it locates `docker exec`
// arguments by the literal "ressac-workshop").
const { appendFileSync, existsSync, writeFileSync } = require("node:fs");
const { join } = require("node:path");
const env = process.env;
const sleep = (s) => Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, Number(s) * 1000);
let args = process.argv.slice(2);
const line = args.join(" ");
if (env.FAKE_DOCKER_LOG) appendFileSync(env.FAKE_DOCKER_LOG, `${line}\n`);
// FAKE_DOCKER_NO_CONTAINER=1: no container until `run -d` (tests read its arguments); with FAKE_DOCKER_RUN_FAILED=1,
// the first `run -d` fails like a port already taken.
if (env.FAKE_DOCKER_NO_CONTAINER === "1") {
  const mark = join(env.RESSAC_ROOT, "fake-docker-container");
  if (args[0] === "inspect" && !existsSync(mark)) {
    process.stderr.write(`Error: No such object: ${args[3] ?? ""}\n`);
    process.exit(1);
  }
  if (args[0] === "run" && args[1] === "-d") {
    if (env.FAKE_DOCKER_RUN_FAILED === "1" && !existsSync(`${mark}.failed`)) {
      writeFileSync(`${mark}.failed`, "");
      process.stderr.write("Bind for 127.0.0.1:5300 failed: port is already allocated\n");
      process.exit(125);
    }
    writeFileSync(mark, "");
  }
}
// FAKE_DOCKER_SLOW_APP_STOP=<s>: one app's stop (its kill script names RESSAC_APP=<folder>, not the orphan sweep's
// RESSAC_APP=.*) answers that late, like a slow docker.
if (env.FAKE_DOCKER_SLOW_APP_STOP && !line.includes("RESSAC_APP=.*") && /RESSAC_APP=.*kill/.test(line)) sleep(env.FAKE_DOCKER_SLOW_APP_STOP);
// FAKE_DOCKER_SLOW_SESSION_STOP=<s>: a session's stop (not the orphan sweep's RESSAC_SESSION=.*) answers that late.
if (env.FAKE_DOCKER_SLOW_SESSION_STOP && !line.includes("RESSAC_SESSION=.*") && /RESSAC_SESSION=.*signal_all/.test(line)) sleep(env.FAKE_DOCKER_SLOW_SESSION_STOP);
args = args.map((a) => (a === "ressac-workshop-firefox" ? "ressac-workshop" : a));
process.argv = [process.argv[0], join(__dirname, "fake-docker.cjs"), ...args];
require("./fake-docker.cjs");
