<script lang="ts">
  import { tick } from "svelte";
  import { api } from "../state.svelte";
  import { t } from "../i18n.svelte";
  import FrozenBackground from "./FrozenBackground.svelte";
  import { command } from "./command.svelte";

  /**
   * A device with its own spaces linked to a sync: merge them with the sync's, or replace them. The choice is required
   * (the link waits for it, the dialog returns at the next start), so Escape never picks: it only backs out of the
   * « Remplacer » confirmation, which says the deletion is final.
   */
  let { choice }: { choice: { spaces: number; essentials: number } } = $props();
  const sync = api.settings.sync!;

  let ready = $state(false);
  let confirming = $state(false);
  let busy = $state(false);
  let failed = $state(false);

  async function choose(c: "merge" | "replace") {
    if (busy) return;
    busy = true;
    failed = false;
    try {
      await sync.chooseSpaces(c);
    } catch {
      failed = true;
      confirming = false;
    } finally {
      busy = false;
    }
    // The pressed button was disabled meanwhile, which sent focus to the body: back to « Fusionner ».
    if (failed) {
      await tick();
      card.querySelector<HTMLElement>("[data-testid='sync-spaces-merge']")?.focus({ preventScroll: true });
    }
  }
  let card: HTMLElement;
  const keys = (e: KeyboardEvent) => {
    // The command bar or the ⌃Tab panel on top keeps the keyboard, as does an input method composing.
    if (command.open || e.isComposing || e.defaultPrevented) return;
    if (e.key === "Escape") {
      e.preventDefault();
      if (confirming && !busy) confirming = false;
    } else if (e.key === "Tab") {
      // Focus does not leave the dialog: Tab loops over its controls (the window behind is inert).
      const list = [...card.querySelectorAll<HTMLElement>("button")].filter((x) => !x.hasAttribute("disabled"));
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

<div class="modal" class:ready data-testid="sync-spaces-dialog" inert={!!command.open}>
  <FrozenBackground tabId={null} onReady={() => (ready = true)} />
  <div class="card" bind:this={card} role="dialog" aria-modal="true" aria-labelledby="sync-spaces-title">
    <h2 id="sync-spaces-title">{t("chrome-sync-spaces-title")}</h2>
    {#if confirming}
      <p role="alert" data-testid="sync-spaces-replace-warning">{t("chrome-sync-spaces-replace-confirm")}</p>
    {:else}
      <p>{t("chrome-sync-spaces", { spaces: choice.spaces, essentials: choice.essentials })}</p>
    {/if}
    {#if failed}<p class="alert" role="alert" data-testid="sync-spaces-failed">{t("chrome-sync-spaces-failed")}</p>{/if}
    <div class="actions">
      {#if confirming}
        <button data-testid="sync-spaces-replace-back" disabled={busy} onclick={() => (confirming = false)} use:focus>{t("chrome-sync-spaces-cancel")}</button>
        <button class="danger" data-testid="sync-spaces-replace-confirm" disabled={busy} onclick={() => choose("replace")}>{t("chrome-sync-spaces-replace")}</button>
      {:else}
        <button data-testid="sync-spaces-replace" disabled={busy} onclick={() => (confirming = true)}>{t("chrome-sync-spaces-replace")}</button>
        <button class="primary" data-testid="sync-spaces-merge" disabled={busy} onclick={() => choose("merge")} use:focus>{t("chrome-sync-spaces-merge")}</button>
      {/if}
    </div>
  </div>
</div>

<style>
  .modal { position: fixed; inset: 0; z-index: 100; display: grid; place-items: center; padding: 16px; -webkit-app-region: no-drag; }
  .card {
    position: relative;
    display: flex;
    flex-direction: column;
    gap: 10px;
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
  }
  h2 { margin: 0 0 2px; font: 600 18px/1.2 var(--font-display); letter-spacing: -0.01em; }
  p { margin: 0; }
  .alert { color: var(--in-error); }
  .actions { display: flex; justify-content: flex-end; gap: 8px; margin-top: 4px; }
  button { padding: 7px 14px; border-radius: 10px; border: 1px solid var(--border); background: var(--glass-hi); color: var(--text); font: 600 12.5px var(--font-ui); cursor: pointer; transition: transform var(--tap), background var(--tap); }
  button:hover:not(:disabled) { background: var(--bg-active); }
  button:active:not(:disabled) { transform: scale(0.97); }
  button:disabled { opacity: 0.5; }
  button.primary { background: var(--accent); border-color: var(--accent); color: var(--accent-ink); }
  button.danger { color: var(--in-error); border-color: var(--in-error); }
  button:focus-visible { outline: 2px solid var(--accent); outline-offset: 2px; }
</style>
