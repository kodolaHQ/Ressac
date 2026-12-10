<script lang="ts">
  import { fade } from "svelte/transition";
  import type { SyncDevice, SyncStatus } from "../../shared/sync";
  import { api, appState } from "../state.svelte";
  import { t } from "../i18n.svelte";
  import SettingsRow from "./SettingsRow.svelte";
  import SyncJoin from "./SyncJoin.svelte";

  // Styles of groups, rows and buttons come from Settings.svelte. The recovery words and the pairing code only live in
  // this component's state while shown: never in a store, a URL, a log or a setting.
  const sync = api.settings.sync!;
  type Request = { id: string; name: string; platform: string };

  let status = $state<SyncStatus | null>(null);
  let devices = $state<SyncDevice[]>([]);
  let requests = $state<Request[]>([]);
  let suggestions = $state<{ label: string; path: string }[]>([]);
  /** « Configurer » found a vault in the folder: said, and joined only if asked. */
  let setupVault = $state<string | null>(null);
  /** The join card's folder, when « La rejoindre » brought it from the setup card. */
  let joinFolder = $state<string | undefined>(undefined);
  /** The recovery key, offered once sync is turned on here. */
  let offer = $state(false);
  /** New words on screen, then the three positions asked back (0-based) and what was typed there. */
  let recovery = $state<{ words: string[]; asked: number[] | null; answers: string[]; wrong: boolean } | null>(null);
  /** A device was removed while the vault has words: it may know them. */
  let renewWords = $state(false);
  let codes = $state<Record<string, string>>({});
  let approved = $state<Record<string, string>>({});
  /** A Firefox primary password is set: saved passwords do not sync, said while sync is on. */
  let passwordsBlocked = $state(false);
  /** A page message: `alert` for a refusal or a failure. */
  let notice = $state<{ key: string; alert: boolean } | null>(null);
  /** The chrome or reauth is answering: the buttons wait (no second prompt). */
  let busy = $state(false);

  /** Counts the reads: one overtaken by a newer read (the engine announces each pass) is dropped. */
  let reads = 0;
  const load = async () => {
    const n = ++reads;
    const s = await sync.status();
    const lists = s.kind === "on" || s.kind === "waiting" ? await Promise.all([sync.devices(), sync.requests()]) : null;
    const blocked = s.kind === "on" && (await sync.passwordsBlocked());
    if (n !== reads) return;
    status = s;
    passwordsBlocked = blocked;
    if (lists) [devices, requests] = lists;
    // Turned off here or elsewhere: nothing of the old vault may come back at the next enable (its words above all).
    if (s.kind === "off") {
      recovery = null;
      offer = false;
      renewWords = false;
    }
    if (s.kind === "off" && !suggestions.length) suggestions = await sync.suggestions();
  };
  const reload = () => void load().catch(() => (notice = { key: "settings-sync-failed", alert: true }));
  $effect(() => {
    reload();
    return sync.onChanged(reload);
  });
  // Unmounted (section left, page closed): the words go with the component, said out loud.
  $effect(() => () => {
    recovery = null;
  });

  /** Touch ID (or the session password) refused: said, nothing else changes. */
  const refused = (r: unknown): r is "cancelled" => {
    if (r === "cancelled") notice = { key: "settings-passwords-refused", alert: true };
    return r === "cancelled";
  };

  /** Runs one call, the buttons waiting meanwhile; a failure says so (the chrome's error names only the method). */
  async function act(f: () => Promise<void>) {
    if (busy) return;
    busy = true;
    notice = null;
    try {
      await f();
    } catch {
      notice = { key: "settings-sync-failed", alert: true };
    } finally {
      busy = false;
    }
    reload();
  }

  /** « Configurer »: an empty folder is turned on at once; one holding a vault says so and is joined only from its button. */
  async function useFolder(folder: string) {
    setupVault = null;
    const kind = await sync.inspect(folder);
    if (kind === "unreadable") notice = { key: "settings-sync-unreadable", alert: true };
    else if (kind === "vault") setupVault = folder;
    else if ((await sync.enable(folder)).kind === "on") offer = true;
  }
  const choose = (folder: string) => act(() => useFolder(folder));
  const pick = () =>
    act(async () => {
      const folder = await sync.pick();
      if (folder) await useFolder(folder);
    });
  /** « Rejumeler cet appareil »: a real join on the folder in use. */
  const join = (folder: string) => act(() => sync.join(folder).then(() => {}));
  const joinInstead = () => {
    joinFolder = setupVault!;
    setupVault = null;
  };
  const joined = () => {
    joinFolder = undefined;
    reload();
  };

  const makeWords = () =>
    act(async () => {
      const words = await (status?.kind === "on" && status.recovery ? sync.regenerateRecovery() : sync.createRecovery());
      if (refused(words)) return;
      offer = false;
      renewWords = false;
      recovery = { words, asked: null, answers: ["", "", ""], wrong: false };
    });
  /** Three distinct positions, in order: the words must have been written down before the screen closes. */
  function askBack() {
    const asked = new Set<number>();
    while (asked.size < 3) asked.add(Math.floor(Math.random() * 24));
    recovery!.asked = [...asked].sort((a, b) => a - b);
  }
  function checkBack() {
    const r = recovery!;
    if (r.answers.some((a) => !a.trim())) return;
    if (r.asked!.every((p, i) => r.answers[i]!.trim().toLowerCase() === r.words[p])) {
      recovery = null;
      notice = { key: "settings-sync-recovery-done", alert: false };
    } else {
      r.wrong = true;
      document.querySelector<HTMLInputElement>('[data-testid="sync-recovery-answer"]')?.focus();
    }
  }
  const focusFirst = (node: HTMLElement) => void node.querySelector("input")?.focus();
  /** Enter in a field of `node` runs `go`, as in the other sections' forms. */
  const onEnter = (go: () => void) => (e: KeyboardEvent) => {
    if (e.key === "Enter" && e.target instanceof HTMLInputElement) {
      e.preventDefault();
      go();
    }
  };

  const approve = (id: string) =>
    !!codes[id]?.trim() &&
    act(async () => {
      const r = await sync.approve(id, codes[id] ?? "");
      if (refused(r)) return;
      approved[id] = `settings-sync-approve-${r}`;
      if (r === "ok") codes[id] = "";
    });
  const remove = (id: string) =>
    act(async () => {
      const r = await sync.remove(id);
      if (refused(r)) return;
      if (r === "refused") notice = { key: "settings-sync-remove-refused", alert: true };
      else if (r === "ok" && status?.kind === "on" && status.recovery) renewWords = true;
    });
  const confirm = (id: string) =>
    act(async () => {
      const r = await sync.confirm(id);
      if (!refused(r) && r === "refused") notice = { key: "settings-sync-confirm-refused", alert: true };
    });
  const secrets = (box: HTMLInputElement) => {
    const on = box.checked;
    // The box shows the stored setting only: it moves once the setting does (not on a refused reauth or a busy pane).
    box.checked = !on;
    void act(async () => void refused(await sync.secrets(on)));
  };
  const disable = () =>
    act(async () => {
      if (refused(await sync.disable())) return;
      offer = false;
      recovery = null;
      renewWords = false;
    });

  const PLATFORMS: Record<string, string> = { darwin: "macOS", linux: "Linux", win32: "Windows" };
  /** « il y a 5 min », « hier »: in the shown language. */
  function ago(at: number): string {
    const rtf = new Intl.RelativeTimeFormat(appState.value?.locale ?? "fr", { numeric: "auto", style: "short" });
    const minutes = Math.round((Date.now() - at) / 60_000);
    if (minutes < 1) return t("settings-sync-now");
    if (minutes < 60) return rtf.format(-minutes, "minute");
    if (minutes < 24 * 60) return rtf.format(-Math.round(minutes / 60), "hour");
    return rtf.format(-Math.round(minutes / (24 * 60)), "day");
  }
  const details = (d: SyncDevice) =>
    [
      PLATFORMS[d.platform] ?? d.platform,
      d.lastActive !== null && t("settings-sync-last-active", { when: ago(d.lastActive) }),
      d.joined === "pairing" && t("settings-sync-added-by", { name: devices.find((x) => x.id === d.by)?.name ?? t("settings-sync-added-by-removed") }),
    ]
      .filter(Boolean)
      .join(" · ");
  const folderOf = (s: SyncStatus) => ("folder" in s ? s.folder : undefined);
