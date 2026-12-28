import { Link } from 'react-router-dom';

export function NotFoundPage() {
  return (
    <section className="stack center">
      <h1>Página não encontrada</h1>
      <Link to="/" className="btn">
        VOLTAR AO INÍCIO
      </Link>
    </section>
  );
}
