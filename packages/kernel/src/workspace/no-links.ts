import { realpath } from "node:fs/promises";
import { isAbsolute, join, relative, sep } from "node:path";
import { inFolder } from "./confined.js";

/**
 * True when `folder` exists under `root` with no symbolic link on the way. The workspace is mounted writable in
 * the container, so the agent can plant links in it: a file the kernel reads or writes there on the Mac must not
 * lead elsewhere.
 */
export async function linkFree(root: string, folder: string): Promise<boolean> {
  try {
    const [r, real] = await Promise.all([realpath(root), realpath(folder)]);
    return real === join(r, relative(root, folder));
  } catch {
    return false;
  }
}

/**
 * Moves `<parent>/<id>` into `<parent>/.trash` (made if missing) as `<id>-<ms>`: a removed widget, action or site app.
 * Done in a confined child (`inFolder`): it enters the workspace down to the trash, each folder a real one checked by
 * dev/ino, then renames `../<id>` (`..` is the checked folder's real parent, `id` a bare name never followed) into it.
 * So an agent-planted `.trash` link, even one swapped in after any check, never sends the folder outside. Throws when
 * refused or failed. `test.swapTo`: tests only, swaps `.trash` for a link to it once entered.
 */
export async function moveToTrash(root: string, parent: string, id: string, test?: { swapTo: string }): Promise<void> {
  const names = relative(root, parent).split(sep).filter(Boolean);
  if (names.includes("..") || isAbsolute(relative(root, parent))) throw new Error(`Trash outside the workspace: ${parent}`);
  const r = await inFolder(root, [...names, ".trash"], moveFromParent, [id, `${id}-${Date.now()}`, test?.swapTo ?? null], { create: true });
  if (r !== "done") throw new Error(`Trash refused (link) or move failed: ${join(parent, id)}`);
}

/** Child side (after `enter` into the trash): `../<id>` renamed here as `dest`. */
export function moveFromParent(id: string, dest: string, swapTo: string | null): "done" {
  const fs = process.getBuiltinModule("node:fs");
  for (const n of [id, dest]) if (n === "" || n === "." || n === ".." || n.includes("/")) throw new Error("bad name");
  if (swapTo !== null) {
    fs.renameSync("../.trash", "../.trash-swapped");
    fs.symlinkSync(swapTo, "../.trash");
  }
  fs.renameSync(`../${id}`, dest);
  return "done";
}
