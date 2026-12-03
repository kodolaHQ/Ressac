// The unit suite means macOS's keyboard wherever it runs (Node gives the host's `navigator.platform`): the PC cases (Linux, Windows) set it
// themselves (`asPlatform` in test/pc-keys.test.ts).
Object.defineProperty(globalThis.navigator, "platform", { value: "MacIntel", configurable: true });
