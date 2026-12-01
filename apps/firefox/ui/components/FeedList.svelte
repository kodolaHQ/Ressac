<script lang="ts">
  import type { Feed } from "../../host/home-sources";
  import { fade } from "svelte/transition";
  import { api } from "../state.svelte";
  import { t } from "../i18n.svelte";
  import FeedAdd from "./FeedAdd.svelte";

  /** Flux's feeds, each with « Retirer », and the field to add one. */
  let { feeds }: { feeds: Feed[] } = $props();
  const host = (url: string) => {
    try {
      return new URL(url).hostname.replace(/^www\./, "");
    } catch {
      return url;
    }
  };
</script>

<div class="feeds" data-testid="feed-list">
  {#each feeds as f (f.url)}
    <div class="row" data-testid="feed-row" out:fade={{ duration: 150 }}>
      <span class="what"><strong>{f.title}</strong><span class="from">{host(f.url)}</span></span>
      <button data-testid="feed-remove" aria-label={t("home-feed-remove-named", { title: f.title })} onclick={() => api.home.flux.remove(f.url)}>{t("home-feed-remove")}</button>
    </div>
  {:else}
    <p class="none">{t("home-feed-none")}</p>
  {/each}
  <FeedAdd {feeds} />
</div>

<style>
  .feeds { display: flex; flex-direction: column; gap: 6px; min-width: 0; animation: ressac-rise var(--spring-d) var(--spring) backwards; }
  .row { display: flex; align-items: center; gap: 12px; padding: 4px 0; border-bottom: 1px solid var(--border); min-width: 0; animation: ressac-rise var(--spring-d) var(--spring) backwards; }
  .what { flex: 1; display: flex; flex-direction: column; min-width: 0; }
  .what strong { font-weight: 500; font-size: 13px; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
  .from { color: var(--text-muted); font-size: 12px; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
  .none { margin: 0; font-size: 12px; color: var(--text-muted); }
  button { all: unset; flex: none; padding: 4px 10px; border-radius: 8px; border: 1px solid var(--border); font-size: 12px; color: var(--text); cursor: pointer; transition: background var(--tap), transform var(--tap); }
  button:hover { background: var(--bg-hover); }
  button:active { transform: scale(0.97); }
  button:focus-visible { outline: 2px solid var(--accent); outline-offset: 1px; }
</style>
