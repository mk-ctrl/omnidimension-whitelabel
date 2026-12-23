import Fastify from 'fastify';
import { pathToFileURL } from 'node:url';
import { loadConfig, type AppConfig } from './config.js';
import { createDbClient, type DbClient } from './db/client.js';
import { createOmniDimensionClient, type OmniDimensionClient } from './omnidimension/index.js';
import { registerBillingRoutes } from './routes/billing.js';
import { registerHealthRoutes } from './routes/health.js';
import { registerOrgRoutes } from './routes/orgs.js';
import { ProvisioningWorker } from './omnidimension/worker.js';
import { registerAuthRoutes } from './routes/auth.js';
import { registerAgentRoutes } from './routes/agents.js';
import { registerNumberRoutes } from './routes/numbers.js';
import { registerCallRoutes } from './routes/calls.js';
import { registerCampaignRoutes } from './routes/campaigns.js';
import { registerPaymentRoutes } from './routes/payments.js';
import { BillingWorker } from './billing/worker.js';
import { registerUsageRoutes } from './routes/usage.js';
import { registerVerificationRoutes } from './routes/verification.js';
import { registerKnowledgeRoutes } from './routes/knowledge.js';

export async function buildApp(overrides?: {
  config?: AppConfig;
  db?: DbClient;
  omni?: OmniDimensionClient;
}) {
  const config = overrides?.config ?? loadConfig();
  const db = overrides?.db ?? (await createDbClient(config.DATABASE_URL));
  const omni = overrides?.omni ?? createOmniDimensionClient(config);

  const app = Fastify({ logger: config.NODE_ENV !== 'test' });
  app.decorateRequest('auth', null);
  const worker = new ProvisioningWorker({ db, omni, logger: app.log });
  const billingWorker = new BillingWorker({ db, omni, config, logger: app.log });

  registerHealthRoutes(app);
  registerAuthRoutes(app, db);
  registerOrgRoutes(app, { db, config });
  registerBillingRoutes(app, { db, omni, config });
  registerPaymentRoutes(app, { db, config });
  registerAgentRoutes(app, { db, omni });
  registerKnowledgeRoutes(app, { db, omni });
  registerNumberRoutes(app, { db, omni });
  registerVerificationRoutes(app, { db, omni, config });
  registerCallRoutes(app, { db, omni });
  registerCampaignRoutes(app, { db, omni });
  registerUsageRoutes(app, { db, omni });

  app.addHook('onReady', async () => {
    if (config.NODE_ENV !== 'test') { worker.start(); billingWorker.start(); }
  });
  app.addHook('onClose', async () => {
    await Promise.all([worker.stop(), billingWorker.stop()]);
    await db.close();
  });

  return { app, db, omni, config, worker, billingWorker };
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const { app, config } = await buildApp();
  await app.listen({ port: config.PORT, host: '0.0.0.0' });
}
