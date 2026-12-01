<script lang="ts">
  import type { Feed } from "../../host/home-sources";
  import { tick } from "svelte";
  import { fade } from "svelte/transition";
  import { api, appState } from "../state.svelte";
  import { t } from "../i18n.svelte";
  import { FEED_CATEGORIES, inLanguageFirst, searchCatalogue, type CatalogueFeed, type FeedCategory } from "../../shared/feed-catalogue";

  /**
   * « Ajouter un flux »: a feed's address or a site's (the host finds the feed it declares), or a known source found by
   * name or category (locally, no network) or picked from « Parcourir ». `cancel`: « Annuler » and Escape on an empty field.
   */
  let { added, cancel, focus = false, feeds = [] }: { added?: (feed: Feed) => void; cancel?: () => void; focus?: boolean; feeds?: Feed[] } = $props();

  const uid = $props.id();
  let address = $state("");
  let busy = $state(false);
  /** The known source being added: its row says « Lecture… ». */
  let adding = $state("");
  let error = $state("");
  let input = $state<HTMLInputElement>();
  $effect(() => {
    if (focus) input?.focus();
  });

  let catalogue = $state.raw<CatalogueFeed[]>([]);
  $effect(() => {
    void api.home.flux.catalogue().then((c) => (catalogue = c));
  });
  const lang = $derived((appState.value?.locale ?? "fr").startsWith("fr") ? "fr" : "en");
  const category = (c: FeedCategory) => t(`home-feed-category-${c}`);
  const results = $derived(searchCatalogue(catalogue, address, lang, category));
  let active = $state(0);
  let browsing = $state(false);
  let shownCategory = $state<FeedCategory>(FEED_CATEGORIES[0]);
  const inCategory = $derived(inLanguageFirst(catalogue.filter((f) => f.category === shownCategory), lang));
  const isAdded = (f: CatalogueFeed) => feeds.some((x) => x.url === f.url);

  /** The one add path: a typed address or a known source's feed, same checks and limits in the host. */
  async function addAddress(a: string, source = "") {
    if (!a || busy) return;
    busy = true;
    adding = source;
    error = "";
    try {
      const r = await api.home.flux.add(a);
      if (!r.ok) return void (error = r.error);
      address = "";
      added?.(r.feed);
    } finally {
      busy = false;
      adding = "";
      // The disabled field and buttons dropped the focus to the page: it goes back to the field (if it is still shown).
      await tick();
      input?.focus();
    }
  }
  function submit(e: SubmitEvent) {
    e.preventDefault();
    // A name typed with known sources under it: Enter takes the highlighted one.
    const pick = results[active];
    void (pick ? addAddress(pick.url, pick.url) : addAddress(address.trim()));
  }
  function onKey(e: KeyboardEvent) {
    if ((e.key === "ArrowDown" || e.key === "ArrowUp") && results.length) {
      e.preventDefault();
      active = (active + (e.key === "ArrowDown" ? 1 : results.length - 1)) % results.length;
    } else if (e.key === "Escape" && (address || cancel)) {
      // Taken here: the dialog's Escape does not close it too.
      e.preventDefault();
      if (address) address = "";
      else cancel?.();
    }
  }
</script>

