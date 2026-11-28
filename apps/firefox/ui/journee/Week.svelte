<script lang="ts">
  import { t } from "../i18n.svelte";
  import { momentTime, type JourneeView } from "./view";

  /** Seven columns from today: the day's tone, its figures, its moments; one row per day when the tile is narrow. */
  let {
    days,
    narrow,
    locale,
    nameOf,
    open,
    link,
  }: {
    days: JourneeView["days"];
    narrow: boolean;
    locale: string;
    nameOf: (source: string) => string;
    open: (source: string, day: string) => void;
    link: (url: string) => void;
  } = $props();

  const at = (day: string) => new Date(`${day}T12:00:00`);
  const dayName = (day: string, i: number) => {
    if (i === 0) return t("home-journee-today");
    if (i === 1) return t("home-journee-tomorrow");
    const n = at(day).toLocaleDateString(locale, { weekday: "long" });
    return n.charAt(0).toUpperCase() + n.slice(1);
  };
  const date = (day: string) => at(day).toLocaleDateString(locale, { weekday: "short", day: "numeric" });
</script>

<div class="cols" class:narrow data-testid="journee-week">
  {#each days as d, i (d.day)}
    <section class="col" class:today={i === 0} aria-label={dayName(d.day, i)} data-testid="journee-week-day">
      <header>
        <span class="name">{dayName(d.day, i)}</span>
        <span class="date">{date(d.day)}</span>
      </header>
      {#if d.figures.length}
        <div class="figures">
          {#each d.figures as f, k (k)}
            <span class:main={k === 0}><span class="visually-hidden">{f.label} </span>{f.value}{f.unit ?? ""}</span>
          {/each}
        </div>
      {/if}
      {#if d.verdict}
        {@const v = d.verdict}
        <button class="go pill tone-{v.ton}" data-key="{v.widget}:verdict:{d.day}" onclick={() => open(v.widget, d.day)}>
          <span class="kind">{nameOf(v.widget)}</span><span>{v.text}</span>
        </button>
      {/if}
      {#if d.missing.length}
        <span class="missing">{t("home-journee-missing", { names: d.missing.map((n) => n.toLocaleLowerCase(locale)).join(", ") })}</span>
      {/if}
      {#each d.moments as m, k (k)}
        <button class="go moment tone-{m.ton ?? 'neutre'}" data-key="{m.widget}:moment:{d.day}:{k}" data-testid="journee-moment" onclick={() => open(m.widget, d.day)}>
          <span class="when"><span class="dot" aria-hidden="true"></span>{[momentTime(m, locale) ?? t("home-journee-all-day"), nameOf(m.widget)].join(" · ")}</span>
          <span class="what">{m.title}</span>
        </button>
      {/each}
      {#each d.notes as n, k (k)}
        <button class="go moment" data-key="{n.widget}:note:{d.day}:{k}" onclick={() => (n.link ? link(n.link) : open(n.widget, d.day))}><span class="what">{n.text}</span></button>
      {/each}
    </section>
  {/each}
</div>

<style>
  .tone-bon { --tone: var(--running); }
  .tone-mauvais { --tone: var(--in-error); }
  .tone-neutre { --tone: var(--home-text-muted); }
  .cols { display: grid; grid-template-columns: repeat(7, minmax(0, 1fr)); }
  .cols.narrow { grid-template-columns: minmax(0, 1fr); }
  .col { display: flex; flex-direction: column; gap: 8px; min-width: 0; padding: 12px 12px 8px; border-left: 1px solid var(--home-border); }
  .col:first-child { border-left: 0; }
  .narrow .col { border-left: 0; border-top: 1px solid var(--home-border); }
  .narrow .col:first-child { border-top: 0; }
  .col.today { background: var(--bg-hover); border-radius: 12px; }
  header { display: flex; flex-direction: column; gap: 2px; }
  .name { font: 400 16px/1.2 var(--font-display); }
  .today .name { font-weight: 600; }
  .date, .missing { color: var(--home-text-muted); font-size: 12px; }
  .figures { display: flex; flex-wrap: wrap; align-items: baseline; gap: 2px 8px; padding-bottom: 8px; border-bottom: 1px solid var(--home-border); color: var(--home-text-muted); }
  .figures .main { font: 400 21px/1.1 var(--font-display); color: var(--home-text); }
  .go { all: unset; box-sizing: border-box; display: flex; flex-direction: column; gap: 2px; padding: 6px 8px; margin: 0 -8px; border-radius: 8px; cursor: pointer; min-width: 0; transition: background var(--tap); }
  .go:hover { background: var(--bg-hover); }
  .go:focus-visible { outline: 2px solid var(--home-accent); outline-offset: 1px; }
  .pill { margin: 0; padding: 8px 10px; color: var(--tone); background: color-mix(in srgb, var(--tone) 14%, transparent); font-weight: 600; }
  .pill:hover { background: color-mix(in srgb, var(--tone) 22%, transparent); }
  .kind { font-size: 11px; letter-spacing: 0.05em; text-transform: uppercase; opacity: 0.85; }
  .when { font-size: 12px; color: var(--home-text-muted); }
  .dot { display: inline-block; width: 7px; height: 7px; margin-right: 6px; border-radius: 50%; vertical-align: 1px; background: var(--tone); }
  .what { font-weight: 500; overflow-wrap: anywhere; }
  .visually-hidden { position: absolute; width: 1px; height: 1px; overflow: hidden; clip-path: inset(50%); white-space: nowrap; }
</style>
