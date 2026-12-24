import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import { createBrowserRouter, RouterProvider } from 'react-router-dom';
import { App } from './app.tsx';
import './style.css';

// The data router lets the invoice editor wait for a save before navigation.
const router = createBrowserRouter([{ path: '*', element: <App /> }]);
createRoot(document.getElementById('root')!).render(<StrictMode><RouterProvider router={router} /></StrictMode>);
if ('serviceWorker' in navigator && import.meta.env.PROD) navigator.serviceWorker.register('/sw.js').catch(() => {});
// After an update, an open page may ask for a file of the old version. Loading the page again gets the new one.
window.addEventListener('vite:preloadError', e => { if (navigator.onLine && !sessionStorage.getItem('reloaded')) { e.preventDefault(); sessionStorage.setItem('reloaded', '1'); location.reload(); } });
