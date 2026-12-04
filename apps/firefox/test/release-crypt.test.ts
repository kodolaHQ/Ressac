import { execFileSync, spawnSync } from "node:child_process";
import { createHash, randomBytes } from "node:crypto";
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";

const script = new URL("../scripts/release-crypt.sh", import.meta.url).pathname;
const dirs: string[] = [];
afterEach(() => dirs.splice(0).forEach((d) => rmSync(d, { recursive: true, force: true })));

const MARKER = "RESSAC-CLEAR-MARKER-7f3a";
const sha = (f: string) => createHash("sha256").update(readFileSync(f)).digest("hex");

// A key pair and certificate as release-key.sh makes them (smaller key: faster), and two files to encrypt.
const fixture = () => {
  const d = mkdtempSync(path.join(os.tmpdir(), "release-crypt-"));
  dirs.push(d);
  const keygen = (name: string) =>
    execFileSync("/usr/bin/openssl", ["req", "-x509", "-newkey", "rsa:2048", "-days", "1", "-nodes", "-subj", "/CN=test",
      "-keyout", `${d}/${name}.key`, "-out", `${d}/${name}.pem`], { stdio: "ignore" });
  keygen("recipient");
  keygen("other");
  mkdirSync(`${d}/in`);
  writeFileSync(`${d}/in/Ressac-1.0.dmg`, randomBytes(50 * 1024 * 1024));
  writeFileSync(`${d}/in/policies.json`, `{"policies": {"AppUpdateURL": "${MARKER}"}}\n`);
  const enc = `${d}/out.enc`;
  const r = run(`encrypt_release "$1" "$2" "$3" "$4"`, `${d}/recipient.pem`, enc, `${d}/in/Ressac-1.0.dmg`, `${d}/in/policies.json`);
  expect(r.status, r.stderr).toBe(0);
  return { d, enc };
};

const run = (call: string, ...args: string[]) =>
  spawnSync("zsh", ["-c", `source ${script}; ${call}`, "zsh", ...args], { encoding: "utf8", maxBuffer: 1 << 20 });

const decrypt = (key: string, enc: string, out: string) => {
  mkdirSync(out, { recursive: true });
  return run(`decrypt_release "$1" "$2" "$3"`, key, enc, out);
};

describe("release-crypt.sh", () => {
  it("round trip: the decrypted files are the encrypted ones", () => {
    const { d, enc } = fixture();
    const r = decrypt(`${d}/recipient.key`, enc, `${d}/out`);
    expect(r.status, r.stderr).toBe(0);
    expect(readdirSync(`${d}/out`).sort()).toEqual(["Ressac-1.0.dmg", "policies.json"]);
    for (const f of ["Ressac-1.0.dmg", "policies.json"]) expect(sha(`${d}/out/${f}`)).toBe(sha(`${d}/in/${f}`));
  });

  it("the encrypted file holds nothing of the clear files", () => {
    const { enc } = fixture();
    const r = spawnSync("grep", ["-c", "--binary-files=text", MARKER, enc], { encoding: "utf8" });
    expect(r.stdout.trim()).toBe("0");
  });

  it.each([
    ["one byte flipped in the ciphertext", (enc: string) => {
      const b = readFileSync(enc);
      b[b.length >> 1]! ^= 0x01;
      writeFileSync(enc, b);
    }],
    ["a truncated file", (enc: string) => writeFileSync(enc, readFileSync(enc).subarray(0, 30 * 1024 * 1024))],
  ])("%s: fails and leaves the output folder empty", (_name, spoil) => {
    const { d, enc } = fixture();
    spoil(enc);
    const r = decrypt(`${d}/recipient.key`, enc, `${d}/out`);
    expect(r.status).not.toBe(0);
    expect(readdirSync(`${d}/out`)).toEqual([]);
  });

  it("the wrong private key: fails and leaves the output folder empty", () => {
    const { d, enc } = fixture();
    const r = decrypt(`${d}/other.key`, enc, `${d}/out`);
    expect(r.status).not.toBe(0);
    expect(readdirSync(`${d}/out`)).toEqual([]);
  });
});
