import { useEffect, useState, type FormEvent } from 'react';
import { useParams } from 'react-router-dom';
import { DOC_TYPE_LABELS, FILE_KIND_LABELS, type DocType, type FileKind } from '../../shared/constants';
import { ageDivergence, calculateAge, formatBirthDate, todayInBrazil } from '../../shared/age';
import { ImageViewer } from '../components/ImageViewer';
import { maskPhone } from '../form/phoneMask';
import { ApiError } from '../lib/api';
import { decideReview, openReview, type OpenReview, type ReviewFile } from '../lib/review';
import {
  alertedReasons, formatBytes, formatDuration, formatMime, REASON_HINTS, STATUS_LABEL, WAIT_TARGET_MS,
} from '../lib/reviewFormat';

type View =
  | { name: 'pin' }
  | { name: 'review'; data: OpenReview }
  | { name: 'done'; status: 'approved' | 'rejected'; already: boolean; protocol?: string | null };

const when = (iso: string | null) => (iso ? new Date(iso).toLocaleString('pt-BR', { dateStyle: 'short', timeStyle: 'short' }) : '—');

const PHONE_TYPE_LABEL: Record<OpenReview['phoneInfo']['type'], string> = { mobile: 'Celular', fixed: 'Telefone fixo', unknown: 'Desconhecido' };

const FILE_KINDS_LABEL = (k: string) => FILE_KIND_LABELS[k as FileKind] ?? k;

const KIND_ORDER: FileKind[] = ['id_document', 'photo_front', 'photo_left', 'photo_right'];

function errorMessage(err: unknown): string {
  if (!(err instanceof ApiError)) return 'Não foi possível concluir a operação. Tente novamente.';
  const until = typeof err.data['lockedUntil'] === 'string'
    ? new Date(err.data['lockedUntil']).toLocaleTimeString('pt-BR', { hour: '2-digit', minute: '2-digit' })
    : null;
  switch (err.code) {
    case 'invalid_pin': return until ? `PIN incorreto. Tentativas esgotadas: tente novamente após ${until}.` : 'PIN incorreto.';
    case 'pin_locked': return `Muitas tentativas. Tente novamente${until ? ` após ${until}` : ' mais tarde'}.`;
    case 'not_found': return 'Link inválido.';
    case 'expired': return 'Este link de revisão expirou.';
    case 'rate_limited': return 'Muitas tentativas. Aguarde um pouco e tente novamente.';
    case 'review_disabled': return 'A revisão não está disponível no momento.';
    case 'invalid_reasons': return 'Escolha ao menos um motivo da recusa.';
    case 'network': return 'Falha de conexão. Verifique sua internet e tente novamente.';
    default: return 'Não foi possível concluir a operação. Tente novamente.';
  }
}

const ABR_CONSULTA_URL = 'https://consultanumero.abrtelecom.com.br';

/** Plano B quando a API de área de transferência é recusada (sem foco/permissão). */
function copyBySelection(text: string): boolean {
  const el = document.createElement('textarea');
  el.value = text;
  el.setAttribute('readonly', '');
  el.style.position = 'fixed';
  el.style.opacity = '0';
  document.body.appendChild(el);
  el.select();
  try {
    return document.execCommand('copy');
  } catch {
    return false;
  } finally {
    el.remove();
  }
}

/**
 * Operadora ATUAL do número (portabilidade). Nenhuma fonte gratuita e confiável existe hoje,
 * então devolve null ("Não identificada"). Se surgir uma API oficial, integre-a aqui e passe o
 * resultado a <CarrierLine carrier={...} />. Nunca inferir pelo prefixo: ele não reflete portabilidade.
 */
export async function lookupCarrier(_phone: string): Promise<string | null> {
  return null;
}

/**
 * Linha "Operadora:" com atalho para a consulta MANUAL no site oficial da ABR Telecom
 * (que exige CAPTCHA, resolvido pelo administrador). Nada é consultado automaticamente.
 */
