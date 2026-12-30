export type AvatarShape = 'lead' | 'backend' | 'design' | 'qa' | 'ops';

export const AVATAR_SHAPES: Array<{ id: AvatarShape; label: string }> = [
  { id: 'lead', label: 'Pebble' },
  { id: 'backend', label: 'Soft square' },
  { id: 'design', label: 'Round' },
  { id: 'qa', label: 'Gem' },
  { id: 'ops', label: 'Cone' },
];

export const AVATAR_COLORS = ['#9572e8', '#efa04a', '#a16ee0', '#d95762', '#6ca4ed', '#77b9b1', '#e07a5f', '#81b29a', '#f2cc8f', '#9d8df1'];

export const ROLE_DEFAULT_SHAPE: Record<string, AvatarShape> = {
  'tech-lead': 'lead',
  backend: 'backend',
  frontend: 'design',
  qa: 'qa',
  devops: 'ops',
  general: 'design',
};

const PREFIX = 'kbav1:';

export function hashAvatarSeed(seed: string): number {
  let h = 2166136261;
  for (let i = 0; i < seed.length; i++) {
    h ^= seed.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  return h >>> 0;
}

export function encodeAvatarSeed(shape: AvatarShape, color: string): string {
  return `${PREFIX}${shape}:${color.toLowerCase()}`;
}

export function decodeAvatarSeed(seed: string, role?: string): { shape: AvatarShape; color: string } {
  if (seed.startsWith(PREFIX)) {
    const rest = seed.slice(PREFIX.length);
    const [shapePart, colorPart] = rest.split(':');
    const shape = AVATAR_SHAPES.find((s) => s.id === shapePart)?.id ?? ROLE_DEFAULT_SHAPE[role ?? ''] ?? 'lead';
    const color = /^#[0-9a-fA-F]{6}$/.test(colorPart ?? '') ? colorPart : (AVATAR_COLORS[hashAvatarSeed(seed) % AVATAR_COLORS.length]);
    return { shape, color };
  }
  const h = hashAvatarSeed(seed || 'seed');
  const fallbackShape = ROLE_DEFAULT_SHAPE[role ?? ''];
  const shape = fallbackShape ?? AVATAR_SHAPES[h % AVATAR_SHAPES.length].id;
  const color = AVATAR_COLORS[h % AVATAR_COLORS.length];
  return { shape, color };
}

export function relativeLuminance(hex: string): number {
  const clean = /^#[0-9a-fA-F]{6}$/.test(hex) ? hex.slice(1).toLowerCase() : '9572e8';
  const channels = [0, 2, 4].map((i) => {
    const c = parseInt(clean.slice(i, i + 2), 16) / 255;
    return c <= 0.03928 ? c / 12.92 : Math.pow((c + 0.055) / 1.055, 2.4);
  });
  return 0.2126 * channels[0] + 0.7152 * channels[1] + 0.0722 * channels[2];
}

export function contrastTextForHex(hex: string): '#ffffff' | '#161616' {
  const bgL = relativeLuminance(hex);
  const whiteContrast = (1.0 + 0.05) / (bgL + 0.05);
  const darkContrast = (bgL + 0.05) / (relativeLuminance('#161616') + 0.05);
  return whiteContrast >= darkContrast ? '#ffffff' : '#161616';
}

export function userBubbleColorsForAgent(agent: { avatarSeed?: string | null; id: string; role?: string | null } | null | undefined): { bg: string; fg: string } | null {
  if (!agent) return null;
  const { color } = decodeAvatarSeed(agent.avatarSeed || agent.id, agent.role ?? undefined);
  return { bg: color, fg: contrastTextForHex(color) };
}
