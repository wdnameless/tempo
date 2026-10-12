// src/overlay/main.tsx
// Mounts the standalone Handy-style STT overlay window.

import React from 'react';
import ReactDOM from 'react-dom/client';
import RecordingOverlay from './RecordingOverlay';
import '../index.css';
import './overlay.css';

const rootElement = document.getElementById('root');
if (rootElement) {
  ReactDOM.createRoot(rootElement).render(
    <React.StrictMode>
      <RecordingOverlay />
    </React.StrictMode>,
  );
}
