import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import './styles/global.css';
import App from './App';
import { installChunkLoadRecovery } from './core/chunkRecovery';
import { seedDevToken } from './core/session';

installChunkLoadRecovery();
seedDevToken();

const container = document.getElementById('root');
if (!container) throw new Error('#root is missing from index.html');

// App initially renders null while creating the router. Keep the fallback
// through that empty commit and remove it before the first populated paint.
const startup = document.getElementById('pm-startup');
if (startup) {
  const observer = new MutationObserver(() => {
    if (!container.firstElementChild) return;
    observer.disconnect();
    startup.remove();
  });
  observer.observe(container, { childList: true });
}

createRoot(container).render(
  <StrictMode>
    <App />
  </StrictMode>,
);
