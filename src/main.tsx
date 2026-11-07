import React, { useEffect, useState } from "react";
import ReactDOM from "react-dom/client";
import { invoke } from "@tauri-apps/api/core";
import App from "./App";
import { MiniOverlay, useOverlayDismiss } from "./components/MiniOverlay";
import { QuickPopup } from "./components/translate/QuickPopup";
import { OcrOverlay } from "./components/translate/OcrOverlay";
import { CaptureOverlay } from "./components/screenshot/CaptureOverlay";
import { RecordingOverlay } from "./overlay/RecordingOverlay";
import { PillRoot } from "./components/interview/pill/PillRoot";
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
  // The dictation overlay is a second window, but it must load the SAME document
  // as every other window. A dedicated page (`src/overlay/index.html`) built and
  // created fine, yet its WebView2 controller never initialised on Windows: the
  // window existed, could not be queried, and never rendered — so the Handy-style
  // animation never appeared on any screen. Routing through `index.html` puts it
  // on the path every working window in this app already uses.
  const isRecordingOverlay = window.location.search.includes('window=stt-overlay');
  if (isRecordingOverlay) {
    return <RecordingOverlay />;
  }
  const isInterviewPill = window.location.search.includes('window=interview-pill');
  if (isInterviewPill) {
    return <PillRoot />;
  }
  const isOverlay = window.location.search.includes('window=mini-overlay');
  return isOverlay ? <MiniOverlayWindow /> : <App />;
}
function MiniOverlayWindow() {
  useOverlayDismiss();
  return <MiniOverlay />;
}
export interface DbFatalErrorProps {
  error: string;
  onRetry?: () => void;
}

export function DbFatalError({ error, onRetry = () => window.location.reload() }: DbFatalErrorProps) {
  return (
    <div
      role="alert"
      data-testid="db-fatal-error"
      className="min-h-screen flex flex-col items-center justify-center p-6 bg-[var(--bg)] text-[var(--text)]"
    >
      <div className="max-w-md w-full p-6 rounded-xl border border-[var(--border)] bg-[var(--surface)] shadow-lg space-y-4 text-center">
        <h1 className="text-xl font-bold tracking-tight text-[var(--text)]">
          Database Error
        </h1>
        <p className="text-sm text-[var(--text-muted)] break-words" data-testid="db-fatal-error-message">
          {error}
        </p>
        <button
          type="button"
          data-testid="db-fatal-retry-btn"
          onClick={onRetry}
          className="px-4 py-2 text-sm font-medium rounded-lg bg-[var(--accent)] text-[var(--accent-fg)] hover:opacity-90 transition-opacity cursor-pointer"
        >
          Retry
        </button>
      </div>
    </div>
  );
}

export function Main() {
  // Outside Tauri there is no IPC, so there is no database to wait for: the
  // browser is a UI preview, and blocking on a command that cannot answer would
  // leave a blank window forever.
  const [ready, setReady] = useState(() => !isTauri());
  const [failed, setFailed] = useState(false);
  const [errorMessage, setErrorMessage] = useState<string | null>(null);

  useEffect(() => {
    // The palette's registry is filled before the first render either way: it
    // holds commands and result kinds, none of which need the database.
    installSearchRegistry();

    if (!isTauri()) return;
    // Prebuild the hidden STT overlay window while the user settles in: building
    // it lazily on the first hotkey press races first paint and flashes the bare
    // titled window (white "Tempo STT" strip) before React paints the pill.
    void invoke('stt_prepare_overlay').catch(() => {});
    dbReady()
      .then(() => setReady(true))
      .catch((err) => {
        console.error("Failed to initialize database:", err);
        setErrorMessage(err instanceof Error ? err.message : String(err));
        setFailed(true);
      });
  }, []);

  if (failed) {
    return (
      <DbFatalError
        error={errorMessage || "Failed to initialize database"}
        onRetry={() => window.location.reload()}
      />
    );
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
