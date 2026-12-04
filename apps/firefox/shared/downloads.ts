/**
 * The pinned downloads whose size the welcome shows: the agents' CLIs (host/agent-cli.ts) and the machine image
 * (host/machine.ts VM_IMAGES). Data only, so that the UI can read it.
 */
export type Agent = "claude" | "codex";

/**
 * The agent machine's architecture: the computer's own, never emulated (arm64 on a Mac, x64 or arm64 on a PC). `arch`:
 * Node's `process.arch`, or hostArch() in the UI.
 */
export type GuestArch = "arm64" | "x64";
export const guestArch = (arch: string): GuestArch => (arch === "x64" ? "x64" : "arm64");

export interface AgentCliPin {
  version: string;
  url: string;
  sha256: string;
  bytes: number;
  member: string;
  binary: string;
  extras?: readonly { member: string; binary: string; sha256: string }[];
}

/**
 * The agents' Linux CLIs for each machine architecture (the workshop image carries none): npm's platform packages, one
 * native binary each (`member`, whose file name is `binary`). Claude's is the glibc build the bookworm image needs; Codex's
 * is static (musl). Pinned: every tester runs the same agents, and a new download never picks up a broken or compromised
 * release. A bump changes `version` in both architectures (test/agent-pins.test.ts), so each computer downloads the new
 * CLI once. `extras`: more members the CLI needs next to its binary, each checked against its own SHA-256 (an install
 * missing one is downloaded again).
 */
export const AGENT_CLI_PINS: Record<GuestArch, Record<Agent, AgentCliPin>> = {
  arm64: {
    claude: {
      version: "2.1.325",
      url: "https://registry.npmjs.org/@anthropic-ai/claude-code-linux-arm64/-/claude-code-linux-arm64-2.1.325.tgz",
      sha256: "f50a204ede2553b62a801bacab66d6812f4c82adf27b5fadf589ec7219459cef",
      bytes: 170148882,
      member: "package/claude",
      binary: "claude",
    },
    codex: {
      version: "0.169.0",
      url: "https://registry.npmjs.org/@openai/codex/-/codex-0.169.0-linux-arm64.tgz",
      sha256: "c1555c8ad3913e703d736584ff15e98eaeda685bf6eaedc83ae15943badbc1ff",
      bytes: 171743625,
      member: "package/vendor/aarch64-unknown-linux-musl/bin/codex",
      binary: "codex",
      // Code mode (ChatGPT accounts) runs every tool, Ressac's MCP ones included, through this sibling binary.
      extras: [
        {
          member: "package/vendor/aarch64-unknown-linux-musl/bin/codex-code-mode-host",
          binary: "codex-code-mode-host",
          sha256: "66874c7881c4004f1c155584e1325cad17795bdd91b886995ad8a043809c1019",
        },
      ],
    },
  },
  // Checked against the npm registry's sha512 integrity on 2026-12-03.
  x64: {
    claude: {
      version: "2.1.325",
      url: "https://registry.npmjs.org/@anthropic-ai/claude-code-linux-x64/-/claude-code-linux-x64-2.1.325.tgz",
      sha256: "e8735d37521f49c31d65c3dcd8c0c8babe6d1f5f72c2066346b3ae88d32ac31d",
      bytes: 169350881,
      member: "package/claude",
      binary: "claude",
    },
    codex: {
      version: "0.169.0",
      url: "https://registry.npmjs.org/@openai/codex/-/codex-0.169.0-linux-x64.tgz",
      sha256: "89801b4b97faba562eb80fe0a833159ac79399be674022f4b1a0ccab1d153faa",
      bytes: 167001509,
      member: "package/vendor/x86_64-unknown-linux-musl/bin/codex",
      binary: "codex",
      extras: [
        {
          member: "package/vendor/x86_64-unknown-linux-musl/bin/codex-code-mode-host",
          binary: "codex-code-mode-host",
          sha256: "e9f2ef68671b2b6ac68902d19e8dafda3f5928e678ecf3f30c74b203a2c403ed",
        },
      ],
    },
  },
};

/** The machine image's size in bytes per architecture (host/machine.ts VM_IMAGES' bytes): none where there is no image. */
export const VM_IMAGE_BYTES: Partial<Record<GuestArch, number>> = { arm64: 275203713, x64: 292272772 };

/** A download size in MB rounded to tens, as the welcome says it (« environ 170 Mo »). */
export const aboutMb = (bytes: number): number => Math.round(bytes / 1e7) * 10;
