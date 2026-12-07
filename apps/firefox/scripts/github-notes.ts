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
- **Linux (alpha)**: \`Ressac-${r.version}-x86_64.AppImage\`, Ubuntu 22.04 or a newer system. It is not signed: check its SHA-256 against the one shown next to it below. Make it executable and run it. Updates go through AppImageUpdate, Gear Lever or AppImageLauncher, and are not signed either ([security limits](https://github.com/kodolaHQ/Ressac/blob/main/docs/security/limits.md#linux-alpha)). The agent's machine needs KVM (\`/dev/kvm\` open to your user). Expect rough edges.
- **Windows (alpha)**: \`Ressac-${r.version}-win64-setup.exe\`, Windows 11 Pro, Enterprise or Education: the agent's machine runs on Hyper-V, which Home editions lack; Ressac offers to turn it on (an administrator's approval, then a restart). The installer is not signed: SmartScreen warns, choose « More info » then « Run anyway », after checking its SHA-256 against the one shown next to it below. No automatic updates yet: install the next version over this one ([security limits](https://github.com/kodolaHQ/Ressac/blob/main/docs/security/limits.md#windows-alpha)). Expect rough edges.

### What's new

${list(r.en)}

Found a bug? [Open an issue](https://github.com/kodolaHQ/Ressac/issues).

---

### Français

#### Télécharger

- **macOS (bêta)** : \`Ressac-${r.version}.dmg\`, signé et notarisé par Apple. macOS 13.3 ou plus récent, puce Apple. Ouvrez-le et glissez Ressac dans Applications ; il se met ensuite à jour tout seul.
- **Linux (alpha)** : \`Ressac-${r.version}-x86_64.AppImage\`, Ubuntu 22.04 ou un système plus récent. Elle n'est pas signée : vérifiez son SHA-256 avec celui affiché à côté d'elle ci-dessous. Rendez-la exécutable et lancez-la. Les mises à jour passent par AppImageUpdate, Gear Lever ou AppImageLauncher, et ne sont pas signées non plus ([limites de sécurité, en anglais](https://github.com/kodolaHQ/Ressac/blob/main/docs/security/limits.md#linux-alpha)). La machine de l'agent a besoin de KVM (\`/dev/kvm\` accessible à votre utilisateur). Attendez-vous à quelques accrocs.
- **Windows (alpha)** : \`Ressac-${r.version}-win64-setup.exe\`, Windows 11 Professionnel, Entreprise ou Éducation : la machine de l'agent tourne sur Hyper-V, absent des éditions Famille ; Ressac propose de l'activer (l'accord d'un administrateur, puis un redémarrage). L'installeur n'est pas signé : SmartScreen avertit, choisissez « Informations complémentaires » puis « Exécuter quand même », après avoir vérifié son SHA-256 avec celui affiché à côté de lui ci-dessous. Pas encore de mise à jour automatique : installez la version suivante par-dessus ([limites de sécurité, en anglais](https://github.com/kodolaHQ/Ressac/blob/main/docs/security/limits.md#windows-alpha)). Attendez-vous à quelques accrocs.

#### Nouveautés

${list(r.items)}

Un bug ? [Ouvrez une issue](https://github.com/kodolaHQ/Ressac/issues).
`;
}

if (import.meta.url === pathToFileURL(realpathSync(process.argv[1]!)).href) console.log(githubNotes(RELEASE_NOTES[0]!));
