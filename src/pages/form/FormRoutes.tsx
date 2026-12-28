import { Navigate, Outlet, useParams } from 'react-router-dom';
import { FormProvider, useFormState } from '../../form/state';
import { Step1 } from './Step1';
import { Step2 } from './Step2';
import { Step3 } from './Step3';
import { Step4 } from './Step4';
import { Step5 } from './Step5';
import { Step6 } from './Step6';
import { Step7 } from './Step7';
import { Step8 } from './Step8';

const STEPS = [Step1, Step2, Step3, Step4, Step5, Step6, Step7, Step8];

/** Mantém os dados do formulário apenas em memória, enquanto o participante está em /formulario. */
export function FormLayout() {
  return (
    <FormProvider>
      <Outlet />
    </FormProvider>
  );
}

/** Impede pular etapas pela URL e reenviar depois de enviado. */
export function StepRoute() {
  const { step } = useParams();
  const { reached, submitted } = useFormState();
  const n = Number(step);

  if (!Number.isInteger(n) || n < 1 || n > STEPS.length) return <Navigate to="/formulario/1" replace />;
  if (submitted) {
    if (n !== 8) return <Navigate to="/formulario/8" replace />;
  } else if (n === 8 || n > reached + 1) {
    return <Navigate to={`/formulario/${Math.min(reached + 1, 7)}`} replace />;
  }
  const Current = STEPS[n - 1]!;
  return <Current key={n} />;
}
