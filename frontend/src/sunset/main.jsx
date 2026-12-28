import React from 'react';
import ReactDOM from 'react-dom/client';
import App from './App.jsx';

// Retired routes are no longer mounted. No auth, API or notification provider
// is initialized in the farewell experience.
if ('serviceWorker' in navigator) {
  navigator.serviceWorker.getRegistration('/').then(registration => {
    const worker = registration?.active || registration?.waiting || registration?.installing;
    if (worker && new URL(worker.scriptURL).pathname === '/sw.js') {
      return registration.unregister();
    }
  }).catch(() => {});
}
ReactDOM.createRoot(document.getElementById('root')).render(<React.StrictMode><App /></React.StrictMode>);
