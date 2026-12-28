import { useRef, useState, type FormEvent } from 'react';
import { useNavigate } from 'react-router-dom';
import { formatBirthDate } from '../../../shared/age';
import { formatPhone, normalizePhone } from '../../../shared/phone';
import { Turnstile, TURNSTILE_ENABLED } from '../../components/Turnstile';
import { StepShell } from '../../components/StepShell';
import { toCreateInput, toFileMap } from '../../form/payload';
import { useFormState } from '../../form/state';
import { profileLines } from '../../form/summary';
import { birthIso, computedAge, STEP_VALIDATORS, validateStep7, type Errors } from '../../form/validation';
import {
  SubmissionFailedError, SubmissionInvalidError, SubmissionRateLimitedError, submitApplication,
} from '../../lib/submit';

const DOC_SHORT = { rg: 'RG', student_card: 'Carteira de estudante', camera: 'Foto (câmera)' } as const;

function Item({ done, children }: { done: boolean; children: string }) {
  return (
    <li className={done ? 'done' : ''}>
      <span aria-hidden="true">{done ? '●' : '○'}</span> {children}
    </li>
  );
}

export function Step7() {
  const { data, update, markSubmitted } = useFormState();
  const navigate = useNavigate();
  const formRef = useRef<HTMLFormElement>(null);
  const [errors, setErrors] = useState<Errors>({});
  const [busy, setBusy] = useState(false);
  const [submitError, setSubmitError] = useState('');
  const [botToken, setBotToken] = useState('');
  const [botResetKey, setBotResetKey] = useState(0);

  const age = computedAge(data);
  const iso = birthIso(data);
  const photos = [data.photoFront, data.photoLeft, data.photoRight].filter(Boolean).length;

  const onSubmit = async (e: FormEvent) => {
    e.preventDefault();
    if (busy) return;
    setSubmitError('');

    // Defesa: revalida todas as etapas anteriores antes de enviar.
    for (let s = 1; s <= 6; s++) {
      if (Object.keys(STEP_VALIDATORS[s]?.(data) ?? {}).length > 0) {
        navigate(`/formulario/${s}`);
        return;
      }
    }
    const found = validateStep7(data);
    if (TURNSTILE_ENABLED && !botToken) found['consent'] ??= 'Aguarde a verificação de segurança.';
    setErrors(found);
    if (Object.keys(found).length > 0) {
      setTimeout(() => formRef.current?.querySelector<HTMLElement>('[aria-invalid="true"]')?.focus(), 0);
      return;
    }

    setBusy(true);
    try {
      const result = await submitApplication(
        { ...toCreateInput(data), ...(botToken ? { turnstileToken: botToken } : {}) }, toFileMap(data),
      );
      markSubmitted(result.applicationId, result.statusToken);
      navigate('/formulario/8', { replace: true });
    } catch (err) {
      setSubmitError(
        err instanceof SubmissionInvalidError || err instanceof SubmissionRateLimitedError || err instanceof SubmissionFailedError
          ? err.message
          : 'Não foi possível enviar sua solicitação. Tente novamente.',
      );
      // O token do Turnstile vale para uma única verificação: pede outro na próxima tentativa.
      setBotToken('');
      setBotResetKey((k) => k + 1);
    } finally {
      setBusy(false);
    }
  };

  return (
    <StepShell
      title="Estamos quase terminando!"
      subtitle="Confira as informações fornecidas antes de enviar sua solicitação de participação."
      formRef={formRef} onSubmit={onSubmit} onBack={() => navigate('/formulario/6')}
      nextLabel="ENVIAR SOLICITAÇÃO" busy={busy}
    >
      <div className="summary">
        <section className="card s-personal" aria-labelledby="s1">
          <h2 id="s1">Dados pessoais</h2>
          <p>Nome: {data.fullName.trim()}</p>
          <p>Idade: {data.ageInformed} anos</p>
          <p>Local: {data.city.trim()} / {data.state}</p>
          <p>Religião: {data.religion.trim()}</p>
        </section>
        <section className="card s-phone" aria-labelledby="s2">
          <h2 id="s2">Telefone</h2>
          <p>Número: {formatPhone(normalizePhone(data.phone))}</p>
          <p>Status: Confirmado <span aria-hidden="true">✓</span></p>
        </section>
        <section className="card s-id" aria-labelledby="s3">
          <h2 id="s3">Identidade</h2>
          <p>Documento: {DOC_SHORT[data.docType]} (enviado)</p>
          <p className="small">Status: Aguardando conferência manual</p>
        </section>
        <section className="card s-profile" aria-labelledby="s4">
          <h2 id="s4">Perfil pessoal</h2>
          {profileLines(data).map(([label, value]) => (
            <p key={label}>{label}: {value}</p>
          ))}
        </section>
        <section className="card s-face" aria-labelledby="s5">
          <h2 id="s5">Reconhecimento facial</h2>
          <p>{photos} fotos enviadas</p>
          <p className="small">Status: Aguardando conferência</p>
        </section>
        <section className="card s-age" aria-labelledby="s6">
          <h2 id="s6">Idade</h2>
          <p>Data de Nasc.: {iso ? formatBirthDate(iso) : '—'} ({age ?? '—'} anos)</p>
          <p>Status: Concluído</p>
        </section>
        <section className="card s-status" aria-labelledby="s7">
          <h2 id="s7">Status das verificações</h2>
          <ul className="status-list">
            <Item done>Dados pessoais: preenchidos</Item>
            <Item done={false}>Telefone: aguardando validação</Item>
            <Item done={false}>Documento: aguardando conferência</Item>
            <Item done={false}>Fotografias: aguardando conferência</Item>
            <Item done>Idade: confirmada</Item>
            <Item done>Perfil: preenchido</Item>
          </ul>
        </section>
      </div>

      <div className="consent">
        <label className="check">
          <input type="checkbox" checked={data.consent} aria-invalid={errors.consent ? true : undefined}
            aria-describedby={errors.consent ? 'consent-err' : undefined}
            onChange={(e) => { update({ consent: e.target.checked }); setErrors({}); }} />
          <span>
            Declaro que as informações fornecidas são verdadeiras e autorizo o tratamento dos dados necessários para a
            análise da minha solicitação, conforme as informações de privacidade apresentadas.
          </span>
        </label>
        {errors.consent && <p id="consent-err" role="alert" className="error">{errors.consent}</p>}
      </div>
      <p className="small">
        Enviar a solicitação não significa aprovação imediata. A equipe responsável realizará as conferências necessárias.
      </p>
      {TURNSTILE_ENABLED && <Turnstile onToken={setBotToken} resetKey={botResetKey} />}
      {submitError && <p role="alert" className="error">{submitError}</p>}
    </StepShell>
  );
}
