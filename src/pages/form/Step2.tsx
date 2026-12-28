import { TextField } from '../../components/Fields';
import { BrazilFlag } from '../../components/Icons';
import { StepShell } from '../../components/StepShell';
import { maskPhone } from '../../form/phoneMask';
import { useFormState } from '../../form/state';
import { useStepForm } from '../../form/useStepForm';
import { analyzePhone } from '../../form/validation';

const FORMAT_LABEL = { waiting: 'aguardando verificação', valid: 'válido', invalid: 'inválido' } as const;
const CONFIRM_LABEL = { waiting: 'aguardando verificação', yes: 'confirmado', no: 'números não conferem' } as const;

export function Step2() {
  const { data, update } = useFormState();
  const { errors, clearError, formRef, next, back } = useStepForm(2);
  const analysis = analyzePhone(data);

  return (
    <StepShell
      title="Vamos verificar seu telefone!"
      subtitle="Precisamos confirmar seu número de contato para aumentar a segurança do grupo."
      formRef={formRef} onSubmit={next} onBack={back}
    >
      <div className="form-grid">
        <div className="row two-narrow">
          {/* País fixo (cadastro restrito ao Brasil): texto estático, sem aparência de seletor. */}
          <div className="field">
            <span className="label-like" id="country-label">País</span>
            <div className="input static-field" role="group" aria-labelledby="country-label">
              <BrazilFlag /> <span>Brasil (+55)</span>
            </div>
          </div>
          <TextField id="phone" label="Número de telefone" placeholder="(83) 99999-9999" type="tel"
            inputMode="tel" autoComplete="tel-national" value={data.phone} error={errors.phone}
            onChange={(e) => { update({ phone: maskPhone(e.target.value) }); clearError('phone'); clearError('phoneConfirm'); }} />
        </div>
        <TextField id="phoneConfirm" label="Confirmação do número" placeholder="(83) 99999-9999" type="tel"
          inputMode="tel" autoComplete="off" value={data.phoneConfirm} error={errors.phoneConfirm}
          onPaste={(e) => e.preventDefault()}
          onChange={(e) => { update({ phoneConfirm: maskPhone(e.target.value) }); clearError('phoneConfirm'); }} />

        <section className="card phone-analysis" aria-labelledby="pa-title" aria-live="polite">
          <h2 id="pa-title">Análise do telefone</h2>
          <ul>
            <li data-state={analysis.format}>Formato do número: {FORMAT_LABEL[analysis.format]}</li>
            <li data-state={analysis.confirmed}>Número válido: {CONFIRM_LABEL[analysis.confirmed]}</li>
            <li data-state="idle">Operadora: não identificada</li>
            <li data-state="idle">Análise de segurança: aguardando análise</li>
          </ul>
          <p className="tiny">
            Algumas informações dependem de serviços externos autorizados. A identificação do titular não é garantida.
          </p>
        </section>
        <p className="tiny">Se forem identificados sinais de risco, o formulário poderá ser encaminhado para revisão manual.</p>
      </div>
    </StepShell>
  );
}