<!-- A search result is itself the option to press (no control inside it, as in CitySearch); the focus stays in the field. -->
{#snippet result(f: CatalogueFeed, i: number)}
  <button
    type="button"
    class="source option"
    class:active={i === active}
    id="{uid}-result-{i}"
    role="option"
    aria-selected={i === active}
    aria-disabled={isAdded(f) || busy || undefined}
    data-testid="feed-result"
    onmousedown={(e) => e.preventDefault()}
    onmouseenter={() => (active = i)}
    onclick={() => !isAdded(f) && addAddress(f.url, f.url)}
  >
    <span class="name">{f.name}<span class="cat">{category(f.category)}</span></span>
    <span class="lang" title={t(`home-feed-lang-${f.lang}`)}>{f.lang.toUpperCase()}</span>
    <span class="done">{isAdded(f) ? t("home-feed-added") : adding === f.url ? t("home-feed-adding") : t("home-feed-submit")}</span>
  </button>
{/snippet}

{#snippet source(f: CatalogueFeed)}
  <div class="source" data-testid="feed-source">
    <span class="name">{f.name}</span>
    <span class="lang" title={t(`home-feed-lang-${f.lang}`)}>{f.lang.toUpperCase()}</span>
    {#if isAdded(f)}
      <span class="done" data-testid="feed-source-added">{t("home-feed-added")}</span>
    {:else}
      <button type="button" data-testid="feed-source-add" aria-label={t("home-feed-add-named", { name: f.name })} disabled={busy} onclick={() => addAddress(f.url, f.url)}
        >{adding === f.url ? t("home-feed-adding") : t("home-feed-submit")}</button
      >
    {/if}
  </div>
{/snippet}

<form class="feed-add" onsubmit={submit}>
  <div class="line">
    <input
      bind:this={input}
      bind:value={address}
      data-testid="feed-address"
      placeholder={t("home-feed-address")}
      aria-label={t("home-feed-address")}
      autocomplete="off"
      spellcheck="false"
      role="combobox"
      aria-autocomplete="list"
      aria-expanded={results.length > 0}
      aria-controls="{uid}-results"
      aria-activedescendant={results.length ? `${uid}-result-${active}` : undefined}
      disabled={busy}
      oninput={() => ((error = ""), (active = 0))}
      onkeydown={onKey}
    />
    <button type="submit" class="primary" data-testid="feed-add" disabled={busy || !address.trim()}>{busy && !adding ? t("home-feed-adding") : t("home-feed-submit")}</button>
    {#if cancel}<button type="button" data-testid="feed-cancel" onclick={cancel}>{t("home-cancel")}</button>{/if}
  </div>
  {#if results.length}
    <div class="list" id="{uid}-results" role="listbox" aria-label={t("home-feed-known")} data-testid="feed-results" in:fade={{ duration: 150 }} out:fade={{ duration: 150 }}>
      {#each results as f, i (f.url)}{@render result(f, i)}{/each}
    </div>
  {/if}
  {#if error}
    <p class="error" data-testid="feed-error" role="alert" in:fade={{ duration: 150 }} out:fade={{ duration: 150 }}>{error}</p>
  {/if}
  {#if catalogue.length && !results.length}
    <button type="button" class="browse" data-testid="feed-browse" aria-expanded={browsing} aria-controls="{uid}-catalogue" onclick={() => (browsing = !browsing)} in:fade={{ duration: 150 }} out:fade={{ duration: 150 }}
      >{t("home-feed-browse")}</button
    >
  {/if}
  {#if browsing && !results.length}
    <div class="catalogue" id="{uid}-catalogue" data-testid="feed-catalogue" out:fade={{ duration: 150 }}>
      <div class="categories" role="group" aria-label={t("home-feed-categories")}>
        {#each FEED_CATEGORIES as c (c)}
          {#if catalogue.some((f) => f.category === c)}
            <button type="button" aria-pressed={c === shownCategory} data-testid="feed-category" onclick={() => (shownCategory = c)}>{category(c)}</button>
          {/if}
        {/each}
      </div>
      {#key shownCategory}
        <div class="list sources" in:fade={{ duration: 150 }}>
          {#each inCategory as f (f.url)}{@render source(f)}{/each}
        </div>
      {/key}
    </div>
  {/if}
</form>

<style>
  .feed-add { display: flex; flex-direction: column; gap: 6px; min-width: 0; }
  .line { display: flex; gap: 8px; min-width: 0; }
  input { flex: 1; min-width: 0; box-sizing: border-box; padding: 6px 10px; border-radius: 10px; border: 1px solid var(--border); background: var(--bg-hover); color: var(--text); font: 13px var(--font-ui); }
  input:focus-visible, button:focus-visible { outline: 2px solid var(--accent); outline-offset: 1px; }
  button { flex: none; padding: 6px 14px; border-radius: 10px; border: 1px solid var(--border); background: var(--glass-hi); color: var(--text); font: 600 12.5px var(--font-ui); cursor: pointer; transition: transform var(--tap), opacity var(--tap), background var(--tap); }
  button:hover { background: var(--bg-active); }
  button.primary { border-color: var(--accent); background: var(--accent); color: var(--accent-ink); }
  button:active { transform: scale(0.97); }
  button:disabled { cursor: default; opacity: 0.6; }
  .error { margin: 0; font-size: 12px; color: var(--in-error); }
  .browse { align-self: flex-start; padding: 2px 8px; margin-left: -8px; border: 0; background: none; color: var(--accent); font-weight: 500; }
  .browse:hover { background: var(--bg-hover); }
  .list { display: flex; flex-direction: column; padding: 4px; border-radius: 12px; border: 1px solid var(--glass-edge); background: var(--glass); animation: ressac-rise var(--spring-d) var(--spring) backwards; }
  .source { display: flex; align-items: center; gap: 8px; min-height: 32px; padding: 2px 4px 2px 10px; border-radius: 8px; font-size: 13px; color: var(--text); }
  .option { all: unset; box-sizing: border-box; display: flex; align-items: center; gap: 8px; min-height: 32px; padding: 2px 10px; border-radius: 8px; font-size: 13px; color: var(--text); cursor: pointer; }
  .option[aria-disabled="true"] { cursor: default; }
  .source.active { background: var(--bg-hover); }
  .name { flex: 1; min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; font-weight: 500; }
  .cat { margin-left: 8px; font-weight: 400; color: var(--text-muted); }
  .lang { flex: none; padding: 1px 5px; border-radius: 5px; border: 1px solid var(--border); font-size: 10px; font-weight: 600; letter-spacing: 0.04em; color: var(--text-muted); }
  .source button { padding: 3px 10px; font-size: 12px; }
  .done { flex: none; padding: 3px 10px; font-size: 12px; color: var(--text-muted); }
  .catalogue { display: flex; flex-direction: column; gap: 8px; animation: ressac-rise var(--spring-d) var(--spring) backwards; }
  .categories { display: flex; flex-wrap: wrap; gap: 4px; }
  .categories button { padding: 3px 10px; border-radius: 8px; border-color: transparent; background: var(--bg-hover); color: var(--text-muted); font-weight: 500; font-size: 12px; }
  .categories button[aria-pressed="true"] { background: var(--bg-active); color: var(--text); font-weight: 600; box-shadow: var(--lift); }
  .sources { max-height: 280px; overflow-y: auto; }
</style>
