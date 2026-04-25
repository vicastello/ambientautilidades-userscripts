import React from 'react';
import ReactDOM from 'react-dom/client';
import '@/shared/theme/tokens.css';
import '@/shared/theme/base.css';
import '@/popup/tailwind.css';
import { App } from './App';

const root = document.getElementById('root');
if (!root) throw new Error('#root not found in options page');

ReactDOM.createRoot(root).render(
  <React.StrictMode>
    <App />
  </React.StrictMode>,
);
