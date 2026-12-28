import { createHandlers } from './handlers';
import { loadEnv } from './env';
import { createSupabaseDeps } from './supabase';

/** Handlers de produção: dependências criadas sob demanda (falha clara se faltar variável). */
export const handlers = createHandlers(() =>
  createSupabaseDeps(loadEnv(), [process.env['URL'], process.env['DEPLOY_PRIME_URL']]),
);
