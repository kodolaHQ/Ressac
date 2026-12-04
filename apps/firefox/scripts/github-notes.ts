// The GitHub release's notes for the newest entry of shared/release-notes.ts: English, then French.
// publish.sh prints them with `node scripts/github-notes.ts`.
import { realpathSync } from "node:fs";
import { pathToFileURL } from "node:url";
import { RELEASE_NOTES } from "../shared/release-notes.ts";

type Entry = (typeof RELEASE_NOTES)[number];
const list = (items: string[]) => items.map((i) => `- ${i}`).join("\n");

export function githubNotes(r: Entry): string {
  if (!r.en || r.en.length !== r.items.length) throw new Error(`release-notes.ts: ${r.version} needs one English item per French item (en)`);
  return `**English** · [Français](#français)

### Download

- **macOS (beta)**: \`Ressac-${r.version}.dmg\`, signed and notarized by Apple. macOS 13.3 or later, Apple Silicon. Open it and drag Ressac to Applications; it then updates itself.
- **Linux (alpha)**: the AppImage for your architecture (x86_64 or aarch64), Ubuntu 22.04 or a newer system. Make it executable and run it. Updates go through AppImageUpdate, Gear Lever or AppImageLauncher. The agent's machine needs KVM (\`/dev/kvm\` open to your user). Expect rough edges.

### What's new

${list(r.en)}

Found a bug? [Open an issue](https://github.com/kodolaHQ/Ressac/issues).

---

### Français

#### Télécharger

- **macOS (bêta)** : \`Ressac-${r.version}.dmg\`, signé et notarisé par Apple. macOS 13.3 ou plus récent, puce Apple. Ouvrez-le et glissez Ressac dans Applications ; il se met ensuite à jour tout seul.
- **Linux (alpha)** : l'AppImage de votre architecture (x86_64 ou aarch64), Ubuntu 22.04 ou un système plus récent. Rendez-la exécutable et lancez-la. Les mises à jour passent par AppImageUpdate, Gear Lever ou AppImageLauncher. La machine de l'agent a besoin de KVM (\`/dev/kvm\` accessible à votre utilisateur). Attendez-vous à quelques accrocs.

#### Nouveautés

${list(r.items)}

Un bug ? [Ouvrez une issue](https://github.com/kodolaHQ/Ressac/issues).
`;
}

if (import.meta.url === pathToFileURL(realpathSync(process.argv[1]!)).href) console.log(githubNotes(RELEASE_NOTES[0]!));
