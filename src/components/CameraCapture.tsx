import { useCallback, useEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { CameraIcon } from './Icons';

type Facing = 'user' | 'environment';
type Phase = 'starting' | 'live' | 'captured' | 'denied' | 'nocamera' | 'busy' | 'unsupported' | 'error';

interface Props {
  title: string;
  hint?: string;
  /** Câmera inicial: 'user' (frontal) para o rosto, 'environment' (traseira) para documentos. */
  facing: Facing;
  /** Nome do arquivo gerado (ex.: "frente.jpg"). */
  filename: string;
  /** Texto extra quando a câmera não está disponível (ex.: lembrar que dá para selecionar um arquivo). */
  unavailableHint?: string;
  onCapture: (file: File) => void;
  onClose: () => void;
}

const MAX_SIDE = 1920;

/** Há captura de câmera neste navegador? (exige HTTPS ou localhost). */
export const cameraSupported = (): boolean =>
  typeof navigator !== 'undefined' && typeof navigator.mediaDevices?.getUserMedia === 'function';

const stopStream = (s: MediaStream | null) => s?.getTracks().forEach((t) => t.stop());

/**
 * Captura pela câmera (getUserMedia): permissão, prévia ao vivo, foto, "tirar novamente" e confirmação.
 * O acesso à câmera é encerrado ao capturar, ao fechar e ao sair da etapa (desmontagem). Nada é enviado aqui:
 * o arquivo gerado segue pelas mesmas validações e pelo mesmo envio seguro de antes.
 */
export function CameraCapture({ title, hint, facing, filename, unavailableHint, onCapture, onClose }: Props) {
  const [phase, setPhase] = useState<Phase>(cameraSupported() ? 'starting' : 'unsupported');
  const [mode, setMode] = useState<Facing>(facing);
  const [multiple, setMultiple] = useState(false);
  const [ready, setReady] = useState(false); // a prévia já está recebendo imagens (só então dá para fotografar)
  const [shot, setShot] = useState<{ blob: Blob; url: string } | null>(null);
  const video = useRef<HTMLVideoElement>(null);
  const stream = useRef<MediaStream | null>(null);
  const run = useRef(0); // descarta respostas de pedidos antigos (troca rápida / desmontagem)
  const root = useRef<HTMLDivElement>(null);

  const stop = useCallback(() => {
    stopStream(stream.current);
    stream.current = null;
    if (video.current) video.current.srcObject = null;
  }, []);

  const start = useCallback(async (wanted: Facing) => {
    if (!cameraSupported()) { setPhase('unsupported'); return; }
    const id = ++run.current;
    stop();
    setPhase('starting');
    setReady(false);
    const attempt = (video: MediaTrackConstraints | boolean) => navigator.mediaDevices.getUserMedia({ video, audio: false });
    try {
      let s: MediaStream;
      try {
        s = await attempt({ facingMode: { ideal: wanted }, width: { ideal: 1280 }, height: { ideal: 960 } });
      } catch (err) {
        // Computador com webcam sem "facingMode" ou restrições que ela não atende: tenta qualquer câmera.
        if (err instanceof DOMException && (err.name === 'OverconstrainedError' || err.name === 'ConstraintNotSatisfiedError')) {
          s = await attempt(true);
        } else throw err;
      }
      if (id !== run.current) { stopStream(s); return; } // fechou/trocou enquanto esperava a permissão
      stream.current = s;
      setPhase('live'); // a prévia é ligada no efeito abaixo, quando o <video> já está na tela
      navigator.mediaDevices.enumerateDevices?.().then(
        (d) => { if (id === run.current) setMultiple(d.filter((x) => x.kind === 'videoinput').length > 1); },
        () => undefined,
      );
    } catch (err) {
      if (id !== run.current) return;
      const name = err instanceof DOMException ? err.name : '';
      if (name === 'NotAllowedError' || name === 'SecurityError' || name === 'PermissionDeniedError') setPhase('denied');
      else if (name === 'NotFoundError' || name === 'DevicesNotFoundError') setPhase('nocamera');
      else if (name === 'NotReadableError' || name === 'TrackStartError' || name === 'AbortError') setPhase('busy');
      else setPhase('error');
    }
  }, [stop]);

  useEffect(() => {
    if (phase === 'unsupported') return;
    void start(facing);
    const onHide = () => stop();
    window.addEventListener('pagehide', onHide);
    return () => {
      run.current++;
      window.removeEventListener('pagehide', onHide);
      stop(); // sair da etapa = desligar a câmera
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  useEffect(() => {
    if (phase === 'live' && video.current && stream.current) {
      video.current.srcObject = stream.current;
      void video.current.play().catch(() => undefined);
    }
  }, [phase]);

  useEffect(() => () => { if (shot) URL.revokeObjectURL(shot.url); }, [shot]);
  useEffect(() => { root.current?.focus({ preventScroll: true }); }, []);

  const snap = () => {
    const v = video.current;
    if (!v || !v.videoWidth || !v.videoHeight) return;
    const scale = Math.min(1, MAX_SIDE / Math.max(v.videoWidth, v.videoHeight));
    const canvas = document.createElement('canvas');
    canvas.width = Math.round(v.videoWidth * scale);
    canvas.height = Math.round(v.videoHeight * scale);
    canvas.getContext('2d')?.drawImage(v, 0, 0, canvas.width, canvas.height);
    canvas.toBlob((blob) => {
      if (!blob) { setPhase('error'); return; }
      stop(); // captura concluída: a câmera é desligada na hora
      setShot({ blob, url: URL.createObjectURL(blob) });
      setPhase('captured');
    }, 'image/jpeg', 0.92);
  };

  const retake = () => { setShot(null); void start(mode); };
  const flip = () => { const next: Facing = mode === 'user' ? 'environment' : 'user'; setMode(next); void start(next); };
  const confirm = () => {
    if (shot) onCapture(new File([shot.blob], filename, { type: 'image/jpeg' }));
  };
  const close = () => { run.current++; stop(); onClose(); };

  const mirror = mode === 'user' ? ' mirror' : '';
  const problem: Partial<Record<Phase, string>> = {
    unsupported: 'Este navegador não permite usar a câmera aqui. Abra o site em https:// em um navegador atualizado.',
    denied: 'A permissão da câmera foi negada. Libere o acesso à câmera nas configurações do navegador (ícone de cadeado ao lado do endereço) e tente novamente.',
    nocamera: 'Nenhuma câmera foi encontrada neste dispositivo.',
    busy: 'Não foi possível acessar a câmera. Feche outros aplicativos que estejam usando a câmera e tente novamente.',
    error: 'Não foi possível usar a câmera. Tente novamente.',
  };

  return createPortal(
    <div
      className="cam-overlay" role="dialog" aria-modal="true" aria-label={title} tabIndex={-1} ref={root}
      onKeyDown={(e) => { if (e.key === 'Escape') { e.stopPropagation(); close(); } }} data-testid="camera"
    >
      <div className="cam-dialog">
        <h2>{title}</h2>
        {hint && <p className="small">{hint}</p>}

        {problem[phase] ? (
          <>
            <p role="alert" className="error" data-testid="camera-problem" data-phase={phase}>{problem[phase]}</p>
            {unavailableHint && <p className="small">{unavailableHint}</p>}
            <div className="cam-actions">
              <button type="button" className="btn-back" onClick={close} data-testid="camera-close">FECHAR</button>
              {phase !== 'unsupported' && phase !== 'nocamera' && (
                <button type="button" className="btn" onClick={() => void start(mode)} data-testid="camera-retry">TENTAR NOVAMENTE</button>
              )}
            </div>
          </>
        ) : (
          <>
            <div className="cam-stage">
              <video
                ref={video} autoPlay playsInline muted className={`cam-video${mirror}`}
                hidden={phase === 'captured'} data-testid="camera-video" onPlaying={() => setReady(true)}
              />
              {phase === 'captured' && shot && <img src={shot.url} alt="Foto capturada" className={`cam-video${mirror}`} data-testid="camera-shot" />}
              {phase === 'starting' && <p className="cam-wait" role="status">Aguardando a câmera… permita o acesso quando o navegador pedir.</p>}
            </div>
            <div className="cam-actions">
              <button type="button" className="btn-back" onClick={close} data-testid="camera-close">CANCELAR</button>
              {phase === 'captured' ? (
                <>
                  <button type="button" className="btn-outline" onClick={retake} data-testid="camera-retake">TIRAR NOVAMENTE</button>
                  <button type="button" className="btn" onClick={confirm} data-testid="camera-confirm">USAR ESTA FOTO</button>
                </>
              ) : (
                <>
                  {multiple && (
                    <button type="button" className="btn-outline" onClick={flip} disabled={!ready} data-testid="camera-flip">
                      ALTERNAR CÂMERA
                    </button>
                  )}
                  <button type="button" className="btn" onClick={snap} disabled={!ready} data-testid="camera-snap">
                    <CameraIcon size={16} /> TIRAR FOTO
                  </button>
                </>
              )}
            </div>
          </>
        )}
      </div>
    </div>,
    document.body,
  );
}
