import { useRef, useState, type ChangeEvent, type JSX } from 'react';
import { DOC_TYPE_LABELS, DOC_TYPES, type DocType } from '../../../shared/constants';
import { CameraCapture, cameraSupported } from '../../components/CameraCapture';
import { CameraIcon, IdCardIcon, StudentCardIcon, UploadIcon } from '../../components/Icons';
import { FilePreview } from '../../components/FilePreview';
import { StepShell } from '../../components/StepShell';
import { checkFile } from '../../form/files';
import { useFormState } from '../../form/state';
import { useStepForm } from '../../form/useStepForm';

const DOC_ICONS: Record<DocType, () => JSX.Element> = {
  rg: IdCardIcon,
  student_card: StudentCardIcon,
  camera: () => <CameraIcon />,
};

export function Step3() {
  const { data, update } = useFormState();
  const { errors, setError, clearError, formRef, next, back } = useStepForm(3);
  const fileInput = useRef<HTMLInputElement>(null);
  const cameraInput = useRef<HTMLInputElement>(null);
  const allowPdf = data.docType !== 'camera';
  const [cameraOpen, setCameraOpen] = useState(false);

  const choose = (type: DocType) => {
    const dropPdf = type === 'camera' && data.doc?.mime === 'application/pdf';
    update({ docType: type, ...(dropPdf ? { doc: null } : {}) });
    clearError('docType');
  };

  const accept = async (file: File) => {
    const result = await checkFile(file, allowPdf);
    if (result.ok) {
      update({ doc: result.slot });
      clearError('doc');
    } else {
      update({ doc: null });
      setError('doc', result.error);
    }
  };

  const onPick = async (e: ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    e.target.value = ''; // permite escolher o mesmo arquivo de novo
    if (file) await accept(file);
  };

  /** Câmera do computador (webcam) ou do celular. Sem suporte a getUserMedia, cai na câmera nativa do celular. */
  const openCamera = () => {
    if (cameraSupported()) setCameraOpen(true);
    else cameraInput.current?.click();
  };

  return (
    <StepShell
      title="Vamos confirmar sua identidade!"
      subtitle="Precisamos de um documento para conferir suas informações e garantir mais segurança ao grupo."
      formRef={formRef} onSubmit={next} onBack={back}
    >
      <div className="doc-grid">
        <fieldset className="doc-select">
          <legend>SELEÇÃO DO DOCUMENTO</legend>
          <p className="small">Escolha o tipo de documento</p>
          <div className="doc-options">
            {DOC_TYPES.map((type) => {
              const Icon = DOC_ICONS[type];
              const label = DOC_TYPE_LABELS[type];
              return (
                <label key={type} className={data.docType === type ? 'doc-option selected' : 'doc-option'}>
                  <input type="radio" name="docType" value={type} checked={data.docType === type}
                    onChange={() => choose(type)} />
                  <Icon />
                  <span>{label}</span>
                </label>
              );
            })}
          </div>
        </fieldset>

        <section className="doc-upload" aria-labelledby="upload-title">
          <h2 id="upload-title">ENVIO DO DOCUMENTO</h2>
          <div className="dropzone">
            <div className="dropzone-text">
              <p className="strong"><UploadIcon /> Envie uma imagem do seu documento</p>
              <p className="small">Certifique-se de que os dados estejam legíveis.</p>
              <button type="button" className="btn btn-sm" data-testid="doc-select"
                aria-invalid={errors.doc ? true : undefined} aria-describedby={errors.doc ? 'doc-err' : undefined}
                onClick={() => fileInput.current?.click()}>
                SELECIONAR ARQUIVO
              </button>
              <p className="tiny">Formatos aceitos: JPG, PNG e PDF</p>
            </div>
            <div className="dropzone-side">
              <div className="doc-thumb">
                {data.doc ? <FilePreview slot={data.doc} alt="Pré-visualização do documento enviado" /> : <IdCardIcon />}
              </div>
              <p className="tiny strong">OU TIRAR FOTO COM A CÂMERA</p>
              <button type="button" className="btn-outline" onClick={openCamera} data-testid="doc-camera">
                <CameraIcon size={16} /> ABRIR CÂMERA
              </button>
            </div>
          </div>
          {data.doc && <p className="ok" role="status">Arquivo selecionado: {data.doc.file.name}</p>}
          {errors.doc && <p id="doc-err" role="alert" className="error">{errors.doc}</p>}
          <input ref={fileInput} type="file" hidden data-testid="doc-input" onChange={onPick}
            accept={allowPdf ? 'image/jpeg,image/png,application/pdf' : 'image/jpeg,image/png'} />
          <input ref={cameraInput} type="file" hidden data-testid="doc-camera-input" onChange={onPick}
            accept="image/jpeg,image/png" capture="environment" />
        </section>
      </div>

      {cameraOpen && (
        <CameraCapture
          title="Fotografar o documento" facing="environment" filename="documento.jpg"
          hint="Enquadre o documento inteiro, com boa luz e sem reflexos. Os dados precisam estar legíveis."
          unavailableHint="Você também pode fechar e usar SELECIONAR ARQUIVO."
          onClose={() => setCameraOpen(false)}
          onCapture={(file) => { setCameraOpen(false); void accept(file); }}
        />
      )}

      <p className="small">
        Seu documento terá acesso restrito à equipe responsável pela verificação e será tratado conforme as regras de
        privacidade do sistema.
      </p>
    </StepShell>
  );
}
