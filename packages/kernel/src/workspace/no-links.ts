import { lstat, mkdir, realpath } from "node:fs/promises";
import { join, relative } from "node:path";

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
 * `<parent>/.trash`, created if missing, where a removed widget, action or site app goes. Refused unless it is a
 * real folder with no link from `root`: an agent-planted `.trash` link would move agent-written folders anywhere
 * on the Mac (a skill folder, say).
 * shortcut: checked before the caller's rename, so a swap in between still wins; a confined rename would close it.
 */
export async function trashFolder(root: string, parent: string): Promise<string> {
  const trash = join(parent, ".trash");
  await mkdir(trash, { recursive: true });
  if (!(await lstat(trash)).isDirectory() || !(await linkFree(root, trash))) throw new Error(`Trash folder refused (link): ${trash}`);
  return trash;
}
