import { useRef, useState, type FormEvent } from 'react';
import { useNavigate } from 'react-router-dom';
import { useFormState } from './state';
import { STEP_VALIDATORS, type Errors } from './validation';

/** Lógica comum das etapas 1–6: validar ao continuar, focar o primeiro erro, navegar. */
export function useStepForm(step: number) {
  const { data, markReached } = useFormState();
  const navigate = useNavigate();
  const [errors, setErrors] = useState<Errors>({});
  const formRef = useRef<HTMLFormElement>(null);

  const clearError = (key: string) =>
    setErrors((e) => {
      if (!(key in e)) return e;
      const { [key]: _removed, ...rest } = e;
      return rest;
    });

  const setError = (key: string, message: string) => setErrors((e) => ({ ...e, [key]: message }));

  const focusFirstError = () =>
    setTimeout(() => formRef.current?.querySelector<HTMLElement>('[aria-invalid="true"]')?.focus(), 0);

  const next = (e: FormEvent) => {
    e.preventDefault();
    const found = STEP_VALIDATORS[step]?.(data) ?? {};
    setErrors(found);
    if (Object.keys(found).length === 0) {
      markReached(step);
      navigate(`/formulario/${step + 1}`);
    } else {
      focusFirstError();
    }
  };

  const back = () => navigate(step === 1 ? '/' : `/formulario/${step - 1}`);

  return { errors, setError, clearError, formRef, next, back };
}
