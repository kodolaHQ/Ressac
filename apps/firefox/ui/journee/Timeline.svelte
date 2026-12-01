<script lang="ts">
  import { fade } from "svelte/transition";
  import { t } from "../i18n.svelte";
  import { curveShape, joinable, linePos, momentTime, placeMoments, type JourneeMoment, type JourneeView } from "./view";

  /** The day's line from 06:00 to midnight: the curve, « Maintenant », spans and points; a list when the tile is narrow. */
  let {
    moments,
    curve,
    day,
    now,
    narrow,
    locale,
    nameOf,
    open,
    link,
  }: {
    moments: JourneeMoment[];
    curve: JourneeView["curve"];
    day: string;
    /** Today only: where « Maintenant » goes. */
    now: Date | null;
    narrow: boolean;
    locale: string;
    nameOf: (source: string) => string;
    open: (source: string, day: string) => void;
    /** A link of the model, through the home's real-click guard (the meeting's « Rejoindre »). */
    link: (url: string) => void;
  } = $props();

  const placed = $derived(placeMoments(moments, day));
  const allDay = $derived(moments.filter((m) => m.allDay));
  const shape = $derived(curve ? curveShape(curve.points, day) : null);
  const nowPos = $derived(now ? linePos(now, day) : null);
  // The list's « Maintenant » goes before the first moment still to start.
  const nowIndex = $derived(now ? moments.findIndex((m) => !m.allDay && new Date(m.start) >= now) : -1);
  const HOURS = ["6h", "9h", "12h", "15h", "18h", "21h"];
  const hours = $derived(locale.startsWith("fr") ? HOURS : ["6", "9", "12", "15", "18", "21"]);
  const tone = (m: JourneeMoment) => `tone-${m.ton ?? "neutre"}`;
  const label = (m: JourneeMoment) => [momentTime(m, locale) ?? t("home-journee-all-day"), nameOf(m.widget)].join(" · ");
</script>

