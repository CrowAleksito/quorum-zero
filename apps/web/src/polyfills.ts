import { Buffer } from "buffer";

const g = globalThis as Record<string, unknown>;

if (typeof g["global"] === "undefined") {
  g["global"] = globalThis;
}

if (typeof g["Buffer"] === "undefined") {
  g["Buffer"] = Buffer;
}

if (typeof g["process"] === "undefined") {
  g["process"] = {
    env: {},
    browser: true,
    version: "",
    versions: {},
    pid: 1,
    nextTick(cb: (...args: unknown[]) => void, ...args: unknown[]): void {
      queueMicrotask(() => cb(...args));
    },
  };
}
