import React from 'react';
import ReactDOM from 'react-dom/client';
import { LiveHud } from './LiveHud';
import { LiveCaptions } from './LiveCaptions';
import { getCurrentWindow } from '@tauri-apps/api/window';
import { isTauri } from '../services/platform';

const captions = isTauri() && getCurrentWindow().label === 'live-captions';

ReactDOM.createRoot(document.getElementById('root')!).render(
  <React.StrictMode>
    {captions ? <LiveCaptions /> : <LiveHud />}
  </React.StrictMode>,
);
