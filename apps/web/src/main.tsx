import "./polyfills";
import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import "./styles.css";

const rootEl = document.getElementById("root");
if (!rootEl) {
  throw new Error("Root container #root not found");
}

const root = createRoot(rootEl);

void import("./App")
  .then(({ App }) => {
    root.render(
      <StrictMode>
        <App />
      </StrictMode>
    );
  })
  .catch((err: unknown) => {
    const pre = document.createElement("pre");
    pre.style.color = "#fda4af";
    pre.style.padding = "24px";
    pre.style.fontFamily = "monospace";
    pre.style.whiteSpace = "pre-wrap";
    const detail = err instanceof Error ? err.stack ?? err.message : String(err);
    pre.textContent = `Failed to initialize QuorumZero Web Console:\n${detail}`;
    rootEl.replaceChildren(pre);
  });
