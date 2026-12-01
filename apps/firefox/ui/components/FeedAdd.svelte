<script lang="ts">
  import type { Feed } from "../../host/home-sources";
  import { fade } from "svelte/transition";
  import { api } from "../state.svelte";
  import { t } from "../i18n.svelte";

  /** « Ajouter un flux »: a feed's address or a site's (the host finds the feed it declares). */
  let { added, focus = false }: { added?: (feed: Feed) => void; focus?: boolean } = $props();

  let address = $state("");
  let busy = $state(false);
  let error = $state("");
  let input = $state<HTMLInputElement>();
  $effect(() => {
    if (focus) input?.focus();
  });

  async function add(e: SubmitEvent) {
    e.preventDefault();
    const a = address.trim();
    if (!a || busy) return;
    busy = true;
    error = "";
    try {
      const r = await api.home.flux.add(a);
      if (!r.ok) return void (error = r.error);
      address = "";
      added?.(r.feed);
    } catch {
      // The host failed (a feed list it could not write): the field must not stay on « Lecture… ».
      error = t("home-feed-failed");
    } finally {
      busy = false;
    }
  }
</script>

<form class="feed-add" onsubmit={add}>
  <div class="line">
    <input
      bind:this={input}
      bind:value={address}
      data-testid="feed-address"
      placeholder={t("home-feed-address")}
      aria-label={t("home-feed-address")}
      autocomplete="off"
      spellcheck="false"
      disabled={busy}
      oninput={() => (error = "")}
    />
    <button type="submit" data-testid="feed-add" disabled={busy || !address.trim()}>{busy ? t("home-feed-adding") : t("home-feed-submit")}</button>
  </div>
  {#if error}
    <p class="error" data-testid="feed-error" role="alert" in:fade={{ duration: 150 }} out:fade={{ duration: 150 }}>{error}</p>
  {/if}
</form>

<style>
  .feed-add { display: flex; flex-direction: column; gap: 6px; min-width: 0; }
  .line { display: flex; gap: 8px; min-width: 0; }
  input { flex: 1; min-width: 0; box-sizing: border-box; padding: 6px 10px; border-radius: 10px; border: 1px solid var(--border); background: var(--bg-hover); color: var(--text); font: 13px var(--font-ui); }
  input:focus-visible, button:focus-visible { outline: 2px solid var(--accent); outline-offset: 1px; }
  button { flex: none; padding: 6px 14px; border-radius: 10px; border: 1px solid var(--accent); background: var(--accent); color: var(--accent-ink); font: 600 12.5px var(--font-ui); cursor: pointer; transition: transform var(--tap), opacity var(--tap); }
  button:active { transform: scale(0.97); }
  button:disabled { cursor: default; opacity: 0.6; }
  .error { margin: 0; font-size: 12px; color: var(--in-error); }
</style>
