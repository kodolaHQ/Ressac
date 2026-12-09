import { expect, test } from "vitest";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { serveFeed, stale } from "../../quality/tart.ts";

const LIST = `Source Name                                                    Disk  Size  Accessed    State
local  macos-tahoe-vanilla                                     50 GB 28 GB 2 weeks ago stopped
local  ressac-quality-1                                        90 GB 36 GB 1 hour ago  running
local  ressac-quality-2                                        90 GB 36 GB 1 hour ago  stopped
local  ressac-test                                             90 GB 36 GB 2 hours ago stopped
OCI    ghcr.io/cirruslabs/macos-tahoe-vanilla:latest           50 GB 28 GB 2 weeks ago stopped
`;

test("only this runner's clones are stale, never ressac-test or an image", () => {
  expect(stale(LIST)).toEqual(["ressac-quality-1", "ressac-quality-2"]);
});

test("the feed serves its folder's files by name, and nothing outside it", async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "ressac-feed-"));
  fs.writeFileSync(path.join(dir, "update.xml"), "<updates/>");
  fs.writeFileSync(path.join(path.dirname(dir), `${path.basename(dir)}-secret`), "no");
  const feed = await serveFeed(dir, 0, "127.0.0.1");
  try {
    const { url } = feed;
    const ok = await fetch(`${url}/update.xml?force=1`);
    expect(ok.status).toBe(200);
    expect(await ok.text()).toBe("<updates/>");
    expect((await fetch(`${url}/..%2F${path.basename(dir)}-secret`)).status).toBe(404);
    expect((await fetch(`${url}/missing.mar`)).status).toBe(404);
  } finally {
    await feed.close();
    fs.rmSync(dir, { recursive: true, force: true });
    fs.rmSync(`${dir}-secret`, { force: true });
  }
});
