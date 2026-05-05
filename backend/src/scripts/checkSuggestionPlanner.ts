import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';

const routeSource = readFileSync(resolve('src/routes/chat.ts'), 'utf8');

const requiredSnippets = [
  'suggestionPlanSchema',
  'buildSuggestionAnalysisMessages',
  'buildPlanConditioningMessage',
  'PLANO DE ATENDIMENTO VALIDADO PELO BACKEND',
  'analysisRes = await callOpenAI',
  'parseSuggestionPlan(analysisRes.content)',
  'fallbackSuggestionPlan(suggestionContext)',
  'validateSuggestionPayload',
  'buildSuggestionRepairPrompt',
  'buildDeterministicSuggestionPayload',
  'combineProviderUsage(analysisRes, writerRes, repairRes)',
  'shouldExposeSuggestionDebug(user)',
  'responsePayload.analysisPlan = suggestionPlan',
  'responsePayload.quality = {',
  'delivered_positive_close',
  'order_preference',
  'logistics_support',
  'return_or_broken_transport',
];

const missing = requiredSnippets.filter((snippet) => !routeSource.includes(snippet));
if (missing.length) {
  throw new Error(`Suggestion planner check failed. Missing snippets: ${missing.join(', ')}`);
}

const analysisIndex = routeSource.indexOf('buildSuggestionAnalysisMessages');
const finalCallIndex = routeSource.indexOf('let providerRes: ProviderResponse');
if (analysisIndex === -1 || finalCallIndex === -1 || analysisIndex > finalCallIndex) {
  throw new Error('Suggestion planner analysis must be assembled before the final provider response.');
}

console.log('Suggestion planner checks passed');
