<script lang="ts">
  import { fade } from "svelte/transition";
  import { api } from "../state.svelte";
  import { t } from "../i18n.svelte";

  /**
   * Joining a Ressac that already syncs: the folder the other device syncs to, then the code approved there or the 24
   * recovery words. Used by Réglages › Synchronisation and the welcome; the caller shows the status (the pairing code).
   * The typed words only live in this component's state, never in a store, a URL or a log.
   */
  let { folder: preset, onDone }: { folder?: string; onDone: () => void } = $props();
  const sync = api.settings.sync!;

  let suggestions = $state<{ label: string; path: string }[]>([]);
  /** The folder holding the vault, once chosen (or given by the caller). */
  let found = $state<string | null>(null);
  $effect(() => void (found = preset ?? null));
  /** The chosen folder holds no vault: said, and nothing written. */
  let empty = $state(false);
  let typed = $state<string[] | null>(null);
  let badWords = $state(false);
  let failed = $state<string | null>(null);
  let busy = $state(false);
  $effect(() => void sync.suggestions().then((s) => (suggestions = s), () => {}));
  // Unmounted: the typed words go with the component.
  $effect(() => () => void (typed = null));

  async function act(f: () => Promise<void>) {
    if (busy) return;
    busy = true;
    failed = null;
    try {
      await f();
    } catch {
      failed = "settings-sync-failed";
    } finally {
      busy = false;
    }
  }
  async function useFolder(folder: string) {
    empty = false;
    const kind = await sync.inspect(folder);
    if (kind === "unreadable") failed = "settings-sync-unreadable";
    else if (kind === "empty") empty = true;
    else found = folder;
  }
  const choose = (folder: string) => act(() => useFolder(folder));
  const pick = () =>
    act(async () => {
      const folder = await sync.pick();
      if (folder) await useFolder(folder);
    });
  const join = () =>
    act(async () => {
      await sync.join(found!);
      onDone();
    });
  /** A pasted line of words fills the fields from the one it went into. */
  function typeWord(i: number, value: string) {
    if (!typed) return;
    const words = value.trim().toLowerCase().split(/\s+/);
    if (words.length > 1) words.slice(0, 24 - i).forEach((w, k) => (typed![i + k] = w));
    else typed[i] = value.trim().toLowerCase();
    badWords = false;
  }
  const recover = () =>
    !typed?.some((w) => !w) &&
    act(async () => {
      const r = await sync.recover(found!, typed!);
      if (r === "bad-words") return void (badWords = true);
      typed = null;
      onDone();
    });
  const focusFirst = (node: HTMLElement) => void node.querySelector("input")?.focus();
  const onEnter = (go: () => void) => (e: KeyboardEvent) => {
    if (e.key === "Enter" && e.target instanceof HTMLInputElement) {
      e.preventDefault();
      go();
    }
  };
</script>

<div class="join">
  {#if !found}
    <div class="choices" out:fade={{ duration: 150 }}>
      {#each suggestions as s (s.path)}
        <button data-testid="sync-join-suggestion" title={s.path} disabled={busy} onclick={() => void choose(s.path)}>{s.label}</button>
      {/each}
      <button data-testid="sync-join-pick" disabled={busy} onclick={() => void pick()}>{t("settings-sync-pick")}</button>
    </div>
    {#if empty}<p class="alert appear" role="alert" data-testid="sync-no-vault" out:fade={{ duration: 150 }}>{t("settings-sync-no-vault")}</p>{/if}
  {:else if !typed}
    <div class="appear" data-testid="sync-found" out:fade={{ duration: 150 }}>
      <code class="path">{found}</code>
      <div class="choices">
        <button class="primary" data-testid="sync-join" disabled={busy} onclick={() => void join()}>{t("settings-sync-join-device")}</button>
        <button data-testid="sync-recover-open" disabled={busy} onclick={() => (typed = Array(24).fill(""))}>{t("settings-sync-join-recovery")}</button>
        {#if !preset}<button disabled={busy} onclick={() => (found = null)}>{t("agent-cancel")}</button>{/if}
      </div>
    </div>
  {:else}
    <div class="words-entry appear" data-testid="sync-recover-form" out:fade={{ duration: 150 }} use:focusFirst onkeydown={onEnter(() => void recover())}>
      <p class="help">{t("settings-sync-recover-help")}</p>
      <ol class="words">
        {#each typed as w, i (i)}
          <li>
            <span class="muted">{i + 1}</span>
            <input data-testid="sync-recover-word" aria-label={t("settings-sync-word", { n: i + 1 })} autocomplete="off" spellcheck="false" value={w} oninput={(e) => typeWord(i, e.currentTarget.value)} />
          </li>
        {/each}
      </ol>
      {#if badWords}<span class="alert appear" role="alert" data-testid="sync-bad-words" out:fade={{ duration: 150 }}>{t("settings-sync-bad-words")}</span>{/if}
      <div class="choices">
        <button
          onclick={() => {
            typed = null;
            badWords = false;
          }}>{t("agent-cancel")}</button
        >
        <button class="primary" data-testid="sync-recover" disabled={busy || typed.some((w) => !w)} onclick={() => void recover()}>{t("settings-sync-recover")}</button>
      </div>
    </div>
  {/if}
  {#if failed}<p class="alert appear" role="alert" data-testid="sync-join-failed" out:fade={{ duration: 150 }}>{t(failed)}</p>{/if}
</div>

<style>
  /* Buttons and fields as on the welcome; Réglages styles its own over these (its rules are more specific). */
  button { padding: 8px 14px; border-radius: 10px; border: 1px solid var(--border); background: var(--glass-hi); color: var(--text); font: 600 13px var(--font-ui); transition: transform var(--tap), background var(--tap); }
  button:hover:not(:disabled) { background: var(--bg-active); }
  button:active:not(:disabled) { transform: scale(0.97); }
  button:disabled { opacity: 0.5; }
  button.primary { padding-inline: 18px; background: var(--accent); border-color: var(--accent); color: var(--accent-ink); }
  input { padding: 7px 9px; border-radius: 10px; border: 1px solid var(--border); background: var(--glass-hi); color: var(--text); font: 13px var(--font-ui); }
  .appear { animation: ressac-rise var(--spring-d) var(--spring) backwards; }
  .join { display: flex; flex-direction: column; gap: 12px; container-type: inline-size; }
  .choices { display: flex; flex-wrap: wrap; gap: 8px; }
  .path { display: block; margin: 0 0 10px; color: var(--text-muted); overflow-wrap: anywhere; }
  .alert { margin: 0; color: var(--in-error); font-size: 12.5px; }
  .help { margin: 0; color: var(--text-muted); font-size: 12.5px; line-height: 1.5; }
  .words-entry { display: flex; flex-direction: column; gap: 12px; }
  .words { display: grid; grid-template-columns: repeat(4, 1fr); gap: 8px 14px; margin: 0; padding: 0; list-style: none; }
  @container (max-width: 520px) { .words { grid-template-columns: repeat(2, 1fr); } }
  .words li { display: flex; align-items: center; gap: 6px; min-width: 0; }
  .words li > span { width: 18px; flex: none; text-align: right; font-size: 11.5px; }
  .words input { min-width: 0; width: 100%; font-family: var(--font-mono); }
</style>
