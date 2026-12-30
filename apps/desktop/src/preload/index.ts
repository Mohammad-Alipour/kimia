import { contextBridge, ipcRenderer, webUtils } from 'electron';
import type { UiStreamEvent, UpdateState, VoiceSnapshot } from '@kimi-bot/protocol';

interface ErrorEnvelope {
  ok: false;
  error: { code: string; message: string; details?: Record<string, unknown> };
}
interface OkEnvelope<T = unknown> {
  ok: true;
  data: T;
}

async function invoke(method: string, payload?: unknown): Promise<unknown> {
  const res = (await ipcRenderer.invoke('kb:invoke', method, payload ?? {})) as OkEnvelope | ErrorEnvelope;
  if (!res || res.ok !== true) {
    const err = new Error(res && !res.ok ? res.error.message : 'Unexpected IPC response') as Error & { code?: string };
    err.code = res && !res.ok ? res.error.code : 'IPC_ERROR';
    throw err;
  }
  return res.data;
}

const bridge = {
  invoke,
  onStream: (callback: (ev: UiStreamEvent) => void) => {
    const handler = (_event: Electron.IpcRendererEvent, ev: UiStreamEvent) => callback(ev);
    ipcRenderer.on('kb:stream', handler);
    return () => ipcRenderer.removeListener('kb:stream', handler);
  },
  onMenu: (callback: (action: string, data?: Record<string, unknown>) => void) => {
    const handler = (_event: Electron.IpcRendererEvent, action: string, data?: Record<string, unknown>) => callback(action, data);
    ipcRenderer.on('kb:menu', handler);
    return () => ipcRenderer.removeListener('kb:menu', handler);
  },
  onIconState: (callback: (state: { mode: string; effective: 'dark' | 'light'; systemUsesDark: boolean; dockIconFile: string }) => void) => {
    const handler = (_event: Electron.IpcRendererEvent, state: { mode: string; effective: 'dark' | 'light'; systemUsesDark: boolean; dockIconFile: string }) => callback(state);
    ipcRenderer.on('kb:icon-state', handler);
    return () => ipcRenderer.removeListener('kb:icon-state', handler);
  },
  onVoice: (callback: (state: VoiceSnapshot) => void) => {
    const handler = (_event: Electron.IpcRendererEvent, state: VoiceSnapshot) => callback(state);
    ipcRenderer.on('kb:voice', handler);
    return () => ipcRenderer.removeListener('kb:voice', handler);
  },
  onUpdates: (callback: (state: UpdateState) => void) => {
    const handler = (_event: Electron.IpcRendererEvent, state: UpdateState) => callback(state);
    ipcRenderer.on('kb:updates', handler);
    return () => ipcRenderer.removeListener('kb:updates', handler);
  },
  getPathForFile: (file: File) => webUtils.getPathForFile(file),
  platform: process.platform,
};

contextBridge.exposeInMainWorld('kimiBot', bridge);
export type KimiBotBridge = typeof bridge;
