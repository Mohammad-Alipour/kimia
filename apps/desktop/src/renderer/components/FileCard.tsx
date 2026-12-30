import React from 'react';
import { FileText, FileCode, Image as ImageIcon, X } from 'lucide-react';
import { formatBytes } from '../file-utils.js';

export function FileCard({ name, sizeBytes, contentType, onOpen, onRemove, removeLabel, testId }: {
  name: string;
  sizeBytes?: number | null;
  contentType?: string;
  onOpen?: () => void;
  onRemove?: () => void;
  removeLabel?: string;
  testId?: string;
}): React.ReactElement {
  const isImg = contentType?.startsWith('image/') || /\.(png|jpe?g|gif|webp|svg)$/i.test(name);
  const isCode = /\.(ts|tsx|js|jsx|py|go|rs|json|sh|css|html|sql)$/i.test(name);
  const Icon = isImg ? ImageIcon : isCode ? FileCode : FileText;
  const sizeStr = formatBytes(sizeBytes);
  return (
    <div className="kb-file-card" data-testid={testId}>
      {onOpen ? (
        <button type="button" className="kb-file-card-open" onClick={onOpen} title={name}>
          <span className="kb-file-card-icon"><Icon size={18} /></span>
          <span className="kb-file-card-info">
            <b dir="ltr">{name}</b>
            <small dir="ltr">{sizeStr || 'File'}</small>
          </span>
        </button>
      ) : (
        <>
          <span className="kb-file-card-icon"><Icon size={18} /></span>
          <span className="kb-file-card-info">
            <b dir="ltr">{name}</b>
            <small dir="ltr">{sizeStr || 'File'}</small>
          </span>
        </>
      )}
      {onRemove && (
        <button type="button" className="kb-file-card-remove" onClick={(e) => { e.stopPropagation(); onRemove(); }} aria-label={removeLabel || `Remove ${name}`} title={removeLabel || 'Remove'}>
          <X size={14} />
        </button>
      )}
    </div>
  );
}
