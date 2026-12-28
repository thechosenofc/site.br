import { useCallback, useEffect, useRef, useState } from 'react';
import { FILE_KIND_LABELS, type FileKind } from '../../shared/constants';
import type { ReviewFile } from '../lib/review';
import { formatBytes, formatMime } from '../lib/reviewFormat';

interface Props {
  /** Todos os arquivos, já na ordem de exibição. PDFs não entram no visualizador (abrem em outra aba). */
  files: ReviewFile[];
  startKind: string;
  onClose: () => void;
  onRefresh: () => void;
  refreshing: boolean;
}

const ZOOM_STEPS = [1, 1.5, 2, 3, 4];
const label = (k: string) => FILE_KIND_LABELS[k as FileKind] ?? k;

/** Visualizador em tela cheia: zoom, navegação entre as imagens e comparação documento × foto frontal. */
export function ImageViewer({ files, startKind, onClose, onRefresh, refreshing }: Props) {
  const images = files.filter((f) => f.mime !== 'application/pdf');
  const [index, setIndex] = useState(Math.max(0, images.findIndex((f) => f.kind === startKind)));
  const [zoomIdx, setZoomIdx] = useState(0);
  const [compare, setCompare] = useState(false);
  const [fullscreen, setFullscreen] = useState(false);
  const [broken, setBroken] = useState<Set<string>>(new Set());
  const root = useRef<HTMLDivElement>(null);

  const doc = images.find((f) => f.kind === 'id_document');
  const front = images.find((f) => f.kind === 'photo_front');
  const canCompare = Boolean(doc && front);
  const zoom = ZOOM_STEPS[zoomIdx] ?? 1;
  const current = images[index];

  const go = useCallback((delta: number) => {
    setIndex((i) => (images.length ? (i + delta + images.length) % images.length : 0));
    setZoomIdx(0);
  }, [images.length]);
  const zoomBy = useCallback((d: number) => setZoomIdx((z) => Math.min(ZOOM_STEPS.length - 1, Math.max(0, z + d))), []);

  const toggleFullscreen = useCallback(() => {
    if (document.fullscreenElement) void document.exitFullscreen();
    else void root.current?.requestFullscreen?.().catch(() => undefined);
  }, []);

  useEffect(() => {
    const onFs = () => setFullscreen(Boolean(document.fullscreenElement));
    document.addEventListener('fullscreenchange', onFs);
    return () => document.removeEventListener('fullscreenchange', onFs);
  }, []);

  useEffect(() => {
    const previous = document.activeElement as HTMLElement | null;
    const overflow = document.body.style.overflow;
    document.body.style.overflow = 'hidden';
    root.current?.focus({ preventScroll: true });
    return () => {
      document.body.style.overflow = overflow;
      if (document.fullscreenElement) void document.exitFullscreen();
      previous?.focus?.();
    };
  }, []);

  const onKeyDown = (e: React.KeyboardEvent) => {
    if (e.key === 'Escape') { e.stopPropagation(); onClose(); }
    else if (e.key === 'ArrowLeft') go(-1);
    else if (e.key === 'ArrowRight') go(1);
    else if (e.key === '+' || e.key === '=') zoomBy(1);
    else if (e.key === '-') zoomBy(-1);
    else if (e.key === '0') setZoomIdx(0);
  };

  const pane = (f: ReviewFile | undefined, title: string) => (
    <figure className="viewer-figure">
      <figcaption>{title}{f ? ` · ${formatMime(f.mime)} · ${formatBytes(f.size)}` : ''}</figcaption>
      <div className="viewer-pane" data-testid="viewer-pane">
        {f && !broken.has(f.kind) ? (
          <img
            src={f.url} alt={title} draggable={false}
            style={zoom === 1 ? undefined : { width: `${zoom * 100}%`, maxWidth: 'none', maxHeight: 'none' }}
            onError={() => setBroken((b) => new Set(b).add(f.kind))}
          />
        ) : (
          <p className="viewer-broken" role="alert">
            {f ? 'Não foi possível carregar a imagem. Os links duram 5 minutos: use "Atualizar imagens".' : 'Imagem indisponível.'}
          </p>
        )}
      </div>
    </figure>
  );

  const refresh = () => { setBroken(new Set()); onRefresh(); };

  return (
    <div
      className="viewer" role="dialog" aria-modal="true" aria-label="Visualizador de imagens"
      tabIndex={-1} ref={root} onKeyDown={onKeyDown} data-testid="viewer"
    >
      <div className="viewer-bar">
        <strong className="viewer-title">
          {compare ? 'Comparação: documento × foto frontal' : `${label(current?.kind ?? '')} (${index + 1} de ${images.length})`}
        </strong>
        <div className="viewer-actions">
          {!compare && images.length > 1 && (
            <>
              <button type="button" onClick={() => go(-1)} data-testid="viewer-prev" aria-label="Imagem anterior">‹ Anterior</button>
              <button type="button" onClick={() => go(1)} data-testid="viewer-next" aria-label="Próxima imagem">Próxima ›</button>
            </>
          )}
          <button type="button" onClick={() => zoomBy(-1)} disabled={zoomIdx === 0} aria-label="Diminuir zoom">−</button>
          <span className="viewer-zoom" data-testid="viewer-zoom" aria-live="polite">{Math.round(zoom * 100)}%</span>
          <button type="button" onClick={() => zoomBy(1)} disabled={zoomIdx === ZOOM_STEPS.length - 1} aria-label="Aumentar zoom" data-testid="viewer-zoom-in">+</button>
          <button type="button" onClick={() => setZoomIdx(0)} disabled={zoomIdx === 0}>Ajustar</button>
          {canCompare && (
            <button type="button" onClick={() => { setCompare((c) => !c); setZoomIdx(0); }} aria-pressed={compare} data-testid="viewer-compare">
              {compare ? 'Ver uma' : 'Comparar'}
            </button>
          )}
          <button type="button" onClick={toggleFullscreen} aria-pressed={fullscreen} data-testid="viewer-fullscreen">
            {fullscreen ? 'Sair da tela cheia' : 'Tela cheia'}
          </button>
          <button type="button" onClick={refresh} disabled={refreshing} data-testid="viewer-refresh">
            {refreshing ? 'Atualizando…' : 'Atualizar imagens'}
          </button>
          <button type="button" onClick={onClose} data-testid="viewer-close">Fechar ✕</button>
        </div>
      </div>
      <div className={compare ? 'viewer-body compare' : 'viewer-body'}>
        {compare ? (
          <>
            {pane(doc, label('id_document'))}
            {pane(front, label('photo_front'))}
          </>
        ) : (
          pane(current, label(current?.kind ?? ''))
        )}
      </div>
    </div>
  );
}
