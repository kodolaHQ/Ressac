<script lang="ts">
  import type { Place } from "../../host/home-sources";
  import { fade } from "svelte/transition";
  import { api } from "../state.svelte";
  import { t } from "../i18n.svelte";

  /** « Votre ville ? »: a field searching open-meteo's geocoding (through the host), its places as a list to pick from. */
  let { chosen, cancel, focus = false }: { chosen: (place: Place) => void; cancel?: () => void; focus?: boolean } = $props();

  // The tile and Météo's card can both show a search: ids stay unique.
  const uid = $props.id();
  let query = $state("");
  let places = $state.raw<Place[]>([]);
  /** The query whose answer is shown: « Aucune ville trouvée » only once it came back empty. */
  let answered = $state("");
  let active = $state(0);
  let input = $state<HTMLInputElement>();
  $effect(() => {
    if (focus) input?.focus();
  });

  // Debounced 300 ms; an answer to an older query is dropped.
  let asked = 0;
  $effect(() => {
    const q = query.trim();
    if (q.length < 2) {
      places = [];
      answered = "";
      return;
    }
    const n = ++asked;
    const timer = setTimeout(
      () =>
        void api.home.meteo.search(q).then((r) => {
          if (n !== asked) return;
          places = r;
          answered = q;
          active = 0;
        }),
      300,
    );
    return () => clearTimeout(timer);
  });

  const label = (p: Place) => [p.name, p.region, p.country].filter(Boolean).join(", ");
  function pick(p: Place) {
    chosen(p);
    query = "";
  }
  function onKey(e: KeyboardEvent) {
    if (e.key === "ArrowDown" || e.key === "ArrowUp") {
      if (!places.length) return;
      e.preventDefault();
      active = (active + (e.key === "ArrowDown" ? 1 : places.length - 1)) % places.length;
    } else if (e.key === "Enter" && places[active]) {
      e.preventDefault();
      pick(places[active]!);
    } else if (e.key === "Escape") {
      // Taken here: the tile's Escape (back from a detail) does not fire too.
      e.preventDefault();
      if (query) query = "";
      else cancel?.();
    }
  }
</script>

<div class="city" data-testid="city-search">
  <label>
    <span class="ask">{t("home-city-ask")}</span>
    <input
      bind:this={input}
      bind:value={query}
      data-testid="city-input"
      placeholder={t("home-city-placeholder")}
      autocomplete="off"
      spellcheck="false"
      role="combobox"
      aria-expanded={places.length > 0}
      aria-controls="{uid}-places"
      aria-activedescendant={places.length ? `${uid}-place-${active}` : undefined}
      onkeydown={onKey}
    />
  </label>
  {#if places.length}
    <div class="places" id="{uid}-places" role="listbox" out:fade={{ duration: 150 }}>
      {#each places as p, i (i)}
        <button id="{uid}-place-{i}" role="option" aria-selected={i === active} class:active={i === active} data-testid="city-option" onclick={() => pick(p)}>{label(p)}</button>
      {/each}
    </div>
  {:else if answered && answered === query.trim()}
    <p class="none" in:fade={{ duration: 150 }}>{t("home-city-none")}</p>
  {/if}
</div>

<style>
  /* The places float over what is below (the tile does not jump); inside a widget card they stay in its flow (HomeWidget). */
  .city { position: relative; display: flex; flex-direction: column; gap: 6px; min-width: 0; animation: ressac-rise var(--spring-d) var(--spring) backwards; }
  label { display: flex; flex-wrap: wrap; align-items: center; gap: 6px 12px; }
  .ask { font: 400 20px/1.2 var(--font-display); color: var(--home-text, var(--text)); }
  input { flex: 1 1 180px; min-width: 0; box-sizing: border-box; padding: 6px 10px; border-radius: 10px; border: 1px solid var(--border); background: var(--bg-hover); color: var(--text); font: 13px var(--font-ui); }
  input:focus-visible { outline: 2px solid var(--accent); outline-offset: 1px; }
  .places { position: absolute; top: calc(100% + 4px); right: 0; z-index: 5; width: min(100%, 420px); box-sizing: border-box; display: flex; flex-direction: column; padding: 4px; border-radius: 12px; border: 1px solid var(--glass-edge); background: var(--glass-dense); box-shadow: var(--modal-shadow); animation: ressac-drop var(--spring-d) var(--spring) backwards; }
  .places button { all: unset; padding: 6px 10px; border-radius: 8px; font-size: 13px; color: var(--text); cursor: pointer; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
  .places button:hover, .places button.active { background: var(--bg-hover); }
  .none { margin: 0; font-size: 12px; color: var(--text-muted); }
</style>
