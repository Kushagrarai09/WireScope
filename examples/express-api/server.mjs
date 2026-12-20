import express from 'express';
import { wireScope } from '@wirescope/express';

const app = express();
app.use(express.json());
app.use(wireScope({
  endpoint: 'http://127.0.0.1:7400',
  projectId: 'demo-express-api',
  enabled: true
}));

app.get('/api/health', (_req, res) => res.json({ ok: true, service: 'demo-express-api' }));
app.get('/api/users', (_req, res) => res.json([{ id: 1, name: 'Ada' }, { id: 2, name: 'Linus' }]));
app.post('/api/echo', (req, res) => res.status(201).json({ received: req.body }));

app.listen(3000, '127.0.0.1', () => console.log('Demo API running at http://127.0.0.1:3000'));
