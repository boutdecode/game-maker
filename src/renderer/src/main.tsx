import { createRoot } from 'react-dom/client';
import { App } from './App';
import { webBridge } from './web';
import './styles.css';

// Sans le preload d'Electron, l'interface est ouverte dans un navigateur : elle parle au serveur web.
window.gm ??= webBridge();

createRoot(document.getElementById('root')!).render(<App />);
