import type { Config, Context } from '@netlify/functions';
import { handlers } from './_lib/runtime';

export default (req: Request, context: Context) => handlers.create(req, context);

export const config: Config = { path: '/api/applications', method: 'POST' };
