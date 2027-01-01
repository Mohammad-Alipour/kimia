import type { UiStreamEvent, UpdateState, VoiceSnapshot } from '@kimi-bot/protocol';

declare global {
  const __KIMIA_RELEASE__: { version: string; notes: string; highlights: string };

  interface Window {
    kimiBot: {
      invoke(method: string, payload?: unknown): Promise<unknown>;
      onStream(cb: (ev: UiStreamEvent) => void): () => void;
      onIconState(cb: (state: { mode: string; effective: 'dark' | 'light'; systemUsesDark: boolean; dockIconFile: string }) => void): () => void;
      onUpdates(cb: (state: UpdateState) => void): () => void;
      onVoice(cb: (state: VoiceSnapshot) => void): () => void;
      onMenu(cb: (action: string, data?: Record<string, unknown>) => void): () => void;
      getPathForFile(file: File): string;
      platform: string;
    };
  }
}

export {};