function CarrierLine({ phone, carrier = null }: { phone: string; carrier?: string | null }) {
  const [copy, setCopy] = useState<'idle' | 'ok' | 'fail'>('idle');

  const onCopy = async () => {
    // DDD + número, só dígitos: é como o site da ABR espera.
    try {
      await navigator.clipboard.writeText(phone);
      setCopy('ok');
    } catch {
      setCopy(copyBySelection(phone) ? 'ok' : 'fail');
    }
    setTimeout(() => setCopy('idle'), 2500);
  };

  return (
    <div data-testid="carrier-lookup">
      <p className="carrier-row">
        <span>
          <strong>Operadora:</strong> <span data-testid="carrier-name">{carrier ?? 'Não identificada'}</span>
        </span>
        <a
          className="carrier-icon" href={ABR_CONSULTA_URL} target="_blank" rel="noopener noreferrer"
          title="Consultar operadora no site da ABR Telecom (abre em nova aba)"
          aria-label="Consultar operadora no site da ABR Telecom (abre em nova aba)"
          data-testid="carrier-link"
        >
          <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" aria-hidden="true">
            <circle cx="11" cy="11" r="7" />
            <path d="m20 20-3.5-3.5" />
          </svg>
        </a>
        <button type="button" className="btn-outline btn-sm" onClick={onCopy} data-testid="carrier-copy">
          {copy === 'ok' ? 'Copiado!' : 'Copiar número'}
        </button>
      </p>
      {copy === 'fail' && <p className="error small" role="alert">Não foi possível copiar. Selecione o número e copie manualmente.</p>}
    </div>
  );
}

