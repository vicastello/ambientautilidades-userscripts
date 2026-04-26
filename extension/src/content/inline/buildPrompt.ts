/**
 * Volt — prompt builder.
 *
 * Constrói o array de messages a enviar pro backend a partir do que o DOM
 * scraper extraiu (alternância buyer/seller, contexto de produto, sidebar de
 * pedido, gênero do atendente, saudação por horário, instruções comportamentais).
 *
 * IMPORTANT: backend Zod schema só aceita `role: 'user' | 'assistant'` —
 * NÃO aceita `system`. Tudo que precisa instruir o modelo vai como prefixo
 * de uma mensagem `user` no início.
 */

import type { Length, MessageRole } from '@/shared/types';
import type {
  ScrapedMessage,
  ScrapedOrder,
  ScrapedProduct,
} from '../dom/shopee';

/**
 * Token budget tunables. Lowered from defaults to cut cost — we send 3
 * parallel calls (Sim/Não/Alt) and the backend ALSO loads the buyer
 * history from DB on its end, so duplicating 30 msgs from the client was
 * pure waste.
 */
const MAX_MSGS = 12;       // was 30 — backend already has DB history
const MAX_SIDEBAR = 250;   // was 600 — sidebar text is verbose

/**
 * `Stance` is the GENERIC variation slot. Each intent provides 3 stances
 * with their own labels + instructions. The user sees the labels in the
 * SuggestionDeck card headers (e.g. "Sim · Confirma" / "Detalhes" / "Empatia").
 */
export type Stance = string;
export type AttendantGender = 'masculino' | 'feminino' | 'neutro';

/**
 * Intent of the buyer's most recent turn. Drives WHICH stance triplet we
 * generate. Replaces the old hard-coded "always positiva/negativa/alternativa"
 * which hallucinated "não temos esse item" when the buyer just shared a
 * product card from our own catalog.
 */
export type Intent =
  | 'greeting'
  | 'product_inquiry'
  | 'yes_no_question'
  | 'specs_question'
  | 'image_only'
  | 'complaint'
  | 'shopee_redirect'
  | 'confused'
  | 'open_question'
  | 'fallback';

export interface StanceMeta {
  value: Stance;
  /** Short label shown in the card header (uppercase). */
  label: string;
  /** Tiny subtitle under the label for context. */
  subtitle: string;
  /** Single-char hint shown before the label. */
  emoji: string;
  /** Instruction injected into the prompt for this stance. */
  instruction: string;
}

export interface BuildArgs {
  scraped: ScrapedMessage[];
  product: ScrapedProduct | null;
  order: ScrapedOrder | null;
  buyerName?: string;
  customInstruction?: string;
  /** Pre-computed stance with full metadata (label + instruction). */
  stance?: StanceMeta;
  /** Detected intent — passed to the model as a guardrail. */
  intent?: Intent;
  gender?: AttendantGender;
  /** Hard length cap to enforce in the user-facing instruction. */
  length?: Length;
  /** Allow / disallow emoji usage in the response. */
  useEmojis?: boolean;
  /** ISO datetime to derive greeting from. Defaults to now. */
  now?: Date;
}

/**
 * Hard word caps per length tier. Backend's `targetWordsForLength` only sets
 * a soft "alvo ~N palavras" hint that the model often blows past. We
 * additionally inject a HARD ceiling here as a behavioral rule.
 */
function lengthInstruction(length: Length): string {
  switch (length) {
    case 'curto':
      return 'TAMANHO: NO MÁXIMO 40 palavras. Curto, direto, sem rodeios. Conte palavras antes de responder.';
    case 'longo':
      return 'TAMANHO: até 180 palavras, com explicação detalhada quando agregar valor. Não invente conteúdo só pra estender.';
    case 'medio':
    default:
      return 'TAMANHO: NO MÁXIMO 90 palavras. Concisa mas com a informação completa.';
  }
}

function getGreeting(now: Date): 'bom dia' | 'boa tarde' | 'boa noite' {
  const h = now.getHours();
  if (h >= 5 && h < 12) return 'bom dia';
  if (h >= 12 && h < 18) return 'boa tarde';
  return 'boa noite';
}

function isFirstSellerReply(scraped: ScrapedMessage[]): boolean {
  return scraped.every((m) => m.role !== 'seller');
}

