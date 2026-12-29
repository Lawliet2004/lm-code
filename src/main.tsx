import React from "react";
import { isTauri } from "@tauri-apps/api/core";
import ReactDOM from "react-dom/client";
import "./tokens.css";
import { ErrorBoundary } from "./components/ErrorBoundary";
import { applyAppearance, loadAppearance } from "./lib/appearance";

if (isTauri() && navigator.userAgent.includes("Linux")) {
  document.documentElement.dataset.webkitGtk = "true";
}
applyAppearance(loadAppearance());

window.addEventListener("unhandledrejection", (event) => {
  console.error("Unhandled promise rejection:", event.reason);
});

const isVoicePill =
  typeof window !== "undefined" &&
  new URLSearchParams(window.location.search).get("window") === "voice-pill";

// Resolve the selected window before React's first commit. An empty Suspense
// fallback here delayed the whole application, even with cached local assets.
const windowModule = isVoicePill
  ? import("./components/VoicePill").then(m => m.VoicePillWindow)
  : import("./App").then(m => m.default);

function mount(WindowContent: React.ComponentType) {
  ReactDOM.createRoot(document.getElementById("root") as HTMLElement).render(
    <React.StrictMode>
      <ErrorBoundary>
        <React.Suspense fallback={null}><WindowContent /></React.Suspense>
      </ErrorBoundary>
    </React.StrictMode>,
  );
}

void windowModule.then(mount, error => mount(() => { throw error; }));
