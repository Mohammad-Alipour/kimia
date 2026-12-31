import React from 'react';
import { createRoot } from 'react-dom/client';
import { App } from './App.js';
import { TrayPopover } from './TrayPopover.js';
import './styles.css';

const el = document.getElementById('root');
if (!el) throw new Error('Missing #root');
const isTrayView = new URLSearchParams(window.location.search).get('view') === 'tray';
createRoot(el).render(
  <React.StrictMode>
    {isTrayView ? <TrayPopover /> : <App />}
  </React.StrictMode>,
);
