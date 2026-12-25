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
