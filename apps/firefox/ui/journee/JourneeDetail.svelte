<script lang="ts">
  import type { ShownWidget } from "../../shared/api";
  import WidgetFrame from "../WidgetFrame.svelte";
  import { t } from "../i18n.svelte";
  import { hourLabel } from "./view";
  import { fade } from "svelte/transition";
  import { api } from "../state.svelte";
  import CitySearch from "../components/CitySearch.svelte";
  import FeedList from "../components/FeedList.svelte";

  /** The source widget's own display, at the tile's size, with the way back. */
  let {
    source,
    day,
    size,
    locale,
    back,
    harvest,
    remove,
  }: {
    source: Extract<ShownWidget, { name: string }>;
    day: string;
    size: { w: number; h: number };
    locale: string;
    back: () => void;
    harvest: () => void;
    /** Asks first (the home's confirmation); once gone, the detail closes by itself. */
    remove: () => void;
  } = $props();

  let button = $state<HTMLButtonElement>();
  $effect(() => button?.focus());
  /** The source the show was sent for: one send per read (the next read brings a new object, the button again if refused). */
  let sentFor = $state.raw<typeof source | null>(null);
  function show() {
    sentFor = source;
    api.home.onHome(source.id, true);
    // The button goes with the answer: the keyboard stays on the bar.
    button?.focus();
  }
  /** Météo: « Changer de ville » opens the search above its display. */
  let changingCity = $state(false);
</script>

<div class="detail" data-testid="journee-detail">
  <nav class="bar">
    <button class="back" bind:this={button} data-testid="journee-back" onclick={back}>
      <svg aria-hidden="true" width="16" height="16" viewBox="0 0 16 16"><path d="M10 3 5 8l5 5" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round" /></svg>
      {t("home-journee-back")}
    </button>
    {#if source.state.lastUpdate}
      <span class="crumb">{t("home-journee-detail-meta", { name: source.name, time: hourLabel(source.state.lastUpdate, locale) })}</span>
    {/if}
    <span class="spacer"></span>
    {#if source.state.status === "running"}
      <span class="crumb" data-testid="journee-updating" in:fade={{ duration: 150 }} out:fade={{ duration: 150 }}>{t("home-widget-updating")}</span>
    {:else}
      <button class="pin" data-testid="journee-update" out:fade={{ duration: 150 }} onclick={harvest}>{t("home-widget-update-now")}</button>
    {/if}
    {#if source.hidden}
      <button class="pin" data-testid="journee-show" disabled={sentFor === source} out:fade={{ duration: 150 }} onclick={show}>{t("home-journee-show")}</button>
    {/if}
    {#if "meteo" in source}
      <button class="pin" data-testid="journee-city-change" aria-expanded={changingCity} onclick={() => (changingCity = !changingCity)}>{t("home-city-change")}</button>
    {/if}
    <button class="pin" data-testid="journee-remove" onclick={remove}>{t("home-remove")}</button>
  </nav>
  {#if source.flux}
    <div class="settings"><FeedList feeds={source.flux.feeds} /></div>
  {/if}
  {#if "meteo" in source && (changingCity || source.meteo?.place === null)}
    <div class="settings" out:fade={{ duration: 150 }}>
      <CitySearch focus={changingCity} chosen={(place) => ((changingCity = false), api.home.meteo.setPlace(place))} cancel={() => (changingCity = false)} />
    </div>
  {/if}
  <WidgetFrame
    widget={source}
    data={source.data ?? source.example}
    {size}
    state={{ status: source.state.status, lastUpdate: source.state.lastUpdate }}
    {day}
  />
</div>

<style>
  .detail { display: flex; flex-direction: column; min-height: 0; height: 100%; }
  .bar { display: flex; align-items: center; gap: 12px; flex-wrap: wrap; padding: 0 0 8px; min-width: 0; }
  .back, .pin { all: unset; border-radius: 10px; color: var(--home-text-muted); cursor: pointer; transition: background var(--tap), color var(--tap), transform var(--tap); }
  .back { display: inline-flex; align-items: center; gap: 8px; padding: 6px 10px; margin-left: -10px; font-size: 14px; }
  .pin { animation: ressac-rise var(--spring-d) var(--spring) backwards; padding: 6px 12px; border: 1px solid var(--home-border); font-size: 13px; white-space: nowrap; }
  .back:hover, .pin:hover { background: var(--bg-hover); color: var(--home-text); }
  .back:active, .pin:active { transform: scale(0.97); }
  .back:focus-visible, .pin:focus-visible { outline: 2px solid var(--home-accent); outline-offset: 1px; }
  .crumb { color: color-mix(in oklab, var(--home-text-muted) 70%, transparent); font-size: 12px; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; min-width: 0; }
  .spacer { flex: 1; }
  .settings { padding: 0 0 12px; max-width: 520px; }
  .pin:disabled { cursor: default; opacity: 0.6; }
  /* In the detail the widget sits on the tile itself; on the grid its card keeps --home-card. */
  .detail :global(.content) { border-radius: 12px; overflow: hidden; background: transparent; }
</style>
