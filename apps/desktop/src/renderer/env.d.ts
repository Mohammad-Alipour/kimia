import type { UiStreamEvent } from '@kimi-bot/protocol';

declare global {
  interface Window {
    kimiBot: {
      invoke(method: string, payload?: unknown): Promise<unknown>;
      onStream(cb: (ev: UiStreamEvent) => void): () => void;
      onMenu(cb: (action: string, data?: Record<string, unknown>) => void): () => void;
      getPathForFile(file: File): string;
      platform: string;
    };
  }
}

export {};
