// The agent's instruction files, read and restored inside the workshop container by `node -e` (see Workshop.readInstructions).
// Both functions are sent by toString(): self-contained, no import, no module value but through their arguments.
import type { Snapshot } from "../workspace/instructions.js";

export const FILE_MAX = 256 * 1024;
export const TOTAL_MAX = 4 * 1024 * 1024;
export const TREE_FILES_MAX = 500;
export type InstructionLimits = { file: number; total: number; tree: number };
export const LIMITS: InstructionLimits = { file: FILE_MAX, total: TOTAL_MAX, tree: TREE_FILES_MAX };

/**
 * Child side: the `files` and every file under the `trees` (absolute paths), each path walked from `/` with lstat. A link
 * anywhere is recorded as `"\u0000link:" + target` at its own path and nothing under it is read; an absent file has no
 * key; a file over `limits.file` is `"\u0000too-long:" + size + ":" + sha256` of the whole file (past HASH_MAX bytes hashed in
 * this read, `size:ctimeMs:ino` instead), one not UTF-8 text (or with a NUL) `"\u0000binary:" + sha256`; a fifo, socket… is `"\u0000other"`;
 * an entry fs refuses (EACCES…) is `"\u0000unreadable:" + size:ctimeMs` (bare when even lstat fails). A tree past
 * `limits.tree` entries (folders count) or reads past `limits.total` bytes is `"\u0000too-many:" + sha256` of its
 * listing at its root: agent-shaped content never makes the read fail, and any change in the tree changes the marker.
 */
