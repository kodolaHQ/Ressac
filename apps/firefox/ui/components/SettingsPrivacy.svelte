<script lang="ts">
  import type { GrantRow } from "../../shared/settings";
  import { profileLabel } from "../home-profiles";
  import { api, appState } from "../state.svelte";
  import { t } from "../i18n.svelte";
  import { platform } from "../../shared/platform";
  import SettingsRow from "./SettingsRow.svelte";

  // Styles come from Settings.svelte.
  const s = api.settings;
  let rows = $state<GrantRow[] | null>(null);
  /** A widget or action grant whose removal awaits confirmation. */
  let asking = $state<GrantRow | null>(null);
  /** Counts the reads: one overtaken by a newer read (a burst of arrivals) is dropped. */
  let reads = 0;
  const load = async () => {
    const n = ++reads;
    const r = await s.grants();
    if (n === reads) rows = r;
  };
  /** The search field shows past this many rows; it matches the site's name and the access it has. */
  const SEARCH_FROM = 6;
  let query = $state("");
  const shown = $derived.by(() => {
    const q = query.trim().toLocaleLowerCase();
    return !rows || !q ? rows : rows.filter((r) => `${r.name} ${r.detail}`.toLocaleLowerCase().includes(q));
  });
  $effect(() => void load());
  // Another device's site decisions applied here: the list follows.
  $effect(() => s.onGrantsChanged(() => void load()));

  async function revoke(r: GrantRow) {
    asking = null;
    await s.revoke(r.kind, r.key);
    await load();
  }

  /** null: not asked; then whether macOS forgot its screen recording grant. */
  let repaired = $state<boolean | null>(null);
  let telemetry = $state<{ available: boolean; enabled: boolean; crashReports: boolean } | null>(null);
  // Copied: an object from the chrome's realm is not made reactive, and the crash switch follows `enabled`.
  // Read again when a start-up card is answered: « Couper l'envoi » on the sidebar's card turns the switch off.
  $effect(() => void (appState.value?.notices, s.telemetry().then((t) => (telemetry = { ...t }))));
</script>

