import type { SearchEngine } from "../../shared/search";

/**
 * The welcome's step, kept while it steps aside for an install page (UI only: nothing is saved before it is finished).
 * `engine`: the search engine picked on its page, saved at the end.
 * `tier`: the choice on page 4, kept through « Retour ».
 * `aiAtStart`: a replay (« Revoir l'accueil ») started with AI already on, so it skips the AI pages; read once, at its first show.
 * `joining`: « J'ai déjà Ressac sur un autre appareil » was chosen; `synced`: the other device's settings arrived after it.
 */
export const welcomeStep = $state<{ page: number; aside: boolean; aiAtStart?: boolean; engine?: SearchEngine; tier?: "browser" | "ai"; joining?: true; synced?: true }>({ page: 1, aside: false });

/**
 * The page numbers shown, in order (8 the search engine and 9 the appearance were added after the others, 10 joins a Ressac
 * on another device). « Navigateur » on page 4, or AI already on at a replay, skips the AI pages 5-6; settings taken from
 * another device skip the import, engine, appearance and tier pages, never this machine's own (Docker, local AI).
 */
export function welcomePages(o: { mode: "full" | "ai"; aiAtStart: boolean; aiOn: boolean; synced: boolean; joining?: boolean }): number[] {
  if (o.mode === "ai") return [5, 6];
  // Joining, the settings not here yet: the join page, « Retour » back to the first.
  if (o.joining && !o.synced) return [1, 10];
  // Not the join page again: done once the settings are here (« Retour » from the sidebar page goes to the first).
  if (o.synced) return o.aiOn ? [1, 3, 5, 6, 7] : [1, 3, 7];
  if (o.aiAtStart) return [1, 2, 3, 8, 9, 7];
  return o.aiOn ? [1, 2, 3, 8, 9, 4, 5, 6, 7] : [1, 2, 3, 8, 9, 4, 7];
}
