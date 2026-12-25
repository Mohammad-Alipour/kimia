import { describe, expect, it } from 'vitest';
import { decodeAvatarSeed, encodeAvatarSeed, AVATAR_COLORS, AVATAR_SHAPES } from '../../apps/desktop/src/renderer/avatar';

describe('Bot avatar seed codec', () => {
  it('round-trips shape and custom color and validates malformed input safely', () => {
    for (const s of AVATAR_SHAPES) {
      for (const c of AVATAR_COLORS) {
        const encoded = encodeAvatarSeed(s.id, c);
        expect(decodeAvatarSeed(encoded, 'backend')).toEqual({ shape: s.id, color: c });
      }
    }
    const malformed = decodeAvatarSeed('kbav1:unknown-shape:zzzzzz', 'qa');
    expect(malformed.shape).toBe('qa');
    expect(malformed.color).toMatch(/^#[0-9a-f]{6}$/);
    expect(decodeAvatarSeed('legacy-random-seed', 'devops').shape).toBe('ops');
  });
});
