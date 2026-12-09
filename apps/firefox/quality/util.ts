import os from "node:os";

export const escapeRegExp = (s: string): string => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

// The reference folder and the recap name the platform the same way as the journey cards' `platforms` field.
export const platformName = (p: NodeJS.Platform = process.platform): "mac" | "windows" | "linux" => (p === "darwin" ? "mac" : p === "win32" ? "windows" : "linux");

export const defaultQualityDir = (): string => `${os.homedir()}/.ressac-quality`;