{#snippet item(m: JourneeMoment)}
  <span class="when">{label(m)}</span>
  <span class="what">{m.title}</span>
  {#if m.subtitle}<span class="sub">{m.subtitle}</span>{/if}
{/snippet}

{#snippet join(m: JourneeMoment)}
  {#if m.visio && joinable(m, now)}
    {@const url = m.visio}
    <button class="join" data-testid="journee-join" out:fade={{ duration: 150 }} onclick={() => link(url)}>{t("home-journee-join")}</button>
  {/if}
{/snippet}

{#snippet sparkline(height: number)}
  {#if shape && curve}
    <div class="curve" style:height="{height}px">
      <svg aria-hidden="true" viewBox="0 0 1000 100" preserveAspectRatio="none">
        <polygon class="area" points={shape.area} />
        <polyline class="stroke" points={shape.line} />
      </svg>
      <span class="top" style:left="{Math.min(shape.top.x, 94)}%">{shape.top.value}{curve.unit ?? ""}</span>
    </div>
  {/if}
{/snippet}

{#if narrow}
  {@render sparkline(48)}
  <ol class="list" data-testid="journee-list">
    {#each moments as m, i (i)}
      {#if i === nowIndex}<li class="now-row" aria-hidden="true">{t("home-journee-now")}</li>{/if}
      <li>
        <button class="go {tone(m)}" data-key="{m.widget}:moment:{i}" data-testid="journee-moment" onclick={() => open(m.widget, day)}>{@render item(m)}</button>
        {@render join(m)}
      </li>
    {/each}
  </ol>
{:else}
  {#if allDay.length}
    <div class="all-day">
      {#each allDay as m, i (i)}
        <button class="go {tone(m)}" data-key="{m.widget}:allday:{i}" data-testid="journee-moment" onclick={() => open(m.widget, day)}>{@render item(m)}</button>
      {/each}
    </div>
  {/if}
  <div class="line" data-testid="journee-timeline">
    {@render sparkline(100)}
    <div class="axis" aria-hidden="true"></div>
    {#if nowPos !== null}
      <div class="now" class:late={nowPos > 80} style:left="{nowPos}%" aria-hidden="true"><span>{t("home-journee-now")}</span></div>
    {/if}
    <!-- One grid row per line of moments, as tall as its tallest moment (a « Rejoindre » under it included). -->
    <div class="rows">
      {#each placed as p, i (i)}
        <div class="moment" style:grid-area="{p.row + 1} / 1">
          <span class="mark {tone(p.m)}" class:span={p.width > 0} aria-hidden="true" style:left="{p.left}%" style:width={p.width > 0 ? `${p.width}%` : null}></span>
          <div class="slot" style:margin-left="calc({p.labelLeft}% - 8px)" style:width="{p.room}%">
            <button class="go {tone(p.m)}" data-key="{p.m.widget}:moment:{i}" data-testid="journee-moment" onclick={() => open(p.m.widget, day)}>{@render item(p.m)}</button>
            {@render join(p.m)}
          </div>
        </div>
      {/each}
    </div>
    <div class="hours" aria-hidden="true">
      {#each hours as h (h)}<span>{h}</span>{/each}<span>{t("home-journee-midnight")}</span>
    </div>
  </div>
{/if}

<style>
  .tone-bon { --tone: var(--running); }
  .tone-mauvais { --tone: var(--in-error); }
  .tone-neutre { --tone: var(--home-text-muted); }
  .go { all: unset; box-sizing: border-box; display: flex; flex-direction: column; gap: 2px; padding: 6px 8px; border-radius: 10px; cursor: pointer; min-width: 0; transition: background var(--tap); }
  .go:hover { background: var(--bg-hover); }
  .go:focus-visible { outline: 2px solid var(--home-accent); outline-offset: 1px; }
  .when { font-size: 11px; font-weight: 600; letter-spacing: 0.06em; text-transform: uppercase; color: var(--tone); white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
  .tone-neutre .when { color: var(--home-text-muted); }
  .what { font: 500 17px/1.15 var(--font-display); overflow: hidden; text-overflow: ellipsis; display: -webkit-box; -webkit-line-clamp: 2; -webkit-box-orient: vertical; }
  .sub { color: var(--home-text-muted); white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }

  .curve { position: relative; }
  .curve svg { position: absolute; inset: 0; width: 100%; height: 100%; overflow: visible; }
  .area { fill: color-mix(in srgb, var(--home-accent) 18%, transparent); }
  .stroke { fill: none; stroke: var(--home-accent); stroke-width: 2; stroke-linejoin: round; vector-effect: non-scaling-stroke; }
  .top { position: absolute; top: -4px; font: 400 15px/1 var(--font-display); }

  .all-day { display: flex; flex-wrap: wrap; gap: 4px 16px; }
  .line { --axis: 124px; position: relative; }
  .line .curve { position: absolute; left: 0; right: 0; top: 0; }
  .axis { position: absolute; left: 0; right: 0; top: var(--axis); height: 1px; background: var(--home-border); }
  /* It crosses the axis only: lower, it would run through the moments' labels. */
  .now { position: absolute; top: calc(var(--axis) - 26px); height: 36px; width: 2px; border-radius: 2px; background: var(--home-text); }
  .now span { position: absolute; left: 8px; top: 0; font-size: 11px; font-weight: 600; letter-spacing: 0.06em; text-transform: uppercase; white-space: nowrap; }
  /* Late in the day the label goes left of the line: on its right it would leave the tile. */
  .now.late span { left: auto; right: 8px; }
  /* The first row's marks sit on the axis; no moment: the hours come right under it. */
  .rows { display: grid; grid-template-columns: minmax(0, 1fr); row-gap: 8px; margin-top: calc(var(--axis) - 6px); min-height: 9px; }
  /* Moments of one row share its cell: only their own label and button take the pointer. */
  .moment { position: relative; padding-top: 18px; min-width: 0; pointer-events: none; }
  .mark { position: absolute; top: 0; width: 12px; height: 12px; margin-left: -6px; border-radius: 50%; border: 3px solid var(--tone); box-sizing: border-box; }
  .mark.span { margin-left: 0; height: 12px; border: 0; border-radius: 6px; background: var(--tone); min-width: 12px; }
  .slot { box-sizing: border-box; pointer-events: auto; display: flex; flex-direction: column; align-items: flex-start; gap: 4px; min-width: 0; }
  .slot .go { max-width: 100%; }
  /* Accented: it only shows from 10 minutes before the meeting. */
  .join { all: unset; margin-left: 8px; padding: 4px 12px; border-radius: 10px; background: var(--home-accent); color: var(--accent-ink); font-size: 12px; font-weight: 600; cursor: pointer; animation: ressac-rise var(--spring-d) var(--spring) backwards; transition: transform var(--tap); }
  .join:active { transform: scale(0.97); }
  .join:focus-visible { outline: 2px solid var(--home-accent); outline-offset: 2px; }
  .list li { display: flex; flex-direction: column; align-items: flex-start; gap: 4px; }
  .list li .go { align-self: stretch; }
  .hours { margin-top: 8px; display: flex; justify-content: space-between; color: var(--home-text-muted); font-size: 11px; }

  .list { list-style: none; margin: 0; padding: 0; display: flex; flex-direction: column; gap: 2px; }
  .list .go { border-left: 3px solid var(--tone); border-radius: 0 10px 10px 0; padding-left: 10px; }
  .now-row { font-size: 11px; font-weight: 600; letter-spacing: 0.06em; text-transform: uppercase; padding: 4px 0; border-top: 2px solid var(--home-text); }
</style>