// =============================================================================
// Intent classification + stance catalog
// =============================================================================

/**
 * Heuristic intent classifier. Runs client-side, zero LLM cost.
 * Uses the LAST buyer message + presence of product card to pick a category.
 */
export function classifyIntent(
  scraped: ScrapedMessage[],
  hasProduct: boolean,
): Intent {
  const lastBuyer = [...scraped].reverse().find((m) => m.role === 'buyer');
  if (!lastBuyer) return 'fallback';

  const text = (lastBuyer.text ?? '').trim();
  const lower = text.toLowerCase();

  // Image-only marker we inject ourselves
  if (/^\[\d* ?imagens? enviadas?\]$/i.test(text)) return 'image_only';

  // Confused: just "?" or "????" or short nonsense
  if (text.length <= 6 && /^[?!.\s]+$/.test(text)) return 'confused';

  // Complaint keywords (highest priority — overrides product/question detection)
  if (
    /(falt(ou|ando)|n[aã]o (chegou|recebi|veio)|quebrad|defeit|errad|atrasad|devolver|reembols|trocar|troca\b|faltand|n[aã]o funciona|estragad|veio diferent|n[aã]o era|extravia|sumi|perdi|sumiu|restituir)/i.test(
      lower,
    )
  ) {
    // Refund / shipping issues → ALWAYS direct to Shopee support (we can't
    // process refunds; transport tracking is out of seller's hands).
    if (
      /(reembols|devolver|devolu[cç][aã]o|restitui|transport|frete|correios|atrasad|entrega|encomenda|extravia|sumiu|n[aã]o (chegou|recebi|veio)|agencia|retir|onde est[aá]|rastreio)/i.test(
        lower,
      )
    ) {
      return 'shopee_redirect';
    }
    return 'complaint';
  }

  // Product inquiry: buyer shared a product card OR text is empty/very short and product context exists
  const productCardSignal = /R\$\s*\d|kit\s|produto|prato anti-?dengue/i.test(text);
  if (productCardSignal && text.length < 200) return 'product_inquiry';
  if (hasProduct && text.length < 25) return 'product_inquiry';

  // Greeting: short text, no question
  if (
    text.length < 20 &&
    /^(oi|ol[aá]|bom dia|boa tarde|boa noite|hey|opa|e a[íi])/i.test(lower) &&
    !text.includes('?')
  ) {
    return 'greeting';
  }

  // Question handling
  const hasQ = text.includes('?');
  if (hasQ) {
    // Yes/no shape: starts with verb of inquiry
    if (
      /(^|\s)(tem|t[eê]m|vende|aceita|d[aá] pra|pode|consegue|posso|tem como|faz|cabe|serve|combina|funciona|chega|envia)\b/i.test(
        lower,
      )
    ) {
      return 'yes_no_question';
    }
    // Specs question: numeric / measurement / color / size
    if (
      /(\d+\s*(cm|mm|m|litros?|kg|g)\b|tamanho|cor|altura|largura|profundidade|peso|medida|capacidade|material)/i.test(
        lower,
      )
    ) {
      return 'specs_question';
    }
    return 'open_question';
  }

  // No clear category — fallback to flexible 3 angles
  return 'fallback';
}

/**
 * Per-intent stance triplets. Each stance carries its own UI label + prompt
 * instruction so SuggestionDeck can render appropriate headers and the model
 * gets context-fitting guidance.
 */
