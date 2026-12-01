<script lang="ts">
  import type { ShownWidget } from "../../shared/api";
  import { fade } from "svelte/transition";
  import { tick } from "svelte";
  import { aiOn, api, appState } from "../state.svelte";
  import CitySearch from "../components/CitySearch.svelte";
  import FeedAdd from "../components/FeedAdd.svelte";
  import { showSection } from "../components/settings-section.svelte";
  import { t } from "../i18n.svelte";
  import Timeline from "./Timeline.svelte";
  import Week from "./Week.svelte";
  import JourneeDetail from "./JourneeDetail.svelte";
  import Icon from "../components/Icon.svelte";
  import { emptySources, fillsHome, invitations, localDay, rangeLabel, splitTitle, type Invitation, type JourneeView } from "./view";

  /** « Votre journée », drawn by Ressac from the host's model: today, tomorrow or the week, and a widget's detail. */
  let {
    id,
    journee: j,
    widgets,
    size,
    harvest,
    remove,
  }: {
    id: string;
    journee: JourneeView;
    widgets: ShownWidget[];
    size: { w: number; h: number };
    /** A source's « Mettre à jour maintenant » / « Retirer » (the home's own, with its wait and its confirmation). */
    harvest: (id: string) => void;
    remove: (id: string) => void;
  } = $props();

  /** Below it, the line of hours becomes a list and the columns stack. */
  const NARROW_PX = 720;
  const PERIODS = ["today", "tomorrow", "week"] as const;
  const PERIOD_LABEL = { today: "home-journee-today", tomorrow: "home-journee-tomorrow", week: "home-journee-week" } as const;

  const locale = $derived(appState.value?.locale ?? "fr");
  let width = $state(0);
  const narrow = $derived(width > 0 && width < NARROW_PX);

  let now = $state(new Date());
  $effect(() => {
    const timer = setInterval(() => (now = new Date()), 60_000);
    return () => clearInterval(timer);
  });
  // « Maintenant » only on today's line, and only when the host's day is this clock's.
  const nowOnLine = $derived(j.period === "today" && localDay(now) === j.range.from ? now : null);

  /** Météo is on the home without a city: the tile asks for it first. Hidden at once on a choice (the read follows). */
  let cityChosen = $state(false);
  const askCity = $derived(!cityChosen && widgets.some((w) => "meteo" in w && w.meteo?.place === null));
  $effect(() => {
    // A city removed again later (Météo re-added): ask again.
    if (widgets.some((w) => "meteo" in w && w.meteo?.place)) cityChosen = false;
  });

  /** Agenda, Mails or a first feed to set up: a quiet row each, under the day. */
  /** Hidden with the cross: at once here, then kept by the host (the tile's own `invitesDismissed`). */
  let dismissedNow = $state<Invitation[]>([]);
  const invites = $derived(invitations(widgets, [...(widgets.find((w) => w.id === id)?.invitesDismissed ?? []), ...dismissedNow]));
  async function dismiss(k: Invitation, e: MouseEvent) {
    const hadFocus = document.activeElement === e.currentTarget;
    dismissedNow = [...dismissedNow, k];
    api.home.dismissInvite(k);
    if (!hadFocus) return;
    // The pressed cross is gone: the focus goes to the next row's button, or else to the period's tab.
    await tick();
    (tile?.querySelector<HTMLElement>(".invite button") ?? tile?.querySelector<HTMLElement>('[role="tab"][tabindex="0"]'))?.focus();
  }
  const INVITE_TEXT = { agenda: "home-journee-invite-agenda", mails: "home-journee-invite-mails", flux: "home-journee-invite-flux" } as const;
  /** Agenda or Mails connected with nothing in the period: a quiet line instead. */
  const empties = $derived(emptySources(widgets, j));
  const EMPTY_TEXT = $derived({ agenda: `home-journee-none-agenda-${j.period}`, mails: "home-journee-none-mails" } as const);
  let addingFeed = $state(false);
  /** « Annuler » or Escape in the feed field: back to the invitation, the focus on its button. */
  async function closeFeed() {
    addingFeed = false;
    await tick();
    tile?.querySelector<HTMLElement>('[data-testid="journee-invite-flux-go"]')?.focus();
  }
  function connect() {
    showSection("connections");
    api.dispatch({ type: "openSettings", windowId: api.windowId });
  }

  const byId = $derived(new Map(widgets.flatMap((w) => ("name" in w ? [[w.id, w] as const] : []))));
  const nameOf = (source: string) => byId.get(source)?.name ?? source;

  /** The open detail: the source widget and the clicked item's day. Gone if the widget left the home. */
  let opened = $state<{ widget: string; day: string } | null>(null);
  const detail = $derived(opened ? byId.get(opened.widget) : undefined);
  // A source removed closes its detail for good (one recreated under the same id does not reopen it); a source briefly
  // unreadable while the agent rewrites it keeps it.
  $effect(() => {
    if (opened && !widgets.some((w) => w.id === opened!.widget)) void back();
  });
  let tile = $state<HTMLElement>();
  /** The clicked item's `data-key`: its element goes with its layer, the key finds the new one on the way back. */
  // From the click itself: a mouse click does not focus a button on macOS. Keyboard activation clicks too.
  let clickedKey: string | undefined;
  let openerKey: string | undefined;
  function open(widget: string, day: string) {
    if (!byId.has(widget)) return;
    openerKey = clickedKey;
    opened = { widget, day };
  }
  /** The home's « pas à jour » pill: a hidden source's detail, from the top of its day. */
  export function openSource(widget: string) {
    open(widget, j.range.from);
  }
  async function back() {
    // Only a keyboard left in the tile (or nowhere, after a confirmation closed) comes back to it.
    const ours = document.activeElement === document.body || !!tile?.contains(document.activeElement);
    opened = null;
    await tick();
    if (!ours) return;
    const opener = openerKey ? tile?.querySelector<HTMLElement>(`[data-key="${CSS.escape(openerKey)}"]`) : null;
    // The opener went with its source: the selected period tab.
    (opener ?? tile?.querySelector<HTMLElement>('[role="tab"][aria-selected="true"]'))?.focus();
  }
  /** An article: through the home's real-click guard, and only a link this model rendered (checked in the chrome). */
  function link(url: string) {
    api.home.gesture(id);
    api.home.open(url, id);
  }

  let tabs = $state<HTMLButtonElement[]>([]);
  function choose(p: (typeof PERIODS)[number]) {
    if (p !== j.period) api.home.journee.period(id, p);
  }
  function onTabKey(e: KeyboardEvent, i: number) {
    const to = { ArrowRight: i + 1, ArrowLeft: i - 1, Home: 0, End: PERIODS.length - 1 }[e.key];
    if (to === undefined) return;
    e.preventDefault();
    const k = (to + PERIODS.length) % PERIODS.length;
    tabs[k]?.focus();
    choose(PERIODS[k]!);
  }

  const mails = $derived(j.reads.filter((r) => r.widget === "mails"));
  /** The other reads by source widget, in the order they come: each group's heading opens its widget. */
  const readGroups = $derived.by(() => {
    const groups = new Map<string, JourneeView["reads"]>();
    for (const r of j.reads) if (r.widget !== "mails") groups.set(r.widget, [...(groups.get(r.widget) ?? []), r]);
    return [...groups];
  });

  const figuresText = $derived(j.figures.map((f) => `${f.value}${f.unit ?? ""} ${f.label}`.trim()).join(" · "));
  const range = $derived(rangeLabel(j, locale));
  const noon = (day: string) => new Date(`${day}T12:00:00`);
  const shift = (day: string, n: number) => localDay(new Date(noon(day).getTime() + n * 86_400_000));
  // The host's today (its clock decides the period): « Aujourd'hui » and « Semaine » start on it.
  const today = $derived(j.period === "tomorrow" ? shift(j.range.from, -1) : j.range.from);
  const tomorrow = $derived(shift(today, 1));
  const later = (day: string) => (day === tomorrow ? t("home-journee-tomorrow") : noon(day).toLocaleDateString(locale, { day: "numeric", month: "short" }));
  const bestDayWord = (day: string) =>
    day === today ? t("home-journee-today-lower") : day === tomorrow ? t("home-journee-tomorrow-lower") : noon(day).toLocaleDateString(locale, { weekday: "long" });
  const host = (url: string) => {
    try {
      return new URL(url).hostname.replace(/^www\./, "");
    } catch {
      return "";
    }
  };
