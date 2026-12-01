<script lang="ts">
  import type { ShownWidget } from "../shared/api";
  import { JOURNEE_ID } from "../shared/journee";
  import type { FreePlacement } from "../../../packages/kernel/src/home/schemas";
  import { fade, fly } from "svelte/transition";
  import { backOut } from "svelte/easing";
  import { aiOn, api, currentWindow } from "./state.svelte";
  import { showSection } from "./components/settings-section.svelte";
  import { t } from "./i18n.svelte";
  import { createPending } from "./pending";
  import { onNewDay } from "./journee/view";
  import AccountGrantCard from "./components/AccountGrantCard.svelte";
  import FeedAdd from "./components/FeedAdd.svelte";
  import HomeWidget from "./HomeWidget.svelte";
  import Icon from "./components/Icon.svelte";
  import { moveFree, freeGuides, FREE_WIDTH, resizeFree, freeSizes, fillTile, unfillTile } from "./free-grid";

  /** How long an action may leave the page unchanged before a warning shows (widget service missing…). */
  const NO_EFFECT_DELAY_MS = 6000;
  // An unreadable widget has no declared sizes: it may take whatever room it wants.
  const FREE_SIZES = { min: { w: 1, h: 1 }, max: { w: FREE_WIDTH, h: 1000 } };

  /**
   * A card shown again (« Afficher sur l'accueil ») or added rises in on the spring's duration (--spring-d, shortened
   * under reduced motion); local, so the cards of the page's first render do not. The exit fades (DESIGN.md).
   * shortcut: backOut stands in for theme.css's linear() spring curve (a JS easing is needed here), share it if more cards move.
   */
  const rise = (node: Element) => fly(node, { y: 8, duration: parseFloat(getComputedStyle(node).getPropertyValue("--spring-d")) || 460, easing: backOut });

  // Replaced as a whole on each read: no deep proxy (the data goes to the frames as is).
  let widgets = $state.raw<ShownWidget[]>([]);
  // Hidden widgets stay in the list (the tile's detail mounts them) but never on the grid: their placement is a dummy.
  const shown = $derived(widgets.filter((w) => !("hidden" in w && w.hidden)));
  /** Some widget was written before the style kit and « Plus tard » was never chosen: the « nouveau style » card shows. */
  let migrationOffer = $state(false);
  /** The first read is done: the empty screen does not flash before it. */
  let onLoaded = $state(false);
  /** AI off: how many widgets the home leaves out because they need AI. */
  let aiNeeded = $state(0);
  // Overlapping reads (burst of changes): only the last one counts.
  let last = 0;
  function load() {
    const n = ++last;
    api.home.read().then(
      ({ widgets: reads, migrationDismissed, aiNeeded: needed }) => {
        if (n !== last) return;
        widgets = reads;
        aiNeeded = needed ?? 0;
        migrationOffer = !migrationDismissed && reads.some((w) => "oldStyle" in w && w.oldStyle);
        onLoaded = true;
        checkPending();
      },
      () => {},
    );
  }
  // Agenda and Mails show the open space's login profile: a switch of space reads the home again.
  const space = $derived(currentWindow()?.activeSpace);
  // AI off too: the host reads Ressac's own widgets without the kernel. A switch of mode reads the home again.
  $effect(() => {
    void aiOn();
    void space;
    load();
    return api.home.onChange(load);
  });
  // « Votre journée » is the host's day at each read: past midnight (home left open, Mac waking) it reads again.
  $effect(() => onNewDay(load));

  /** Widgets whose harvest request waits for its lane (a long harvest already running). */
  let waiting = $state.raw<string[]>([]);
  $effect(() => {
    if (!aiOn()) return;
    const follow = (e: { waiting: string[] }) => ((waiting = e.waiting), checkPending());
    // The snapshot never overwrites a newer feed event, nor lands after the teardown.
    let fed = false, stale = false;
    api.workflow.live().then((e) => !stale && !fed && follow(e), () => {});
    const off = api.workflow.onLive((e) => ((fed = true), follow(e)));
    return () => ((stale = true), off(), (waiting = []));
  });

  let warnings = $state<Record<string, string>>({});
  const signature = (id: string) => {
    const w = widgets.find((x) => x.id === id);
    return !w ? "absent" : "error" in w ? `illisible:${w.error}` : JSON.stringify([w.state, w.data !== null]);
  };
  const pending = createPending({
    delayMs: NO_EFFECT_DELAY_MS,
    signature,
    queued: (id) => waiting.includes(id),
    warn: (id) => (warnings = { ...warnings, [id]: t("home-no-effect") }),
    clear: (id) => {
      if (!(id in warnings)) return;
      const { [id]: _, ...rest } = warnings;
      warnings = rest;
    },
  });
  const checkPending = () => pending.check();
  function act(id: string, action: () => void) {
    action();
    pending.start(id);
  }
  $effect(() => () => pending.dispose());

  /** Widgets whose read with the user's account was refused, during this page session. */
  let refuses = $state<Record<string, true>>({});
  let toRemove = $state<ShownWidget | null>(null);
  let grantFor = $state<Extract<ShownWidget, { account: string[] }> | null>(null);
  const name = (w: ShownWidget) => ("name" in w ? w.name : w.id);

  /** « Ajouter Votre journée » is offered while the home has no tile (its folder, even unreadable, counts). */
  const tileLess = $derived(!widgets.some((w) => w.id === JOURNEE_ID));
  let homeMenu = $state(false);
  function addJournee() {
    homeMenu = false;
    api.home.journee.add();
  }
  /**
   * Ressac's own widgets offered by the menu: Météo while not on this home (hidden under the tile counts as there),
   * Agenda and Mails while not on the grid (« Ajouter » shows a hidden one).
   */
  const builtinsLess = $derived([
    ...(widgets.some((w) => w.id === "meteo-ressac") ? [] : (["meteo-ressac"] as const)),
    ...(["agenda", "mails"] as const).filter((k) => !shown.some((w) => w.id === k)),
  ]);
  const ADD_LABEL = { "meteo-ressac": "home-add-meteo", agenda: "home-connections-add-agenda", mails: "home-connections-add-mails" } as const;
  function addBuiltin(id: (typeof builtinsLess)[number]) {
    homeMenu = false;
    api.home.addBuiltin(id);
  }
  /** « Ajouter un flux »: its dialog, closed once a feed is added or on Échap. */
  let addingFeed = $state(false);
  function openAgentSettings() {
    showSection("agent");
    api.dispatch({ type: "openSettings", windowId: api.windowId });
  }

  // Drag and resize: a live free preview, then the layout sent on release.
  let widthPx = $state(0);
  // `start` is the saved layout, `shown` the one on screen (fillTile's): the gesture runs on the latter, 1:1 under the pointer.
  let gesture: { id: string; mode: "move" | "resize"; x0: number; y0: number; start: FreePlacement[]; shown: FreePlacement[]; tileH: number; p0: FreePlacement; sizes: { min: { w: number; h: number }; max: { w: number; h: number } } } | null =
    null;
  let inGesture = $state(false);
  let preview = $state.raw<FreePlacement[] | null>(null);
  let shownPreview = $state.raw<FreePlacement[] | null>(null);
  let guides = $state.raw<{ x: number[]; y: number[] }>({ x: [], y: [] });
  // « Votre journée » never scrolls inside: it takes the full width and at least the room left below its top, grows with its
  // content, and the widgets under or beside it move below it (the home page scrolls instead).
  let grid = $state<HTMLElement>();
  let innerHeight = $state(0);
  // The grid's top in the page, measured again whenever what is above it (a banner) changes the home's size.
  let gridTop = $state(0);
  $effect(() => {
    const g = grid;
    const home = g?.parentElement;
    if (!g || !home) return;
    const observer = new ResizeObserver(() => (gridTop = g.getBoundingClientRect().top + scrollY));
    observer.observe(home);
    return () => observer.disconnect();
  });
  let tileContent = $state(0);
  function measureTile(node: HTMLElement) {
    const observer = new ResizeObserver(() => (tileContent = node.offsetHeight));
    observer.observe(node, { box: "border-box" });
    return () => observer.disconnect();
  }
  const saved = $derived(shown.map((w) => w.placement));
  const tileAt = $derived(saved.find((p) => p.id === JOURNEE_ID));
  // The room the window shows below the tile's top, the home's bottom padding (16 px) kept. A tile with a day to show
  // takes it (`data-full`, CSS below); a short one keeps its content's height. Measured, that height places the rest.
  const tileMin = $derived(tileAt && gridTop ? Math.max(tileAt.h, innerHeight - gridTop - tileAt.y - 16) : 0);
  const tileH = $derived(tileContent || tileMin);
  const filled = $derived(tileAt ? fillTile(saved, JOURNEE_ID, tileH) : saved);
  const placements = $derived(new Map((shownPreview ?? filled).map((p) => [p.id, p])));
  // Widgets slide when the tile grows, not into their first place: the transition waits for the tile's first measure.
  let settled = $state(false);
  $effect(() => {
    if (settled || !grid || (tileAt && (!tileContent || !gridTop))) return;
    void grid.offsetHeight; // the first places are laid out before the transition exists
    settled = true;
  });
  const height = $derived(Math.max(0, ...[...placements.values()].map((p) => p.y + p.h)));

  function beginGesture(w: ShownWidget, mode: "move" | "resize", e: PointerEvent) {
    if (e.button !== 0) return;
    e.preventDefault();
    const start = saved;
    const p0 = filled.find((p) => p.id === w.id);
    if (!p0) return;
    gesture = {
      id: w.id,
      mode,
      x0: e.clientX,
      y0: e.clientY,
      start: start,
      shown: filled,
      tileH,
      p0,
      sizes: "sizes" in w ? { min: freeSizes(w.sizes.min), max: freeSizes(w.sizes.max) } : FREE_SIZES,
    };
    inGesture = true;
    preview = start;
    shownPreview = filled;
    guides = { x: [], y: [] };
  }
  function move(e: PointerEvent) {
    const g = gesture;
    if (!g) return;
    // Thousandths of the width for x/w, pixels for y/h.
    // The tile is always full width: moving it sideways would only write an x nobody sees.
    const dx = widthPx > 0 && g.id !== JOURNEE_ID ? ((e.clientX - g.x0) / widthPx) * FREE_WIDTH : 0;
    const dy = e.clientY - g.y0;
    const others = g.shown.filter((q) => q.id !== g.id);
    const p = g.mode === "move"
      ? moveFree({ p: g.p0, x: g.p0.x + dx, y: g.p0.y + dy, others: others, widthPx: widthPx })
      : resizeFree({ p: g.p0, w: g.p0.w + dx, h: g.p0.h + dy, min: g.sizes.min, max: g.sizes.max, others: others });
    shownPreview = g.shown.map((q) => (q.id === g.id ? p : q));
    preview = unfillTile(g.start, JOURNEE_ID, g.tileH, p);
    guides = freeGuides({ p, others: others, widthPx: widthPx });
  }
  function finish(cancelled: boolean) {
    if (!gesture) return;
    const { start } = gesture;
    const final = preview;
    gesture = null;
    inGesture = false;
    preview = null;
    shownPreview = null;
    guides = { x: [], y: [] };
    if (cancelled || !final) return;
    const change = final.some((p, i) => {
      const a = start[i]!;
      return p.x !== a.x || p.y !== a.y || p.w !== a.w || p.h !== a.h;
    });
    if (!change) return;
    // Immediately on screen; the folder watch will confirm.
    const byId = new Map(final.map((p) => [p.id, p]));
    widgets = widgets.map((w) => ({ ...w, placement: byId.get(w.id) ?? w.placement }));
    api.home.place(final);
  }