const STANCES_BY_INTENT: Record<Intent, [StanceMeta, StanceMeta, StanceMeta]> = {
  greeting: [
    {
      value: 'warm_open',
      label: 'Acolher',
      subtitle: 'Abertura calorosa',
      emoji: '👋',
      instruction:
        'STANCE: cumprimente de volta de forma calorosa e pergunte como pode ajudar. Frase curta e simpática.',
    },
    {
      value: 'ask_need',
      label: 'Perguntar',
      subtitle: 'Investiga o pedido',
      emoji: '?',
      instruction:
        'STANCE: cumprimente brevemente e PERGUNTE o que ele procura ou precisa (sem ofertar nada ainda).',
    },
    {
      value: 'recommend_popular',
      label: 'Sugerir',
      subtitle: 'Indica produto da loja',
      emoji: '✨',
      instruction:
        'STANCE: cumprimente e indique brevemente algum produto popular da loja relacionado ao contexto, convidando-o a explorar.',
    },
  ],

  product_inquiry: [
    {
      value: 'confirm_with_hook',
      label: 'Confirmar',
      subtitle: 'Sim, temos + diferencial',
      emoji: '✓',
      instruction:
        'STANCE: confirme que o produto compartilhado está disponível na loja, destaque 1 diferencial (qualidade/material/promoção). NÃO diga que está em falta — o produto faz parte do nosso catálogo.',
    },
    {
      value: 'qualify',
      label: 'Detalhar',
      subtitle: 'Pergunta qual variação',
      emoji: '📋',
      instruction:
        'STANCE: confirme disponibilidade brevemente e PERGUNTE detalhes que ajudam a fechar a venda (tamanho desejado, quantidade, cor, CEP pra frete). NÃO peça código/foto do produto — ele JÁ enviou o card.',
    },
    {
      value: 'suggest_related',
      label: 'Combinar',
      subtitle: 'Oferece kit / similar',
      emoji: '🛒',
      instruction:
        'STANCE: confirme o produto e SUGIRA um item complementar ou kit/combo da loja que combina com ele. Mantenha sutil, sem pressão.',
    },
  ],

  yes_no_question: [
    {
      value: 'positiva',
      label: 'Sim',
      subtitle: 'Confirma',
      emoji: '✓',
      instruction:
        'STANCE: responda SIM / CONFIRMATIVA. Trate o pedido como factível. Se aplicável, ofereça próximo passo (fechar o pedido, escolher tamanho, etc).',
    },
    {
      value: 'negativa',
      label: 'Não',
      subtitle: 'Recusa educada',
      emoji: '✗',
      instruction:
        'STANCE: responda NÃO / DECLINATIVA mas educadamente. Use "infelizmente no momento não". Se possível, ofereça um caminho alternativo curto.',
    },
    {
      value: 'alternativa',
      label: 'Alternativa',
      subtitle: 'Pede detalhe ou oferece opção',
      emoji: '↪',
      instruction:
        'STANCE: NÃO afirme nem negue. Peça mais detalhes (modelo específico, finalidade) ou ofereça uma alternativa do catálogo.',
    },
  ],

  specs_question: [
    {
      value: 'exact_match',
      label: 'Bate exato',
      subtitle: 'Confirma a especificação',
      emoji: '✓',
      instruction:
        'STANCE: confirme que tem exatamente a especificação pedida. Cite o número/medida pra reforçar.',
    },
    {
      value: 'closest_match',
      label: 'Mais próximo',
      subtitle: 'Oferece alternativa próxima',
      emoji: '~',
      instruction:
        'STANCE: diga educadamente que a medida/spec exata não tem, mas oferece a opção MAIS PRÓXIMA disponível com o número específico. Não invente medidas — só fale se souber.',
    },
    {
      value: 'ask_for_more',
      label: 'Detalhar',
      subtitle: 'Pede mais info pra recomendar',
      emoji: '📋',
      instruction:
        'STANCE: pergunte mais detalhes (uso pretendido, ambiente, preferências) pra recomendar o produto certo. Útil quando a pergunta é vaga.',
    },
  ],

  image_only: [
    {
      value: 'ack_and_ask',
      label: 'Reconhecer',
      subtitle: 'Pergunta o que precisa',
      emoji: '👀',
      instruction:
        'STANCE: agradeça pela imagem e PERGUNTE o que ele gostaria de saber ou resolver. NÃO tente adivinhar o conteúdo da foto.',
    },
    {
      value: 'identify_and_resolve',
      label: 'Diagnosticar',
      subtitle: 'Tenta identificar problema',
      emoji: '🔧',
      instruction:
        'STANCE: assuma que pode ser um problema com produto recebido — peça número do pedido ou descrição do que aconteceu pra ajudar a resolver.',
    },
    {
      value: 'request_context',
      label: 'Mais contexto',
      subtitle: 'Pede explicação',
      emoji: '?',
      instruction:
        'STANCE: peça uma breve descrição do que está vendo na foto pra entender o contexto e ajudar melhor.',
    },
  ],

  complaint: [
    {
      value: 'empathize_resolve',
      label: 'Resolver',
      subtitle: 'Pede desculpa + solução',
      emoji: '💛',
      instruction:
        'STANCE: comece com pedido sincero de desculpa pelo transtorno. Em seguida ofereça solução concreta: enviar peça faltante, trocar. Tom empático mas eficiente. NÃO peça código do pedido — temos acesso pelo painel.',
    },
    {
      value: 'check_with_team',
      label: 'Verificar',
      subtitle: 'Pede tempo p/ verificar',
      emoji: '🔍',
      instruction:
        'STANCE: peça desculpa pelo problema, diga que vai verificar internamente com a equipe e retorna em breve. Tom acolhedor.',
    },
    {
      value: 'shopee_support_alt',
      label: 'Pela Shopee',
      subtitle: 'Indica abrir suporte Shopee',
      emoji: '🆘',
      instruction:
        'STANCE: peça desculpa e oriente o comprador a abrir uma solicitação direto pelo app da Shopee em "Meus Pedidos > [pedido] > Devolução/Reembolso", ou via suporte Shopee. Diga que dessa forma a Shopee acompanha o caso e o reembolso é mais rápido. NÃO peça código do pedido.',
    },
  ],

  shopee_redirect: [
    {
      value: 'redirect_now',
      label: 'Direcionar Shopee',
      subtitle: 'Vou te conectar com a Shopee',
      emoji: '🆘',
      instruction:
        'STANCE: explique educadamente que questões de reembolso/devolução/transporte/entrega são processadas DIRETO pela Shopee — nós como loja não temos acesso a rastreio interno nem podemos liberar reembolso por aqui. Diga que vai conectar o comprador com o suporte da Shopee agora pelo chat. Resposta CURTA e direta. NÃO peça código do pedido — temos acesso pelo painel. NÃO prometa prazo. Termine algo como "vou te direcionar com a equipe da Shopee agora".',
    },
    {
      value: 'redirect_app',
      label: 'Pelo app',
      subtitle: 'Orienta abrir solicitação no app',
      emoji: '📱',
      instruction:
        'STANCE: oriente o comprador a abrir a solicitação direto pelo app da Shopee: "Meus Pedidos > selecione esse pedido > Solicitar devolução/reembolso". Explique que esse é o caminho mais rápido pois a Shopee processa direto. Tom acolhedor mas SEM pedir código do pedido (já temos no painel).',
    },
    {
      value: 'redirect_apologetic',
      label: 'Desculpa + Shopee',
      subtitle: 'Pedido de desculpa + redirect',
      emoji: '💛',
      instruction:
        'STANCE: comece pedindo desculpa sincera pelo transtorno, mostre empatia. Em seguida explique que a melhor forma de resolver questões de transporte/reembolso é através da Shopee, e que vai te conectar com eles agora. NÃO peça código do pedido. NÃO prometa prazos.',
    },
  ],

  confused: [
    {
      value: 'clarify',
      label: 'Esclarecer',
      subtitle: 'Pergunta o que precisa',
      emoji: '?',
      instruction:
        'STANCE: pergunte gentilmente o que ele gostaria de saber ou se houve algum problema. Responda como se estivesse retomando a conversa com calma.',
    },
    {
      value: 'about_product',
      label: 'Produto',
      subtitle: 'Pergunta sobre o item',
      emoji: '📦',
      instruction:
        'STANCE: assuma que é dúvida sobre produto e pergunte qual produto ou pedido ele tem em mente.',
    },
    {
      value: 'offer_help',
      label: 'Oferecer ajuda',
      subtitle: 'Lista opções de ajuda',
      emoji: '🤝',
      instruction:
        'STANCE: liste brevemente como pode ajudar (status do pedido, info do produto, troca, etc.) pra ele escolher.',
    },
  ],

  open_question: [
    {
      value: 'direct_answer',
      label: 'Direto',
      subtitle: 'Resposta objetiva',
      emoji: '✓',
      instruction:
        'STANCE: responda diretamente a pergunta com base no que sabemos do produto/loja. Evite rodeios.',
    },
    {
      value: 'clarifying',
      label: 'Clarificar',
      subtitle: 'Pede mais info',
      emoji: '?',
      instruction:
        'STANCE: peça uma clarificação curta antes de responder, pra dar resposta mais precisa.',
    },
    {
      value: 'recommend',
      label: 'Recomendar',
      subtitle: 'Sugere caminho',
      emoji: '✨',
      instruction:
        'STANCE: responda direto E sugira um produto/ação relacionada da loja como recomendação extra.',
    },
  ],

  fallback: [
    {
      value: 'main',
      label: 'Resposta',
      subtitle: 'Melhor resposta padrão',
      emoji: '✓',
      instruction:
        'STANCE: dê a melhor resposta possível pro contexto, soando natural e prestativo.',
    },
    {
      value: 'alt_angle',
      label: 'Outro ângulo',
      subtitle: 'Variação alternativa',
      emoji: '↪',
      instruction:
        'STANCE: responda com um ângulo diferente da resposta principal — mais curta, ou abordando outro aspecto da mensagem.',
    },
    {
      value: 'clarify',
      label: 'Pergunta',
      subtitle: 'Pede mais info',
      emoji: '?',
      instruction:
        'STANCE: peça uma clarificação ou mais detalhes pra responder com mais precisão.',
    },
  ],
};

