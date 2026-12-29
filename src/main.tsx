import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import 'katex/dist/katex.min.css';
import './styles/global.css';
import App from './App';
import { installChunkLoadRecovery } from './core/chunkRecovery';
import { seedDevToken } from './core/session';

installChunkLoadRecovery();
seedDevToken();

const container = document.getElementById('root');
if (!container) throw new Error('#root is missing from index.html');

createRoot(container).render(
  <StrictMode>
    <App />
  </StrictMode>,
);
