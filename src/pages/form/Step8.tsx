import { useEffect, useRef, useState, type FormEvent } from 'react';
import { ClockIcon } from '../../components/Icons';
import { StepShell } from '../../components/StepShell';
import { GROUP_RULES_LEFT, GROUP_RULES_RIGHT } from '../../content/rules';
import { useFormState } from '../../form/state';
import { ApiError } from '../../lib/api';
import { fetchApplicationStatus, isSafeHttpsUrl, type CandidateStatus } from '../../lib/applicationStatus';

/** Texto do PDF: "aguarde entre 10-15 minutos". O relógio é só uma referência; quem decide é o administrador. */
const WAIT_SECONDS = 15 * 60;
const POLL_MS = 8_000;

const mmss = (s: number) => `${String(Math.floor(s / 60)).padStart(2, '0')}:${String(s % 60).padStart(2, '0')}`;

type Phase = 'rules' | 'waiting' | CandidateStatus;

export function Step8() {
  const { applicationId, statusToken } = useFormState();
  const formRef = useRef<HTMLFormElement>(null);
  const [phase, setPhase] = useState<Phase>('rules');
  const [remaining, setRemaining] = useState(WAIT_SECONDS);
  const [lost, setLost] = useState(false);

  const waiting = phase === 'waiting';

  // Contagem regressiva visual.
  useEffect(() => {
    if (!waiting) return;
    const t = setInterval(() => setRemaining((r) => Math.max(0, r - 1)), 1000);
    return () => clearInterval(t);
  }, [waiting]);

  // Consulta o servidor logo ao iniciar e depois a cada POLL_MS, até haver decisão.
  useEffect(() => {
    if (!waiting || !applicationId || !statusToken) return;
    let stop = false;
    let timer: ReturnType<typeof setTimeout>;
    const tick = async () => {
      try {
        const res = await fetchApplicationStatus(applicationId, statusToken);
        if (stop) return;
        if (res.status !== 'pending_review') { setPhase(res); return; }
        setLost(false);
      } catch (err) {
        if (stop) return;
        // 404 = não é mais possível consultar; rede/429/500 = tenta de novo no próximo ciclo.
        if (err instanceof ApiError && err.status === 404) { setLost(true); return; }
      }
      timer = setTimeout(tick, POLL_MS);
    };
    void tick();
    return () => { stop = true; clearTimeout(timer); };
  }, [waiting, applicationId, statusToken]);

  const onSubmit = (e: FormEvent) => {
    e.preventDefault();
    setRemaining(WAIT_SECONDS);
    setPhase('waiting');
  };

  if (typeof phase === 'object' && phase.status === 'approved') {
    return (
      <StepShell title="Bem-vindo(a)" formRef={formRef} onSubmit={onSubmit} hideNav footnote={false}
        subtitle="Sua participação no grupo The Chosen foi aprovada.">
        <p data-testid="approved">Clique no link abaixo e aguarde a liberação do seu acesso</p>
        <p className="strong">Obrigado e que Deus abençoe!</p>
        {isSafeHttpsUrl(phase.groupUrl) ? (
          <a className="btn" href={phase.groupUrl} target="_blank" rel="noopener noreferrer" data-testid="group-link">
            ENTRAR NO GRUPO
          </a>
        ) : (
          <p className="muted">O link do grupo será enviado a você pela equipe responsável.</p>
        )}
      </StepShell>
    );
  }

  if (typeof phase === 'object' && phase.status === 'rejected') {
    return (
      <StepShell title="Infelizmente você não foi aceito" formRef={formRef} onSubmit={onSubmit} hideNav footnote={false}
        subtitle="Saiba o motivo">
        <section className="card reasons" aria-labelledby="why-t" data-testid="rejected">
          <h2 id="why-t">Por que você não foi aceito(a)?</h2>
          <p>Motivos pelos quais você não foi aceito(a) no grupo The Chosen:</p>
          <ol>
            {phase.reasons.map((r) => <li key={r.code} value={r.code}>{r.text}</li>)}
          </ol>
        </section>
      </StepShell>
    );
  }

  if (waiting) {
    return (
      <StepShell title="Aguarde" formRef={formRef} onSubmit={onSubmit} hideNav footnote={false}
        subtitle="Nossa equipe já está analisando seu formulário!">
        <p>Peço que aguarde entre 10-15 minutos.</p>
        <p className="countdown" role="timer" aria-live="off" data-testid="countdown">
          <ClockIcon /> {mmss(remaining)}
        </p>
        {remaining === 0 && !lost && <p className="muted">Ainda estamos analisando. Continue nesta página, por favor.</p>}
        {lost && (
          <p className="error" role="alert">
            Não foi possível acompanhar sua solicitação nesta página. Ela continua em análise; aguarde o contato da equipe.
          </p>
        )}
        <p className="small">Agradeço a sua compreensão e solicito que esteja atento às regras!</p>
      </StepShell>
    );
  }

  return (
    <StepShell
      title="Solicitação enviada!"
      subtitle={<>Obrigado por preencher seu formulário. Sua solicitação foi encaminhada para análise da equipe responsável.</>}
      formRef={formRef} onSubmit={onSubmit} hideNav
    >
      <p>Abaixo está as regras obrigatórias para seguir!</p>
      <section className="card rules" aria-labelledby="rules-t">
        <h2 id="rules-t">REGRAS DO GRUPO</h2>
        <div className="rules-cols">
          <ul>{GROUP_RULES_LEFT.map((r) => <li key={r}>{r}</li>)}</ul>
          <ul>{GROUP_RULES_RIGHT.map((r) => <li key={r}>{r}</li>)}</ul>
        </div>
        <p className="strong">Qualquer pessoa que descumprir uma das regras será removida do grupo imediatamente.</p>
      </section>
      <p className="wait-note">
        <ClockIcon /> Aperte o botão de finalizar. Aguarde um momento, não feche a página nem saia até o responsável
        aceitar, demora em torno de 10 a 15 minutos.
      </p>
      <button type="submit" className="btn" data-testid="finalize" disabled={!applicationId || !statusToken}>FINALIZAR</button>
    </StepShell>
  );
}
