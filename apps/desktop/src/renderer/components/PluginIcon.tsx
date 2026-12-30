import React, { useEffect, useState } from 'react';
import { Puzzle } from 'lucide-react';
import { api } from '../api.js';

const iconDataCache = new Map<string, { dataUrl: string | null; at: number }>();

function normalizeKey(pluginId?: string, name?: string): string {
  return (pluginId || name || '').toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '');
}

export function BrandGlyph({ keyName, size }: { keyName: string; size: number }): React.ReactElement | null {
  const s = size;
  const common = { width: s, height: s, viewBox: '0 0 32 32', 'aria-hidden': true as const, style: { flex: 'none' as const } };
  switch (keyName) {
    case 'cloudflare':
      return (
        <svg {...common}>
          <path d="M23.7 22.5H10.6a4.3 4.3 0 0 1-.5-8.55A7.3 7.3 0 0 1 24 12.4a5.2 5.2 0 0 1-.3 10.1Z" fill="#f6821f" />
          <path d="M20.5 12.6c2.8 0 5 1.8 5.4 4.3a4 4 0 0 1-3.7 4.7h-2.3a4.6 4.6 0 0 0 .6-9Z" fill="#fbad41" />
        </svg>
      );
    case 'supabase':
      return (
        <svg {...common}>
          <rect width="32" height="32" rx="8" fill="#17191c" />
          <path d="M16.4 6.8 9.6 18.1c-.4.6 0 1.5.8 1.5h5.2l-.4 5.6c-.1.8.9 1.1 1.3.4l7.4-11.8c.4-.7-.1-1.6-.9-1.6h-5.2l.4-4.6c.1-.8-.9-1.2-1.4-.5Z" fill="#3ecf8e" transform="translate(0 -1)" />
        </svg>
      );
    case 'vercel':
      return (
        <svg {...common}>
          <rect width="32" height="32" rx="8" fill="var(--surface-3, #2a2a30)" className="kb-vercel-tile" />
          <path d="M16 9.5 25.5 23h-19L16 9.5Z" fill="var(--text)" />
        </svg>
      );
    case 'chrome-devtools-mcp':
      return (
        <svg {...common}>
          <circle cx="16" cy="16" r="11" fill="#fff" />
          <path d="M16 5a11 11 0 0 1 9.5 5.5H16a5.5 5.5 0 0 0-4.7 2.7L8.4 9.2A11 11 0 0 1 16 5Z" fill="#ea4335" />
          <path d="M26.5 11A11 11 0 0 1 12.5 26.4l5-8.7a5.5 5.5 0 0 0 5.4-4.7l4.6-2Z" fill="#34a853" />
          <path d="M7.9 9.7a11 11 0 0 0 .1 13l4.8-8.3a5.5 5.5 0 0 0-.2-4.7H7.9Z" fill="#fbbc05" transform="translate(0 -0.4)" />
          <circle cx="16" cy="16" r="5.6" fill="#4285f4" stroke="#fff" strokeWidth="1.4" />
        </svg>
      );
    case 'cloudbase':
      return (
        <svg {...common}>
          <rect width="32" height="32" rx="8" fill="#e8f1ff" />
          <path d="M22.5 21.5H10.8a4.2 4.2 0 0 1-.4-8.35A6.7 6.7 0 0 1 23.2 12a4.8 4.8 0 0 1-.7 9.5Z" fill="#0052d9" />
        </svg>
      );
    case 'superpowers':
      return (
        <svg {...common}>
          <rect width="32" height="32" rx="8" fill="#f43f5e" fillOpacity="0.14" />
          <path d="M18.2 5.5 9.8 17.4h5.6l-1.6 9.1 8.4-11.9h-5.6l1.6-9.1Z" fill="#f43f5e" />
        </svg>
      );
    case 'kimi-browser-extension':
      return (
        <svg {...common}>
          <rect width="32" height="32" rx="8" fill="rgba(10,132,255,0.14)" />
          <circle cx="14.5" cy="16.5" r="7.5" fill="none" stroke="#0a84ff" strokeWidth="2.4" />
          <path d="M7.2 16.5h14.6M14.5 9c2 2.1 2.9 4.6 2.9 7.5s-.9 5.4-2.9 7.5c-2-2.1-2.9-4.6-2.9-7.5s.9-5.4 2.9-7.5Z" fill="none" stroke="#0a84ff" strokeWidth="1.8" />
          <rect x="20" y="5" width="8" height="8" rx="2.5" fill="#0a84ff" stroke="var(--elevated)" strokeWidth="1.6" />
        </svg>
      );
    case 'kimi-cu':
      return (
        <svg {...common}>
          <rect width="32" height="32" rx="8" fill="rgba(10,132,255,0.14)" />
          <path d="M11 7.5v17l4.5-4.3 3 6.5 3-1.4-3-6.2h6L11 7.5Z" fill="#0a84ff" stroke="#fff" strokeWidth="1.4" strokeLinejoin="round" />
        </svg>
      );
    case 'mobile-app-building':
      return (
        <svg {...common}>
          <rect width="32" height="32" rx="8" fill="rgba(99,102,241,0.14)" />
          <rect x="9.5" y="6.5" width="13" height="19" rx="3" fill="none" stroke="#6366f1" strokeWidth="2.4" />
          <line x1="13.5" y1="22" x2="18.5" y2="22" stroke="#6366f1" strokeWidth="2" strokeLinecap="round" />
        </svg>
      );
    case 'kimi-datasource':
      return (
        <svg {...common}>
          <rect width="32" height="32" rx="8" fill="rgba(13,148,136,0.14)" />
          <ellipse cx="16" cy="10" rx="7" ry="3.2" fill="#0d9488" />
          <path d="M9 10v12c0 1.8 3.1 3.2 7 3.2s7-1.4 7-3.2V10" fill="none" stroke="#0d9488" strokeWidth="2.4" />
        </svg>
      );
    case 'kimix-website-publish':
      return (
        <svg {...common}>
          <rect width="32" height="32" rx="8" fill="rgba(99,102,241,0.14)" />
          <path d="m12 13-4 3.5 4 3.5m8-7 4 3.5-4 3.5" fill="none" stroke="#6366f1" strokeWidth="2.5" strokeLinecap="round" strokeLinejoin="round" />
          <line x1="18" y1="10" x2="14" y2="22" stroke="#6366f1" strokeWidth="2" strokeLinecap="round" />
        </svg>
      );
    case 'kimi-word':
      return (
        <svg {...common}>
          <rect width="32" height="32" rx="7" fill="#185abd" />
          <text x="16" y="21.5" textAnchor="middle" fontFamily="system-ui, -apple-system, sans-serif" fontWeight="700" fontSize="16" fill="#ffffff">W</text>
        </svg>
      );
    case 'kimi-excel':
      return (
        <svg {...common}>
          <rect width="32" height="32" rx="7" fill="#107c41" />
          <text x="16" y="21.5" textAnchor="middle" fontFamily="system-ui, -apple-system, sans-serif" fontWeight="700" fontSize="16" fill="#ffffff">X</text>
        </svg>
      );
    case 'kimi-pdf':
      return (
        <svg {...common}>
          <rect width="32" height="32" rx="7" fill="#d93025" />
          <text x="16" y="20" textAnchor="middle" fontFamily="system-ui, -apple-system, sans-serif" fontWeight="700" fontSize="9.5" fill="#ffffff">PDF</text>
        </svg>
      );
    case 'modern-web-guidance':
      return (
        <svg {...common}>
          <rect width="32" height="32" rx="8" fill="rgba(2,132,199,0.13)" />
          <path d="m16 6 10 5.5-10 5.5L6 11.5 16 6Z" fill="#0284c7" />
          <path d="m6 16 10 5.5 10-5.5M6 20.5 16 26l10-5.5" fill="none" stroke="#0284c7" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" />
        </svg>
      );
    default:
      return null;
  }
}



