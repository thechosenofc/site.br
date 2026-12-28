import { useState } from 'react';
import { CameraCapture } from '../../components/CameraCapture';
import { CameraIcon, FaceIllustration } from '../../components/Icons';
import { FilePreview } from '../../components/FilePreview';
import { StepShell } from '../../components/StepShell';
import { checkFile } from '../../form/files';
import { useFormState, type FormData } from '../../form/state';
import { useStepForm } from '../../form/useStepForm';

type PhotoKey = 'photoFront' | 'photoLeft' | 'photoRight';

const PHOTOS: Array<{ key: PhotoKey; view: 'front' | 'left' | 'right'; title: string; hint: string }> = [
  { key: 'photoFront', view: 'front', title: 'FOTOGRAFIA FRONTAL', hint: 'Olhe diretamente para a câmera.' },
  { key: 'photoLeft', view: 'left', title: 'PERFIL ESQUERDO', hint: 'Vire o rosto para a esquerda.' },
  { key: 'photoRight', view: 'right', title: 'PERFIL DIREITO', hint: 'Vire o rosto para a direita.' },
];

function PhotoCard({
  spec, slot, error, onOpen,
}: {
  spec: (typeof PHOTOS)[number];
  slot: FormData[PhotoKey];
  error: string | undefined;
  onOpen: (key: PhotoKey) => void;
}) {
  return (
    <article className="card photo-card" aria-labelledby={`${spec.key}-t`}>
      <h2 id={`${spec.key}-t`}>{spec.title}</h2>
      <div className="photo-body">
        <div className="photo-art">
          {slot ? <FilePreview slot={slot} alt={`Pré-visualização: ${spec.title.toLowerCase()}`} className="photo-img" />
            : <FaceIllustration view={spec.view} />}
        </div>
        <div className="photo-info">
          <p>{spec.hint}</p>
          <CameraIcon size={20} />
          <button type="button" className="btn-outline" data-testid={`${spec.key}-btn`}
            aria-invalid={error ? true : undefined} aria-describedby={error ? `${spec.key}-err` : undefined}
            onClick={() => onOpen(spec.key)}>
            {slot ? 'TIRAR NOVAMENTE' : 'ABRIR CÂMERA'}
          </button>
          <p className={slot ? 'tiny ok' : 'tiny'} role="status">
            {slot ? 'Fotografia adicionada' : 'Aguardando fotografia'}
          </p>
        </div>
      </div>
      {error && <p id={`${spec.key}-err`} role="alert" className="error">{error}</p>}
    </article>
  );
}

export function Step4() {
  const { data, update } = useFormState();
  const { errors, setError, clearError, formRef, next, back } = useStepForm(4);
  const [camera, setCamera] = useState<PhotoKey | null>(null);

  const onPick = async (key: PhotoKey, file: File) => {
    const result = await checkFile(file, false);
    if (result.ok) {
      update({ [key]: result.slot });
      clearError(key);
    } else {
      update({ [key]: null });
      setError(key, result.error);
    }
  };

  return (
    <StepShell
      title="Precisamos conhecer seu rosto!"
      subtitle="Vamos solicitar algumas fotografias para auxiliar na conferência manual da sua identidade."
      formRef={formRef} onSubmit={next} onBack={back}
    >
      <div className="photo-grid">
        {PHOTOS.map((spec) => (
          <PhotoCard key={spec.key} spec={spec} slot={data[spec.key]} error={errors[spec.key]} onOpen={setCamera} />
        ))}
      </div>
      {camera && (() => {
        const spec = PHOTOS.find((p) => p.key === camera)!;
        return (
          <CameraCapture
            title={spec.title} hint={spec.hint} facing="user" filename={`${spec.view}.jpg`}
            unavailableHint="Estas fotografias precisam ser tiradas na hora pela câmera. Use um navegador com acesso à câmera para continuar."
            onClose={() => setCamera(null)}
            onCapture={(file) => { setCamera(null); void onPick(camera, file); }}
          />
        );
      })()}
      <section className="tips" aria-labelledby="tips-t">
        <h2 id="tips-t">Orientações para as fotografias</h2>
        <ul>
          <li>Utilize um ambiente iluminado</li>
          <li>Mantenha o rosto completamente visível</li>
          <li>Não utilize filtros</li>
          <li>Evite acessórios que cubram o rosto</li>
        </ul>
      </section>
      <p className="small">
        As fotografias serão utilizadas exclusivamente para a conferência de identidade, com acesso restrito e prazo
        de retenção definido.
      </p>
    </StepShell>
  );
}