export function getStancesForIntent(intent: Intent): readonly StanceMeta[] {
  return STANCES_BY_INTENT[intent];
}

function stanceInstruction(stanceMeta: StanceMeta): string {
  return stanceMeta.instruction;
}

function genderInstruction(gender: AttendantGender): string {
  if (gender === 'masculino') {
    return 'IDENTIDADE: você é um atendente HOMEM. Use concordância no masculino quando se referir a si próprio (ex: "fico atento", "estou aqui").';
  }
  if (gender === 'feminino') {
    return 'IDENTIDADE: você é uma atendente MULHER. Use concordância no feminino (ex: "fico atenta", "estou aqui").';
  }
  return '';
}

export function buildPromptMessages({
  scraped,
  product,
  order,
  customInstruction,
  stance,
  intent,
  gender = 'neutro',
  length,
  useEmojis = false,
  now,
}: BuildArgs): Array<{ role: MessageRole; content: string }> {
  const out: Array<{ role: MessageRole; content: string }> = [];
  const date = now ?? new Date();
  const greeting = getGreeting(date);
  const isFirst = isFirstSellerReply(scraped);

  // ---- Behavioral context (as a leading user message) --------------------
  const behaviour: string[] = [];

  // Voice / persona — keep this FIRST so it sets the tone for everything.
  behaviour.push(
    'PERSONA: você é atendente humano experiente da loja. Responda como pessoa real conversando, NÃO como bot. Linguagem natural brasileira (use "vc" só se o comprador usar; se ele escreve formal, mantém formal). Mostre atenção ao que ele disse. Excelência no atendimento: empático, prestativo, soluciona ou dá próximo passo claro. Evite jargão corporativo, frases prontas, "estamos à disposição", "agradecemos seu contato". Soa robótico.',
  );

  if (isFirst) {
    behaviour.push(
      `1ª resposta — comece com "${greeting.charAt(0).toUpperCase()}${greeting.slice(1)}!"`,
    );
  } else {
    behaviour.push(
      'Conversa em andamento — NÃO saúde novamente, sem "olá/oi/boa tarde".',
    );
  }
  behaviour.push('NÃO cite o nome do comprador. Trate como "você".');
  behaviour.push(
    'NÃO peça número/código do pedido — temos acesso direto pelo painel da Shopee. Se precisar de info do pedido, consulte o contexto em vez de pedir.',
  );

  // Emoji policy
  if (useEmojis) {
    behaviour.push('EMOJIS: pode usar 1-2 emojis naturais quando agregar (😊 👍 🙌). Não force.');
  } else {
    behaviour.push('EMOJIS: NÃO use emojis nem emoticons. Texto puro.');
  }

  if (length) behaviour.push(lengthInstruction(length));
  const genderInst = genderInstruction(gender);
  if (genderInst) behaviour.push(genderInst);

  // Intent-aware guardrail — prevents the model from defaulting to "não temos"
  // when it has no evidence of stock-out (the original product-card bug).
  if (intent) {
    behaviour.push(
      `INTENT: a mensagem do comprador foi classificada como "${intent}". Adapte o tom à categoria. NÃO invente indisponibilidade — se o histórico não confirma falta de estoque, NÃO diga "não temos".`,
    );
  }

  if (stance) behaviour.push(stanceInstruction(stance));

  // ---- Static context (produto, sidebar) --------------------------------
  const factual: string[] = [];
  if (product?.title) {
    factual.push(`Produto: ${product.title}`);
  }
  if (order?.text) {
    factual.push(`Sidebar: ${order.text.slice(0, MAX_SIDEBAR)}`);
  }

  if (behaviour.length > 0 || factual.length > 0) {
    out.push({
      role: 'user',
      content:
        behaviour.join(' | ') +
        (factual.length ? '\n' + factual.join(' | ') : ''),
    });
  }

  // ---- Conversation history (alternated user/assistant) ------------------
  const sliced = scraped.slice(-MAX_MSGS);
  for (const m of sliced) {
    const text = (m.text ?? '').trim();
    if (!text) continue;
    out.push({
      role: m.role === 'buyer' ? 'user' : 'assistant',
      content: text,
    });
  }

  // ---- User's own custom hint (final user note) --------------------------
  if (customInstruction && customInstruction.trim()) {
    out.push({
      role: 'user',
      content: `(instrução adicional do vendedor: ${customInstruction.trim()})`,
    });
  }

  // ---- Edge case: nothing to send -> seed greeting prompt -----------------
  if (out.length === 0) {
    out.push({
      role: 'user',
      content:
        '(comprador ainda não enviou mensagem — gere uma saudação inicial cordial)',
    });
  }

  return out;
}

