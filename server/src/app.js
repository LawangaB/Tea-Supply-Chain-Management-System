import express from 'express';
import cors from 'cors';
import helmet from 'helmet';
import cookieParser from 'cookie-parser';
import { env } from './config/env.js';
import { authenticate } from './middleware/auth.js';
import { errorHandler, notFoundHandler } from './middleware/errors.js';
import authRoutes from './routes/auth.routes.js';
import lookupsRoutes from './routes/lookups.routes.js';
import usersRoutes from './routes/users.routes.js';
import rolesRoutes from './routes/roles.routes.js';
import producersRoutes from './routes/producers.routes.js';
import fieldsRoutes from './routes/fields.routes.js';
import harvestsRoutes from './routes/harvests.routes.js';
import collectionsRoutes from './routes/collections.routes.js';
import collectionRequestsRoutes from './routes/collectionRequests.routes.js';
import leafQualityRoutes from './routes/leafQuality.routes.js';
import dashboardRoutes from './routes/dashboard.routes.js';
// US-023 (ESPTSCMS-21)
import factoryReceiptsRoutes from './routes/factoryReceipts.routes.js';
import masterDataRoutes from './routes/masterData.routes.js';
import settingsRoutes from './routes/settings.routes.js';

const API = '/api/v1';

export function createApp() {
  const app = express();
  app.set('trust proxy', 1); // Vercel / Render / reverse proxies: needed for secure cookies + rate limit IPs
  app.use(helmet());
  app.use(cors({ origin: env.clientUrl, credentials: true }));
  app.use(express.json({ limit: '100kb' }));
  app.use(cookieParser());

  app.get('/api/health', (req, res) => res.json({ status: 'ok' }));

  // Public (login) – each route in auth.routes.js handles its own session check.
  app.use(`${API}/auth`, authRoutes);

  // Signed-in users only; role checks are inside each router (authorize).
  app.use(`${API}/lookups`, authenticate, lookupsRoutes);
  app.use(`${API}/users`, authenticate, usersRoutes);
  app.use(`${API}/roles`, authenticate, rolesRoutes);
  app.use(`${API}/producers`, authenticate, producersRoutes);
  app.use(`${API}/fields`, authenticate, fieldsRoutes);
  app.use(`${API}/harvests`, authenticate, harvestsRoutes);
  app.use(`${API}/collections`, authenticate, collectionsRoutes);
  app.use(`${API}/collection-requests`, authenticate, collectionRequestsRoutes);
  app.use(`${API}/leaf-quality`, authenticate, leafQualityRoutes);
  app.use(`${API}/dashboard`, authenticate, dashboardRoutes);
  // US-023 (ESPTSCMS-21)
  app.use(`${API}/factory-receipts`, authenticate, factoryReceiptsRoutes);
  app.use(`${API}/master-data`, authenticate, masterDataRoutes);
  app.use(`${API}/settings`, authenticate, settingsRoutes); // US-009 (ESPTSCMS-75)

  app.use(notFoundHandler);
  app.use(errorHandler);
  return app;
}
