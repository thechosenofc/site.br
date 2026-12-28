import type { Config, Context } from '@netlify/functions';
import { handlers } from './_lib/runtime';

export default (req: Request, context: Context) => handlers.reviewDecide(req, context);

export const config: Config = { path: '/api/review/decide', method: 'POST' };
