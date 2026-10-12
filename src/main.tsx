import React, { useEffect, useState } from "react";
import ReactDOM from "react-dom/client";
import App from "./App";
import { MiniOverlay, useOverlayDismiss } from "./components/MiniOverlay";
import { QuickPopup } from "./components/translate/QuickPopup";
import { OcrOverlay } from "./components/translate/OcrOverlay";
import { CaptureOverlay } from "./components/screenshot/CaptureOverlay";
import { dbReady } from "./services/db";
import { isTauri } from "./services/platform";
import { installSearchRegistry } from "./services/searchRegistry";
import "./index.css";

/** Routes the webview to the right root: main app, mini overlay, or quick translate popup. */
function Root() {
  const isTranslatePopup = window.location.search.includes('window=translate-popup');
  if (isTranslatePopup) {
    return <QuickPopup />;
  }
  const isTranslateOcr = window.location.search.includes('window=translate-ocr');
  if (isTranslateOcr) {
    return <OcrOverlay />;
  }
  const isScreenshot = window.location.search.includes('window=screenshot');
  if (isScreenshot) {
    return <CaptureOverlay />;
  }
  const isOverlay = window.location.search.includes('window=mini-overlay');
  return isOverlay ? <MiniOverlayWindow /> : <App />;
}
function MiniOverlayWindow() {
  useOverlayDismiss();
  return <MiniOverlay />;
}

function Main() {
  // Outside Tauri there is no IPC, so there is no database to wait for: the
  // browser is a UI preview, and blocking on a command that cannot answer would
  // leave a blank window forever.
  const [ready, setReady] = useState(() => !isTauri());
  const [failed, setFailed] = useState(false);

  useEffect(() => {
    // The palette's registry is filled before the first render either way: it
    // holds commands and result kinds, none of which need the database.
    installSearchRegistry();

    if (!isTauri()) return;
    dbReady()
      .then(() => setReady(true))
      .catch((err) => {
        console.error("Failed to initialize database:", err);
        setFailed(true);
      });
  }, []);

  if (failed) {
    // A blank themed surface rather than a half-initialised app: without the
    // database every screen would render empty lists that look like real data.
    return <div className="min-h-screen bg-[var(--bg)] text-[var(--text)]" />;
  }

  if (!ready) {
    return <div className="min-h-screen bg-[var(--bg)] text-[var(--text)]" />;
  }

  return <Root />;
}

ReactDOM.createRoot(document.getElementById("root") as HTMLElement).render(
  <React.StrictMode>
    <Main />
  </React.StrictMode>,
);
