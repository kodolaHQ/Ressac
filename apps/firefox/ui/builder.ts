import type { ApiRessac } from "../shared/api";
import type { ApiFirefox } from "./api";

/** `api.home` as the builder reads it (followDisappearances): only the widgets of the Firefox read. */
export function homeListForBuilder(api: Pick<ApiFirefox, "home">): Pick<ApiRessac["home"], "read" | "onChange"> {
  return { read: async () => (await api.home.read()).widgets, onChange: api.home.onChange };
}
