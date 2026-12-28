import { useEffect, useState } from 'react';
import type { FileSlot } from '../form/state';

/** Pré-visualização local (blob:). Nada é enviado; a URL é revogada ao trocar/desmontar. */
export function FilePreview({ slot, alt, className }: { slot: FileSlot; alt: string; className?: string }) {
  const [url, setUrl] = useState<string | null>(null);
  const isImage = slot.mime !== 'application/pdf';

  useEffect(() => {
    if (!isImage) return;
    const u = URL.createObjectURL(slot.file);
    setUrl(u);
    return () => URL.revokeObjectURL(u);
  }, [slot.file, isImage]);

  if (!isImage) {
    return (
      <div className={`pdf-chip ${className ?? ''}`} role="img" aria-label={`Arquivo PDF: ${slot.file.name}`}>
        <strong>PDF</strong>
        <span>{slot.file.name}</span>
      </div>
    );
  }
  return url ? <img src={url} alt={alt} className={className} /> : null;
}
