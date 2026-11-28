<script lang="ts">
  import { fade } from "svelte/transition";
  import type { CalendarShown } from "../../shared/api";
  import { api, appState, currentWindow } from "../state.svelte";
  import { t } from "../i18n.svelte";
  import { GMAIL_SIGN_IN, profileLabel, readableProfiles } from "../home-profiles";
  import { OUTLOOK_SIGN_IN, type OutlookKind } from "../../../../packages/kernel/src/connections/outlook";
  import Icon from "./Icon.svelte";

  // Styles of groups, rows and buttons come from Settings.svelte. A calendar's address goes from its field to the chrome
  // and is never read back: the page lists names and hosts only (chrome/connections/store.ts).
  const c = api.settings.connections!;
  type Outlook = Array<{ kind: OutlookKind; address: string; signedOut: boolean; changed: boolean }> | null;
  type Gmail = { gmail: Array<{ address: string }> | null; signedOut: boolean; outlook: Outlook };

  let calendars = $state<CalendarShown[]>([]);
  let gmail = $state<Record<string, Gmail>>({});
  /** The built-in widgets on the home: « Afficher sur l'accueil » is offered for the others. */
  let onHome = $state<Set<string> | null>(null);
  let adding = $state<{ profile: string; name: string; url: string; help: boolean; error: string | null } | null>(null);
  /** A profile's last result line: `alert` for a refusal; `signIn`: the sign-in it offers. */
  let notice = $state<{ profile: string; text: string; alert: boolean; signIn?: string } | null>(null);
  let busy = $state(false);

  async function load() {
    const [list, state] = await Promise.all([c.calendars(), c.state()]);
    calendars = list;
    gmail = Object.fromEntries(state.map((s) => [s.id, { gmail: s.gmail, signedOut: s.signedOut, outlook: s.outlook }]));
  }
  const loadHome = () =>
    api.home.read().then(
      (r) => (onHome = new Set(r.widgets.filter((w) => !("hidden" in w && w.hidden)).map((w) => w.id))),
      () => {},
    );
  $effect(() => {
    void load();
    void loadHome();
    return api.home.onChange(() => void (load(), loadHome()));
  });

  // The open space's profile first, then the others; a private space's profile is never read, so never listed.
  const profiles = $derived.by(() => {
    const s = appState.value;
    if (!s) return [];
    const active = s.spaces.find((x) => x.id === currentWindow()?.activeSpace)?.profile;
    const ids = readableProfiles(s);
    return [...ids.filter((id) => id === active), ...ids.filter((id) => id !== active)];
  });
  const label = (profile: string) => (appState.value ? profileLabel(appState.value, profile, t) : profile);
  const spaceOf = (profile: string) =>
    appState.value?.spaces
      .filter((s) => s.profile === profile && !s.private)
      .map((s) => s.name)
      .join(", ") || profile;

  /** Runs one action, the buttons waiting meanwhile. */
  async function act(f: () => Promise<void>) {
    if (busy) return;
    busy = true;
    try {
      await f();
    } finally {
      busy = false;
    }
  }
  const ERRORS = { address: "settings-connections-error-address", unreachable: "settings-connections-error-unreachable", "not-calendar": "settings-connections-error-not-calendar", primary: "settings-connections-error-primary" } as const;

  function startAdd(profile: string) {
    notice = null;
    adding = { profile, name: "", url: "", help: false, error: null };
  }
  const commitAdd = () =>
    act(async () => {
      const d = adding;
      if (!d || !d.url.trim()) return;
      d.error = null;
      const r = await c.addCalendar(d.profile, d.name, d.url);
      if ("error" in r) return void (d.error = ERRORS[r.error]);
      // The address leaves the page with its draft.
      if (adding === d) adding = null;
      notice = { profile: d.profile, text: r.events === null ? t("settings-connections-calendar-added") : t("settings-connections-calendar-found", { count: r.events }), alert: false };
      await load();
    });
  const removeCalendar = (cal: CalendarShown) =>
    act(async () => {
      notice = null;
      await c.removeCalendar(cal.id, cal.profile);
      await load();
    });
  const detect = (profile: string) =>
    act(async () => {
      notice = null;
      const r = await c.detectGmail(profile);
      // Gmail not answering is not a sign-out: the accounts shown stay, with a neutral line.
      if (r.gmail || r.signedOut) gmail = { ...gmail, [profile]: { ...r, outlook: gmail[profile]?.outlook ?? null } };
      if (!r.gmail)
        notice = { profile, text: r.signedOut ? t("settings-connections-gmail-signed-out", { space: spaceOf(profile) }) : t("settings-connections-gmail-unreachable"), alert: r.signedOut, signIn: r.signedOut ? GMAIL_SIGN_IN : undefined };
    });
  const detectOutlook = (profile: string) =>
    act(async () => {
      notice = null;
      const r = await c.detectOutlook(profile);
      await load();
      // Signed out and not answering read the same here: the personal sign-in is offered.
      if (!r.outlook) notice = { profile, text: t("settings-connections-outlook-none", { space: spaceOf(profile) }), alert: false, signIn: OUTLOOK_SIGN_IN.perso };
    });
  const forgetOutlook = (profile: string, kind: OutlookKind) =>
    act(async () => {
      notice = null;
      await c.forgetOutlook(profile, kind);
      await load();
    });
  const forget = (profile: string) =>
    act(async () => {
      notice = null;
      await c.forgetGmail(profile);
      await load();
    });
  const show = (kind: "agenda" | "mails") => act(() => c.showOnHome(kind));
  /** A space that shows this profile, never a private one: a sign-in opens there, in its session. */
  const spaceIdOf = (profile: string) => appState.value?.spaces.find((s) => s.profile === profile && !s.private)?.id;
  function signIn(profile: string, url: string) {
    const spaceId = spaceIdOf(profile);
    if (!spaceId) return;
    api.dispatch({ type: "openTab", windowId: api.windowId, url, spaceId, activate: true, agentReached: false });
    // Shown: Réglages may be open in another space.
    api.dispatch({ type: "activateSpace", windowId: api.windowId, id: spaceId });
  }

  /** Agenda or Mails has a connection somewhere but no widget on the home. */
  const missing = $derived(
    onHome
      ? (["agenda", "mails"] as const).filter((k) => !onHome!.has(k) && (k === "agenda" ? calendars.length > 0 : Object.values(gmail).some((g) => g.gmail || g.outlook)))
      : [],
  );

  /** Enter adds, Escape cancels, from any field of the form. */
  function keys(e: KeyboardEvent) {
    if (e.key === "Escape") {
      e.preventDefault();
      adding = null;
    } else if (e.key === "Enter" && !(e.target instanceof HTMLButtonElement)) {
      e.preventDefault();
      void commitAdd();
    }
  }
  const focusFirst = (node: HTMLElement) => void (node.querySelector("input") as HTMLElement | null)?.focus();
