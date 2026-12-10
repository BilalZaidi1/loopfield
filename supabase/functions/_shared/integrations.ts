import { serviceClient } from './clients.ts';
import { sendEmail } from './email.ts';
import type { ServerEnv } from './env.ts';
import type { Integrations } from './jobs/context.ts';
import { revenueCatRestClient } from './jobs/billing.ts';
import { sendExpoPush } from './push.ts';

/** Real provider integrations, each enabled only when its server-side credentials are configured. */
export function buildIntegrations(env: ServerEnv): Integrations {
  const admin = serviceClient(env);
  return {
    sendPush: (messages) => sendExpoPush(env, messages),
    sendEmail: (msg) => sendEmail(env, msg),
    revenuecat: env.REVENUECAT_SECRET_API_KEY ? revenueCatRestClient(env.REVENUECAT_SECRET_API_KEY) : null,
    auth: {
      async deleteUser(userId) {
        const { error } = await admin.auth.admin.deleteUser(userId);
        if (error && !/not found/i.test(error.message)) throw new Error(`auth delete failed: ${error.message}`);
      },
      async getEmail(userId) {
        const { data } = await admin.auth.admin.getUserById(userId);
        return data?.user?.email ?? null;
      }
    }
  };
}