export function PluginIcon({
  iconUrl,
  pluginId,
  name,
  size,
}: {
  iconUrl?: string | null;
  pluginId?: string;
  name: string;
  size: number;
}): React.ReactElement {
  const cacheKey = iconUrl ? `u:${iconUrl}` : pluginId ? `p:${pluginId}` : `m:${name}`;
  const cached = iconDataCache.get(cacheKey);
  const [src, setSrc] = useState<string | null>(() => (cached && (cached.dataUrl || Date.now() - cached.at < 60_000) ? cached.dataUrl : null));
  const [imgBroken, setImgBroken] = useState(false);

  useEffect(() => {
    let alive = true;
    const hit = iconDataCache.get(cacheKey);
    if (hit && (hit.dataUrl || Date.now() - hit.at < 60_000)) {
      setSrc(hit.dataUrl);
      setImgBroken(false);
      return () => { alive = false; };
    }
    setImgBroken(false);
    if (!iconUrl && !pluginId) {
      iconDataCache.set(cacheKey, { dataUrl: null, at: Date.now() });
      setSrc(null);
      return () => { alive = false; };
    }
    void api('pluginIcon', iconUrl ? { iconUrl } : { pluginId })
      .then((r: { dataUrl: string | null }) => {
        iconDataCache.set(cacheKey, { dataUrl: r?.dataUrl ?? null, at: Date.now() });
        if (alive) setSrc(r?.dataUrl ?? null);
      })
      .catch(() => {
        if (alive) setSrc(null);
      });
    return () => { alive = false; };
  }, [cacheKey, iconUrl, pluginId]);

  if (src && !imgBroken) {
    return (
      <img
        src={src}
        width={size}
        height={size}
        className="kb-plugin-icon-img"
        style={{ width: size, height: size }}
        alt=""
        draggable={false}
        onError={() => setImgBroken(true)}
      />
    );
  }

  const keyName = normalizeKey(pluginId, name);
  const brand = <BrandGlyph keyName={keyName} size={size} />;
  if (brand) {
    return <span className="kb-plugin-brand-fallback" style={{ width: size, height: size }} data-brand={keyName}>{brand}</span>;
  }

  let hash = 0;
  for (let i = 0; i < keyName.length; i++) hash = (hash * 31 + keyName.charCodeAt(i)) >>> 0;
  return (
    <span
      className={`kb-plugin-monogram kb-plg-tone-${hash % 6}`}
      style={{ width: size, height: size, fontSize: Math.round(size * 0.38) }}
      aria-hidden="true"
      data-testid="plugin-fallback-icon"
    >
      {keyName ? keyName.slice(0, 1).toUpperCase() : <Puzzle size={Math.round(size * 0.5)} />}
    </span>
  );
}
