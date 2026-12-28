import { Link } from 'react-router-dom';

export function WelcomePage() {
  return (
    <section className="stack center">
      <h1>Bem-vindo ao The Chosen!</h1>
      <p className="lead muted">Estamos felizes em receber você no nosso grupo.</p>
      <p className="narrow">
        Precisamos conhecer um pouco sobre você! Antes de entrarem no grupo principal, pedimos que preencham a ficha
        de apresentação abaixo.
      </p>
      <figure className="card verse">
        <blockquote>
          Eu vos escrevi, jovens, porque sois fortes, e a palavra de Deus está em vós, e já vencestes o maligno.
        </blockquote>
        <figcaption>[1 João 2:14b]</figcaption>
      </figure>
      <p className="small">Preencha atentamente e com cuidado, leia com atenção!</p>
      <Link to="/formulario" className="btn">
        PREENCHER FORMULÁRIO <span aria-hidden="true">→</span>
      </Link>
    </section>
  );
}
