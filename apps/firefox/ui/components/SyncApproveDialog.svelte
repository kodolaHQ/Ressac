<script lang="ts">
  import { api } from "../state.svelte";
  import { t } from "../i18n.svelte";
  import FrozenBackground from "./FrozenBackground.svelte";
  import { command } from "./command.svelte";

  /**
   * A device asks to join this device's sync: its code typed here, approved behind reauth (the chrome gates
   * `sync.approve`). This device cannot check the code: a wrong one is refused on the other device, which then shows
   * « Code refusé ». The dialog goes when the request does (joined, cancelled, expired) or when « Refuser » hides it here.
   * The typed code lives only in this component.
   */
  let { request }: { request: { id: string; name: string; platform: string } } = $props();
  const sync = api.settings.sync!;

  let ready = $state(false);
  let code = $state("");
  let result = $state<"ok" | "bad-code" | "unknown" | null>(null);
  let busy = $state(false);

  async function approve(e?: SubmitEvent) {
    e?.preventDefault();
    if (busy || !code.trim()) return;
    busy = true;
    try {
      const r = await sync.approve(request.id, code);
      if (r !== "cancelled") result = r;
      if (r === "ok") code = "";
    } catch {
      result = "unknown";
    } finally {
      busy = false;
    }
  }
  const refuse = () => sync.refuse(request.id);
  let card: HTMLElement;
  const keys = (e: KeyboardEvent) => {
    // The command bar or the ⌃Tab panel on top keeps the keyboard, as does an input method composing.
    if (command.open || e.isComposing || e.defaultPrevented) return;
    if (e.key === "Escape") {
      e.preventDefault();
      refuse();
    } else if (e.key === "Tab") {
      // Focus does not leave the dialog: Tab loops over its controls (the window behind is inert).
      const list = [...card.querySelectorAll<HTMLElement>("button, input")].filter((x) => !x.hasAttribute("disabled"));
      const i = list.indexOf(document.activeElement as HTMLElement);
      const target = e.shiftKey ? (i <= 0 ? list.at(-1) : null) : i === -1 || i === list.length - 1 ? list[0] : null;
      if (target) {
        e.preventDefault();
        target.focus();
      }
    }
  };
  const focus = (el: HTMLElement) => el.focus({ preventScroll: true });
</script>

<svelte:window onkeydown={keys} />

<div class="modal" class:ready data-testid="sync-request-dialog" inert={!!command.open}>
  <FrozenBackground tabId={null} onReady={() => (ready = true)} />
  <div class="card" bind:this={card} role="dialog" aria-modal="true" aria-labelledby="sync-request-title">
    <form onsubmit={approve}>
      <h2 id="sync-request-title">{t("chrome-sync-request-title")}</h2>
      <p>{t("chrome-sync-request", { name: request.name })}</p>
      {#if result === "ok"}
        <!-- The other device gets the approval through the synced folder: as slow as the sync tool. Typing the code again would change nothing. -->
        <p class="waiting appear" role="status" data-testid="sync-request-ok"><span class="spinner" aria-hidden="true"></span>{t("chrome-sync-request-sent", { name: request.name })}</p>
        <p class="said appear">{t("chrome-sync-request-refused-hint", { name: request.name })}</p>
      {:else}
        <input data-testid="sync-request-code" aria-label={t("settings-sync-code")} autocomplete="off" spellcheck="false" placeholder="XXXX-XXXX-XXXX" bind:value={code} oninput={() => (result = null)} use:focus />
      {/if}
      {#if result === "bad-code" || result === "unknown"}<p class="said alert appear" role="alert" data-testid="sync-request-wrong">{t(`settings-sync-approve-${result}`)}</p>{/if}
      <div class="actions">
        {#if result === "ok"}
          <button type="button" data-testid="sync-request-retype" onclick={() => (result = null)}>{t("chrome-sync-request-retype")}</button>
          <button type="button" class="primary" data-testid="sync-request-refuse" onclick={refuse} use:focus>{t("chrome-sync-request-close")}</button>
        {:else}
          <button type="button" data-testid="sync-request-refuse" onclick={refuse}>{t("chrome-sync-request-refuse")}</button>
          <button type="submit" class="primary" data-testid="sync-request-approve" disabled={busy || !code.trim()}>{t("settings-sync-approve")}</button>
        {/if}
      </div>
    </form>
  </div>
</div>

<style>
  .modal { position: fixed; inset: 0; z-index: 100; display: grid; place-items: center; padding: 16px; -webkit-app-region: no-drag; }
  .card {
    position: relative;
    width: min(400px, 100%);
    padding: 18px 20px;
    background: var(--glass-dense);
    backdrop-filter: blur(30px) saturate(1.8);
    color: var(--text);
    border: 1px solid var(--glass-edge);
    border-radius: 16px;
    box-shadow: var(--modal-shadow);
    font-size: 13px;
    line-height: 1.45;
    opacity: 0;
    transform: translateY(-10px) scale(0.96);
    transition: opacity 200ms var(--out), transform var(--spring-d) var(--spring);
  }
  .ready .card { opacity: 1; transform: none; }
  @media (prefers-reduced-motion: reduce) {
    .card { transition: opacity 150ms ease-out; transform: none; }
    .spinner { animation-duration: 2.4s; }
  }
  form { display: flex; flex-direction: column; gap: 10px; margin: 0; }
  h2 { margin: 0 0 2px; font: 600 18px/1.2 var(--font-display); letter-spacing: -0.01em; }
  p { margin: 0; }
  .said { color: var(--text-muted); }
  .alert { color: var(--in-error); }
  .waiting { display: flex; gap: 10px; align-items: flex-start; }
  .spinner { width: 12px; height: 12px; margin-top: 2px; flex: none; border: 2px solid var(--accent); border-top-color: transparent; border-radius: 50%; animation: tourne 0.8s linear infinite; }
  @keyframes tourne { to { transform: rotate(360deg); } }
  .appear { animation: ressac-rise var(--spring-d) var(--spring) backwards; }
  input { padding: 7px 9px; border-radius: 10px; border: 1px solid var(--border); background: var(--glass-hi); color: var(--text); font: 500 15px var(--font-mono); letter-spacing: 0.06em; }
  .actions { display: flex; justify-content: flex-end; gap: 8px; margin-top: 4px; }
  button { padding: 7px 14px; border-radius: 10px; border: 1px solid var(--border); background: var(--glass-hi); color: var(--text); font: 600 12.5px var(--font-ui); cursor: pointer; transition: transform var(--tap), background var(--tap); }
  button:hover:not(:disabled) { background: var(--bg-active); }
  button:active:not(:disabled) { transform: scale(0.97); }
  button:disabled { opacity: 0.5; }
  button.primary { background: var(--accent); border-color: var(--accent); color: var(--accent-ink); }
  button:focus-visible, input:focus-visible { outline: 2px solid var(--accent); outline-offset: 2px; }
</style>