export function ReviewPage() {
  const { token = '' } = useParams();
  const [pin, setPin] = useState('');
  const [view, setView] = useState<View>({ name: 'pin' });
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [mode, setMode] = useState<'approve' | 'reject' | null>(null);
  const [codes, setCodes] = useState<number[]>([]);
  const [now, setNow] = useState(() => Date.now());
  const [viewer, setViewer] = useState<string | null>(null);
  const [refreshing, setRefreshing] = useState(false);
  const [refreshMsg, setRefreshMsg] = useState<string | null>(null);
  const [brokenImgs, setBrokenImgs] = useState(false);

  // Relógio da tela: "enviada há…".
  useEffect(() => {
    const t = setInterval(() => setNow(Date.now()), 30_000);
    return () => clearInterval(t);
  }, []);

  /** Renova as URLs temporárias reenviando link + PIN (já em memória): o servidor reconfere tudo. */
  const refreshFiles = async () => {
    if (refreshing) return;
    setRefreshing(true); setRefreshMsg(null);
    try {
      const res = await openReview(token, pin, true);
      if (res.status === 'pending_review') {
        const fresh = res.files;
        setView((v) => (v.name === 'review' ? { name: 'review', data: { ...v.data, files: fresh } } : v));
        setBrokenImgs(false);
        setRefreshMsg('Imagens atualizadas.');
      } else {
        setView({ name: 'done', status: res.status, already: true, protocol: res.protocol });
      }
    } catch (err) {
      setRefreshMsg(errorMessage(err));
    } finally {
      setRefreshing(false);
    }
  };

  const onOpen = async (e: FormEvent) => {
    e.preventDefault();
    if (!pin) return;
    setBusy(true); setError(null);
    try {
      const res = await openReview(token, pin);
      if (res.status === 'pending_review') {
        setView({ name: 'review', data: res });
      } else {
        setView({ name: 'done', status: res.status, already: true, protocol: res.protocol });
      }
    } catch (err) {
      setError(errorMessage(err));
    } finally {
      setBusy(false);
    }
  };

  const decide = async (decision: 'approved' | 'rejected') => {
    setBusy(true); setError(null);
    try {
      const res = await decideReview(token, pin, decision, decision === 'rejected' ? codes : []);
      setView({ name: 'done', status: res.status, already: res.alreadyDecided === true, protocol: view.name === 'review' ? view.data.protocol : null });
      setPin('');
    } catch (err) {
      setError(errorMessage(err));
    } finally {
      setBusy(false);
    }
  };

  if (view.name === 'done') {
    return (
      <section className="stack center review" data-testid="review-done">
        <h1>{view.status === 'approved' ? 'Solicitação aprovada' : 'Solicitação recusada'}</h1>
        {view.protocol && <p className="review-protocol" data-testid="review-protocol">PROTOCOLO: {view.protocol}</p>}
        <p>
          {view.already
            ? `Esta solicitação já havia sido ${view.status === 'approved' ? 'aprovada' : 'recusada'}. Nada foi alterado.`
            : 'Decisão registrada. O candidato verá o resultado na tela de espera.'}
        </p>
        <p className="muted small">Você já pode fechar esta página.</p>
      </section>
    );
  }

  if (view.name === 'pin') {
    return (
      <form className="stack center review" onSubmit={onOpen} noValidate>
        <h1>Revisão da solicitação</h1>
        <p className="muted">Informe o PIN de administrador para ver os dados.</p>
        <label className="field narrow">
          <span>PIN</span>
          <input
            className="input" type="password" inputMode="text" autoComplete="off" maxLength={64}
            value={pin} onChange={(e) => setPin(e.target.value)} aria-invalid={error ? true : undefined}
            data-testid="pin"
          />
        </label>
        {error && <p className="error" role="alert" data-testid="review-error">{error}</p>}
        <button type="submit" className="btn" disabled={busy || !pin}>{busy ? 'VERIFICANDO…' : 'ABRIR'}</button>
      </form>
    );
  }

  const { application: a, phoneInfo, phoneDuplicates, files, reasons, code, protocol } = view.data;
  const today = todayInBrazil();
  const age = calculateAge(a.birthDate, today);
  const divergence = ageDivergence(a.ageInformed, a.birthDate, today);
  const sorted = [...files].sort((x, y) => KIND_ORDER.indexOf(x.kind as FileKind) - KIND_ORDER.indexOf(y.kind as FileKind));
  const toggle = (c: number) => setCodes((cur) => (cur.includes(c) ? cur.filter((x) => x !== c) : [...cur, c]));

  const submittedMs = a.submittedAt ? Date.parse(a.submittedAt) : null;
  const waited = submittedMs === null ? null : Math.max(0, now - submittedMs);
  const dups = phoneDuplicates && phoneDuplicates.total > 0 ? phoneDuplicates : null;
  const alerted = alertedReasons({ ageDiverges: divergence?.diverges === true, duplicates: dups?.total ?? 0 });
  const hasAlerts = divergence?.diverges === true || dups !== null || (waited !== null && waited > WAIT_TARGET_MS);
  const fileInfo = (f: ReviewFile) => `${formatMime(f.mime)} · ${formatBytes(f.size)}`;

  return (
    <section className="stack review" data-testid="review">
      <h1>Revisão da solicitação</h1>
      {protocol && <p className="review-protocol" data-testid="review-protocol">PROTOCOLO: {protocol}</p>}

      <p className="review-meta" data-testid="review-meta">
        <span>Código: <strong data-testid="review-code">{code}</strong></span>
        <span data-testid="review-waited">Enviada há {waited === null ? '—' : formatDuration(waited)}</span>
      </p>

      {hasAlerts && (
        <div className="review-alerts" role="region" aria-label="Alertas da candidatura" data-testid="review-alerts">
          <h2>Pontos de atenção</h2>
          <ul>
            {divergence?.diverges && (
              <li data-testid="alert-age">
                <strong>Idade divergente:</strong> informada {a.ageInformed} anos, mas a data de nascimento ({formatBirthDate(a.birthDate)}) resulta em {divergence.calculatedAge} anos.
              </li>
            )}
            {dups && (
              <li data-testid="alert-phone">
                <strong>Telefone em outras candidaturas:</strong> {dups.total} outra(s) usam este número
                ({dups.approved} aprovada(s), {dups.rejected} recusada(s), {dups.pending} em análise).
                <ul className="alert-history" data-testid="alert-phone-history">
                  {dups.previous.map((p, i) => (
                    <li key={i}>
                      Enviada em {when(p.submittedAt)} · {STATUS_LABEL[p.status]}
                      {p.decidedAt ? ` em ${when(p.decidedAt)}` : ''}
                    </li>
                  ))}
                </ul>
              </li>
            )}
            {waited !== null && waited > WAIT_TARGET_MS && (
              <li data-testid="alert-wait">
                <strong>Aguardando há {formatDuration(waited)}:</strong> o candidato foi avisado de 10 a 15 minutos.
              </li>
            )}
          </ul>
          <p className="muted small">Os alertas são apenas informativos: a decisão é sempre sua.</p>
        </div>
      )}

      <div className="review-grid">
        <div className="card">
          <h2>Dados pessoais</h2>
          <p><strong>Nome:</strong> {a.fullName}</p>
          <p><strong>Idade informada:</strong> {a.ageInformed} anos</p>
          <p><strong>Nascimento:</strong> {formatBirthDate(a.birthDate)}{age !== null && <> ({age} anos pela data)</>}</p>
          <p><strong>Local:</strong> {a.city}/{a.state}</p>
          <p><strong>Religião:</strong> {a.religion}</p>
        </div>
        <div className="card">
          <h2>Contato e documento</h2>
          <p data-testid="phone-info">
            <strong>Telefone:</strong> {maskPhone(a.phone)}
            {phoneInfo.international && <> ({phoneInfo.international})</>}
          </p>
          <p><strong>DDD:</strong> {phoneInfo.ddd ?? 'não identificado'}</p>
          <p><strong>Tipo:</strong> {PHONE_TYPE_LABEL[phoneInfo.type]}</p>
          {phoneInfo.type === 'unknown' && (
            <p className="muted small">Não foi possível identificar o tipo do número. Isto é só informativo.</p>
          )}
          <CarrierLine phone={a.phone} />
          <p><strong>Documento:</strong> {DOC_TYPE_LABELS[a.docType as DocType] ?? a.docType}</p>
          <p><strong>Enviada em:</strong> {a.submittedAt ? new Date(a.submittedAt).toLocaleString('pt-BR') : '—'}</p>
        </div>
        <div className="card">
          <h2>Perfil (voluntário)</h2>
          <p><strong>Igreja:</strong> {a.church || '—'}</p>
          <p><strong>Versículo favorito:</strong> {a.favoriteVerse || '—'}</p>
          <p><strong>Louvor favorito:</strong> {a.favoritePraise || '—'}</p>
          <p><strong>Ministérios:</strong> {a.ministries.length ? a.ministries.join(', ') : '—'}</p>
        </div>
        <details className="card review-guide" open data-testid="review-guide">
          <summary>Orientações de conferência</summary>
          <p><strong>Documento</strong></p>
          <ul>
            <li>Está legível, inteiro e sem dados cobertos?</li>
            <li>O nome confere com o informado no formulário?</li>
            <li>A data de nascimento confere com a informada?</li>
          </ul>
          <p><strong>Identidade</strong></p>
          <ul>
            <li>A pessoa das fotos é a mesma do documento? (use "Comparar")</li>
            <li>As três fotos (frente e perfis) estão nítidas?</li>
          </ul>
          <p><strong>Informações</strong></p>
          <ul>
            <li>Idade, local e perfil são coerentes entre si?</li>
            <li>Há alertas no topo para considerar?</li>
          </ul>
        </details>
      </div>

      <h2 className="center">Documento e fotografias</h2>
      <div className="review-files-actions">
        <button type="button" className="btn-outline btn-sm" onClick={() => setViewer(sorted.find((f) => f.mime !== 'application/pdf')?.kind ?? '')}
          disabled={!sorted.some((f) => f.mime !== 'application/pdf')} data-testid="open-viewer">
          Ampliar / comparar
        </button>
        <button type="button" className="btn-outline btn-sm" onClick={refreshFiles} disabled={refreshing} data-testid="refresh-files">
          {refreshing ? 'Atualizando…' : 'Atualizar imagens'}
        </button>
      </div>
      {refreshMsg && <p className="muted small center" role="status" data-testid="refresh-msg">{refreshMsg}</p>}
      {brokenImgs && (
        <p className="error small center" role="alert" data-testid="imgs-broken">
          Alguma imagem não carregou. Os links duram 5 minutos: use "Atualizar imagens".
        </p>
      )}
      <div className="review-files">
        {sorted.map((f) => (
          <figure key={f.kind}>
            {f.mime === 'application/pdf' ? (
              <a href={f.url} target="_blank" rel="noopener noreferrer" className="btn-outline">Abrir PDF</a>
            ) : (
              <button type="button" className="review-thumb" onClick={() => setViewer(f.kind)} aria-label={`Ampliar: ${FILE_KINDS_LABEL(f.kind)}`}>
                <img src={f.url} alt={FILE_KINDS_LABEL(f.kind)} onError={() => setBrokenImgs(true)} />
              </button>
            )}
            <figcaption>
              {FILE_KINDS_LABEL(f.kind)}
              <span className="muted small" data-testid="file-info"> {fileInfo(f)}</span>
            </figcaption>
          </figure>
        ))}
      </div>
      <p className="muted small center">Os arquivos são privados: os links abrem por poucos minutos.</p>

      {viewer !== null && (
        <ImageViewer
          files={sorted} startKind={viewer} onClose={() => setViewer(null)}
          onRefresh={refreshFiles} refreshing={refreshing}
        />
      )}

      {mode === 'reject' && (
        <fieldset className="reason-list card" data-testid="reason-list">
          <legend className="strong">Motivos da recusa (o candidato verá os marcados)</legend>
          <p className="muted small">As dicas abaixo são só orientação: nenhum motivo é marcado por você sem o seu clique.</p>
          {reasons.map((r) => (
            <label key={r.code} className="check reason-item">
              <input type="checkbox" checked={codes.includes(r.code)} onChange={() => toggle(r.code)} data-testid={`reason-${r.code}`} />
              <span>
                {r.code}- {r.text}
                {alerted[r.code] && <em className="reason-alert" data-testid={`reason-alert-${r.code}`}> {alerted[r.code]}</em>}
                <span className="muted small reason-hint">{REASON_HINTS[r.code]}</span>
              </span>
            </label>
          ))}
        </fieldset>
      )}

      <div className="decision-bar" data-testid="decision-bar">
        {error && <p className="error" role="alert" data-testid="review-error">{error}</p>}

        {mode === null && (
          <div className="row-actions">
            <button type="button" className="btn" onClick={() => setMode('approve')} data-testid="approve">APROVAR</button>
            <button type="button" className="btn-outline" onClick={() => setMode('reject')} data-testid="reject">RECUSAR</button>
          </div>
        )}

        {mode === 'approve' && (
          <>
            <p className="strong">Confirmar a aprovação de {a.fullName}?</p>
            <div className="row-actions">
              <button type="button" className="btn-back" onClick={() => setMode(null)} disabled={busy}>VOLTAR</button>
              <button type="button" className="btn" onClick={() => decide('approved')} disabled={busy} data-testid="confirm-approve">
                {busy ? 'ENVIANDO…' : 'CONFIRMAR APROVAÇÃO'}
              </button>
            </div>
          </>
        )}

        {mode === 'reject' && (
          <>
            <p className="strong">{codes.length === 0 ? 'Marque ao menos um motivo acima.' : `${codes.length} motivo(s) marcado(s).`}</p>
            <div className="row-actions">
              <button type="button" className="btn-back" onClick={() => setMode(null)} disabled={busy}>VOLTAR</button>
              <button type="button" className="btn" onClick={() => decide('rejected')} disabled={busy || codes.length === 0} data-testid="confirm-reject">
                {busy ? 'ENVIANDO…' : 'CONFIRMAR RECUSA'}
              </button>
            </div>
          </>
        )}
      </div>
    </section>
  );
}
