import { Link, Outlet, useMatch } from 'react-router-dom';

const TOTAL_STEPS = 8;

function Progress({ step }: { step: number }) {
  return (
    <div className="progress" role="group" aria-label={`Etapa ${step} de ${TOTAL_STEPS}`}>
      <p className="progress-label">
        ETAPA <strong>{String(step).padStart(2, '0')}</strong> DE {String(TOTAL_STEPS).padStart(2, '0')}
      </p>
      <ol className="progress-bar" aria-hidden="true">
        {Array.from({ length: TOTAL_STEPS }, (_, i) => (
          <li key={i} className={i < step ? 'seg on' : 'seg'} />
        ))}
      </ol>
    </div>
  );
}

export function Layout() {
  const match = useMatch('/formulario/:step');
  const n = Number(match?.params.step);
  const step = Number.isInteger(n) && n >= 1 && n <= TOTAL_STEPS ? n : null;

  return (
    <div className="app">
      <header className="topbar">
        <Link to="/" className="logo" aria-label="The Chosen, página inicial">
          THE CHOSEN
        </Link>
        {step && <Progress step={step} />}
      </header>
      <main className="page">
        <Outlet />
      </main>
    </div>
  );
}
