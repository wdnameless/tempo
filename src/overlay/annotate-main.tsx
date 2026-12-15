import React from 'react';
import ReactDOM from 'react-dom/client';
import AnnotateOverlay from './AnnotateOverlay';

const rootElement = document.getElementById('root');
if (rootElement) {
  ReactDOM.createRoot(rootElement).render(
    <React.StrictMode>
      <AnnotateOverlay />
    </React.StrictMode>,
  );
}