export function readInstructionFiles(input: { files: string[]; trees: string[] }, limits: InstructionLimits = LIMITS): Snapshot {
  const fs = process.getBuiltinModule("node:fs");
  const { createHash } = process.getBuiltinModule("node:crypto");
  const { O_RDONLY, O_NOFOLLOW, O_NONBLOCK } = fs.constants;
  const out: Snapshot = {};
  let total = 0;
  let hashed = 0;
  // Bytes one read hashes at most, over all its files: a sparse 64 GiB file must not stall the session start.
  const HASH_MAX = 256 * 1024 * 1024;
  let treeEntries = 0;
  const tooMany = new Error("too many");
  // A marker stands for the whole entry: nothing read beneath it is kept.
  const mark = (path: string, marker: string) => {
    for (const k of Object.keys(out)) if (k.startsWith(`${path}/`)) delete out[k];
    out[path] = marker;
  };
  // Metadata of every entry under `root` (relative path, type, size, mtime), no content read, links never followed; bounded.
  const listing = (root: string): string => {
    const seen: string[] = [];
    const dirs = [root];
    let more = false;
    for (let dir; (dir = dirs.pop()) !== undefined && !more; ) {
      let names: string[];
      try {
        names = fs.readdirSync(dir);
      } catch {
        seen.push(`${dir.slice(root.length)}\u0000unreadable`);
        continue;
      }
      for (const name of names) {
        if (seen.length >= 100_000) {
          more = true;
          break;
        }
        const p = `${dir}/${name}`;
        const l = fs.lstatSync(p, { throwIfNoEntry: false });
        const type = !l ? "?" : l.isSymbolicLink() ? "l" : l.isDirectory() ? "d" : l.isFile() ? "f" : "o";
        // ctime and inode, not mtime: `node` can set an mtime back (utimes), never a ctime.
        seen.push(`${p.slice(root.length)}\u0000${type}\u0000${l?.size ?? ""}\u0000${l?.ctimeMs ?? ""}\u0000${l?.ino ?? ""}`);
        if (type === "d") dirs.push(p);
      }
    }
    return createHash("sha256").update(seen.sort().join("\n") + (more ? "\nmore" : "")).digest("hex");
  };
  const refused = (e: unknown) => typeof (e as NodeJS.ErrnoException | undefined)?.code === "string";
  const readFile = (path: string): string => {
    const fd = fs.openSync(path, O_RDONLY | O_NOFOLLOW | O_NONBLOCK);
    try {
      const stat = fs.fstatSync(fd);
      if (!stat.isFile()) return "\u0000other";
      // Past the hash budget (a huge or sparse file), size, ctime and inode stand for it: the read never stalls, and any
      // write changes the ctime (`node` cannot set it back).
      const budget = HASH_MAX - hashed;
      const unread = (size: number) => `\u0000too-long:${size}:${stat.ctimeMs}:${stat.ino}`;
      if (stat.size > budget) return unread(stat.size);
      // The whole file goes through the hash, so a change anywhere in a kept too-long file is seen; only its text is kept.
      const hash = createHash("sha256");
      const chunks: Buffer[] = [];
      let size = 0;
      const buffer = Buffer.alloc(64 * 1024);
      for (let n; size <= budget && (n = fs.readSync(fd, buffer, 0, buffer.length, null)) > 0; size += n) {
        hash.update(buffer.subarray(0, n));
        if (size <= limits.file) chunks.push(Buffer.from(buffer.subarray(0, n)));
      }
      hashed += size;
      if (size > budget) return unread(size);
      if (size > limits.file) return `\u0000too-long:${size}:${hash.digest("hex")}`;
      if ((total += size) > limits.total) throw tooMany;
      const bytes = Buffer.concat(chunks);
      const text = bytes.toString("utf8");
      // Not text: never restored, so a revert cannot write a lossy decoding back.
      if (bytes.includes(0) || !Buffer.from(text, "utf8").equals(bytes)) return `\u0000binary:${hash.digest("hex")}`;
      return text;
    } finally {
      fs.closeSync(fd);
    }
  };
  // The entry at `path`, already known not to sit under a link.
  const record = (path: string, l: import("node:fs").Stats, tree: boolean) => {
    try {
      if (l.isSymbolicLink()) out[path] = `\u0000link:${fs.readlinkSync(path)}`;
      else if (l.isDirectory()) {
        if (!tree) return;
        for (const name of fs.readdirSync(path)) {
          const child = `${path}/${name}`;
          const cl = fs.lstatSync(child, { throwIfNoEntry: false });
          if (!cl) continue;
          if (++treeEntries > limits.tree) throw tooMany;
          record(child, cl, true);
        }
      } else out[path] = l.isFile() ? readFile(path) : "\u0000other";
    } catch (e) {
      if (!refused(e)) throw e;
      mark(path, `\u0000unreadable:${l.size}:${l.ctimeMs}`);
    }
  };
  const walk = (path: string, tree: boolean) => {
    const parts = path.split("/").filter((p) => p !== "");
    if (!path.startsWith("/") || parts.some((p) => p === "." || p === "..")) throw new Error(`bad path ${path}`);
    let at = "";
    for (let i = 0; i < parts.length; i++) {
      at += `/${parts[i]}`;
      let l;
      try {
        l = fs.lstatSync(at, { throwIfNoEntry: false });
      } catch (e) {
        if (!refused(e)) throw e;
        return mark(at, "\u0000unreadable");
      }
      if (!l) return;
      if (i === parts.length - 1 || l.isSymbolicLink()) return record(at, l, tree);
      if (!l.isDirectory()) return;
    }
  };
  for (const [path, tree] of [...input.files.map((f) => [f, false] as const), ...input.trees.map((t) => [t, true] as const)]) {
    const before = total;
    treeEntries = 0;
    try {
      walk(path, tree);
    } catch (e) {
      if (e !== tooMany) throw e;
      total = before;
      mark(path, `\u0000too-many:${listing(path)}`);
    }
  }
  return out;
}

/**
 * Child side: each entry written atomically (temp O_CREAT|O_EXCL|O_NOFOLLOW in the real parent, then rename: a link at
 * the path is replaced, never followed), or deleted when null (a real folder with all it holds). Missing parent folders are created; a linked or
 * non-folder parent fails that entry. "failed" if any entry failed, the others are still applied.
 */