<section data-testid="settings-privacy" aria-label={t("settings-section-privacy")}>
  <h3 class="group-title">{t("settings-mask-title")}</h3>
  <div class="group mask" data-testid="settings-mask">
    <p>{t("settings-mask-promise")}</p>
    <p>{t("settings-mask-promise-mine")}</p>
    <p>{t("settings-mask-promise-web")}</p>
    <p>{t("settings-mask-promise-never")}</p>
    <p class="help">{t("settings-mask-limits")}</p>
  </div>
  <h3 class="group-title">{t("settings-group-extensions")}</h3>
  <div class="group">
    <SettingsRow label={t("settings-quarantine-extensions-label")} id="extension-quarantine" help={t("settings-quarantine-extensions-help")}>
      <input
        id="extension-quarantine"
        class="switch"
        type="checkbox"
        role="switch"
        data-testid="extension-quarantine"
        aria-describedby="extension-quarantine-help"
        checked={appState.value?.settings.extensionQuarantine ?? true}
        onchange={(e) => api.dispatch({ type: "setExtensionQuarantine", enabled: e.currentTarget.checked })}
      />
    </SettingsRow>
  </div>
  <div class="group-head">
    <h3 class="group-title">{t("settings-group-permissions")}</h3>
    {#if rows && rows.length >= SEARCH_FROM}
      <input class="search appear" type="search" data-testid="permissions-search" placeholder={t("settings-permissions-search")} aria-label={t("settings-permissions-search")} bind:value={query} spellcheck="false" />
    {/if}
  </div>
  {#if !rows}
    <p class="status"><span class="pill" data-tone="warn">{t("settings-checking")}</span></p>
  {:else}
    <div class="group" data-testid="settings-permissions">
      {#each shown ?? [] as r (`${r.kind}:${r.key}`)}
        <div data-testid="grant-row" data-kind={r.kind}>
          <div class="row">
            <div class="grow">
              <b>{r.name}</b>
              <span class="muted">{r.detail}</span>
              {#if r.profile && appState.value}<span class="muted">{profileLabel(appState.value, r.profile, t)}</span>{/if}
            </div>
            <button class="danger" data-testid="grant-revoke" onclick={() => (r.kind === "widget" || r.kind === "action" ? (asking = r) : void revoke(r))}>{t("agent-grants-revoke")}</button>
          </div>
          {#if asking?.kind === r.kind && asking.key === r.key}
            <div class="confirmation" role="alertdialog" aria-label={t("agent-grants-revoke")}>
              <p>{t("agent-grants-confirm")}</p>
              <div class="buttons">
                <button onclick={() => (asking = null)}>{t("agent-cancel")}</button>
                <button class="primary" data-testid="confirm-grant" onclick={() => void revoke(r)}>{t("agent-grants-revoke")}</button>
              </div>
            </div>
          {/if}
        </div>
      {:else}
        <div class="row muted" data-testid={rows.length ? "permissions-no-match" : undefined}>{t(rows.length ? "settings-permissions-no-match" : "agent-grants-none")}</div>
      {/each}
    </div>
  {/if}
  <p class="caption">{t("agent-grants-ephemeral")}</p>

  <div class="group">
    <!-- tccutil: macOS keeps the screen-sharing grant that can break; elsewhere there is nothing to repair. -->
    {#if platform() === "mac"}
    <SettingsRow label={t("agent-screen-title")} testid="screen-sharing-repair">
      {#if repaired}
        <span class="pill" data-tone="ok">{t("agent-screen-done")}</span>
      {:else}
        <button data-testid="screen-sharing-repair-button" onclick={async () => (repaired = await s.repairScreenSharing())}>{t("agent-screen-repair")}</button>
      {/if}
      {#snippet below()}
        <span class="help">{t("agent-screen-broken")} {#if repaired}{t("agent-screen-repaired")}{:else if repaired === false}{t("agent-screen-failed")}{:else}{t("agent-screen-help")}{/if}</span>
      {/snippet}
    </SettingsRow>
    {/if}
    {#if !telemetry}
      <SettingsRow label={t("settings-telemetry-label")}><span class="pill" data-tone="warn">{t("settings-checking")}</span></SettingsRow>
    {:else}
      <SettingsRow label={t("settings-telemetry-label")} id="telemetry-switch" help={t("agent-telemetry-notice")}>
        <input
          id="telemetry-switch"
          class="switch"
          type="checkbox"
          role="switch"
          data-testid="telemetry-switch"
          aria-describedby="telemetry-switch-help"
          disabled={!telemetry.available}
          checked={telemetry.enabled}
          onchange={(e) => {
            telemetry!.enabled = e.currentTarget.checked;
            s.setTelemetry(telemetry!.enabled);
          }}
        />
        {#snippet below()}
          {#if !telemetry?.available}<span class="help">{t("settings-telemetry-unavailable")}</span>{/if}
        {/snippet}
      </SettingsRow>
      <SettingsRow label={t("settings-crash-reports-label")} id="crash-reports-switch" help={t("settings-crash-reports-help")}>
        <input
          id="crash-reports-switch"
          class="switch"
          type="checkbox"
          role="switch"
          data-testid="crash-reports-switch"
          aria-describedby="crash-reports-switch-help"
          disabled={!telemetry.available || !telemetry.enabled}
          checked={telemetry.crashReports}
          onchange={(e) => {
            telemetry!.crashReports = e.currentTarget.checked;
            s.setCrashReports(telemetry!.crashReports);
          }}
        />
      </SettingsRow>
    {/if}
  </div>
</section>

<style>
  .search { width: 220px; min-height: 28px; }
  .mask p { margin: 0; padding: 14px 20px; line-height: 1.5; }
  /* The limits read as the promise's footnote, not a second row. */
  .mask p + p { border-top: 0; padding-top: 0; }
</style>
