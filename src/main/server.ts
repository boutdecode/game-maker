// Mode web : le service et l'interface servis sur le réseau, sans fenêtre ni Electron.
//   game-maker --web [--port=7300] [--host=0.0.0.0]
import { existsSync, rmSync } from 'node:fs';
import { networkInterfaces } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { dataDir } from '../core/paths';
import { Studio } from './studio';
import { createWebServer } from './web';

const here = path.dirname(fileURLToPath(import.meta.url));

const option = (name: string) => process.argv.find((arg) => arg.startsWith(`--${name}=`))?.slice(name.length + 3);
const port = Number(option('port') ?? process.env.GAME_MAKER_PORT ?? 7300);
const host = option('host') ?? process.env.GAME_MAKER_HOST ?? '0.0.0.0';
if (!Number.isInteger(port) || port <= 0 || port > 65535) {
  console.error(`Port invalide : ${option('port') ?? process.env.GAME_MAKER_PORT}`);
  process.exit(1);
}

const rendererDir = path.join(here, '../renderer');
if (!existsSync(path.join(rendererDir, 'index.html'))) {
  console.error(`Interface introuvable dans ${rendererDir} : lancez « npm run build ».`);
  process.exit(1);
}

const uploadsDir = path.join(dataDir, 'uploads');
rmSync(uploadsDir, { recursive: true, force: true });

let web: ReturnType<typeof createWebServer> | null = null;
const studio = new Studio(dataDir, (event) => web?.broadcast(event), { streamGame: true });
web = createWebServer({ studio, rendererDir, uploadsDir });

web.server.on('error', (error) => {
  console.error(`Serveur web impossible à démarrer : ${error.message}`);
  process.exit(1);
});

web.server.listen(port, host, () => {
  const addresses = host === '0.0.0.0'
    ? ['localhost', ...Object.values(networkInterfaces()).flat()
      .filter((net) => net && net.family === 'IPv4' && !net.internal).map((net) => net!.address)]
    : [host];
  console.log('Game Maker est accessible à :');
  for (const address of addresses) console.log(`  http://${address}:${port}`);
  console.log('Attention : aucun mot de passe. Toute machine qui atteint ce port peut piloter les agents,');
  console.log('lire et modifier vos projets. Ne l’exposez que sur un réseau de confiance.');
  console.log('Ctrl+C pour arrêter.');
});

let quitting = false;
const quit = () => {
  // Un second Ctrl+C ne doit pas couper la dernière sauvegarde.
  if (quitting) return;
  quitting = true;
  console.log('Arrêt…');
  web?.server.close();
  void studio.dispose().finally(() => process.exit(0));
};
process.on('SIGINT', quit);
process.on('SIGTERM', quit);
