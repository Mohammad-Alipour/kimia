import { describe, expect, it } from 'vitest';
import { AVATAR_COLORS, contrastTextForHex, decodeAvatarSeed, encodeAvatarSeed, relativeLuminance, userBubbleColorsForAgent } from '../../apps/desktop/src/renderer/avatar.js';

describe('agent-colored user message bubbles (Grok behavior: user bubble = chosen bot color)', () => {
  it('uses the exact avatarSeed color with high-contrast readable text for every preset color', () => {
    for (const hex of AVATAR_COLORS) {
      const seed = encodeAvatarSeed('lead', hex);
      const c = userBubbleColorsForAgent({ id: 'a1', avatarSeed: seed, role: 'tech-lead' });
      expect(c).not.toBeNull();
      expect(c!.bg.toLowerCase()).toBe(hex.toLowerCase());
      const lumBg = relativeLuminance(c!.bg);
      const lumFg = relativeLuminance(c!.fg);
      const ratio = (Math.max(lumBg, lumFg) + 0.05) / (Math.min(lumBg, lumFg) + 0.05);
      expect(ratio).toBeGreaterThanOrEqual(4.0);
      expect(c!.fg).toBe(contrastTextForHex(hex));
    }
  });

  it('handles custom dark, blue and pastel colors and falls back safely', () => {
    expect(userBubbleColorsForAgent({ id: 'a', avatarSeed: encodeAvatarSeed('design', '#1372da'), role: 'general' })?.fg).toBe('#ffffff');
    expect(userBubbleColorsForAgent({ id: 'a', avatarSeed: encodeAvatarSeed('design', '#1f2937'), role: 'general' })?.fg).toBe('#ffffff');
    expect(userBubbleColorsForAgent({ id: 'a', avatarSeed: encodeAvatarSeed('design', '#f2cc8f'), role: 'general' })?.fg).toBe('#161616');
    expect(decodeAvatarSeed('plain-seed-without-prefix', 'backend').color).toMatch(/^#[0-9a-f]{6}$/);
    expect(userBubbleColorsForAgent(null)).toBeNull();
  });
});
