import express, { type Router } from 'express';
import { checkDatabaseHealth } from '../repositories/authRepository.ts';

export function createHealthRouter(): Router {
  const router = express.Router();

  router.get('/health', async (_req, res) => {
    try {
      await checkDatabaseHealth();
      res.json({
        status: 'connected',
        database: 'postgresql',
        timestamp: new Date().toISOString(),
      });
    } catch (error) {
      console.error('Health check failed:', error);
      res.status(503).json({
        status: 'degraded',
        database: 'unreachable',
        timestamp: new Date().toISOString(),
      });
    }
  });

  return router;
}