</script>

<section data-testid="settings-sync" aria-label={t("settings-section-sync")}>
  <p class="status"><span class="pill" data-tone="warn" data-testid="sync-experimental">{t("settings-sync-experimental")}</span></p>
  {#if notice}
    <p class="status appear" role={notice.alert ? "alert" : "status"} out:fade={{ duration: 150 }}>
      <span class="pill" data-tone={notice.alert ? "error" : "ok"} data-testid="sync-notice">{t(notice.key)}</span>
    </p>
  {/if}
  {#if !status}
    <p class="status"><span class="pill" data-tone="warn">{t("settings-checking")}</span></p>
  {:else if status.kind === "off"}
    <p class="intro">{t("settings-sync-intro")}</p>
    <h3 class="group-title">{t("settings-sync-setup-title")}</h3>
    <div class="group">
      <SettingsRow label={t("settings-sync-folder")} help={t("settings-sync-setup-help")}>
        {#each suggestions as s (s.path)}
          <button data-testid="sync-suggestion" title={s.path} disabled={busy} onclick={() => void choose(s.path)}>{s.label}</button>
        {/each}
        <button data-testid="sync-setup-pick" disabled={busy} onclick={() => void pick()}>{t("settings-sync-pick")}</button>
        {#snippet below()}
          {#if setupVault}
            <span class="alert appear" role="status" data-testid="sync-setup-has-vault" out:fade={{ duration: 150 }}>{t("settings-sync-setup-has-vault")}</span>
            <button data-testid="sync-setup-join-instead" disabled={busy} onclick={joinInstead}>{t("settings-sync-setup-join-instead")}</button>
          {/if}
        {/snippet}
      </SettingsRow>
    </div>
    <h3 class="group-title">{t("settings-sync-join-title")}</h3>
    <div class="group join-card">
      <p class="help">{t("settings-sync-join-help")}</p>
      {#key joinFolder}<SyncJoin folder={joinFolder} onDone={joined} />{/key}
    </div>
  {:else}
    <div class="group">
      {#if folderOf(status)}
        <SettingsRow label={t("settings-sync-folder")}>
          <code class="path" data-testid="sync-folder">{folderOf(status)}</code>
        </SettingsRow>
      {/if}
      {#if status.kind === "joining"}
        <div class="appear" out:fade={{ duration: 150 }}>
        <SettingsRow label={t("settings-sync-code")} help={t("settings-sync-code-help")}>
          <code class="code" data-testid="sync-code">{status.code}</code>
          {#snippet below()}
            {#if status?.kind === "joining" && status.refused}<span class="alert appear" role="alert" data-testid="sync-refused" out:fade={{ duration: 150 }}>{t("settings-sync-refused")}</span>
            {:else}<span class="waiting appear" role="status" data-testid="sync-joining-waiting" out:fade={{ duration: 150 }}><span class="wait-ring" aria-hidden="true"></span><span>{t("settings-sync-code-waiting")}<br /><span class="muted">{t("settings-sync-code-waiting-help")}</span></span></span>{/if}
          {/snippet}
        </SettingsRow>
        </div>
      {:else if status.kind === "waiting"}
        <div class="appear" out:fade={{ duration: 150 }}><SettingsRow label={t("settings-sync-state")}><span class="pill" data-tone="warn">{t("settings-sync-waiting")}</span></SettingsRow></div>
      {:else if status.kind === "update-needed"}
        <div class="appear" out:fade={{ duration: 150 }}><SettingsRow label={t("settings-sync-state")}><span class="pill" data-tone="warn" data-testid="sync-update-needed">{t("settings-sync-update-needed")}</span></SettingsRow></div>
      {:else if status.kind === "pairing-needed" || status.kind === "error"}
        <div class="appear" out:fade={{ duration: 150 }}>
        <SettingsRow label={t("settings-sync-state")}>
          <!-- The engine's messages are French: its conflict is said in the shown language. -->
          {#if status.kind === "error"}<span class="muted" data-testid="sync-error">{status.conflict ? t("settings-sync-conflict") : status.message}</span>{:else}<span class="pill" data-tone="warn">{t("settings-sync-pairing-needed")}</span>{/if}
          {#if folderOf(status)}
            {@const folder = folderOf(status)!}
            <button class="primary" data-testid="sync-repair" disabled={busy} onclick={() => void join(folder)}>{t("settings-sync-repair")}</button>
          {/if}
        </SettingsRow>
        </div>
      {/if}
    </div>
    {#if status.kind === "on" || status.kind === "waiting"}
      <div class="group appear" out:fade={{ duration: 150 }}>
        <SettingsRow label={t("settings-sync-secrets")} labelId="sync-secrets-label" help={t("settings-sync-secrets-help")}>
          <div role="group" aria-labelledby="sync-secrets-label" class="kinds">
            <label><input type="checkbox" data-testid="sync-secrets" checked={appState.value?.syncSecrets ?? false} onchange={(e) => secrets(e.currentTarget)} />{t("settings-sync-secrets-box")}</label>
          </div>
        </SettingsRow>
      </div>
    {/if}
    {#if status.kind === "on" && passwordsBlocked && appState.value?.syncSecrets}
      <p class="status appear" out:fade={{ duration: 150 }}><span class="pill" data-tone="warn" data-testid="sync-passwords-primary">{t("settings-sync-passwords-primary")}</span></p>
    {/if}

    {#if offer && !recovery}
      <div class="group appear" data-testid="sync-recovery-offer" out:fade={{ duration: 150 }}>
        <SettingsRow label={t("settings-sync-recovery")}>
          <span class="pill" data-tone="ok">{t("settings-sync-recovery-recommended")}</span>
          {#snippet below()}
            <span class="help">{t("settings-sync-recovery-offer")}</span>
            <div class="buttons">
              <button data-testid="sync-recovery-later" onclick={() => (offer = false)}>{t("settings-sync-recovery-later")}</button>
              <button class="primary" data-testid="sync-recovery-create" disabled={busy} onclick={() => void makeWords()}>{t("settings-sync-recovery-create")}</button>
            </div>
          {/snippet}
        </SettingsRow>
      </div>
    {/if}

    {#if recovery}
      <div class="group appear words-shown" data-testid="sync-recovery-words" out:fade={{ duration: 150 }}>
        <p class="alert">{t("settings-sync-recovery-warning")}</p>
        {#if !recovery.asked}
          <div class="step appear" out:fade={{ duration: 150 }}>
          <ol class="words">
            {#each recovery.words as w, i (i)}
              <li><span class="muted">{i + 1}</span><code data-testid="sync-word">{w}</code></li>
            {/each}
          </ol>
          <div class="buttons">
            <button class="primary" data-testid="sync-recovery-noted" onclick={askBack}>{t("settings-sync-recovery-noted")}</button>
          </div>
          </div>
        {:else}
          <div class="step appear" out:fade={{ duration: 150 }} use:focusFirst onkeydown={onEnter(checkBack)}>
          <p class="help">{t("settings-sync-recovery-check")}</p>
          <div class="checks">
            {#each recovery.asked as p, i (p)}
              <label class="field">
                <span>{t("settings-sync-word", { n: p + 1 })}</span>
                <input
                  data-testid="sync-recovery-answer"
                  data-position={p + 1}
                  autocomplete="off"
                  spellcheck="false"
                  bind:value={recovery.answers[i]}
                  oninput={() => (recovery!.wrong = false)}
                />
              </label>
            {/each}
          </div>
          {#if recovery.wrong}<span class="alert appear" role="alert" data-testid="sync-recovery-wrong" out:fade={{ duration: 150 }}>{t("settings-sync-recovery-wrong")}</span>{/if}
          <div class="buttons">
            <button onclick={() => (recovery!.asked = null)}>{t("settings-sync-recovery-again")}</button>
            <button class="primary" data-testid="sync-recovery-verify" disabled={recovery.answers.some((a) => !a.trim())} onclick={checkBack}>{t("settings-sync-recovery-verify")}</button>
          </div>
          </div>
        {/if}
      </div>
    {/if}

    {#if status.kind === "on" || status.kind === "waiting"}
      <h3 class="group-title">{t("settings-sync-devices")}</h3>
      <div class="group">
        {#each devices as d (d.id)}
          <div class="row" data-testid="sync-device" data-self={d.self} out:fade={{ duration: 150 }}>
            <div class="grow">
              <b>{d.name}</b>
              <span class="muted">{details(d)}</span>
            </div>
            {#if d.self}<span class="pill" data-tone="ok">{t("settings-sync-this-device")}</span>{/if}
            {#if d.joined === "recovery"}<span class="pill" data-tone={d.confirmed ? undefined : "warn"}>{t(d.confirmed ? "settings-sync-by-recovery" : "settings-sync-by-recovery-unconfirmed")}</span>{/if}
            {#if !d.self && !d.confirmed}<button data-testid="sync-confirm" disabled={busy} onclick={() => void confirm(d.id)}>{t("settings-sync-confirm")}</button>{/if}
            {#if !d.self}<button class="danger" data-testid="sync-remove" disabled={busy} onclick={() => void remove(d.id)}>{t("settings-sync-remove")}</button>{/if}
          </div>
        {/each}
      </div>

      {#if requests.length}
        <h3 class="group-title appear" out:fade={{ duration: 150 }}>{t("settings-sync-requests")}</h3>
        <div class="group appear" out:fade={{ duration: 150 }}>
          {#each requests as r (r.id)}
            <div data-testid="sync-request" out:fade={{ duration: 150 }}>
              <SettingsRow label={`${r.name} · ${PLATFORMS[r.platform] ?? r.platform}`} id="sync-request-{r.id}" help={t("settings-sync-request-help")}>
                <input id="sync-request-{r.id}" data-testid="sync-request-code" placeholder="XXXX-XXXX-XXXX" autocomplete="off" spellcheck="false" aria-describedby="sync-request-{r.id}-help" bind:value={codes[r.id]} onkeydown={onEnter(() => void approve(r.id))} />
                <button class="primary" data-testid="sync-approve" disabled={busy || !codes[r.id]?.trim()} onclick={() => void approve(r.id)}>{t("settings-sync-approve")}</button>
                {#snippet below()}
                  {#if approved[r.id]}<span class="help appear" role="status">{t(approved[r.id]!)}</span>{/if}
                {/snippet}
              </SettingsRow>
            </div>
          {/each}
        </div>
      {/if}

      {#if status.kind === "on"}
        <div class="group">
          <SettingsRow label={t("settings-sync-recovery")} help={t(status.recovery ? "settings-sync-recovery-has" : "settings-sync-recovery-none")}>
            <button data-testid="sync-recovery-make" disabled={busy || !!recovery} onclick={() => void makeWords()}>{t(status.recovery ? "settings-sync-recovery-regenerate" : "settings-sync-recovery-create-first")}</button>
            {#snippet below()}
              {#if renewWords}<span class="pill appear" data-tone="warn" data-testid="sync-renew-words" out:fade={{ duration: 150 }}>{t("settings-sync-recovery-renew")}</span>{/if}
            {/snippet}
          </SettingsRow>
        </div>
      {/if}
    {/if}

    <h3 class="group-title">{t("settings-danger")}</h3>
    <div class="group danger-zone">
      <SettingsRow label={t(status.kind === "joining" ? "settings-sync-cancel-label" : "settings-sync-disable-label")} help={t(status.kind === "joining" ? "settings-sync-cancel-help" : "settings-sync-disable-help")}>
        <button class="danger" data-testid="sync-disable" disabled={busy} onclick={() => void disable()}>{t(status.kind === "joining" ? "agent-cancel" : "settings-sync-disable")}</button>
      </SettingsRow>
    </div>
  {/if}
</section>

<style>
  .waiting { display: flex; gap: 10px; align-items: flex-start; font-size: 12.5px; line-height: 1.45; }
  .path { color: var(--text-muted); }
  .join-card { display: flex; flex-direction: column; gap: 12px; padding: 16px 20px; }
  .join-card.group > * + * { border-top: 0; }
  .join-card .help { margin: 0; color: var(--text-muted); font-size: 12.5px; line-height: 1.5; }
  .code { font: 500 22px/1.2 var(--font-mono); letter-spacing: 0.06em; user-select: all; }
  .words-entry, .words-shown { display: flex; flex-direction: column; gap: 12px; padding: 16px 20px; }
  .words-shown.group > * + * { border-top: 0; }
  .step { display: flex; flex-direction: column; gap: 12px; }
  .words { display: grid; grid-template-columns: repeat(4, 1fr); gap: 8px 14px; margin: 0; padding: 0; list-style: none; }
  @container (max-width: 520px) { .words { grid-template-columns: repeat(2, 1fr); } }
  .words li { display: flex; align-items: center; gap: 6px; min-width: 0; }
  .words li > span { width: 18px; flex: none; text-align: right; font-size: 11.5px; }
  .words li > code { user-select: text; }
  .words input { min-width: 0; width: 100%; font-family: var(--font-mono); }
  .checks { display: grid; grid-template-columns: repeat(3, 1fr); gap: 10px; }
  @container (max-width: 520px) { .checks { grid-template-columns: 1fr; } }
  .field { display: grid; gap: 5px; min-width: 0; }
  .field > span { font-size: 12px; font-weight: 500; color: var(--text-muted); }
  .field input { width: 100%; font-family: var(--font-mono); }
</style>