</script>

<section data-testid="settings-connections" aria-label={t("settings-section-connections")}>
  <div class="head"><h3>{t("settings-section-connections")}</h3></div>
  <p class="intro">{t("settings-connections-intro")}</p>

  {#if missing.length}
    <div class="group" out:fade={{ duration: 150 }}>
      {#each missing as kind (kind)}
        <div class="row appear" data-testid="connections-missing-{kind}" out:fade={{ duration: 150 }}>
          <div class="grow"><b>{t(`settings-connections-${kind}`)}</b><span class="muted">{t("settings-connections-not-on-home")}</span></div>
          <button data-testid="connections-show-{kind}" disabled={busy} onclick={() => show(kind)}>{t("settings-connections-show-on-home")}</button>
        </div>
      {/each}
    </div>
  {/if}

  {#each profiles as profile (profile)}
    {@const mine = calendars.filter((x) => x.profile === profile)}
    {@const g = gmail[profile]?.gmail}
    <h4 class="group-title">{label(profile)}</h4>
    <div class="group" data-testid="connections-profile" data-profile={profile}>
      {#each mine as cal (cal.id)}
        <div class="row appear" data-testid="connections-calendar" out:fade={{ duration: 150 }}>
          <div class="grow"><b>{cal.name}</b><span class="muted">{cal.host}</span></div>
          <button class="link danger" data-testid="connections-calendar-remove" disabled={busy} onclick={() => removeCalendar(cal)}>{t("settings-connections-remove")}</button>
        </div>
      {/each}
      {#if g}
        <div class="row appear" data-testid="connections-gmail" out:fade={{ duration: 150 }}>
          <div class="grow"><b>Gmail</b><span class="muted">{g.map((a) => a.address).join(", ")}</span></div>
          <button class="link danger" data-testid="connections-gmail-remove" disabled={busy} onclick={() => forget(profile)}>{t("settings-connections-remove")}</button>
        </div>
      {/if}
      {#each gmail[profile]?.outlook ?? [] as a (a.kind)}
        <div class="row appear" data-testid="connections-outlook" data-kind={a.kind} out:fade={{ duration: 150 }}>
          <div class="grow">
            <b>Outlook</b><span class="muted">{a.address || t(`settings-connections-outlook-${a.kind}`)}</span>
            {#if a.kind === "pro"}<span class="muted">{t("settings-connections-outlook-pro-untried")}</span>{/if}
          </div>
          {#if a.signedOut && spaceIdOf(profile)}
            <button data-testid="connections-outlook-sign-in" onclick={() => signIn(profile, OUTLOOK_SIGN_IN[a.kind])}>{t("settings-connections-gmail-sign-in")}</button>
          {/if}
          <button class="link danger" data-testid="connections-outlook-remove" disabled={busy} onclick={() => forgetOutlook(profile, a.kind)}>{t("settings-connections-remove")}</button>
        </div>
        {#if a.changed}
          <p class="row notice alert appear" role="status" data-testid="connections-outlook-changed" out:fade={{ duration: 150 }}>{t("settings-connections-outlook-changed")}</p>
        {/if}
      {/each}
      {#if adding?.profile === profile}
        {@const d = adding}
        <!-- svelte-ignore a11y_no_static_element_interactions: Enter adds and Escape cancels from any of its fields -->
        <div class="editor" data-testid="connections-calendar-form" onkeydown={keys} use:focusFirst out:fade={{ duration: 150 }}>
          <h4>{t("settings-connections-calendar-add")}</h4>
          <label class="field"><span>{t("settings-connections-calendar-address")}</span><input data-testid="connections-calendar-url" type="password" bind:value={d.url} autocomplete="off" spellcheck="false" /></label>
          <label class="field"><span>{t("settings-connections-calendar-name")}</span><input data-testid="connections-calendar-name" bind:value={d.name} autocomplete="off" /></label>
          <button class="link help" aria-expanded={d.help} data-testid="connections-calendar-help" onclick={() => (d.help = !d.help)}>{t("settings-connections-calendar-help")}</button>
          {#if d.help}
            <ul class="where" data-testid="connections-calendar-where" out:fade={{ duration: 150 }}>
              <li>{t("settings-connections-help-google")}</li>
              <li>{t("settings-connections-help-outlook")}</li>
              <li>{t("settings-connections-help-icloud")}</li>
            </ul>
          {/if}
          {#if d.error}<p class="alert" role="alert" data-testid="connections-calendar-error">{t(d.error)}</p>{/if}
          <div class="buttons">
            <button data-testid="connections-calendar-cancel" onclick={() => (adding = null)}>{t("settings-connections-cancel")}</button>
            <button class="primary" data-testid="connections-calendar-save" disabled={busy || !d.url.trim()} onclick={commitAdd}>{t("settings-connections-save")}</button>
          </div>
        </div>
      {/if}
      {#if notice?.profile === profile}
        <p class="row notice appear" class:alert={notice.alert} role={notice.alert ? "alert" : "status"} data-testid="connections-notice" out:fade={{ duration: 150 }}>{notice.text}</p>
      {:else if g && gmail[profile]?.signedOut}
        <p class="row notice alert" role="status" data-testid="connections-signed-out">{t("settings-connections-gmail-signed-out", { space: spaceOf(profile) })}</p>
      {/if}
      {#if (notice?.profile === profile && notice.signIn) || (notice?.profile !== profile && g && gmail[profile]?.signedOut)}
        {#if spaceIdOf(profile)}
          <div class="row appear" out:fade={{ duration: 150 }}>
            <button data-testid={notice?.profile === profile && notice.signIn === OUTLOOK_SIGN_IN.perso ? "connections-outlook-none-sign-in" : "connections-gmail-sign-in"} onclick={() => signIn(profile, notice?.profile === profile && notice.signIn ? notice.signIn : GMAIL_SIGN_IN)}>{t("settings-connections-gmail-sign-in")}</button>
          </div>
        {/if}
      {/if}
      <div class="row actions">
        <button data-testid="connections-calendar-add" disabled={busy || adding?.profile === profile} onclick={() => startAdd(profile)}><Icon name="plus" size={14} />{t("settings-connections-calendar-add")}</button>
        <button data-testid="connections-gmail-add" disabled={busy} onclick={() => detect(profile)}><Icon name="plus" size={14} />{t("settings-connections-gmail-add")}</button>
        <button data-testid="connections-outlook-add" disabled={busy} onclick={() => detectOutlook(profile)}><Icon name="plus" size={14} />{t("settings-connections-outlook-add")}</button>
      </div>
    </div>
  {/each}
</section>

<style>
  .head { margin: 0 0 10px; }
  .head h3 { margin: 0; font: 600 20px/1.2 var(--font-display); letter-spacing: -0.015em; }
  .actions { flex-wrap: wrap; gap: 8px; }
  .actions button { display: inline-flex; align-items: center; gap: 6px; }
  .notice { font-size: 12px; }
  .link { border: 0 !important; background: none !important; padding: 2px 4px !important; color: var(--text-muted) !important; font-weight: 500 !important; text-decoration: underline; text-underline-offset: 2px; }
  .link.danger { color: var(--in-error) !important; }
  .help { justify-self: start; }
  .where { margin: -4px 0 0; padding: 0 0 0 18px; display: grid; gap: 4px; color: var(--text-muted); font-size: 12px; line-height: 1.45; }
  .editor { display: grid; gap: 12px; padding: 16px 20px 18px; background: color-mix(in srgb, var(--sheet) 70%, transparent); animation: ressac-drop var(--spring-d) var(--spring) backwards; }
  .editor h4 { margin: 0; font: 600 13.5px/1.3 var(--font-display); }
  .field { display: grid; gap: 5px; min-width: 0; }
  .field > span:first-child { font-size: 12px; font-weight: 500; color: var(--text-muted); }
  .field input { width: 100%; }
</style>
