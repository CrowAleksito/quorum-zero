import { Buffer } from "buffer";
import { StrictMode } from "react";
import { createRoot } from "react-dom/client";

// Provide Web-compatible Buffer global required by circomlibjs & stellar-base in browsers
if (typeof globalThis.Buffer === "undefined") {
  Object.assign(globalThis, { Buffer });
}

import { App } from "./App";
import "./styles.css";

const rootEl = document.getElementById("root");
if (!rootEl) {
  throw new Error("Root container #root not found");
}

createRoot(rootEl).render(
  <StrictMode>
    <App />
  </StrictMode>
);
