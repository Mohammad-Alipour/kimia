import { useEffect, useState } from 'react';
import type { UpdateState } from '@kimi-bot/protocol';
import { api } from './api.js';

export function useUpdateState(): UpdateState | null {
  const [state, setState] = useState<UpdateState | null>(null);
  useEffect(() => {
    let alive = true;
    void api('updatesGetState').then((s) => { if (alive) setState(s); }).catch(() => undefined);
    const unsub = window.kimiBot.onUpdates((s: UpdateState) => { if (alive) setState(s); });
    return () => { alive = false; unsub(); };
  }, []);
  return state;
}
