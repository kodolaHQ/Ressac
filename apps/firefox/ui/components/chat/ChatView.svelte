<script lang="ts">
  import type { Snippet } from "svelte";
  import { fade } from "svelte/transition";
  import { api } from "../../state.svelte";
  import { t } from "../../i18n.svelte";
  import { chat, openChat } from "./chat.svelte";
  import ChatComposer from "./ChatComposer.svelte";
  import ChatLogin from "./ChatLogin.svelte";
  import ChatThread from "./ChatThread.svelte";

  /**
   * The window's active discussion in the agent panel (the agent view « Discussion »): its thread, the panel's states
   * (`status`: preparing, build step, review card) above the composer, or the login card while its engine is signed out.
   * `profiles` and `onAdvanced` go to the composer's /agent and /terminal.
   */
  let { status, openSettings, profiles, onAdvanced }: { status?: Snippet; openSettings: () => void; profiles?: { id: string; name: string }[]; onAdvanced?: () => void } = $props();
  let composer = $state<ReturnType<typeof ChatComposer>>();
  const view = $derived(chat.view);
  const phase = $derived(view?.summary.state);

  let resuming = $state(false);
  async function resume() {
    resuming = true;
    try {
      await api.chat.resume();
    } finally {
      resuming = false;
    }
  }

  export const focus = (): void => composer?.focus();
  export const hasFocus = (): boolean => composer?.hasFocus() ?? false;
</script>

{#if phase === "signed-out" && view && view.summary.engine !== "own"}
  <ChatLogin engine={view.summary.engine} {openSettings} />
{:else}
  <ChatThread />
  <div class="states">
    {@render status?.()}
    {#if chat.error}
      <div class="line" out:fade={{ duration: chat.visible ? 150 : 0 }}>
        <p role="alert">{t("chat-open-failed", { message: chat.error })}</p>
        <button data-testid="chat-open-retry" onclick={() => void openChat()}>{t("agent-panel-retry")}</button>
      </div>
    {:else if phase === "error" || phase === "signed-out"}
      <div class="line" out:fade={{ duration: chat.visible ? 150 : 0 }}>
        <p role="alert">{t("chat-error", { message: view?.error ?? "" })}</p>
        <button data-testid="chat-retry" onclick={() => api.chat.retry()}>{t("agent-panel-retry")}</button>
      </div>
    {:else if phase === "ready" && view?.error}
      <!-- The last turn's error (a bad format, the step cap…): the discussion goes on, the next message clears it. -->
      <p class="line turn-error" role="alert" data-testid="chat-turn-error" out:fade={{ duration: chat.visible ? 150 : 0 }}>{view.error}</p>
    {:else if phase === "queued"}
      <p class="line" role="status" out:fade={{ duration: chat.visible ? 150 : 0 }}>{t("chat-queued")}</p>
    {:else if phase === "paused" && !view?.elsewhere}
      <p class="line" role="status" out:fade={{ duration: chat.visible ? 150 : 0 }}>{t("chat-paused")}</p>
    {/if}
    {#if view?.waiting}
      <p class="line" role="status" out:fade={{ duration: chat.visible ? 150 : 0 }}>{t("chat-waiting", { count: view.waiting })}</p>
    {/if}
  </div>
  {#if view?.elsewhere}
    <!-- Last written by another device: read-only here, « Reprendre ici » in place of the composer. -->
    <div class="line elsewhere" data-testid="chat-elsewhere" out:fade={{ duration: chat.visible ? 150 : 0 }}>
      <p role="status">{t(view.elsewhere.running ? "chat-elsewhere-running" : "chat-elsewhere-started", { device: view.elsewhere.device || t("chat-elsewhere-unknown-device") })}</p>
      <button data-testid="chat-resume" disabled={resuming} onclick={resume}>{t("chat-resume")}</button>
    </div>
  {:else}
    <div class="composer-slot" in:fade={{ duration: chat.visible ? 150 : 0 }} out:fade={{ duration: chat.visible ? 150 : 0 }}>
      <ChatComposer bind:this={composer} {profiles} {onAdvanced} />
    </div>
  {/if}
{/if}

<style>
  /* Shrinks under a tall review card (which scrolls) instead of pushing past the panel. */
  .states { flex: 0 1 auto; min-height: 0; display: flex; flex-direction: column; }
  .states:empty { display: none; }
  .line { display: flex; align-items: center; gap: 8px; margin: 0 14px 8px; color: var(--text-muted); font-size: 12.5px; line-height: 1.45; animation: ressac-rise var(--spring-d) var(--spring) backwards; }
  .line p { flex: 1; min-width: 0; margin: 0; overflow-wrap: anywhere; }
  .turn-error { color: var(--in-error); }
  .elsewhere { flex: none; margin: 0; padding: 12px 14px; border-top: 1px solid var(--border); }
  .composer-slot { flex: none; display: flex; flex-direction: column; }
  button { flex: none; padding: 5px 12px; border-radius: 10px; border: 0; background: var(--accent); color: var(--accent-ink); font: 600 12.5px var(--font-ui); cursor: pointer; transition: transform var(--tap); }
  button:active:not(:disabled) { transform: scale(0.97); }
  button:disabled { opacity: 0.5; cursor: default; }
  button:focus-visible { outline: 2px solid var(--accent); outline-offset: 2px; }
</style>
