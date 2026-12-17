import React from "react";
import ReactDOM from "react-dom/client";
import "./tokens.css";
import App from "./App";
import { VoicePillWindow } from "./components/VoicePill";
import { ErrorBoundary } from "./components/ErrorBoundary";
import { applyAppearance, loadAppearance } from "./lib/appearance";

applyAppearance(loadAppearance());

window.addEventListener("unhandledrejection", (event) => {
  console.error("Unhandled promise rejection:", event.reason);
});

const isVoicePill =
  typeof window !== "undefined" &&
  new URLSearchParams(window.location.search).get("window") === "voice-pill";

ReactDOM.createRoot(document.getElementById("root") as HTMLElement).render(
  <React.StrictMode>
    <ErrorBoundary>
      {isVoicePill ? <VoicePillWindow /> : <App />}
    </ErrorBoundary>
  </React.StrictMode>,
);
