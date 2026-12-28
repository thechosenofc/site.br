import type { Config, Context } from '@netlify/functions';
import { handlers } from './_lib/runtime';

export default (req: Request, context: Context) => handlers.reviewOpen(req, context);

export const config: Config = { path: '/api/review/open', method: 'POST' };
