<script lang="ts">
  import type { ShownWidget } from "../shared/api";
  import type { FreePlacement } from "../../../packages/kernel/src/home/schemas";
  import { fade } from "svelte/transition";
  import WidgetFrame from "./WidgetFrame.svelte";
  import Journee from "./journee/Journee.svelte";
  import Icon from "./components/Icon.svelte";
  import CitySearch from "./components/CitySearch.svelte";
  import FeedList from "./components/FeedList.svelte";
  import { nextRun } from "./components/next";
  import { aiOn, api, appState, currentWindow, labOn } from "./state.svelte";
  import { showSection } from "./components/settings-section.svelte";
  import { t } from "./i18n.svelte";
  import { freeUnits } from "./free-grid";
  import { pinChoices } from "./journee/view";

  let {
    widget,
    widgets,
    placement,
    gesture,
    warning,
    denied,
    queued,
    start: beginGesture,
    remove,
    allow,
    deny,
    harvest,
    harvestOf,
    removeOf,
    viewWorkflow: seeWorkflow,
  }: {
    widget: ShownWidget;
    /** Every widget of the home: « Votre journée » opens its sources' details and names them. */
    widgets: ShownWidget[];
    /** The place shown (the preview's during a drag). */
    placement: FreePlacement;
    /** A drag or resize is under way on the grid: the frame does not capture the mouse. */
    gesture: boolean;
    /** The requested action changed nothing (widget service missing…). */
    warning: string | null;
    /** The user refused the read with their account: the banner does not come back. */
    denied: boolean;
    /** Its harvest request waits for its lane (another long harvest runs). */
    queued: boolean;
    start: (mode: "move" | "resize", e: PointerEvent) => void;
    remove: () => void;
    allow: () => void;
    deny: () => void;
    harvest: () => void;
    /** « Votre journée »: a source's « Mettre à jour maintenant » and « Retirer » from its detail (hidden sources have no menu). */
    harvestOf: (id: string) => void;
    removeOf: (id: string) => void;
    viewWorkflow: () => void;
  } = $props();

  const date = (iso: string | null | undefined) =>
    iso ? new Date(iso).toLocaleString(appState.value?.locale ?? "fr", { dateStyle: "short", timeStyle: "short" }) : t("home-widget-unknown-date");

  let menuOpen = $state(false);

  /** Today: the time only; another day: the short date and time. */
  const since = (iso: string) => {
    const d = new Date(iso);
    const locale = appState.value?.locale ?? "fr";
    return d.toDateString() === new Date().toDateString() ? d.toLocaleTimeString(locale, { timeStyle: "short" }) : d.toLocaleString(locale, { dateStyle: "short", timeStyle: "short" });
  };
  type Named = Extract<ShownWidget, { name: string }>;
  /** « Votre journée »: every other widget whose last update failed or was partly written. Not an invalid workflow.json:
   * that widget is never hidden under the tile (feedingIds) and says it on its own card. */
  const failures = $derived(
    widgets.filter(
      (w): w is Named =>
        !("error" in w) && !("journee" in w && w.journee) && !w.invalidWorkflow && (w.state.status === "error" || w.state.status === "workshop-stopped" || !!w.state.warning),
    ),
  );
  const reasonOf = (w: Named) =>
    w.state.status === "error" ? (w.state.error ?? t("home-widget-unknown-error")) : w.state.status === "workshop-stopped" ? t("home-widget-workshop-stopped") : (w.state.warning ?? "");
  /** All of them because « Votre modèle » does not answer: the cause, once, and Réglages › Agent to fix it. */
  const writerDown = $derived(failures.length > 0 && failures.every((w) => w.writerDown));
  let journeeView = $state<{ openSource(id: string): void }>();
  function toFailure() {
    if (writerDown) {
      showSection("agent");
      return api.dispatch({ type: "openSettings", windowId: api.windowId });
    }
    const first = failures[0]!;
    const card = document.querySelector(`[data-testid="widget-${CSS.escape(first.id)}"]`);
    // Not on the grid (hidden under the tile): its detail in the tile.
    if (!card) return journeeView?.openSource(first.id);
    card.scrollIntoView({ behavior: matchMedia("(prefers-reduced-motion: reduce)").matches ? "auto" : "smooth", block: "nearest" });
  }

  /** The built-in « Votre journée » tile's model; null for any other widget. */
  const journee = $derived("journee" in widget && widget.journee ? widget.journee : null);
  const pinned = $derived("error" in widget ? undefined : widget.state.pinned);
  const nameOf = (id: string) => {
    const w = widgets.find((x) => x.id === id);
    return w && "name" in w ? w.name : id;
  };

  /** Re-read every minute: « prochaine : … » goes from today to tomorrow without waiting for a widget change. */
  let now = $state(new Date());
  $effect(() => {
    const timer = setInterval(() => (now = new Date()), 60_000);
    return () => clearInterval(timer);
  });
  // Never for a widget waiting for the user's grant: nothing goes out without them.
  const next = $derived(
    "error" in widget || widget.state.status === "grant-required"
      ? null
      : nextRun(
          widget.hours,
          now,
          widget.minutes !== null ? { minutes: widget.minutes, lastUpdate: widget.state.lastUpdate } : undefined,
          widget.state,
          appState.value?.locale,
        ),
  );

  /** Agenda and Mails: the open space's connections, drawn by Ressac when there are none (the display cannot open Réglages). */
  const connections = $derived("connections" in widget ? widget.connections : undefined);
  const spaceName = $derived(appState.value?.spaces.find((s) => s.id === currentWindow()?.activeSpace)?.name ?? "");
  function connect() {
    showSection("connections");
    api.dispatch({ type: "openSettings", windowId: api.windowId });
  }
  /** Météo: its city (null: the card asks « Votre ville ? » itself); « Changer de ville » shows the search over the frame. */
  const meteo = $derived("meteo" in widget ? widget.meteo : undefined);
  let changingCity = $state(false);
  /** Flux: its feeds; « Gérer les flux » shows their list above the frame. */
  const flux = $derived("flux" in widget ? widget.flux : undefined);
  let managingFeeds = $state(false);
  const citySearch = $derived(!!meteo && (meteo.place === null || changingCity));
  // Another space's data in the same widget: the new content fades in (the frame stays, its data changes by message).
  let body = $state<HTMLElement>();
  let shownProfile: string | null | undefined;
  $effect(() => {
    const p = connections?.profile;
    if (shownProfile !== undefined && p !== shownProfile) body?.animate([{ opacity: 0 }, { opacity: 1 }], { duration: 150, easing: "ease-out" });
    shownProfile = p;
  });

  // The real size becomes the grid units the display receives in postMessage.
  const size = $derived(freeUnits({ w: placement.w, h: placement.h }));

  function handle(e: PointerEvent) {
    if (e.target instanceof Element && e.target.closest("button")) return;
    menuOpen = false;
    beginGesture("move", e);
  }