</script>

<svelte:window bind:innerHeight onpointermove={move} onpointerup={() => finish(false)} onpointercancel={() => finish(true)} />

{#snippet card(widget: ShownWidget, p: FreePlacement)}
          <HomeWidget
            {widget}
            {widgets}
            placement={p}
            gesture={inGesture}
            warning={warnings[widget.id] ?? null}
            denied={!!refuses[widget.id]}
            queued={waiting.includes(widget.id)}
            start={(mode, e) => beginGesture(widget, mode, e)}
            remove={() => (toRemove = widget)}
            allow={() => {
              if (!("account" in widget)) return;
              if (widget.account.length) return void (grantFor = widget);
              // No account: no card, the approval covers exactly what the banner showed.
              const { id, public: publics, web } = widget;
              const { [id]: _, ...rest } = refuses;
              refuses = rest;
              act(id, () =>
                api.home.approveReads({ id, public: [...publics], web }).then((r) => {
                  if (r.ok) return;
                  pending.drop(id);
                  warnings = { ...warnings, [id]: t("home-grant-not-saved", { error: r.error }) };
                  load();
                }),
              );
            }}
            deny={() => {
              // No wait: after a refusal, the kernel rewrites the same « accord-requis » state, so nothing would change on screen.
              refuses = { ...refuses, [widget.id]: true };
              api.home.denyGrant(widget.id);
            }}
            harvest={() => act(widget.id, () => api.home.harvest(widget.id))}
            harvestOf={(id) => act(id, () => api.home.harvest(id))}
            removeOf={(id) => (toRemove = widgets.find((w) => w.id === id) ?? null)}
            viewWorkflow={() => "name" in widget && api.dispatch({ type: "openWorkflow", windowId: api.windowId, id: widget.id, name: widget.name })}
          />
{/snippet}

<section class="home" data-testid="home">
  {#if shown.length}
    {#if migrationOffer}
      <div class="migration" data-testid="home-migration" in:rise out:fade={{ duration: 150 }}>
        <p>{t("home-migration-text")}</p>
        <button class="main" data-testid="home-migration-ask" onclick={() => api.home.migrate()}>{t("home-migration-ask")}</button>
        <button data-testid="home-migration-later" onclick={() => ((migrationOffer = false), api.home.dismissMigration())}>{t("home-migration-later")}</button>
      </div>
    {/if}
    <!-- Always there: « Ajouter un flux » is always offered. -->
    <div class="toolbar">
      <button class="menu" aria-label={t("home-options")} title={t("home-options")} data-testid="home-options" onclick={() => (homeMenu = !homeMenu)}>
        <Icon name="options" size={14} />
      </button>
      {#if homeMenu}
        <div class="list" role="menu" out:fade={{ duration: 150 }}>
          {#if tileLess}
            <button role="menuitem" data-testid="journee-add" onclick={addJournee}>{t("home-journee-add")}</button>
          {/if}
          {#each builtinsLess as id (id)}
            <button role="menuitem" data-testid="home-add-{id}" onclick={() => addBuiltin(id)}>{t(ADD_LABEL[id])}</button>
          {/each}
          <button role="menuitem" data-testid="home-add-flux" onclick={() => ((homeMenu = false), (addingFeed = true))}>{t("home-feed-add")}</button>
        </div>
      {/if}
    </div>
    <div class="grid" class:gesture={inGesture} class:settled bind:this={grid} bind:clientWidth={widthPx} style:height="{height}px">
      {#each shown as widget (widget.id)}
        {@const p = placements.get(widget.id) ?? widget.placement}
        {@const fills = widget.id === JOURNEE_ID}
        <!-- The tile's height is its content's, at least tileMin for a full day: measured, it places the widgets below it. One element for
             both kinds: a nested block would keep the card's local rise from playing. -->
        <div
          class="case"
          class:fills
          in:rise
          out:fade={{ duration: 150 }}
          style:left="{p.x / 10}%"
          style:top="{p.y}px"
          style:width="{p.w / 10}%"
          style:height={fills ? undefined : `${p.h}px`}
          style:--fill={fills ? `${tileMin}px` : undefined}
          {@attach fills && measureTile}
        >
          {@render card(widget, p)}
        </div>
      {/each}
      {#each guides.x as x (x)}
        <div class="guide guide-x" data-testid="guide-x" style:left="{x}px"></div>
      {/each}
      {#each guides.y as y (y)}
        <div class="guide guide-y" data-testid="guide-y" style:top="{y}px"></div>
      {/each}
    </div>
    {#if !aiOn() && aiNeeded > 0}
      <p class="ai-needed" data-testid="home-ai-needed" in:rise out:fade={{ duration: 150 }}>
        {t("home-ai-needed", { n: aiNeeded })}
        <button data-testid="home-ai-needed-open" onclick={openAgentSettings}>{t("home-ai-needed-open")}</button>
      </p>
    {/if}
  {:else if onLoaded}
    <div class="empty" data-testid="home-empty">
      <p>{t("home-empty")}</p>
      <button data-testid="journee-add" onclick={addJournee}>{t("home-journee-add")}</button>
      {#each builtinsLess as id (id)}
        <button data-testid="home-add-{id}" onclick={() => addBuiltin(id)}>{t(ADD_LABEL[id])}</button>
      {/each}
      <button data-testid="home-add-flux" onclick={() => (addingFeed = true)}>{t("home-feed-add")}</button>
    </div>
  {/if}
</section>

{#if grantFor}
  {@const target = grantFor}
  <AccountGrantCard
    subject="widget"
    profilesForGrant={api.home.profilesForGrant}
    name={target.name}
    domains={target.account}
    public={target.public}
    close={() => (grantFor = null)}
    allow={(profile) => {
      // {@const} is re-read: after accordPour = null, cible is null. The grant covers exactly what was shown.
      const { id, account: account, public: publics } = target;
      grantFor = null;
      const { [id]: _, ...rest } = refuses;
      refuses = rest;
      act(id, () =>
        api.home.grant({ id, profile: profile, account: [...account], public: [...publics] }).then(
          (r) => {
            if (r.ok) return;
            // Refused (the request changed meanwhile…): nothing is granted, the banner shows the new request.
            pending.drop(id);
            warnings = { ...warnings, [id]: t("home-grant-not-saved", { error: r.error }) };
            load();
          },
          () => {},
        ),
      );
    }}
  />
{/if}

{#if addingFeed}
  <!-- svelte-ignore a11y_no_static_element_interactions -->
  <div class="veil" out:fade={{ duration: 150 }} onkeydown={(e) => e.key === "Escape" && !e.defaultPrevented && (e.preventDefault(), (addingFeed = false))}>
    <div class="confirmation feed" role="dialog" aria-modal="true" aria-labelledby="feed-dialog-title" data-testid="feed-dialog">
      <p id="feed-dialog-title" class="title">{t("home-feed-add")}</p>
      <FeedAdd focus feeds={widgets.find((w) => "flux" in w)?.flux?.feeds} added={() => (addingFeed = false)} />
      <div class="buttons">
        <button onclick={() => (addingFeed = false)}>{t("home-cancel")}</button>
      </div>
    </div>
  </div>
{/if}

{#if toRemove}
  {@const target = toRemove}
  <div class="veil">
    <div class="confirmation" role="alertdialog" aria-modal="true" data-testid="removal-confirmation">
      <p>{t("home-remove-confirm", { name: name(target) })}</p>
      <div class="buttons">
        <button onclick={() => (toRemove = null)}>{t("home-cancel")}</button>
        <button
          class="main"
          onclick={() => {
            const id = target.id; // {@const} is re-read: after aRetirer = null, cible is null
            toRemove = null;
            widgets = widgets.filter((w) => w.id !== id);
            api.home.remove(id);
          }}>{t("home-remove")}</button
        >
      </div>
    </div>
  </div>
{/if}

<style>
  /* The home's variables, Aura's: the home sits on the aura, its widgets on sheets the aura shows through. */
  .home {
    --home-bg: transparent;
    --home-card: color-mix(in oklab, var(--sheet) 72%, transparent);
    --home-text: var(--text);
    --home-text-muted: var(--text-muted);
    --home-accent: var(--accent);
    --home-border: var(--glass-edge);
    --home-radius: 16px;
    --home-spacing: 12px;
    --home-font: inherit;
    position: relative;
    box-sizing: border-box;
    width: 100%;
    margin: 0;
    padding: 16px;
    background: var(--home-bg);
    color: var(--home-text);
    font-family: var(--home-font);
  }
  /* Free placement: left/width in thousandths of the width, top/height in pixels. */
  .grid { position: relative; }
  .case { position: absolute; padding: calc(var(--home-spacing) / 2); box-sizing: border-box; }
  /* « Votre journée »: as tall as its content, at least its min-height; the widgets it pushes down slide (not during a gesture). */
  .case.fills { display: flex; flex-direction: column; }
  .case.fills:has(:global([data-full])) { min-height: var(--fill); }
  .case.fills > :global(*) { flex: 1 0 auto; height: auto; }
  .grid.settled:not(.gesture) .case { transition: top var(--spring-d) var(--spring); }
  .grid.gesture { user-select: none; }
  .guide { position: absolute; z-index: 4; pointer-events: none; background: var(--home-accent); opacity: 0.6; }
  .guide-x { top: 0; bottom: 0; width: 1px; }
  .guide-y { left: 0; right: 0; height: 1px; }
  .empty { margin: 24px 0; display: flex; flex-direction: column; align-items: center; gap: 12px; font-size: 13px; color: var(--home-text-muted); }
  .empty p { margin: 0; }
  .ai-needed { display: flex; align-items: center; justify-content: center; gap: 8px; margin: 8px 0 0; font-size: 12px; color: var(--home-text-muted); }
  .ai-needed button { all: unset; padding: 2px 8px; border-radius: 8px; color: var(--home-accent); cursor: pointer; transition: background var(--tap), transform var(--tap); }
  .ai-needed button:hover { background: var(--bg-hover); }
  .ai-needed button:active { transform: scale(0.97); }
  .ai-needed button:focus-visible { outline: 2px solid var(--home-accent); outline-offset: 1px; }
  .empty button { padding: 7px 14px; border-radius: 10px; border: 1px solid var(--border); background: var(--glass-hi); color: var(--home-text); font: 600 12.5px var(--font-ui); cursor: pointer; transition: transform var(--tap), background var(--tap); }
  .empty button:hover { background: var(--bg-active); }
  .empty button:active { transform: scale(0.97); }
  /* Below the toolbar's 22 px (it sits in the home's top padding), at the cases' inset. */
  .migration { display: flex; align-items: center; gap: 8px; margin: 8px calc(var(--home-spacing) / 2) var(--home-spacing); padding: 10px 12px 10px 16px; border-radius: var(--home-radius); border: 1px solid var(--home-border); background: var(--home-card); font-size: 13px; color: var(--home-text-muted); }
  .migration p { margin: 0 auto 0 0; }
  .migration button { padding: 6px 12px; border-radius: 10px; border: 1px solid var(--border); background: var(--glass-hi); color: var(--home-text); font: 600 12.5px var(--font-ui); cursor: pointer; transition: transform var(--tap), background var(--tap); }
  .migration button:not(.main):hover { background: var(--bg-active); }
  .migration button:active { transform: scale(0.97); }
  .migration .main { background: var(--accent); border-color: var(--accent); color: var(--accent-ink); }
  /* In the home's top padding, above the cases' own: it takes no row, the grid does not move when it goes. */
  .toolbar { position: absolute; top: 0; right: calc(16px + var(--home-spacing) / 2); z-index: 5; }
  .toolbar .menu { all: unset; width: 22px; height: 22px; display: grid; place-content: center; border-radius: 4px; color: var(--home-text-muted); cursor: pointer; }
  .toolbar .menu:hover { background: var(--bg-hover); }
  .toolbar .list { position: absolute; right: 0; top: 24px; z-index: 5; display: flex; flex-direction: column; min-width: 190px; padding: 4px; border-radius: 12px; border: 1px solid var(--glass-edge); background: var(--glass-dense); box-shadow: var(--modal-shadow); animation: ressac-drop var(--spring-d) var(--spring) backwards; }
  .toolbar .list button { all: unset; padding: 6px 10px; border-radius: 8px; font-size: 13px; color: var(--home-text); cursor: pointer; }
  .toolbar .list button:hover { background: var(--bg-hover); }
  .veil { position: fixed; inset: 0; display: grid; place-content: center; background: var(--veil); backdrop-filter: blur(6px); z-index: 10; }
  .confirmation { max-width: 420px; padding: 18px 20px; border-radius: 16px; background: var(--glass-dense); border: 1px solid var(--glass-edge); box-shadow: var(--modal-shadow); color: var(--text); animation: ressac-drop var(--spring-d) var(--spring) backwards; }
  .confirmation p { margin: 0 0 14px; }
  .confirmation.feed { width: min(420px, calc(100vw - 32px)); box-sizing: border-box; display: flex; flex-direction: column; gap: 12px; }
  .confirmation.feed .title { margin: 0; font: 600 15px var(--font-display); }
  .buttons { display: flex; justify-content: flex-end; gap: 8px; }
  .buttons button { padding: 7px 14px; border-radius: 10px; border: 1px solid var(--border); background: var(--glass-hi); color: var(--text); font: 600 12.5px var(--font-ui); transition: transform var(--tap); }
  .buttons button:active { transform: scale(0.97); }
  .buttons .main { background: var(--accent); border-color: var(--accent); color: var(--accent-ink); }
</style>
