import type { InputHTMLAttributes, ReactNode, SelectHTMLAttributes } from 'react';

interface BaseProps {
  id: string;
  label: string;
  error?: string | undefined;
  hint?: string;
}

function Wrap({ id, label, error, hint, children }: BaseProps & { children: ReactNode }) {
  return (
    <div className="field">
      <label htmlFor={id}>{label}</label>
      {children}
      {hint && <p className="hint">{hint}</p>}
      {error && (
        <p id={`${id}-err`} role="alert" className="error">
          {error}
        </p>
      )}
    </div>
  );
}

export function TextField({ id, label, error, hint, ...rest }: BaseProps & InputHTMLAttributes<HTMLInputElement>) {
  return (
    <Wrap id={id} label={label} error={error} {...(hint ? { hint } : {})}>
      <input
        id={id}
        className="input"
        aria-invalid={error ? true : undefined}
        aria-describedby={error ? `${id}-err` : undefined}
        {...rest}
      />
    </Wrap>
  );
}

export function SelectField({
  id, label, error, children, ...rest
}: BaseProps & SelectHTMLAttributes<HTMLSelectElement>) {
  return (
    <Wrap id={id} label={label} error={error}>
      <select
        id={id}
        className="input"
        aria-invalid={error ? true : undefined}
        aria-describedby={error ? `${id}-err` : undefined}
        {...rest}
      >
        {children}
      </select>
    </Wrap>
  );
}