/**
 * Compute a stable signature for the conversation — used to dedupe
 * regeneration of suggestions when nothing changed.
 */
export function conversationKey(scraped: ScrapedMessage[]): string {
  const last = scraped[scraped.length - 1];
  return `${scraped.length}|${last?.role ?? ''}|${last?.text?.slice(0, 60) ?? ''}`;
}

/**
 * Build a SINGLE-CALL batch prompt that asks the model to return all 3
 * stance variations as JSON in one shot. Cuts:
 *   - Latency 3x (one network round-trip + one inference vs three parallel)
 *   - Cost 3x (one credit charge instead of three)
 *
 * The model is instructed to return EXACTLY:
 *   {"stances":[{"key":"<stance>","text":"<reply>"}, ...]}
 * which we parse client-side. If parsing fails we fall back to the raw
 * content as a single suggestion.
 */
export function buildBatchPromptMessages(
  args: Omit<BuildArgs, 'stance'> & { stances: readonly StanceMeta[] },
): Array<{ role: MessageRole; content: string }> {
  // Build the same behavioural context as a single-stance call.
  const base = buildPromptMessages({ ...args, stance: undefined });

  // Append a final user instruction listing the 3 stances with their
  // individual instructions, asking for JSON output.
  const stanceBlock = args.stances
    .map(
      (s) =>
        `- key: "${s.value}" — ${s.instruction.replace(/^STANCE:\s*/, '')}`,
    )
    .join('\n');

  base.push({
    role: 'user',
    content: [
      'Gere AGORA 3 respostas DISTINTAS pra essa conversa, uma por stance abaixo:',
      stanceBlock,
      '',
      'Responda APENAS com JSON válido (sem markdown, sem texto antes ou depois), no formato exato:',
      '{"stances":[{"key":"...","text":"..."},{"key":"...","text":"..."},{"key":"...","text":"..."}]}',
      'Cada "text" deve ser a mensagem completa pronta pra enviar pro comprador, respeitando todas as instruções acima.',
    ].join('\n'),
  });

  return base;
}

/**
 * Parse JSON output from buildBatchPromptMessages. Returns a Map of
 * stance key → text. Tolerant: accepts ```json fences, trailing text, etc.
 */
export function parseBatchResponse(raw: string): Map<string, string> {
  const out = new Map<string, string>();
  // Strip code fences if present
  let cleaned = raw.trim();
  cleaned = cleaned.replace(/^```(?:json)?\s*/i, '').replace(/\s*```\s*$/, '');
  // Try to extract the first {...} block
  const m = cleaned.match(/\{[\s\S]*\}/);
  if (!m) return out;
  try {
    const obj = JSON.parse(m[0]) as { stances?: Array<{ key?: string; text?: string }> };
    for (const s of obj.stances ?? []) {
      if (s.key && typeof s.text === 'string' && s.text.trim()) {
        out.set(s.key, s.text.trim());
      }
    }
  } catch {
    /* swallow */
  }
  return out;
}
