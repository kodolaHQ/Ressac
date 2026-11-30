<script lang="ts">
  import type { ApiSite } from "../shared/api";
  import { t } from "./i18n.svelte";
  import type { AddonButton } from "../chrome/window/addons";

  // The add-on buttons of the app's window (chrome/window/addons.ts createSiteAddons),
  // copied into this document. Only in the « site » view: on the home or the card a popup would have no page shown.
  // `api` is a prop of the bar, unused here.
  let { onSite }: { api: ApiSite; onSite: boolean } = $props();
  const addons = window.parent.ressacSiteWindow!.addons!;
  let buttons = $state<AddonButton[]>(structuredClone(addons.buttons()));

  $effect(() => {
    const off = addons.onChange(() => (buttons = structuredClone(addons.buttons())));
    window.addEventListener("unload", off, { once: true });
    return off;
  });
</script>

{#if onSite}
  {#each buttons as b (b.id)}
    <button
      class="site-addon"
      class:no-icon={!b.icon}
      class:stopped={b.stopped}
      data-letter={b.name.charAt(0)}
      data-testid="action-extension-site"
      data-id={b.id}
      title={b.stopped ? t("sidebar-extensions-stopped", { name: b.name }) : b.title}
      aria-label={b.stopped ? t("sidebar-extensions-stopped", { name: b.name }) : b.title}
      disabled={!b.enabled}
      onclick={(e) => addons.click(b.id, structuredClone(e.currentTarget.getBoundingClientRect().toJSON()))}
    >
      <!-- Its own layer: dimmed while stopped, the mark over it is not. -->
      {#if b.icon}<span class="icon" style:background-image={`url("${b.icon}")`}></span>{/if}
      <!-- Stopped: no badge, the count is about a page it no longer sees. Always rendered, the mark fades in and out. -->
      {#if b.badge && !b.stopped}<span class="badge" style:background-color={b.badgeColor} style:color={b.badgeTextColor}>{b.badge}</span>{/if}
      <span class="stop" aria-hidden="true"><svg viewBox="0 0 10 10"><path d="M3.3 4.5V3.4a1.7 1.7 0 0 1 3.4 0v1.1" /><rect x="2.3" y="4.5" width="5.4" height="3.9" rx="1" /></svg></span>
    </button>
  {/each}
{/if}

<style>
  .site-addon { all: unset; position: relative; width: 24px; height: 24px; flex: none; border-radius: 5px; -webkit-app-region: no-drag; }
  .site-addon:hover:not(:disabled) { background-color: var(--bg-hover); }
  .site-addon:disabled { opacity: 0.4; }
  /* Without an icon: the first letter of the name. */
  .site-addon.no-icon::after { content: attr(data-letter); position: absolute; inset: 4px; display: grid; place-content: center; border-radius: 4px; background: var(--bg-active); color: var(--text); font-size: 10px; text-transform: uppercase; transition: opacity var(--tap), filter var(--tap); }
  /* Stopped on a quarantined site: the icon dims and greys, a lock fades in at its corner (in place of the badge). */
  .icon { position: absolute; inset: 4px; background-position: center; background-repeat: no-repeat; background-size: 16px; transition: opacity var(--tap), filter var(--tap); }
  .stopped .icon, .stopped.no-icon::after { opacity: 0.45; filter: grayscale(1); }
  .stop { position: absolute; z-index: 1; right: -1px; bottom: -1px; width: 11px; height: 11px; display: grid; place-content: center; border-radius: 50%; background: var(--sheet); box-shadow: 0 0 0 1px var(--border); color: var(--text); opacity: 0; transform: scale(0.6); pointer-events: none; transition: opacity var(--tap), transform var(--tap); }
  .stopped .stop { opacity: 1; transform: none; transition: opacity var(--spring-d) var(--spring), transform var(--spring-d) var(--spring); }
  .stop svg { width: 9px; height: 9px; fill: none; stroke: currentColor; stroke-width: 1.2; stroke-linecap: round; }
  .badge { position: absolute; right: 0; bottom: 0; padding: 0 2px; border-radius: 2px; font-size: 9px; line-height: 12px; pointer-events: none; }
</style>
