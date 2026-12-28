import express from 'express';

// Keep the service health probe alive while all operational API routes are retired.
// The original implementation remains in app.js, not mounted or imported.
const app = express();
app.disable('x-powered-by');
app.use((req, res, next) => {
  res.set('Cache-Control', 'no-store');
  next();
});
app.get('/api/health', (_req, res) => res.json({ status: 'sunset', effective: '2026-12-28' }));
app.use((_req, res) => res.status(410).json({
  error: 'TOMS has been retired.',
  effective: '2026-12-28',
  message: 'The operational routes are no longer available.'
}));
export default app;