</script>

<article class="widget" class:gesture={gesture} class:tile={!!journee} data-testid="widget-{widget.id}">
  <!-- The header is the drag handle: the widget's frame swallows the mouse events. -->
  <!-- svelte-ignore a11y_no_static_element_interactions -->
  <header onpointerdown={handle}>
    {#if "error" in widget}
      <p class="unreadable">{t("home-widget-unreadable", { id: widget.id, error: widget.error })}</p>
    {:else}
      <h2 data-testid="widget-title">{journee ? t("home-journee-back") : widget.name}</h2>
      {#if journee && failures.length}
        <!-- Every widget's failed update, hidden or below the fold: said once at the top of the home. -->
        <button class="pill appear" data-tone="warn" data-testid="journee-failures" title={failures.map((w) => `${w.name} : ${reasonOf(w)}`).join("\n")} onclick={toFailure} out:fade={{ duration: 150 }}
          >{writerDown ? t("home-journee-failed-writer") : failures.length === 1 ? t("home-journee-failed-one", { name: failures[0]!.name }) : t("home-journee-failed-many", { n: String(failures.length) })}</button
        >
      {/if}
      {#if widget.state.status === "running"}
        {#if widget.state.progress}
          <span class="badge" data-testid="progress">{t("home-widget-progress", { done: String(widget.state.progress.done), total: String(widget.state.progress.total) })}</span>
        {:else}
          <span class="badge">{t("home-widget-updating")}</span>
        {/if}
      {:else if widget.state.status === "error" && widget.invalidWorkflow}
        <!-- Said in full under the header (needs the user), not as a « pas à jour » pill. -->
      {:else if widget.state.status === "error"}
        <!-- Short, never squeezing the title: the full message in the tooltip. -->
        <span
          class="pill appear"
          data-tone="warn"
          data-testid="widget-failed"
          title={t("home-widget-failed", { date: date(widget.state.lastAttempt), error: widget.state.error ?? t("home-widget-unknown-error") })}
          out:fade={{ duration: 150 }}>{widget.state.lastUpdate ? t("home-widget-stale-since", { date: since(widget.state.lastUpdate) }) : t("home-widget-stale")}</span
        >
      {:else if widget.state.status === "workshop-stopped"}
        <span class="pill appear" data-tone="warn" title={t("home-widget-workshop-stopped")} out:fade={{ duration: 150 }}>{t("home-widget-workshop-stopped")}</span>
      {:else if widget.state.status === "lab-required"}
        <span class="badge muted lab" data-testid="lab-required" out:fade={{ duration: 150 }}>{t("home-widget-lab-required")}</span>
      {:else if widget.state.warning}
        <span class="pill appear" data-tone="warn" data-testid="widget-warning" title={widget.state.warning} out:fade={{ duration: 150 }}>{widget.state.warning}</span>
      {:else if next}
        <span class="badge muted" data-testid="next-run">{t("home-widget-next", { next })}</span>
      {/if}
      <!-- After the state, never instead of it. -->
      {#if widget.resumeError}
        <span class="badge muted" title={widget.resumeError} data-testid="resume-error">{t("home-widget-resume-error", { error: widget.resumeError })}</span>
      {/if}
    {/if}
    <div class="actions">
      <button class="menu" aria-label={t("home-widget-options")} title={t("home-widget-options")} onclick={() => (menuOpen = !menuOpen)}>
        <Icon name="options" size={14} />
      </button>
      {#if menuOpen}
        <div class="list" role="menu">
          {#if journee}
            <span class="group" id="journee-pin-label">{t("home-journee-pin")}</span>
            <div role="group" aria-labelledby="journee-pin-label">
              {#each pinChoices(journee, pinned) as source (source)}
                <button role="menuitemradio" aria-checked={pinned === source} onclick={() => ((menuOpen = false), api.home.journee.pin(widget.id, source))}
                  ><span class="check" aria-hidden="true">{pinned === source ? "✓" : ""}</span>{nameOf(source)}</button
                >
              {/each}
              <button role="menuitemradio" aria-checked={!pinned} onclick={() => ((menuOpen = false), api.home.journee.pin(widget.id, null))}
                ><span class="check" aria-hidden="true">{pinned ? "" : "✓"}</span>{t("home-journee-pin-none")}</button
              >
            </div>
          {:else if !("error" in widget)}
            <button role="menuitem" onclick={() => ((menuOpen = false), harvest())}>{t("home-widget-update-now")}</button>
            {#if flux}
              <button role="menuitemcheckbox" aria-checked={managingFeeds} data-testid="feed-manage" onclick={() => ((menuOpen = false), (managingFeeds = !managingFeeds))}>{t("home-feed-manage")}</button>
            {/if}
            {#if meteo?.place}
              <button role="menuitem" data-testid="city-change" onclick={() => ((menuOpen = false), (changingCity = !changingCity))}>{t("home-city-change")}</button>
            {/if}
            <!-- Agenda, Mails, Météo and Flux: Ressac's data, the agent never sees it (v1). -->
            {#if !connections && !("meteo" in widget) && !("flux" in widget)}
              <button role="menuitemcheckbox" aria-checked={widget.showData} data-testid="widget-show-data" onclick={() => ((menuOpen = false), api.home.showData(widget.id, !widget.showData))}
                ><span class="check" aria-hidden="true">{widget.showData ? "✓" : ""}</span>{t("home-widget-show-data")}</button
              >
            {/if}
            <!-- The workflow builder is the lab's. -->
            {#if widget.hasHarvest && labOn()}
              <button role="menuitem" onclick={() => ((menuOpen = false), seeWorkflow())}>{t("home-widget-workflow")}</button>
            {/if}
            {#if widget.canHide && !widget.hidden}
              <button role="menuitem" data-testid="widget-hide" onclick={() => ((menuOpen = false), api.home.onHome(widget.id, false))}>{t("home-widget-hide")}</button>
            {/if}
          {/if}
          <!-- Without AI the tile is the home: removed, it would come back at the next read. -->
          {#if !(journee && !aiOn())}
            <button role="menuitem" onclick={() => ((menuOpen = false), remove())}>{t("home-remove")}</button>
          {/if}
        </div>
      {/if}
    </div>
  </header>
  {#if journee}
    <Journee bind:this={journeeView} id={widget.id} {journee} {widgets} {size} harvest={harvestOf} remove={removeOf} />
  {:else if !("error" in widget)}
    <!-- Approved, its harvest queued: the banner gives way, the state stays grant-required until the harvest runs. -->
    {#if widget.state.status === "grant-required" && !denied && queued}
      <div class="banner queued" data-testid="grant-waiting" out:fade={{ duration: 150 }}>{t("home-widget-waiting-turn")}</div>
    {:else if widget.state.status === "grant-required" && !denied}
      <div class="banner" data-testid="grant-banner" out:fade={{ duration: 150 }}>
        <span
          >{#if widget.state.codeChanged}<strong data-testid="grant-code-changed">{t("home-widget-code-changed")}</strong>{" "}{/if}{widget.account.length === 0
            ? widget.web
              ? widget.public.length
                ? t("home-widget-reads-public-web", { public: widget.public.join(", ") })
                : t("home-widget-reads-web")
              : t("home-widget-reads-public", { public: widget.public.join(", ") })
            : widget.public.length
              ? t("home-widget-grant-public", { account: widget.account.join(", "), public: widget.public.join(", ") })
              : t("home-widget-grant-private", { account: widget.account.join(", ") })}</span
        >
        <!-- The two choices wrap together, never one alone. -->
        <span class="choices">
          <button onclick={allow}>{t(widget.account.length ? "home-widget-allow" : "home-widget-reads-allow")}</button>
          <button onclick={deny}>{t("home-deny")}</button>
        </span>
      </div>
    {/if}
    {#if widget.state.status === "error" && widget.invalidWorkflow}
      <p class="banner invalid appear" data-testid="workflow-invalid" title={widget.state.error} out:fade={{ duration: 150 }}>{widget.state.error}</p>
    {/if}
    {#if warning}<p class="warning">{warning}</p>{/if}
    {#if flux && managingFeeds}
      <div class="manage" out:fade={{ duration: 150 }}><FeedList feeds={flux.feeds} /></div>
    {/if}
    <div class="body" bind:this={body}>
      {#if connections?.empty}
        <div class="connect" data-testid="connections-empty">
          {#if connections.profile === null}
            <p>{t("home-connections-private")}</p>
          {:else}
            <p>{t(widget.id === "mails" ? "home-connections-mails-empty" : "home-connections-agenda-empty", { space: spaceName })}</p>
            <button data-testid="connections-connect" onclick={connect}>{t("home-connections-connect")}</button>
          {/if}
        </div>
      {:else if citySearch}
        <div class="connect city" in:fade={{ duration: 150 }}>
          <CitySearch focus={changingCity} chosen={(place) => ((changingCity = false), api.home.meteo.setPlace(place))} cancel={() => (changingCity = false)} />
        </div>
      {:else}
        <WidgetFrame
          {widget}
          data={widget.data ?? widget.example}
          size={size}
          state={{ status: widget.state.status, lastUpdate: widget.state.lastUpdate }}
        />
      {/if}
    </div>
  {:else if warning}
    <p class="warning">{warning}</p>
  {/if}
  <!-- svelte-ignore a11y_no_static_element_interactions -->
  <!-- « Votre journée » takes the room the home gives it: no manual size. -->
  {#if !journee}
    <div class="resize-handle" data-testid="resize-handle" title={t("home-widget-resize")} onpointerdown={(e) => ((menuOpen = false), beginGesture("resize", e))}></div>
  {/if}
</article>

<style>
  .widget {
    position: relative;
    display: flex;
    flex-direction: column;
    height: 100%;
    box-sizing: border-box;
    border: 1px solid var(--home-border);
    border-radius: var(--home-radius);
    background: var(--home-card);
    box-shadow: var(--float);
    overflow: hidden;
    color: var(--home-text);
  }
  /* « Votre journée » is glass on the aura, drawn by Ressac: no sheet, no card inside it. */
  .widget.tile { background: var(--glass); backdrop-filter: blur(24px); }
  .list .group { padding: 6px 10px 2px; font-size: 11px; font-weight: 600; letter-spacing: 0.06em; text-transform: uppercase; color: var(--home-text-muted); }
  .list [role="group"] { display: flex; flex-direction: column; }
  .check { display: inline-block; width: 16px; }
  /* Wraps instead of squeezing: the title keeps its width, a state that does not fit goes under it. The menu stays top right. */
  header { position: relative; display: flex; flex-wrap: wrap; align-items: center; gap: 4px 8px; padding: 8px 40px 8px 12px; cursor: grab; user-select: none; min-height: 20px; }
  h2 { margin: 0; min-width: 0; max-width: 100%; font: 650 14px/1.2 var(--font-display); letter-spacing: -0.01em; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
  /* As Réglages' pills (Settings.svelte). */
  .pill { --tone: var(--stopped); display: inline-block; min-width: 0; max-width: 100%; box-sizing: border-box; padding: 2px 8px; border: 0; border-radius: 10px; background: color-mix(in srgb, var(--tone) 14%, transparent); color: var(--home-text); font: 11px/1.35 var(--font-ui); white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
  .pill::before { content: ""; display: inline-block; width: 6px; height: 6px; margin-right: 6px; vertical-align: 1px; border-radius: 50%; background: var(--tone); }
  .pill[data-tone="warn"] { --tone: var(--in-progress); }
  button.pill { cursor: pointer; transition: transform var(--tap), background var(--tap); }
  button.pill:hover { background: color-mix(in srgb, var(--tone) 22%, transparent); }
  button.pill:active { transform: scale(0.97); }
  .appear { animation: ressac-rise var(--spring-d) var(--spring) backwards; }
  .badge { font-size: 11px; color: var(--home-accent); white-space: nowrap; overflow: hidden; text-overflow: ellipsis; min-width: 0; }
  .badge.muted { color: var(--home-text-muted); }
  .badge.lab { animation: ressac-rise var(--spring-d) var(--spring) backwards; }
  .unreadable, .warning { color: var(--in-error); }
  .unreadable { margin: 0; font-size: 12px; overflow: hidden; text-overflow: ellipsis; }
  .actions { position: absolute; top: 7px; right: 10px; }
  .menu { all: unset; width: 22px; height: 22px; display: grid; place-content: center; border-radius: 4px; color: var(--home-text-muted); cursor: pointer; }
  .menu:hover { background: var(--bg-hover); }
  .list { position: absolute; right: 0; top: 24px; z-index: 3; display: flex; flex-direction: column; min-width: 190px; padding: 4px; border-radius: 12px; border: 1px solid var(--glass-edge); background: var(--glass-dense); box-shadow: var(--modal-shadow); animation: ressac-drop var(--spring-d) var(--spring) backwards; }
  .list button { all: unset; padding: 6px 10px; border-radius: 8px; font-size: 13px; color: var(--home-text); cursor: pointer; }
  .list button:hover { background: var(--bg-hover); }
  .banner { display: flex; flex-wrap: wrap; align-items: center; gap: 8px; padding: 6px 12px; font-size: 12px; background: var(--bg-hover); }
  .banner.queued { color: var(--home-text-muted); animation: ressac-rise var(--spring-d) var(--spring) backwards; }
  /* An invalid workflow.json: wraps over three lines at most, the full text in the tooltip. */
  .banner.invalid { display: -webkit-box; -webkit-box-orient: vertical; -webkit-line-clamp: 3; overflow: hidden; margin: 0; overflow-wrap: anywhere; background: color-mix(in srgb, var(--in-progress) 14%, transparent); color: var(--home-text); }
  .banner .choices { display: inline-flex; gap: 8px; flex: none; }
  .banner button { padding: 3px 10px; border-radius: 8px; border: 1px solid var(--home-border); background: var(--glass-hi); color: var(--home-text); font-size: 12px; cursor: pointer; }
  .banner button:first-of-type { background: var(--home-accent); border-color: var(--home-accent); color: var(--accent-ink); }
  .warning { margin: 0; padding: 4px 12px; font-size: 12px; }
  .body { flex: 1; min-height: 0; display: flex; }
  .connect { flex: 1; display: flex; flex-direction: column; align-items: center; justify-content: center; gap: 10px; padding: 12px; text-align: center; font-size: 13px; color: var(--home-text-muted); animation: ressac-rise var(--spring-d) var(--spring) backwards; }
  .connect p { margin: 0; }
  .manage { padding: 4px 12px 10px; border-bottom: 1px solid var(--home-border); }
  .connect.city { align-items: stretch; justify-content: flex-start; text-align: left; overflow: auto; }
  .connect.city :global(.places) { position: static; width: auto; }
  .connect button { padding: 6px 14px; border-radius: 10px; border: 1px solid var(--home-border); background: var(--glass-hi); color: var(--home-text); font: 600 12.5px var(--font-ui); cursor: pointer; transition: transform var(--tap), background var(--tap); }
  .connect button:hover { background: var(--bg-active); }
  .connect button:active { transform: scale(0.97); }
  /* During a drag, the frame (in WidgetFrame) does not capture the mouse. */
  .gesture :global(browser) { pointer-events: none; }
  /* The handle only shows on card hover (the most sober look). */
  .resize-handle { position: absolute; right: 0; bottom: 0; width: 14px; height: 14px; cursor: nwse-resize; z-index: 2; opacity: 0;
    background: linear-gradient(135deg, transparent 50%, var(--home-text-muted) 50%, var(--home-text-muted) 60%, transparent 60%, transparent 75%, var(--home-text-muted) 75%, var(--home-text-muted) 85%, transparent 85%); }
  .widget:hover .resize-handle { opacity: 1; }
</style>
