import { MINISTRIES } from '../../../shared/constants';
import { TextField } from '../../components/Fields';
import { StepShell } from '../../components/StepShell';
import { useFormState } from '../../form/state';
import { useStepForm } from '../../form/useStepForm';
import { LIMITS } from '../../form/validation';

const NONE = 'Ainda não participo de nenhum';

export function Step6() {
  const { data, update } = useFormState();
  const { errors, clearError, formRef, next, back } = useStepForm(6);

  const toggle = (name: string, checked: boolean) => {
    // "Ainda não participo de nenhum" exclui as demais opções (e vice-versa).
    const current = data.ministries;
    const nextList = checked
      ? name === NONE ? [NONE] : [...current.filter((m) => m !== NONE), name]
      : current.filter((m) => m !== name);
    update({ ministries: nextList });
  };

  return (
    <StepShell
      title="Queremos conhecer um pouco mais sobre você!"
      subtitle="Compartilhe algumas informações sobre sua caminhada, seus interesses e sua participação na comunidade cristã."
      formRef={formRef} onSubmit={next} onBack={back}
    >
      <div className="form-grid">
        <TextField id="church" label="Qual igreja você frequenta?" placeholder="Digite o nome da sua igreja"
          maxLength={LIMITS.church} value={data.church} error={errors.church}
          onChange={(e) => { update({ church: e.target.value }); clearError('church'); }} />
        <TextField id="favoriteVerse" label="Qual é seu versículo bíblico favorito?"
          placeholder="Escreva seu versículo ou indique o livro, capítulo e versículo"
          maxLength={LIMITS.favoriteVerse} value={data.favoriteVerse} error={errors.favoriteVerse}
          onChange={(e) => { update({ favoriteVerse: e.target.value }); clearError('favoriteVerse'); }} />
        <TextField id="favoritePraise" label="Qual é seu louvor favorito?" placeholder="Informe o nome do louvor ou do artista"
          maxLength={LIMITS.favoritePraise} value={data.favoritePraise} error={errors.favoritePraise}
          onChange={(e) => { update({ favoritePraise: e.target.value }); clearError('favoritePraise'); }} />

        <fieldset className="checks">
          <legend>Você participa de algum ministério ou possui algum dom?</legend>
          <div className="check-grid">
            {MINISTRIES.map((m) => (
              <label key={m} className="check">
                <input type="checkbox" checked={data.ministries.includes(m)}
                  onChange={(e) => toggle(m, e.target.checked)} />
                <span>{m}</span>
              </label>
            ))}
          </div>
        </fieldset>
        <p className="tiny">Todas as informações desta etapa são voluntárias e você pode deixar perguntas sem resposta.</p>
      </div>
    </StepShell>
  );
}
