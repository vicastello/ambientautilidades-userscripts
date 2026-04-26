import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { env } from '../env.js';
import { DEFAULT_FINE_TUNE_BASE_MODEL } from '../lib/fineTuneDataset.js';

interface Args {
  trainFile: string;
  validationFile?: string;
  model: string;
  suffix?: string;
}

function readArg(name: string): string | undefined {
  const index = process.argv.indexOf(name);
  if (index === -1) return undefined;
  return process.argv[index + 1];
}

function parseArgs(): Args {
  const trainFile = readArg('--train-file');
  if (!trainFile) throw new Error('Use --train-file caminho/train.jsonl.');
  return {
    trainFile,
    validationFile: readArg('--validation-file'),
    model: readArg('--model') ?? DEFAULT_FINE_TUNE_BASE_MODEL,
    suffix: readArg('--suffix') ?? 'volt-shopee-seller',
  };
}

async function uploadFineTuneFile(filePath: string): Promise<string> {
  const body = new FormData();
  body.set('purpose', 'fine-tune');
  const bytes = await readFile(filePath);
  body.set('file', new Blob([bytes]), path.basename(filePath));

  const res = await fetch('https://api.openai.com/v1/files', {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${env.VOLT_OPENAI_KEY}`,
    },
    body,
  });
  const data = (await res.json().catch(() => null)) as { id?: string; error?: { message?: string } } | null;
  if (!res.ok || !data?.id) {
    throw new Error(data?.error?.message ?? `OpenAI file upload failed (${res.status})`);
  }
  return data.id;
}

async function createFineTuneJob(args: Args, trainingFileId: string, validationFileId?: string) {
  const res = await fetch('https://api.openai.com/v1/fine_tuning/jobs', {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Authorization: `Bearer ${env.VOLT_OPENAI_KEY}`,
    },
    body: JSON.stringify({
      model: args.model,
      training_file: trainingFileId,
      ...(validationFileId ? { validation_file: validationFileId } : {}),
      ...(args.suffix ? { suffix: args.suffix.slice(0, 40) } : {}),
    }),
  });
  const data = (await res.json().catch(() => null)) as { id?: string; error?: { message?: string } } | null;
  if (!res.ok || !data?.id) {
    throw new Error(data?.error?.message ?? `OpenAI fine-tuning job failed (${res.status})`);
  }
  return data;
}

async function main(): Promise<void> {
  if (!env.VOLT_OPENAI_KEY) {
    throw new Error('VOLT_OPENAI_KEY precisa estar configurada para criar fine-tuning job.');
  }
  const args = parseArgs();
  const trainingFileId = await uploadFineTuneFile(args.trainFile);
  const validationFileId = args.validationFile
    ? await uploadFineTuneFile(args.validationFile)
    : undefined;
  const job = await createFineTuneJob(args, trainingFileId, validationFileId);

  // eslint-disable-next-line no-console
  console.log(
    JSON.stringify(
      {
        job,
        trainingFileId,
        validationFileId: validationFileId ?? null,
        nextStep:
          'Quando o job terminar, configure VOLT_OPENAI_MODEL com fine_tuned_model e redeploy.',
      },
      null,
      2,
    ),
  );
}

main().catch((err) => {
  // eslint-disable-next-line no-console
  console.error(err instanceof Error ? err.message : err);
  process.exit(1);
});
