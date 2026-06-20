import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';

const routeSource = readFileSync(resolve('src/routes/chat.ts'), 'utf8');

const requiredSnippets = [
  'suggestionPlanSchema',
  'CHAT_MAX_MESSAGE_CHARS = 12_000',
  'CHAT_MAX_TOTAL_CHARS = 80_000',
  "role: z.enum(['user', 'assistant', 'system'])",
  'deriveConversationIntelligence',
  'buildConversationIntelligenceMessages',
  'applyConversationIntelligenceToPlan',
  'buildSuggestionAnalysisMessages',
  'buildPlanConditioningMessage',
  'shouldSkipLearnedExamplesForPlan',
  'skipLearnedExamples',
  'shouldSkipLearnedExamplesForPlan(suggestionPlan, conversationIntelligence)',
  "plan.action === 'missing_item_refund_followup'",
  'PLANO DE ATENDIMENTO VALIDADO PELO BACKEND',
  'analysisRes = await callOpenAI',
  'parseSuggestionPlan(analysisRes.content)',
  'fallbackSuggestionPlan(suggestionContext)',
  'coerceSuggestionPlanFromContext(suggestionPlan, suggestionContext)',
  'Última mensagem real do comprador',
  'Turno atual completo do comprador',
  'analise o turno inteiro como uma única mensagem',
  'a loja não tem contato direto com a transportadora',
  'Se o comprador elogiou a compra/produto',
  'não cite produto específico',
  'validateSuggestionPayload',
  'buildSuggestionRepairPrompt',
  'buildDeterministicSuggestionPayload',
  'combineProviderUsage(analysisRes, writerRes, repairRes)',
  'shouldExposeSuggestionDebug(user)',
  'responsePayload.analysisPlan = suggestionPlan',
  'responsePayload.quality = {',
  'suggestResponseContractFields',
  "responseMode: 'batch_json_content'",
  'requiresHumanReview: true',
  "actionCandidates: ['read_visible_context', 'prepare_suggestion', 'insert_draft']",
  'delivered_positive_close',
  'order_preference',
  'logistics_support',
  'missing_item_refund_followup',
  'item faltante + reembolso/devolução já em andamento na Shopee',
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
