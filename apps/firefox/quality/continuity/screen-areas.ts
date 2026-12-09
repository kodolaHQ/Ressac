// The area of each continuity screen, in one place for screens.ts and for the runner (no browser code here).
const AREAS: Record<string, string> = {
  home: "home-widgets",
  sidebar: "spaces",
  "command-bar": "command-bar",
  "command-bar-text": "command-bar",
  "agent-panel-wide": "agent",
  "agent-panel-narrow": "agent",
  "access-card": "agent",
  welcome: "first-launch",
};

export const screenArea = (screen: string): string | undefined => (screen.startsWith("settings-") ? "settings" : AREAS[screen]);

/** The screen of a recap id `continuity/<screen>-<theme>`; undefined for any other id. */
export const screenOf = (id: string): string | undefined => /^continuity\/(.+)-(?:light|dark)$/.exec(id)?.[1];
