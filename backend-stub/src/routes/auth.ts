import { randomUUID } from 'node:crypto';
import { Router } from 'express';
import bcrypt from 'bcryptjs';
import { z } from 'zod';
import { db, type UserRow } from '../db.js';
import { signToken } from '../lib/jwt.js';
import { validateBody } from '../middleware/validate.js';
import { DEFAULT_PREFERENCES } from '../types.js';

const router = Router();

const signupSchema = z.object({
  email: z.string().email('E-mail inválido.').transform((v) => v.toLowerCase().trim()),
  password: z.string().min(8, 'Senha deve ter pelo menos 8 caracteres.'),
  storeName: z.string().min(1, 'Nome da loja é obrigatório.').max(200),
});

const loginSchema = z.object({
  email: z.string().email('E-mail inválido.').transform((v) => v.toLowerCase().trim()),
  password: z.string().min(1, 'Senha obrigatória.'),
});

function parseCredits(): number {
  const raw = process.env.SIGNUP_FREE_CREDITS;
  // Default alinhado ao plano Free do catálogo (lib/plans.ts)
  const fallback = 50;
  if (!raw) return fallback;
  const parsed = Number.parseInt(raw, 10);
  return Number.isFinite(parsed) && parsed >= 0 ? parsed : fallback;
}

function publicUser(row: UserRow) {
  return {
    id: row.id,
    email: row.email,
    storeName: row.store_name,
    credits: row.credits,
    plan: row.plan,
  };
}

router.post('/signup', validateBody(signupSchema), (req, res) => {
  const body = req.body as z.infer<typeof signupSchema>;

  const existing = db
    .prepare<[string], UserRow>('SELECT * FROM users WHERE email = ?')
    .get(body.email);

  if (existing) {
    res.status(409).json({
      error: 'email_already_exists',
      detail: 'Este e-mail já está cadastrado.',
    });
    return;
  }

  const id = randomUUID();
  const passwordHash = bcrypt.hashSync(body.password, 10);
  const credits = parseCredits();
  const createdAt = new Date().toISOString();
  const preferences = JSON.stringify(DEFAULT_PREFERENCES);

  db.prepare(
    `INSERT INTO users (
       id, email, password_hash, store_name, credits, plan,
       preferences_json, created_at
     ) VALUES (?, ?, ?, ?, ?, 'free', ?, ?)`,
  ).run(id, body.email, passwordHash, body.storeName, credits, preferences, createdAt);

  const user = db
    .prepare<[string], UserRow>('SELECT * FROM users WHERE id = ?')
    .get(id)!;

  const token = signToken({ sub: user.id, email: user.email });
  res.status(201).json({ token, user: publicUser(user) });
});

router.post('/login', validateBody(loginSchema), (req, res) => {
  const body = req.body as z.infer<typeof loginSchema>;

  const row = db
    .prepare<[string], UserRow>('SELECT * FROM users WHERE email = ?')
    .get(body.email);

  if (!row || !bcrypt.compareSync(body.password, row.password_hash)) {
    res.status(401).json({
      error: 'invalid_credentials',
      detail: 'E-mail ou senha incorretos.',
    });
    return;
  }

  const token = signToken({ sub: row.id, email: row.email });
  res.json({ token, user: publicUser(row) });
});

export { router as authRouter };
