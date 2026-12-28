import { useEffect, useRef, type FormEvent, type ReactNode, type RefObject } from 'react';

interface Props {
  title: string;
  subtitle?: ReactNode;
  formRef: RefObject<HTMLFormElement | null>;
  onSubmit: (e: FormEvent<HTMLFormElement>) => void;
  onBack?: () => void;
  nextLabel?: string;
  nextDisabled?: boolean;
  busy?: boolean;
  footnote?: boolean;
  /** Etapa 8 não tem navegação: só o conteúdo e o botão próprio. */
  hideNav?: boolean;
  children: ReactNode;
}

export const FOOTNOTE = 'Suas informações serão utilizadas exclusivamente para o processo do formulário.';

export function StepShell({
  title, subtitle, formRef, onSubmit, onBack, nextLabel = 'CONTINUAR', nextDisabled, busy,
  footnote = true, hideNav, children,
}: Props) {
  const h1 = useRef<HTMLHeadingElement>(null);
  // Ao trocar de etapa, o foco vai ao título (leitores de tela anunciam a nova página).
  useEffect(() => h1.current?.focus(), []);

  return (
    <form ref={formRef} noValidate onSubmit={onSubmit} className="stack center step">
      <h1 ref={h1} tabIndex={-1}>{title}</h1>
      {subtitle && <p className="lead">{subtitle}</p>}
      {children}
      {!hideNav && (
        <div className="actions">
          <button type="button" className="btn-back" onClick={onBack}>
            <span aria-hidden="true">←</span> VOLTAR
          </button>
          <button type="submit" className="btn" disabled={nextDisabled || busy}>
            {busy ? 'ENVIANDO…' : nextLabel} <span aria-hidden="true">→</span>
          </button>
        </div>
      )}
      {footnote && <p className="footnote">{FOOTNOTE}</p>}
    </form>
  );
}
