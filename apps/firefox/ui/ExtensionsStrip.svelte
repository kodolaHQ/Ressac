<script lang="ts">
  import { t } from "./i18n.svelte";
  import type { AddonButton, PendingUpdate } from "../chrome/window/addons";

  // The add-on buttons of the active window (chrome/window/addons.ts), copied into this document like ui/api.ts does.
  // The window announces changes itself (onChange, every tab switch).
  const addons = window.parent.ressacWindow!.addons;
  let buttons = $state<AddonButton[]>(structuredClone(addons.buttons()));
  let updates = $state<PendingUpdate[]>(structuredClone(addons.updates()));
  let open = $state(false);

  $effect(() => {
    const off = addons.onChange(() => {
      buttons = structuredClone(addons.buttons());
      updates = structuredClone(addons.updates());
    });
    window.addEventListener("unload", off, { once: true });
    return off;
  });

  const pinned = $derived(buttons.filter((b) => b.pinned));
  const unpinned = $derived(buttons.filter((b) => !b.pinned));
  const act = (f: () => void) => () => {
    open = false;
    f();
  };
</script>

{#snippet button(b: AddonButton)}
  <button
    class="action"
    class:no-icon={!b.icon}
    class:stopped={b.stopped}
    data-letter={b.name.charAt(0)}
    data-testid="action-extension"
    data-id={b.id}
    title={b.stopped ? t("sidebar-extensions-stopped", { name: b.name }) : b.title}
    aria-label={b.stopped ? t("sidebar-extensions-stopped", { name: b.name }) : b.title}
    disabled={!b.enabled}
    onclick={(e) => {
      addons.click(b.id, structuredClone(e.currentTarget.getBoundingClientRect().toJSON()));
      open = false;
    }}
  >
    <!-- Its own layer: dimmed while stopped, the mark over it is not. -->
    {#if b.icon}<span class="icon" style:background-image={`url("${b.icon}")`}></span>{/if}
    <!-- Stopped: no badge, the count is about a page it no longer sees. Always rendered, the mark fades in and out. -->
    {#if b.badge && !b.stopped}<span class="badge" style:background-color={b.badgeColor} style:color={b.badgeTextColor}>{b.badge}</span>{/if}
    <span class="stop" aria-hidden="true"><svg viewBox="0 0 10 10"><path d="M3.3 4.5V3.4a1.7 1.7 0 0 1 3.4 0v1.1" /><rect x="2.3" y="4.5" width="5.4" height="3.9" rx="1" /></svg></span>
  </button>
{/snippet}

<div class="extensions" data-testid="extensions-bar">
  {#each pinned as b (b.id)}{@render button(b)}{/each}
  <button class="menu" data-testid="menu-extensions" aria-label={t("sidebar-extensions")} title={t("sidebar-extensions")} aria-expanded={open} onclick={() => (open = !open)}>
    ⧉{#if updates.length > 0}<span class="point"></span>{/if}
  </button>
</div>
{#if open}
  <!-- In the sidebar, never over the page. -->
  <div class="panel" data-testid="extensions-panel" role="region" aria-label={t("sidebar-extensions")}>
    {#if buttons.length === 0}<p class="empty">{t("sidebar-extensions-none")}</p>{/if}
    <ul>
      {#each unpinned as b (b.id)}
        <li data-testid="extension-bar-row">
          {@render button(b)}
          <span class="name">{b.name}</span>
          <button class="link" onclick={() => addons.pin(b.id, true)}>{t("sidebar-extensions-pin")}</button>
        </li>
      {/each}
      {#each pinned as b (b.id)}
        <li data-testid="extension-bar-row">
          <span class="name">{b.name}</span>
          <button class="link" onclick={() => addons.pin(b.id, false)}>{t("sidebar-extensions-unpin")}</button>
        </li>
      {/each}
      {#each updates as u (u.id)}
        <li data-testid="extension-update">
          <span class="name">{t("sidebar-extensions-update-pending", { name: u.name })}</span>
          <button class="link" onclick={act(() => addons.reviewUpdate(u.id))}>{t("sidebar-extensions-update-review")}</button>
        </li>
      {/each}
    </ul>
    <button class="manage" onclick={act(() => addons.manage())}>{t("sidebar-extensions-manage")}</button>
    <button class="manage" onclick={act(() => addons.findMore())}>Trouver des modules</button>
  </div>
{/if}

<style>
  .extensions { display: flex; align-items: center; gap: 2px; flex: none; -webkit-app-region: no-drag; }
  .action { all: unset; position: relative; width: 24px; height: 24px; flex: none; border-radius: 7px; transition: transform var(--tap), background-color var(--tap); }
  .action:hover:not(:disabled), .menu:hover { background-color: color-mix(in srgb, var(--accent) 12%, transparent); }
  .action:active:not(:disabled), .menu:active, .link:active, .manage:active { transform: scale(0.97); }
  .action:disabled { opacity: 0.4; }
  /* Without an icon: the first letter of the name. */
  .action.no-icon::after { content: attr(data-letter); position: absolute; inset: 4px; display: grid; place-content: center; border-radius: 4px; background: linear-gradient(135deg, var(--a1), var(--a2)); color: var(--on-color); font-size: 10px; font-weight: 600; text-transform: uppercase; transition: opacity var(--tap), filter var(--tap); }
  /* Stopped on a quarantined site: the icon dims and greys, a lock fades in at its corner (in place of the badge). */
  .icon { position: absolute; inset: 4px; background-position: center; background-repeat: no-repeat; background-size: 16px; transition: opacity var(--tap), filter var(--tap); }
  .stopped .icon, .stopped.no-icon::after { opacity: 0.45; filter: grayscale(1); }
  .stop { position: absolute; z-index: 1; right: -1px; bottom: -1px; width: 11px; height: 11px; display: grid; place-content: center; border-radius: 50%; background: var(--sheet); box-shadow: 0 0 0 1px var(--border); color: var(--text); opacity: 0; transform: scale(0.6); pointer-events: none; transition: opacity var(--tap), transform var(--tap); }
  .stopped .stop { opacity: 1; transform: none; transition: opacity var(--spring-d) var(--spring), transform var(--spring-d) var(--spring); }
  .stop svg { width: 9px; height: 9px; fill: none; stroke: currentColor; stroke-width: 1.2; stroke-linecap: round; }
  .badge { position: absolute; right: 0; bottom: 0; padding: 0 2px; border-radius: 2px; font-size: 9px; line-height: 12px; pointer-events: none; }
  .menu { all: unset; position: relative; width: 28px; height: 28px; display: grid; place-content: center; border-radius: 8px; color: var(--text-muted); font-size: 18px; transition: transform var(--tap), background-color var(--tap); }
  .point { position: absolute; right: 4px; top: 4px; width: 7px; height: 7px; border-radius: 50%; background: var(--in-error); box-shadow: 0 0 0 1.5px var(--sheet); }
  /* min-width: 0: without it a long name (nowrap) would widen the panel, a flexible item of the row, out of the bar. */
  .panel { -webkit-app-region: no-drag; flex-basis: 100%; min-width: 0; max-width: 100%; box-sizing: border-box; margin-top: 6px; padding: 6px; border: 1px solid var(--glass-edge); border-radius: 12px; background: var(--glass-hi); animation: ressac-rise var(--spring-d) var(--spring) backwards; }
  ul { list-style: none; margin: 0; padding: 0; }
  li { display: flex; align-items: center; gap: 6px; padding: 2px 4px; }
  .name { flex: 1; min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; color: var(--text); }
  .link, .manage { all: unset; padding: 3px 7px; border-radius: 7px; color: var(--text-muted); font-size: 12px; transition: transform var(--tap), background var(--tap); }
  .link { flex: none; white-space: nowrap; }
  .link:hover, .manage:hover { background: color-mix(in srgb, var(--accent) 12%, transparent); color: var(--text); }
  .manage { display: block; margin-top: 2px; }
  .empty { margin: 4px; color: var(--text-muted); font-size: 12px; }
</style>
