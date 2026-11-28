<script lang="ts">
  import RemoteFrame, { type RemoteFrameHandle } from "./RemoteFrame.svelte";
  import { api } from "./state.svelte";
  import { t } from "./i18n.svelte";
  import { getContext } from "svelte";
  import { HOME_THEME, widgetMessage, type WidgetTheme } from "./widget-message";

  /**
   * A widget shown in its isolated frame (RemoteFrame: out of the parent process, sandboxed, opaque origin), with no
   * access to the interface. It receives its data through postMessage; its links go through api.home.open.
   */
  let {
    widget,
    data,
    size,
    state: appState,
    day,
  }: {
    widget: { id: string; name: string; src: string | null };
    data: unknown;
    size: { w: number; h: number };
    state: { status: string; lastUpdate: string | null };
    /** Opened from « Votre journée »: the clicked item's day, passed on to the display. */
    day?: string;
  } = $props();

  const homeTheme = getContext<(() => WidgetTheme | undefined) | undefined>(HOME_THEME);
  const theme = $derived(homeTheme?.());

  let frame = $state<RemoteFrameHandle>();
  let width = $state(0);
  let height = $state(0);

  /** The frame shows the served copy (CSP, guard): never a page it navigated to. */
  // Without the fragment: a widget that sets its own #hash stays on its copy.
  const accept = (uri: string) => uri.split("#")[0] === widget.src;

  function send() {
    void frame?.send(
      widgetMessage({
        data: $state.snapshot(data),
        size: { w: size.w, h: size.h },
        px: { width: width, height: height },
        state: { status: appState.status, lastUpdate: appState.lastUpdate },
        day,
        theme,
      }),
    );
  }
  // On each change of data, state or size (loading goes through onload).
  $effect(() => {
    void [data, appState.status, appState.lastUpdate, size.w, size.h, width, height, day, theme];
    send();
  });

  // The widget's link: `ressacOpen` (provided by the guard in the page's world) emits an event the frames' actor
  // forwards. The main process only opens it if a real press by the user just landed in this widget.
  function onMessage(name: string, d: { url?: unknown }) {
    if (name === "open" && typeof d.url === "string") api.home.open(d.url, widget.id);
  }

  // The widget only takes the keyboard under the pointer (a click by the user): a focus() from its code is handed back
  // to the interface element that had it.
  let before = document.activeElement instanceof HTMLElement && document.activeElement !== document.body ? document.activeElement : null;
  function onFocusin(e: FocusEvent) {
    if (e.target === frame?.element) guardFocus();
    else if (e.target instanceof HTMLElement) before = e.target;
  }
  function guardFocus() {
    setTimeout(() => {
      const b = frame?.element as HTMLElement | undefined;
      if (!b || !document.hasFocus() || document.activeElement !== b || b.matches(":hover")) return;
      if (before?.isConnected) before.focus();
      else b.blur();
    });
  }
</script>

<svelte:window onfocusin={onFocusin} />

<div class="content" bind:clientWidth={width} bind:clientHeight={height}>
  {#if widget.src}
    <RemoteFrame
      src={widget.src}
      {accept}
      title={widget.name}
      stoppedText={t("frame-stopped")}
      bind:frame
      onload={send}
      onmessage={onMessage}
      onpress={() => api.home.gesture(widget.id)}
      onfocus={guardFocus}
    />
  {:else}
    <p class="empty">{t("home-widget-no-display")}</p>
  {/if}
</div>

<style>
  /* The card background while loading: no white flash in dark mode. */
  .content { flex: 1; min-height: 0; display: flex; background: var(--home-card); }
  .empty { margin: 0; padding: 8px 12px; font-size: 12px; color: var(--home-text-muted); }
</style>
