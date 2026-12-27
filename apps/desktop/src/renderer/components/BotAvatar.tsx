import React from 'react';
import type { Agent } from '../types.js';
import { decodeAvatarSeed, hashAvatarSeed, type AvatarShape } from '../avatar.js';

export function BotAvatar({
  agent,
  seed,
  role,
  status,
  group,
  size = 34,
  showPresence = true,
  workingOverride,
}: {
  agent?: Agent | null;
  seed?: string;
  role?: string;
  status?: string;
  group?: boolean;
  size?: number;
  showPresence?: boolean;
  workingOverride?: boolean;
}): React.ReactElement {
  if (group) {
    const s = seed || agent?.id || 'group';
    const h = hashAvatarSeed(s);
    const c1 = ['#7ac8b7', '#6ca4ed', '#9d8df1', '#f2a07b'][h % 4];
    const c2 = ['#9974e3', '#efa04a', '#d95762', '#65c386'][(h >> 3) % 4];
    return (
      <span className={`kb-avatar kb-avatar-group`} style={{ width: size, height: size }} aria-hidden="true">
        <span className="kb-face" style={{ background: c1, borderRadius: '44% 48% 45% 43%', transform: 'rotate(-12deg)' }} />
        <span className="kb-face second" style={{ background: c2 }} />
      </span>
    );
  }

  const decoded = decodeAvatarSeed(seed ?? agent?.avatarSeed ?? agent?.id ?? 'seed', role ?? agent?.role);
  const st = status ?? agent?.status ?? 'idle';
  const working = workingOverride ?? st === 'working';
  const shapeClass = `shape-${decoded.shape as AvatarShape}`;
  const presence = showPresence && !group
    ? st === 'needs_you'
      ? <span className="kb-presence wait" />
      : st === 'unavailable'
        ? <span className="kb-presence off" />
        : st === 'working' || st === 'idle'
          ? <span className="kb-presence" />
          : null
    : null;

  return (
    <span className={`kb-avatar ${shapeClass} ${working ? 'working' : ''}`} style={{ width: size, height: size }} aria-hidden="true">
      <span className="kb-face" style={{ background: decoded.color }} />
      {presence}
    </span>
  );
}
