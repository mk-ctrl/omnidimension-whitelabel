import { pathToFileURL } from 'node:url';
import Fastify from 'fastify';
import { isDemoMode } from './auth.js';
import { createUsageSync } from './usage.js';
import { loadConfig, type AppConfig } from './config.js';
import { createDbClient, type DbClient } from './db/client.js';
import { createOmniDimensionClient, type OmniDimensionClient } from './omnidimension/index.js';
import { registerAccountRoutes } from './routes/accounts.js';
import { registerAgentRoutes } from './routes/agent.js';
import { registerAuthRoutes } from './routes/auth.js';
import { registerBillingRoutes } from './routes/billing.js';
import { registerDemoRoutes } from './routes/demo.js';
import { registerHealthRoutes } from './routes/health.js';
import { registerOrgRoutes } from './routes/orgs.js';
import { registerStoreRoutes } from './routes/store.js';

export async function buildApp(overrides?: {
  config?: AppConfig;
  db?: DbClient;
  omni?: OmniDimensionClient;
}) {
  const config = overrides?.config ?? loadConfig();
  const db = overrides?.db ?? (await createDbClient(config.DATABASE_URL));
  const omni = overrides?.omni ?? createOmniDimensionClient(config);

  const app = Fastify({ logger: config.NODE_ENV !== 'test' });

  registerHealthRoutes(app);
  registerOrgRoutes(app, { db, omni, config });
  registerBillingRoutes(app, { db, omni, config });
  registerAuthRoutes(app, { db, config });
  registerAccountRoutes(app, { db, config, syncUsage: createUsageSync({ db, config }) });
  if (isDemoMode(config)) {
    registerDemoRoutes(app);
    registerAgentRoutes(app, { db, config });
    registerStoreRoutes(app, { db, omni, config });
  }

  app.addHook('onClose', async () => {
    await db.close();
  });

  return { app, db, omni, config };
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const { app, config } = await buildApp();
  // The demo has a built-in admin password, so with a real key it stays on this computer.
  const host = isDemoMode(config) && config.OMNIDIMENSION_API_KEY ? 'localhost' : '0.0.0.0';
  await app.listen({ port: config.PORT, host });
}
