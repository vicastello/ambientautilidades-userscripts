import { mkdir, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { and, desc, eq, inArray } from 'drizzle-orm';
import { db, pool } from '../db/client.js';
import { messages, users } from '../db/schema.js';
import {
  DEFAULT_FINE_TUNE_BASE_MODEL,
  buildFineTuneExampleFromMessage,
  buildJsonl,
  type FineTuneJsonlExample,
} from '../lib/fineTuneDataset.js';

interface Args {
  userEmail?: string;
  outDir: string;
  limit: number;
  minExamples: number;
  validationRatio: number;
}

function readArg(name: string): string | undefined {
  const index = process.argv.indexOf(name);
  if (index === -1) return undefined;
  return process.argv[index + 1];
}

function parseArgs(): Args {
  const userEmail = readArg('--user-email');
  const outDir = readArg('--out-dir') ?? '.fine-tune';
  const limit = Number.parseInt(readArg('--limit') ?? '1000', 10);
  const minExamples = Number.parseInt(readArg('--min-examples') ?? '25', 10);
  const validationRatio = Number.parseFloat(readArg('--validation-ratio') ?? '0.15');

  if (!userEmail) {
    throw new Error('Use --user-email email@dominio.com para exportar um dataset por vendedor.');
  }
  if (!Number.isFinite(limit) || limit < 1) throw new Error('--limit inválido.');
  if (!Number.isFinite(minExamples) || minExamples < 0) throw new Error('--min-examples inválido.');
  if (!Number.isFinite(validationRatio) || validationRatio < 0 || validationRatio >= 0.5) {
    throw new Error('--validation-ratio deve ficar entre 0 e 0.49.');
  }

  return { userEmail, outDir, limit, minExamples, validationRatio };
}

function safeSlug(value: string): string {
  return value.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '').slice(0, 80);
}

function splitExamples(
  examples: FineTuneJsonlExample[],
  validationRatio: number,
): { train: FineTuneJsonlExample[]; validation: FineTuneJsonlExample[] } {
  if (examples.length < 10 || validationRatio <= 0) return { train: examples, validation: [] };
  const validationCount = Math.max(1, Math.floor(examples.length * validationRatio));
  return {
    train: examples.slice(validationCount),
    validation: examples.slice(0, validationCount),
  };
}

async function main(): Promise<void> {
  const args = parseArgs();
  const [user] = await db
    .select()
    .from(users)
    .where(eq(users.email, args.userEmail!))
    .limit(1);
  if (!user) throw new Error(`Usuário não encontrado: ${args.userEmail}`);

  const rows = await db
    .select({
      content: messages.content,
      finalText: messages.finalText,
      feedbackAction: messages.feedbackAction,
      metadataJson: messages.metadataJson,
    })
    .from(messages)
    .where(
      and(
        eq(messages.userId, user.id),
        eq(messages.role, 'assistant'),
        inArray(messages.feedbackAction, ['accepted', 'edited']),
      ),
    )
    .orderBy(desc(messages.createdAt))
    .limit(args.limit);

  const skipped = new Map<string, number>();
  const examples: FineTuneJsonlExample[] = [];
  for (const row of rows) {
    const result = buildFineTuneExampleFromMessage(row, user.storeName);
    if (result.example) {
      examples.push(result.example);
      continue;
    }
    skipped.set(result.reason ?? 'unknown', (skipped.get(result.reason ?? 'unknown') ?? 0) + 1);
  }

  if (examples.length < args.minExamples) {
    throw new Error(
      `Dataset ainda pequeno: ${examples.length} exemplos válidos, mínimo ${args.minExamples}. ` +
        'Colete mais aceitações/edições com contexto antes de treinar.',
    );
  }

  const split = splitExamples(examples, args.validationRatio);
  const stamp = new Date().toISOString().replace(/[:.]/g, '-');
  const exportDir = path.resolve(args.outDir, `${safeSlug(user.email)}-${stamp}`);
  await mkdir(exportDir, { recursive: true });

  const trainPath = path.join(exportDir, 'train.jsonl');
  const validationPath = path.join(exportDir, 'validation.jsonl');
  const manifestPath = path.join(exportDir, 'manifest.json');

  await writeFile(trainPath, buildJsonl(split.train), 'utf8');
  if (split.validation.length > 0) {
    await writeFile(validationPath, buildJsonl(split.validation), 'utf8');
  }

  const manifest = {
    createdAt: new Date().toISOString(),
    userEmail: user.email,
    baseModel: DEFAULT_FINE_TUNE_BASE_MODEL,
    totalRowsRead: rows.length,
    validExamples: examples.length,
    trainExamples: split.train.length,
    validationExamples: split.validation.length,
    skipped: Object.fromEntries(skipped),
    trainPath,
    validationPath: split.validation.length > 0 ? validationPath : null,
  };
  await writeFile(manifestPath, `${JSON.stringify(manifest, null, 2)}\n`, 'utf8');

  // eslint-disable-next-line no-console
  console.log(JSON.stringify(manifest, null, 2));
}

let exitCode = 0;
main()
  .catch((err) => {
    // eslint-disable-next-line no-console
    console.error(err instanceof Error ? err.message : err);
    exitCode = 1;
  })
  .finally(async () => {
    const maybeEnd = (pool as unknown as { end?: () => Promise<void> }).end;
    if (typeof maybeEnd === 'function') {
      await maybeEnd.call(pool);
    }
    process.exit(exitCode);
  });
