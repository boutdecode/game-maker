import { contextBridge, ipcRenderer, webUtils } from 'electron';
import { STUDIO_METHODS, type Bridge, type StudioEvent } from '../shared/api';

const studio = Object.fromEntries(
  Object.keys(STUDIO_METHODS).map((method) => [method, (...args: unknown[]) => ipcRenderer.invoke(`studio:${method}`, ...args)]),
);

const bridge = {
  ...studio,
  web: false,
  onEvent(listener: (event: StudioEvent) => void) {
    const handler = (_: unknown, event: StudioEvent) => listener(event);
    ipcRenderer.on('studio:event', handler);
    return () => ipcRenderer.removeListener('studio:event', handler);
  },
  pickDirectory: () => ipcRenderer.invoke('dialog:directory'),
  pickAssets: () => ipcRenderer.invoke('dialog:assets'),
  filesForDrop: async (files: File[]) => files.map((file) => webUtils.getPathForFile(file)).filter(Boolean),
  openCapturesFolder: () => ipcRenderer.invoke('shell:captures'),
  openProjectFolder: () => ipcRenderer.invoke('shell:project'),
} as unknown as Bridge;

contextBridge.exposeInMainWorld('gm', bridge);
