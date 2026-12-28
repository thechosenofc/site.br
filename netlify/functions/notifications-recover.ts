import type { Config } from '@netlify/functions';
import { errorTag } from './_lib/errors';
import { handlers } from './_lib/runtime';

/**
 * Função AGENDADA (sem rota HTTP): reenvia, com um link novo, as notificações que falharam ou ficaram pendentes.
 * Só alcança candidaturas enviadas depois do corte gravado pela migration 0008 (admin_notification_settings).
 * Para desligar: NOTIFY_RECOVERY_ENABLED=false.
 */
export default async () => {
  try {
    const r = await handlers.recoverNotifications();
    console.log('[notify] recuperação:', JSON.stringify(r));
  } catch (err) {
    console.error(`[notify] recuperação falhou: ${errorTag(err)}`);
  }
};

export const config: Config = { schedule: '*/10 * * * *' };
