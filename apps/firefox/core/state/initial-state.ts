import { randomUUID } from "node:crypto";
import { DEFAULT_AURA } from "../../shared/aura";
import { DEFAULT_CLAUDE_ENGINE, DEFAULT_CODEX_ENGINE, DEFAULT_OWN_ENGINE } from "../../shared/settings";
import { DEFAULT_PROFILE, type BrowserState } from "../../shared/model";

export function initialState(genId: () => string = randomUUID): BrowserState {
  const space = genId();
  return {
    version: 3,
    spaces: [{ id: space, name: "Perso", icon: "🏠", pinned: [], folders: [], private: false, profile: DEFAULT_PROFILE, aura: DEFAULT_AURA }],
    profiles: [{ id: DEFAULT_PROFILE }],
    essentials: [],
    siteBar: [],
    tabs: {},
    windows: [
      {
        id: genId(),
        activeSpace: space,
        order: { [space]: [] },
        active: { [space]: null },
        compact: false,
        agentPanelOpen: false,
        recentlyClosed: [],
        frame: null,
      },
    ],
    settings: { engine: "google", customEngine: null, agentProfile: "claude", agentMode: "browser", agentView: "chat", agentPanelWidth: 420, sidebarWidth: 240, codexEngine: { ...DEFAULT_CODEX_ENGINE }, claudeEngine: { ...DEFAULT_CLAUDE_ENGINE }, ownEngine: { ...DEFAULT_OWN_ENGINE }, chatModels: { claude: "", codex: "" }, onboarded: false, seenVersion: null, hints: { enabled: true, seen: [] }, sidebarSide: "left", shortcuts: {}, vimMode: false, extensionQuarantine: true, startOnHome: true, auraMotion: true, auraMotionChosen: false, saveMemory: false, saveMemoryChosen: false, appearance: "system", language: "system", aiEnabled: false, lab: false, agentDomains: [], machineIdleMinutes: 5, writer: null, writerModel: "" },
    update: null,
    notices: [],
    locale: "en",
    aiSetup: false,
    welcomeReplay: false,
    syncedSettingsArrived: false,
    syncRequest: null,
    syncLinked: null,
    syncSecrets: false,
    syncSpacesChoice: null,
  };
}
