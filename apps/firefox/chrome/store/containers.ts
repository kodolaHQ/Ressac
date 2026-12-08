import { DEFAULT_PROFILE, type ProfileId } from "../../shared/model";

const { ContextualIdentityService } = ChromeUtils.importESModule("moz-src:///toolkit/components/contextualidentity/ContextualIdentityService.sys.mjs");
const { ContainerLabel, ContainersCallback, ContainersStore, DefaultIdentity } = ChromeUtils.importESModule("moz-src:///toolkit/components/uniffi-bindgen-gecko-js/components/generated/RustFxcontainers.sys.mjs");

/** Internal identity name of a login profile's container. */
// Stored format kept across the rename to Ressac: the key of every container in the profile's containers.json.
export const internalName = (id: ProfileId) => `userContextIdInternal.webaios-${id}`;

const created = new Set<(profile: ProfileId) => void>();
/** Told when a login profile's container is first created here (sync waits for it to write that profile's decisions). */
export const onContainerCreated = (listener: (profile: ProfileId) => void): void => void created.add(listener);

type StoredIdentity = { userContextId: number; public: boolean; name?: string };
type StoredDoc = { lastUserContextId: number; identities: StoredIdentity[] };

/**
 * Changes Firefox's containers document and swaps in a store opened on it.
 * shortcut: since Firefox 162 the identities live in a Rust store (fxcontainers) with no call that makes or drops a private
 * non-policy identity, so this edits the store's own document; recheck after a Firefox upgrade.
 */
function rewrite(change: (doc: StoredDoc) => void): void {
  ContextualIdentityService.ensureDataReady();
  const old = ContextualIdentityService._store;
  const saved = old.serialize();
  const doc = JSON.parse(new TextDecoder().decode(saved)) as StoredDoc;
  change(doc);
  const service = ContextualIdentityService;
  const callback = new (class extends ContainersCallback {
    persist() {
      service.saveSoon();
    }
  })();
  // Opened before the swap: a document it refuses throws here and the old store stays (Firefox's own fallback on a bad
  // file resets every container). The binding checks `instanceof Uint8Array` in its own global: its constructor builds the bytes.
  // The defaults an enterprise policy sets label the containers the user has not renamed: the seed _openStore passes.
  const seed = Services.policies?.getActivePolicies()?.Containers?.Default?.map(
    (d: { icon: string; color: string; name: string }) =>
      new DefaultIdentity({ icon: service._icon(d.icon), color: service._color(d.color), label: new ContainerLabel.Name({ name: d.name }) }),
  );
  const next = ContainersStore.init(new saved.constructor(new TextEncoder().encode(JSON.stringify(doc))), seed, callback);
  old.unsetCallback();
  ContextualIdentityService._store = next;
  ContextualIdentityService.saveSoon();
}

/**
 * userContextId of a login profile: 0 for the default one, else a private container (invisible to add-ons) created on first use.
 * Not a policy identity: Firefox's enterprise policies (SitePolicies) wipe every policy identity they do not list.
 */
export function containerFor(profile: ProfileId): number {
  if (profile === DEFAULT_PROFILE) return 0;
  const name = internalName(profile);
  const found = ContextualIdentityService.getPrivateIdentity(name);
  if (found) return found.userContextId;
  let userContextId = 0;
  rewrite((doc) => {
    // The store's own rule (next_user_context_id): the last id stays reserved.
    if (!(doc.lastUserContextId < 0xffffffff - 1)) throw new Error("no container id left");
    userContextId = ++doc.lastUserContextId;
    doc.identities.push({ userContextId, public: false, icon: "", color: "", name } as StoredIdentity);
  });
  for (const l of created) l(profile);
  return userContextId;
}

/** userContextId of a login profile's container if it exists (0 for the default one), else null: never creates one. */
export function existingContainer(profile: ProfileId): number | null {
  if (profile === DEFAULT_PROFILE) return 0;
  return ContextualIdentityService.getPrivateIdentity(internalName(profile))?.userContextId ?? null;
}

/** Removes the container of a login profile and wipes its cookies and storage, as removePolicyIdentity does. */
export function removeContainer(profile: ProfileId): void {
  const userContextId = existingContainer(profile);
  if (userContextId === null || !userContextId) return;
  Services.clearData.deleteDataFromOriginAttributesPattern({ userContextId });
  rewrite((doc) => void (doc.identities = doc.identities.filter((i) => i.userContextId !== userContextId)));
}

/** userContextId of site app `id`'s private container (`userContextIdInternal.webaios-site-<id>`), created on first use. */
export const siteContainer = (id: string): number => containerFor(`site-${id}`);

/** Private identities' names by id, read once per store (every request asks: see sites.ts's request guard). */
let names: { store: unknown; byId: Map<number, string> } | null = null;

/** Is this a private container whose internal name starts with `userContextIdInternal.webaios-<prefix>` (the stored format kept across the rename)? */
function hasPrefix(userContextId: number, prefix: string): boolean {
  if (!userContextId) return false;
  ContextualIdentityService.ensureDataReady();
  const store = ContextualIdentityService._store;
  let read = names;
  if (!read || read.store !== store) {
    const doc = JSON.parse(new TextDecoder().decode(store.serialize())) as StoredDoc;
    read = names = { store, byId: new Map(doc.identities.filter((i) => !i.public && i.name).map((i) => [i.userContextId, i.name!])) };
  }
  return !!read.byId.get(userContextId)?.startsWith(internalName(prefix));
}

/** Is this the container of a site app (open or not)? The request guard refuses every page of one whose app is closed. */
export const isSiteContainer = (userContextId: number): boolean => hasPrefix(userContextId, "site-");

/** Wipes a container's cookies and storage (waited for, as invisible.ts's clearContainer), then drops its identity. */
async function wipe(profile: ProfileId): Promise<void> {
  const userContextId = existingContainer(profile);
  if (userContextId === null) return;
  await new Promise<void>((ok) => Services.clearData.deleteDataFromOriginAttributesPattern({ userContextId }, { onDataDeleted: () => ok() }));
  removeContainer(profile);
}

/** Wipes site app `id`'s cookies and storage, then drops its identity. */
export const removeSiteContainer = (id: string): Promise<void> => wipe(`site-${id}`);

/** userContextId of agent app `folder`'s private container (`userContextIdInternal.webaios-app-<folder>`), created on first use. */
export const appContainer = (folder: string): number => containerFor(`app-${folder}`);

/** Is this the container of an agent app (running or not)? The request guard refuses every page of one whose app is not open. */
export const isAppContainer = (userContextId: number): boolean => hasPrefix(userContextId, "app-");

/** « Supprimer »: agent app `folder`'s cookies and storage are wiped, then its identity dropped. */
export const removeAppContainer = (folder: string): Promise<void> => wipe(`app-${folder}`);
