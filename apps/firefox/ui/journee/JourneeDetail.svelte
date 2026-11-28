<script lang="ts">
  import type { ShownWidget } from "../../shared/api";
  import WidgetFrame from "../WidgetFrame.svelte";
  import { t } from "../i18n.svelte";
  import { hourLabel } from "./view";

  /** The source widget's own display, at the tile's size, with the way back. */
  let {
    source,
    day,
    size,
    locale,
    back,
  }: {
    source: Extract<ShownWidget, { name: string }>;
    day: string;
    size: { w: number; h: number };
    locale: string;
    back: () => void;
  } = $props();

  let button = $state<HTMLButtonElement>();
  $effect(() => button?.focus());
</script>

<div class="detail" data-testid="journee-detail">
  <nav>
    <button class="back" bind:this={button} data-testid="journee-back" onclick={back}>
      <svg aria-hidden="true" width="16" height="16" viewBox="0 0 16 16"><path d="M10 3 5 8l5 5" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round" /></svg>
      {t("home-journee-back")}
    </button>
    {#if source.state.lastUpdate}
      <span class="meta">{t("home-journee-detail-meta", { name: source.name, time: hourLabel(source.state.lastUpdate, locale) })}</span>
    {/if}
  </nav>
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
  nav { display: flex; align-items: center; justify-content: space-between; gap: 12px; padding: 0 0 8px; }
  .back { all: unset; display: inline-flex; align-items: center; gap: 8px; padding: 6px 10px; margin-left: -10px; border-radius: 10px; color: var(--home-text-muted); font-size: 14px; cursor: pointer; transition: background var(--tap), transform var(--tap); }
  .back:hover { background: var(--bg-hover); color: var(--home-text); }
  .back:active { transform: scale(0.97); }
  .back:focus-visible { outline: 2px solid var(--home-accent); outline-offset: 1px; }
  .meta { color: var(--home-text-muted); font-size: 12px; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
  .detail :global(.content) { border-radius: 12px; overflow: hidden; }
</style>
