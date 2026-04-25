import 'dotenv/config';
import { randomUUID } from 'node:crypto';
import { db } from './db.js';

function seedBanner(): void {
  const existing = db
    .prepare<[], { c: number }>('SELECT COUNT(*) as c FROM banners WHERE active = 1')
    .get();

  if (existing && existing.c > 0) {
    console.log('[seed] active banner already exists — skipping');
    return;
  }

  const now = new Date().toISOString();
  db.prepare(
    `INSERT INTO banners (
       id, title, subtitle, cta_text, cta_url, variant, dismissible, active, created_at
     ) VALUES (?, ?, ?, ?, ?, 'upgrade', 1, 1, ?)`,
  ).run(
    randomUUID(),
    'Volt Pro — 2.000 respostas/mês',
    'Upgrade por R$ 79/mês e dispare no atendimento Shopee.',
    'Ver planos',
    'https://voltbr.com/precos',
    now,
  );

  console.log('[seed] banner inserted');
}

function main(): void {
  seedBanner();
  console.log('[seed] done');
}

main();
