import { describe, expect, test } from "vitest";
import { existsSync } from "node:fs";
import { mkdir, readdir, symlink, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { linkFree, moveToTrash } from "../../src/workspace/no-links.js";
import { tempFolder } from "../helpers/temp.js";

test("linkFree: a missing folder is not link-free", async () => {
  const root = await tempFolder();
  expect(await linkFree(root, root)).toBe(true);
  expect(await linkFree(root, join(root, "absent"))).toBe(false);
});

describe("moveToTrash", () => {
  const setup = async () => {
    const root = await tempFolder();
    const parent = join(root, "actions");
    await mkdir(join(parent, "gitlab"), { recursive: true });
    await writeFile(join(parent, "gitlab", "action.json"), "{}");
    const outside = join(root, "..", `outside-${Date.now()}-${Math.random()}`);
    await mkdir(outside);
    return { root, parent, outside };
  };

  test("moves the folder into <parent>/.trash, made if missing", async () => {
    const { root, parent } = await setup();
    await moveToTrash(root, parent, "gitlab");
    expect(await readdir(join(parent, ".trash"))).toEqual([expect.stringMatching(/^gitlab-\d+$/)]);
    expect(existsSync(join(parent, "gitlab"))).toBe(false);
  });

  test("a .trash link is refused: nothing moves", async () => {
    const { root, parent, outside } = await setup();
    await symlink(outside, join(parent, ".trash"));
    await expect(moveToTrash(root, parent, "gitlab")).rejects.toThrow();
    expect(existsSync(join(parent, "gitlab", "action.json"))).toBe(true);
    expect(await readdir(outside)).toEqual([]);
  });

  test(".trash swapped for a link after it was checked: the folder still lands in the checked folder, never outside", async () => {
    const { root, parent, outside } = await setup();
    await moveToTrash(root, parent, "gitlab", { swapTo: outside });
    expect(await readdir(outside)).toEqual([]);
    expect(await readdir(join(parent, ".trash-swapped"))).toEqual([expect.stringMatching(/^gitlab-\d+$/)]);
  });
});
