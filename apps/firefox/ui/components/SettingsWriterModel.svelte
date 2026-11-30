<script lang="ts">
  import { untrack } from "svelte";
  import { fade } from "svelte/transition";
  import { DEFAULT_OWN_ENGINE, modelField, type OwnEngine } from "../../shared/settings";
  import { api, appState } from "../state.svelte";
  import { t } from "../i18n.svelte";
  import OllamaModelPicker from "./OllamaModelPicker.svelte";
  import SettingsRow from "./SettingsRow.svelte";

  // « Modèle de rédaction » (Réglages › Agent, Rédaction = « Votre modèle »): a model of « Votre modèle »'s own engine,
  // listed as its picker lists them; "" = the agent's model. Its own setting: changing the agent's model keeps it.
  const s = api.settings;
  const engine = $derived<OwnEngine>(appState.value?.settings.ownEngine ?? DEFAULT_OWN_ENGINE);
  const value = $derived(appState.value?.settings.writerModel ?? "");
  const agentModel = $derived(engine.kind === "ollama" ? engine.ollamaModel : engine.apiModel);
  const unset = $derived(t("settings-ai-writer-model-same", { model: agentModel || "none" }));
  const choose = (model: string) => {
    if (modelField.safeParse(model).success) api.dispatch({ type: "chooseWriterModel", model });
  };

  let ollamaGone = $state(false);
  /** The API's models, as « Votre modèle » reads them (its saved key); only the latest read applies. */
  let listed = $state<string[] | null>(null);
  let reads = 0;
  async function readModels() {
    const n = ++reads;
    if (engine.kind !== "api" || !engine.apiUrl) return void (listed = null);
    const r = await s.ownModels(engine.apiUrl);
    if (n === reads) listed = r.ok && r.models.length ? r.models : null;
  }
  $effect(() => {
    void engine.kind;
    void engine.apiUrl;
    untrack(() => void readModels());
  });
  const gone = $derived(engine.kind === "ollama" ? ollamaGone : value !== "" && !!listed && !listed.includes(value));
</script>

<SettingsRow label={t("settings-ai-writer-model")} id="ai-writer-model" testid="ai-writer-model" help={t("settings-ai-writer-model-help")}>
  {#if engine.kind === "ollama"}
    <OllamaModelPicker url={engine.ollamaUrl} {value} {unset} bind:gone={ollamaGone} onchange={choose} />
  {:else}
    <div class="picker">
      {#if listed}
        <select id="ai-writer-model" data-testid="ai-writer-model-api" {value} onchange={(e) => choose(e.currentTarget.value)}>
          <option value="">{unset}</option>
          {#if gone}<option {value}>{t("settings-ai-writer-model-unlisted", { name: value })}</option>{/if}
          {#each listed as m (m)}<option value={m}>{m}</option>{/each}
        </select>
      {:else}
        <input id="ai-writer-model" data-testid="ai-writer-model-api" {value} placeholder={unset} spellcheck="false" onchange={(e) => choose(e.currentTarget.value.trim())} />
      {/if}
      <button data-testid="ai-writer-model-refresh" onclick={() => void readModels()}>{t("agent-ollama-refresh")}</button>
    </div>
  {/if}
  {#snippet below()}
    {#if gone}<span class="pill appear" data-tone="warn" role="status" data-testid="ai-writer-model-gone" out:fade={{ duration: 150 }}>{t("settings-ai-writer-model-gone", { name: value })}</span>{/if}
  {/snippet}
</SettingsRow>

<style>
  /* As OllamaModelPicker.svelte. */
  .picker { display: flex; align-items: center; gap: 8px; flex: 1; min-width: 0; max-width: 100%; }
  .picker > :is(select, input) { flex: 1; min-width: 0; }
</style>