export function writeInstructionFiles(entries: Record<string, string | null>): "done" | "failed" {
  const fs = process.getBuiltinModule("node:fs");
  const { randomBytes } = process.getBuiltinModule("node:crypto");
  const { O_WRONLY, O_CREAT, O_EXCL, O_NOFOLLOW } = fs.constants;
  let failed = false;
  for (const [path, content] of Object.entries(entries)) {
    try {
      const parts = path.split("/").filter((p) => p !== "");
      if (!path.startsWith("/") || parts.length === 0 || parts.some((p) => p === "." || p === "..")) throw new Error("bad path");
      const name = parts.pop()!;
      let parent = "";
      let missing = false;
      for (const part of parts) {
        parent += `/${part}`;
        // shortcut: checked then used by path (Node has no openat); a swap in between only reaches what `node`, the agent's own user, can already touch.
        let l = fs.lstatSync(parent, { throwIfNoEntry: false });
        if (!l && content === null) {
          missing = true;
          break;
        }
        if (!l) {
          fs.mkdirSync(parent, { mode: 0o755 });
          l = fs.lstatSync(parent);
        }
        if (!l.isDirectory()) throw new Error("parent is not a real folder");
      }
      if (missing) continue;
      const target = `${parent}/${name}`;
      if (content === null) {
        const l = fs.lstatSync(target, { throwIfNoEntry: false });
        // A real folder (a too-many tree, an unreadable folder) goes whole: rm never follows the links inside.
        if (l?.isDirectory()) fs.rmSync(target, { recursive: true, force: true });
        else if (l) fs.unlinkSync(target);
        continue;
      }
      const temp = `${parent}/.${name}.${randomBytes(4).toString("hex")}.tmp`;
      // 0o644 explicit: an exec in the container can run with umask 000.
      const fd = fs.openSync(temp, O_WRONLY | O_CREAT | O_EXCL | O_NOFOLLOW, 0o644);
      try {
        fs.writeFileSync(fd, content);
      } finally {
        fs.closeSync(fd);
      }
      try {
        // A folder the agent planted at a file's path is not the user's: it goes, whole (rm never follows a link inside).
        if (fs.lstatSync(target, { throwIfNoEntry: false })?.isDirectory()) fs.rmSync(target, { recursive: true, force: true });
        fs.renameSync(temp, target);
      } catch (e) {
        fs.rmSync(temp, { force: true });
        throw e;
      }
    } catch {
      failed = true;
    }
  }
  return failed ? "failed" : "done";
}

/**
 * Child side: the ids of Claude's saved sessions, from their folder (`~/.claude/projects/<project>/<uuid>/`, where its
 * oversized tool results go) or their transcript (`<uuid>.jsonl`), newest first, at most `max`. Names that are not a uuid are skipped: they never reach a rule.
 */
export function listClaudeSessions(_input: unknown, max: number): { ids: string[] } {
  const fs = process.getBuiltinModule("node:fs");
  const root = "/home/node/.claude/projects";
  const found = new Map<string, number>();
  const list = (dir: string) => {
    try {
      return fs.readdirSync(dir);
    } catch {
      return [];
    }
  };
  for (const project of list(root))
    for (const name of list(`${root}/${project}`)) {
      // A live conversation may have only its transcript yet: its folder (tool results) can appear after this listing.
      const id = /^([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})(\.jsonl)?$/.exec(name);
      if (!id) continue;
      const l = fs.lstatSync(`${root}/${project}/${name}`, { throwIfNoEntry: false });
      if (id[2] ? l?.isFile() : l?.isDirectory()) found.set(id[1]!, Math.max(found.get(id[1]!) ?? 0, l!.mtimeMs));
    }
  return { ids: [...found].sort((a, b) => b[1] - a[1]).slice(0, max).map(([id]) => id) };
}