</script>

<!-- Esc goes back only when nothing else took it (a menu, a modal) and the keyboard is in the tile or on the page. -->
<svelte:window
  onkeydown={(e) => {
    if (e.key !== "Escape" || !opened || e.defaultPrevented) return;
    if (document.activeElement !== document.body && !tile?.contains(document.activeElement)) return;
    e.preventDefault();
    void back();
  }}
/>

<div
  class="tile"
  bind:this={tile}
  bind:clientWidth={width}
  onclickcapture={(e) => (clickedKey = e.target instanceof Element ? (e.target.closest("[data-key]") as HTMLElement | null)?.dataset.key : undefined)}
  class:narrow
  data-full={opened || fillsHome(j) ? "" : undefined}
  data-testid="journee"
>
  {#if askCity && !opened}
    <div class="ask" out:fade={{ duration: 150 }}>
      <CitySearch chosen={(place) => ((cityChosen = true), api.home.meteo.setPlace(place))} />
    </div>
  {/if}
  {#if j.empty}
    {#if !askCity}
      <p class="hint" data-testid="journee-empty">{t(aiOn() ? "home-journee-empty" : "home-journee-empty-browser")}</p>
    {/if}
  {:else}
    <!-- The window's room goes to a detail's frame; otherwise it stays at the tile's foot, never as a band between sections. -->
    <div class="stage" class:fill={opened}>
      {#if detail && opened}
        <div class="layer slide" out:fade={{ duration: 150 }}>
          <JourneeDetail source={detail} day={opened.day} {size} {locale} {back} harvest={() => harvest(detail.id)} remove={() => remove(detail.id)} />
        </div>
      {:else}
        <div class="layer rise" out:fade={{ duration: 150 }}>
          <div class="bar">
            <div class="tabs" role="tablist" aria-label={t("home-journee-periods")}>
              {#each PERIODS as p, i (p)}
                <button
                  role="tab"
                  id="journee-tab-{p}"
                  aria-selected={j.period === p}
                  aria-controls="journee-panel"
                  tabindex={j.period === p ? 0 : -1}
                  data-testid="journee-tab-{p}"
                  bind:this={tabs[i]}
                  onclick={() => choose(p)}
                  onkeydown={(e) => onTabKey(e, i)}>{t(PERIOD_LABEL[p])}</button
                >
              {/each}
            </div>
            <span class="range">{j.period === "week" ? t("home-journee-range", { from: range[0], to: range[1] }) : range[0]}</span>
          </div>
          <div class="stage fill">
            {#key j.period}
              <div class="layer period" id="journee-panel" role="tabpanel" aria-labelledby="journee-tab-{j.period}" out:fade={{ duration: 150 }}>
                {@render body()}
              </div>
            {/key}
          </div>
        </div>
      {/if}
    </div>
  {/if}
  {#if (invites.length || empties.length) && !opened}
    <div class="invites" out:fade={{ duration: 150 }}>
      {#each empties as k (k)}
        <div class="invite" data-testid="journee-none-{k}" out:fade={{ duration: 150 }}><p>{t(EMPTY_TEXT[k])}</p></div>
      {/each}
      {#each invites as k (k)}
        <div class="invite" data-testid="journee-invite-{k}" out:fade={{ duration: 150 }}>
          {#if k === "flux" && addingFeed}
            <div class="feed"><FeedAdd focus feeds={widgets.find((w) => "flux" in w)?.flux?.feeds} added={() => (addingFeed = false)} cancel={closeFeed} /></div>
          {:else}
            <p>{t(INVITE_TEXT[k])}</p>
            <button data-testid="journee-invite-{k}-go" onclick={() => (k === "flux" ? (addingFeed = true) : connect())}
              >{t(k === "flux" ? "home-feed-add" : "home-connections-connect")}</button
            >
            <button class="dismiss" data-testid="journee-invite-{k}-hide" aria-label={t("home-journee-invite-hide")} title={t("home-journee-invite-hide")} onclick={(e) => dismiss(k, e)}
              ><Icon name="close" size={12} /></button
            >
          {/if}
        </div>
      {/each}
    </div>
  {/if}
</div>

{#snippet heading(widget: string, label: string)}
  <h3>
    {#if byId.has(widget)}
      <button class="go heading" data-key="{widget}:heading" data-testid="journee-heading" onclick={() => open(widget, j.range.from)}
        >{label}<Icon name="chevron" size={12} /></button
      >
    {:else}
      {label}
    {/if}
  </h3>
{/snippet}

{#snippet body()}
  {#if j.period === "week"}
    <h2 class="title" data-testid="journee-title">
      {#if j.bestDay}
        {@const b = j.bestDay}
        <button class="go inline tone-bon" data-key="{b.widget}:best" onclick={() => open(b.widget, b.day)}
          >{t("home-journee-best-day", { name: b.name, day: bestDayWord(b.day) })}</button
        >
      {:else}
        {t("home-journee-week-title")}
      {/if}
    </h2>
  {:else}
    <div class="head">
      {#if j.title}
        {@const title = j.title}
        {@const [first, second] = splitTitle(title.text)}
        <h2 class="title" data-testid="journee-title">
          <button class="go inline" data-key="{title.widget}:title" onclick={() => open(title.widget, j.range.from)}>{first}<span class="tone-{title.ton}">{second}</span></button>
        </h2>
      {:else if figuresText}
        <!-- Each « 7° maintenant » holds together: the line breaks between figures, never inside one. -->
        <h2 class="title" data-testid="journee-title">{#each j.figures as f, i (i)}{#if i}{" · "}{/if}<span class="fig">{`${f.value}${f.unit ?? ""} ${f.label}`.trim()}</span>{/each}</h2>
      {/if}
      {#if (j.title && figuresText) || j.summary.length}
        <p class="summary">
          {#if j.title && figuresText}<span class="figures">{figuresText}.</span>{/if}
          {#each j.summary as s, i (i)}
            <button class="go inline" data-key="{s.widget}:summary:{i}" onclick={() => open(s.widget, j.range.from)}>{s.text}</button>{" "}
          {/each}
        </p>
      {/if}
    </div>
  {/if}

  {#if j.quiet}
    <p class="hint" data-testid="journee-quiet">{t("home-journee-quiet")}</p>
  {:else if j.period === "week"}
    <Week days={j.days} {narrow} {locale} {nameOf} {open} {link} />
  {:else if j.moments.length || j.curve}
    <Timeline moments={j.moments} curve={j.curve} day={j.range.from} now={nowOnLine} {narrow} {locale} {nameOf} {open} {link} />
  {/if}

  {#if j.reads.length || j.later.length || j.notes.length}
    <div class="bottom">
      {#if j.reads.length}
      <div class="main">
      {#if mails.length}
        <section aria-label={t("home-journee-mails")} data-testid="journee-mails">
          {@render heading("mails", t("home-journee-mails"))}
          <div class="reads">
            {#each mails as r, i (i)}
              <button class="go read" data-testid="journee-mail" onclick={() => link(r.link)}>
                <span class="what">{r.title}</span><span class="from">{r.source ?? nameOf(r.widget)}</span>
              </button>
            {/each}
          </div>
        </section>
      {/if}
      {#if readGroups.length}
        <section aria-label={t("home-journee-reads")}>
          {#each readGroups as [widget, reads], g (widget)}
            <!-- One source: the section's own title; several: each group under its widget's name. -->
            {@render heading(widget, readGroups.length === 1 ? t("home-journee-reads") : nameOf(widget))}
            <div class="reads">
              {#each reads as r, i (i)}
                <button class="go read" class:lead={g === 0 && i === 0} data-testid="journee-read" onclick={() => link(r.link)}>
                  <span class="what">{r.title}</span><span class="from">{r.source ?? (host(r.link) || nameOf(r.widget))}</span>
                </button>
              {/each}
            </div>
          {/each}
        </section>
      {/if}
      </div>
      {/if}
      {#if j.later.length || j.notes.length}
        <section aria-label={t("home-journee-later")}>
          <h3>{t("home-journee-later")}</h3>
          {#each j.notes as n, i (i)}
            <button class="go note" data-key="{n.widget}:note:{i}" data-testid="journee-later" onclick={() => (n.link ? link(n.link) : open(n.widget, j.range.from))}>{n.text}</button>
          {/each}
          {#each j.later as l, i (i)}
            <button class="go note" data-key="{l.widget}:later:{i}" data-testid="journee-later" onclick={() => (l.link ? link(l.link) : open(l.widget, l.day))}
              ><strong>{later(l.day)}</strong> · {l.text}</button
            >
          {/each}
        </section>
      {/if}
    </div>
  {/if}
{/snippet}

<style>
  /* Never scrolls: the home gives it its content's height, the window's room when `data-full` (Home.svelte, fillTile), and scrolls itself. */
  .tile { container-type: inline-size; flex: 1 0 auto; display: flex; flex-direction: column; padding: 4px 20px 20px; }
  .tone-bon { color: var(--running); }
  .tone-mauvais { color: var(--in-error); }
  .ask { padding: 12px 0 16px; max-width: 520px; }
  .hint { margin: 24px 0; text-align: center; color: var(--home-text-muted); }
  /* Views stacked in one cell: the leaving one fades over the arriving one. */
  /* Fills the tile (its height comes from the home): the detail's frame takes that room. */
  .stage { display: grid; min-height: 0; }
  .fill { flex: 1; }
  .layer { grid-area: 1 / 1; min-width: 0; min-height: 0; display: flex; flex-direction: column; gap: 20px; }
  .rise { animation: ressac-rise var(--spring-d) var(--spring) backwards; }
  .slide { animation: journee-slide var(--spring-d) var(--spring) backwards; }
  .period { animation: journee-slide var(--spring-d) var(--spring) backwards; }
  /* A period's parts keep their height (the line of hours' labels are absolute): the tile grows rather than overlap. */
  .period > :global(*) { flex-shrink: 0; }
  @keyframes journee-slide { from { opacity: 0; transform: translateX(24px); } }
  @media (prefers-reduced-motion: reduce) { @keyframes journee-slide { from { opacity: 0; } } }

  .bar { display: flex; align-items: center; justify-content: space-between; gap: 16px; flex-wrap: wrap; }
  .tabs { display: inline-flex; gap: 2px; padding: 3px; border-radius: 10px; background: var(--bg-hover); }
  .tabs button { all: unset; padding: 5px 12px; border-radius: 8px; color: var(--home-text-muted); cursor: pointer; transition: background var(--tap), transform var(--tap); }
  .tabs button:active { transform: scale(0.97); }
  .tabs button[aria-selected="true"] { background: var(--bg-active); color: var(--home-text); font-weight: 600; }
  .tabs button:focus-visible { outline: 2px solid var(--home-accent); outline-offset: 1px; }
  .range { color: var(--home-text-muted); font-size: 12px; }
  .range:first-letter { text-transform: uppercase; }

  .head { display: grid; grid-template-columns: minmax(0, 1.6fr) minmax(0, 1fr); gap: 40px; align-items: end; }
  .narrow .head { grid-template-columns: minmax(0, 1fr); gap: 12px; }
  /* A title alone (no summary beside it) takes the whole width. */
  .head:has(> :only-child) { grid-template-columns: minmax(0, 1fr); }
  .fig { white-space: nowrap; }
  .title { margin: 0; font: 400 clamp(26px, 4.4cqi, 56px)/1.04 var(--font-display); letter-spacing: -0.01em; }
  .summary { margin: 0; font: 300 clamp(15px, 1.6cqi, 20px)/1.4 var(--font-display); color: var(--home-text-muted); }
  .figures { color: var(--home-text); font-weight: 500; }
  .go { all: unset; box-sizing: border-box; border-radius: 10px; cursor: pointer; transition: background var(--tap); }
  .go:hover { background: var(--bg-hover); }
  .go:focus-visible { outline: 2px solid var(--home-accent); outline-offset: 1px; }
  .go.inline { display: inline; padding: 0 4px; margin: 0 -4px; -webkit-box-decoration-break: clone; box-decoration-break: clone; }

  .bottom { display: grid; grid-template-columns: minmax(0, 2fr) minmax(0, 1fr); gap: 40px; }
  .narrow .bottom { grid-template-columns: minmax(0, 1fr); gap: 16px; }
  .main { display: flex; flex-direction: column; gap: 16px; min-width: 0; }
  .bottom section { display: flex; flex-direction: column; gap: 4px; min-width: 0; }
  h3 { margin: 0 0 4px; font-size: 11px; font-weight: 600; letter-spacing: 0.08em; text-transform: uppercase; color: var(--home-text-muted); }
  .heading { display: inline-flex; align-items: center; gap: 2px; padding: 2px 4px; margin: 0 -4px; }
  .reads + h3 { margin-top: 12px; }
  .reads { display: grid; grid-template-columns: repeat(2, minmax(0, 1fr)); gap: 4px 24px; }
  .narrow .reads { grid-template-columns: minmax(0, 1fr); }
  .read { display: flex; flex-direction: column; padding: 6px 10px; margin: 0 -10px; min-width: 0; }
  .read .what { font-weight: 500; font-size: 15px; overflow-wrap: anywhere; }
  .read.lead .what { font: 500 18px/1.2 var(--font-display); }
  .from { color: var(--home-text-muted); font-size: 12px; }
  /* Quiet: one muted line each, under the day; the tile's own content stays first. */
  .invites { display: flex; flex-direction: column; gap: 6px; margin-top: 20px; padding-top: 12px; border-top: 1px solid var(--home-border); }
  .invite { display: flex; align-items: center; gap: 12px; min-height: 32px; color: var(--home-text-muted); font-size: 13px; animation: ressac-rise var(--spring-d) var(--spring) backwards; }
  .invite p { margin: 0; flex: 1; min-width: 0; }
  .invite .feed { flex: 1; max-width: 520px; }
  .invite button { flex: none; padding: 5px 12px; border-radius: 10px; border: 1px solid var(--home-border); background: var(--glass-hi); color: var(--home-text); font: 600 12.5px var(--font-ui); cursor: pointer; transition: transform var(--tap), background var(--tap); }
  .invite button:hover { background: var(--bg-active); }
  .invite button:active { transform: scale(0.97); }
  .invite button:focus-visible { outline: 2px solid var(--home-accent); outline-offset: 1px; }
  .invite .dismiss { display: grid; place-content: center; width: 24px; height: 24px; padding: 0; margin-left: -6px; border: 0; border-radius: 50%; background: none; color: var(--home-text-muted); }
  .invite .dismiss:hover { background: var(--bg-hover); color: var(--home-text); }
  .note { padding: 5px 10px; margin: 0 -10px; font-size: 14px; overflow-wrap: anywhere; }
</style>
