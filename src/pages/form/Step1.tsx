import { RELIGION_SUGGESTIONS, UF_LIST } from '../../../shared/constants';
import { SelectField, TextField } from '../../components/Fields';
import { StepShell } from '../../components/StepShell';
import { useFormState } from '../../form/state';
import { useStepForm } from '../../form/useStepForm';

export function Step1() {
  const { data, update } = useFormState();
  const { errors, clearError, formRef, next, back } = useStepForm(1);

  return (
    <StepShell
      title="Vamos conhecer você!"
      subtitle="Primeiro, precisamos de algumas informações básicas para identificar seu formulário."
      formRef={formRef} onSubmit={next} onBack={back}
    >
      <div className="form-grid">
        <div className="row two-wide">
          <TextField id="fullName" label="Nome completo" placeholder="Digite seu nome completo"
            autoComplete="name" maxLength={120} value={data.fullName} error={errors.fullName}
            onChange={(e) => { update({ fullName: e.target.value }); clearError('fullName'); }} />
          <TextField id="ageInformed" label="Idade" placeholder="Ex.: 18 anos" inputMode="numeric"
            maxLength={3} value={data.ageInformed} error={errors.ageInformed}
            onChange={(e) => { update({ ageInformed: e.target.value.replace(/\D/g, '') }); clearError('ageInformed'); }} />
        </div>
        <div className="row two">
          <SelectField id="state" label="Estado" value={data.state} error={errors.state}
            onChange={(e) => { update({ state: e.target.value }); clearError('state'); }}>
            <option value="">Selecione o estado</option>
            {UF_LIST.map((uf) => <option key={uf} value={uf}>{uf}</option>)}
          </SelectField>
          <TextField id="city" label="Cidade" placeholder="Digite sua cidade" autoComplete="address-level2"
            maxLength={80} value={data.city} error={errors.city}
            onChange={(e) => { update({ city: e.target.value }); clearError('city'); }} />
        </div>
        <TextField id="religion" label="Religião" placeholder="Selecione ou digite" list="religions"
          autoComplete="off" maxLength={60} value={data.religion} error={errors.religion}
          onChange={(e) => { update({ religion: e.target.value }); clearError('religion'); }} />
        <datalist id="religions">
          {RELIGION_SUGGESTIONS.map((r) => <option key={r} value={r} />)}
        </datalist>
        {/* Campo-isca: invisível e fora da navegação por teclado; robôs costumam preenchê-lo. */}
        <div className="trap" aria-hidden="true">
          <label>Não preencha este campo
            <input tabIndex={-1} autoComplete="off" name="website" value={data.website}
              onChange={(e) => update({ website: e.target.value })} />
          </label>
        </div>
      </div>
    </StepShell>
  );
}
