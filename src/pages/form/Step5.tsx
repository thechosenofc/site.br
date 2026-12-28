import type { ChangeEvent } from 'react';
import { StepShell } from '../../components/StepShell';
import { useFormState } from '../../form/state';
import { useStepForm } from '../../form/useStepForm';
import { computedAge } from '../../form/validation';

export function Step5() {
  const { data, update } = useFormState();
  const { errors, clearError, formRef, next, back } = useStepForm(5);
  const age = computedAge(data);
  const invalid = errors.birthDate ? true : undefined;

  const set = (key: 'birthDay' | 'birthMonth' | 'birthYear', max: number) => (e: ChangeEvent<HTMLInputElement>) => {
    update({ [key]: e.target.value.replace(/\D/g, '').slice(0, max) });
    clearError('birthDate');
  };

  return (
    <StepShell
      title="Confirmação da sua idade"
      subtitle="Por favor, confirme a sua data de nascimento para a continuidade do preenchimento do formulário."
      formRef={formRef} onSubmit={next} onBack={back}
    >
      <section className="card birth-card" aria-labelledby="birth-t">
        <h2 id="birth-t">INFORMAÇÕES DE NASCIMENTO</h2>
        <fieldset className="birth-fields">
          <legend>Data de nascimento</legend>
          <div className="birth-inputs">
            <input className="input date-part" aria-label="Dia" placeholder="15" inputMode="numeric" autoComplete="bday-day"
              maxLength={2} value={data.birthDay} aria-invalid={invalid} aria-describedby={errors.birthDate ? 'birth-err' : undefined}
              onChange={set('birthDay', 2)} />
            <span aria-hidden="true">/</span>
            <input className="input date-part" aria-label="Mês" placeholder="10" inputMode="numeric" autoComplete="bday-month"
              maxLength={2} value={data.birthMonth} aria-invalid={invalid} onChange={set('birthMonth', 2)} />
            <span aria-hidden="true">/</span>
            <input className="input date-part year" aria-label="Ano" placeholder="2005" inputMode="numeric" autoComplete="bday-year"
              maxLength={4} value={data.birthYear} aria-invalid={invalid} onChange={set('birthYear', 4)} />
          </div>
          {errors.birthDate && <p id="birth-err" role="alert" className="error">{errors.birthDate}</p>}
        </fieldset>
        <div className="field">
          <span className="label-like" id="age-label">Sua idade</span>
          <output className="age-output" aria-labelledby="age-label" data-testid="computed-age">
            {age === null ? '—' : `${age} anos`}
          </output>
        </div>
      </section>
    </StepShell>
  );
}
