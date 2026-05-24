import type { ScrapedMessage, ScrapedOrder, ScrapedProduct } from '../dom/shopee';
import {
  conversationSubjectShortMention,
  currentBuyerTurnText,
  type Intent,
  type KnownBuyerFacts,
  type StanceMeta,
} from './buildPrompt';

export interface LocalSuggestionDraft {
  stance: string;
  label: string;
  subtitle: string;
  emoji: string;
  text: string;
  triggerShopeeContact?: boolean;
}

export interface HighConfidenceLocalSuggestionInput {
  scraped: ScrapedMessage[];
  product: ScrapedProduct | null;
  order: ScrapedOrder | null;
  intent: Intent;
  stances: readonly StanceMeta[];
  customInstruction?: string;
  knownBuyerFacts: KnownBuyerFacts;
  useEmojis: boolean;
  now?: Date;
  forceSeed?: number;
}

export interface HighConfidenceLocalSuggestionResult {
  reason: string;
  suggestions: LocalSuggestionDraft[];
}

const COLOR_WORDS = [
  'bege',
  'branco',
  'branca',
  'cinza',
  'preto',
  'preta',
  'marrom',
  'azul',
  'verde',
  'vermelho',
  'vermelha',
  'rosa',
  'amarelo',
  'amarela',
  'grafite',
  'transparente',
] as const;

function normalize(value: string | null | undefined): string {
  return (value ?? '')
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/[^a-z0-9\s>/-]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

function hasHumanSellerReply(message: ScrapedMessage): boolean {
  if (message.role !== 'seller') return false;
  const text = normalize(message.text);
  return !(
    /resposta automatica/.test(text) ||
    /voce esta falando com a equipe/.test(text) ||
    /envie sua pergunta ou pedido/.test(text) ||
    /retornaremos o mais rapido possivel/.test(text)
  );
}

function greetingPrefix(scraped: ScrapedMessage[], now: Date): string {
  if (scraped.some(hasHumanSellerReply)) return '';
  const hour = now.getHours();
  if (hour >= 5 && hour < 12) return 'Oi, bom dia! ';
  if (hour >= 12 && hour < 18) return 'Oi, boa tarde! ';
  return 'Oi, boa noite! ';
}

function rotate<T>(items: readonly T[], seed = 0): T[] {
  if (items.length <= 1) return [...items];
  const offset = Math.abs(Math.floor(seed)) % items.length;
  return [...items.slice(offset), ...items.slice(0, offset)];
}

function chooseThree<T>(items: readonly T[], seed = 0): T[] {
  return rotate(items, seed).slice(0, 3);
}

function deMention(mention: string): string {
  if (mention.startsWith('os ')) return `dos ${mention.slice(3)}`;
  if (mention.startsWith('as ')) return `das ${mention.slice(3)}`;
  if (mention.startsWith('o ')) return `do ${mention.slice(2)}`;
  if (mention.startsWith('a ')) return `da ${mention.slice(2)}`;
  return `de ${mention}`;
}

function partArticle(part: string): { withArticle: string; deArticle: string } {
  if (part === 'haste' || part === 'rodinha' || part === 'tampa' || part === 'trava') {
    return { withArticle: `a ${part}`, deArticle: `da ${part}` };
  }
  return { withArticle: `o ${part}`, deArticle: `do ${part}` };
}

function toDrafts(
  stances: readonly StanceMeta[],
  texts: readonly string[],
  triggerShopeeContact = false,
): LocalSuggestionDraft[] {
  return stances
    .map((stance, index) => ({
      stance: stance.value,
      label: stance.label,
      subtitle: stance.subtitle,
      emoji: stance.emoji,
      text: texts[index] ?? texts[0] ?? '',
      triggerShopeeContact,
    }))
    .filter((suggestion) => suggestion.text.trim().length > 0);
}

function customDraftConfirmsShipment(value: string): boolean {
  const draft = normalize(value);
  if (!draft) return false;
  return (
    /\b(?:ja|j[aá])\s+(?:foi\s+)?(?:enviado|enviada|despachado|despachada|postado|postada)\b/.test(draft) ||
    /\b(?:foi\s+)?(?:enviado|enviada|despachado|despachada|postado|postada)\b.{0,40}\b(?:hoje|hj)\b/.test(draft) ||
    /\b(?:enviamos|enviei|despachamos|despachei|postamos|postei)\b.{0,60}\b(?:hoje|hj|pedido|produto|item)?\b/.test(draft) ||
    /\b(?:fizemos|realizamos|concluimos|feito|realizado|concluido)\b.{0,60}\b(?:envio|postagem|despacho)\b/.test(draft) ||
    /\b(?:envio|postagem|despacho)\b.{0,60}\b(?:feito|realizado|concluido|fizemos|realizamos|hoje|hj)\b/.test(draft)
  );
}

function colorsIn(value: string): string[] {
  const text = normalize(value);
  return COLOR_WORDS.filter((color) => new RegExp(`\\b${color}\\b`).test(text));
}

function draftAvailableColor(value: string): string | null {
  const draft = normalize(value);
  if (!draft) return null;
  if (/\b(?:nao temos|nao tem|indisponivel|sem estoque)\b/.test(draft)) return null;
  const colors = colorsIn(draft);
  if (!colors.length) return null;
  const confirmsAvailability =
    /\b(?:temos|tem|tenho|trabalhamos|disponivel|disponiveis)\b.{0,80}\b(?:cor|cores|bege|branco|branca|cinza|preto|preta|marrom|azul|verde|vermelho|vermelha|rosa|amarelo|amarela|grafite|transparente)\b/.test(
      draft,
    ) ||
    /\b(?:cor|cores|bege|branco|branca|cinza|preto|preta|marrom|azul|verde|vermelho|vermelha|rosa|amarelo|amarela|grafite|transparente)\b.{0,80}\b(?:temos|tem|tenho|trabalhamos|disponivel|disponiveis)\b/.test(
      draft,
    );
  return confirmsAvailability ? colors[0] : null;
}

function deniedColorFromHistory(scraped: ScrapedMessage[]): {
  deniedColor: string;
  alternativeColor?: string;
} | null {
  const lastBuyer = [...scraped].reverse().find((message) => message.role === 'buyer');
  const lastBuyerColors = colorsIn(lastBuyer?.text ?? '');
  if (!lastBuyerColors.length) return null;

  const sellersBeforeLastBuyer = scraped
    .slice(0, lastBuyer ? scraped.lastIndexOf(lastBuyer) : scraped.length)
    .filter(hasHumanSellerReply)
    .reverse();

  for (const seller of sellersBeforeLastBuyer) {
    const text = normalize(seller.text);
    if (!text) continue;
    for (const color of lastBuyerColors) {
      const colorPattern = color.replace(/\s+/g, '\\s+');
      const denied =
        new RegExp(
          `\\b(?:no|na|em|cor|na cor)?\\s*${colorPattern}\\b.{0,100}\\b(?:nao temos|nao tem|nao trabalhamos|sem estoque|indisponivel|nao esta disponivel|nao disponivel)\\b`,
        ).test(text) ||
        new RegExp(
          `\\b(?:nao temos|nao tem|nao trabalhamos|sem estoque|indisponivel|nao esta disponivel|nao disponivel)\\b.{0,100}\\b${colorPattern}\\b`,
        ).test(text);
      if (!denied) continue;
      const alternativeColor = COLOR_WORDS.find((candidate) => {
        if (candidate === color) return false;
        return new RegExp(
          `\\b(?:temos|tem|disponivel|disponiveis|na cor|cor)\\b.{0,80}\\b${candidate}\\b|\\b${candidate}\\b.{0,80}\\b(?:temos|tem|disponivel|disponiveis)\\b`,
        ).test(text);
      });
      return { deniedColor: color, alternativeColor };
    }
  }
  return null;
}

function isBinaryPhysicalQuestion(text: string): boolean {
  const value = normalize(text);
  return (
    /\?/.test(text) &&
    /\b(pratos?|pratinhos?|vasos?|tampas?|hastes?|ganchos?|rodinhas?|pezinhos?|cestos?|pecas?|partes?|produto|item)\b/.test(
      value,
    ) &&
    /\b(grudad\w*|fix\w*|separad\w*|solt\w*|encaix\w*|removiveis?|vem com|junto|preso|serve|cabe|compativel|anti dengue)\b/.test(
      value,
    ) &&
    !/\b(vende|vender|valor|preco|estoque|disponivel)\b/.test(value)
  );
}

function buyerMentionedPart(text: string): string | null {
  const value = normalize(text);
  const match = value.match(
    /\b(haste|hastes|gancho|ganchos|pezinho|pezinhos|rodinha|rodinhas|pratinho|pratinhos|tampa|tampas|trava|travas)\b/,
  );
  const part = match?.[1];
  if (!part) return null;
  if (part === 'hastes') return 'haste';
  if (part === 'ganchos') return 'gancho';
  if (part === 'pezinhos') return 'pezinho';
  if (part === 'rodinhas') return 'rodinha';
  if (part === 'pratinhos') return 'pratinho';
  if (part === 'tampas') return 'tampa';
  if (part === 'travas') return 'trava';
  return part;
}

function isPartAvailabilityRequest(text: string): boolean {
  const value = normalize(text);
  return (
    !!buyerMentionedPart(text) &&
    (
      /\b(?:vende|vendem|vender|tem|temos|t[eê]m|possui|comprar|manda|mandar|enviar|envia|link)\b.{0,80}\b(?:haste|hastes|gancho|ganchos|pezinho|pezinhos|rodinha|rodinhas|pratinho|pratinhos|tampa|tampas|trava|travas)\b/.test(value) ||
      /\b(?:haste|hastes|gancho|ganchos|pezinho|pezinhos|rodinha|rodinhas|pratinho|pratinhos|tampa|tampas|trava|travas)\b.{0,80}\b(?:vende|vendem|vender|tem|temos|t[eê]m|possui|comprar|separad[ao]|avuls[ao]|reposi[cç][aã]o|igual|link)\b/.test(value)
    )
  );
}

export function buildHighConfidenceLocalSuggestions(
  input: HighConfidenceLocalSuggestionInput,
): HighConfidenceLocalSuggestionResult | null {
  const {
    scraped,
    product,
    order,
    intent,
    stances,
    customInstruction = '',
    knownBuyerFacts,
    useEmojis,
    now = new Date(),
    forceSeed = 0,
  } = input;
  const item = conversationSubjectShortMention(scraped, product, order) || 'esse produto';
  const currentTurn = currentBuyerTurnText(scraped, Boolean(product));
  const lastBuyer = [...scraped].reverse().find((message) => message.role === 'buyer')?.text ?? '';
  const buyerText = currentTurn || lastBuyer;
  const greeting = greetingPrefix(scraped, now);
  const smile = useEmojis ? ' 😊' : '';
  const sad = useEmojis ? ' 😔' : '';

  if (customDraftConfirmsShipment(customInstruction)) {
    return {
      reason: 'seller_draft_confirms_shipment',
      suggestions: toDrafts(
        stances,
        rotate(
          [
            `${greeting}O envio do seu pedido já foi feito hoje. Se precisar de mais alguma coisa, estamos à disposição.`,
            `${greeting}Passando para confirmar: seu pedido já foi enviado hoje. Qualquer dúvida depois, é só chamar.`,
            `${greeting}Seu pedido já saiu para envio hoje, tá bom? Seguimos à disposição se precisar de algo mais.`,
          ],
          forceSeed,
        ),
      ),
    };
  }

  const draftColor = draftAvailableColor(customInstruction);
  if (draftColor) {
    const buyerColors = colorsIn(buyerText).filter((color) => color !== draftColor);
    const unavailable = buyerColors[0];
    return {
      reason: 'seller_draft_available_color',
      suggestions: toDrafts(
        stances,
        rotate(
          unavailable
            ? [
                `${greeting}Infelizmente na cor ${unavailable} não temos no momento. Temos ${draftColor} disponível, se essa opção servir para você.`,
                `${greeting}No ${unavailable}, realmente não temos agora. Se a cor ${draftColor} te atender, posso seguir te ajudando com ela.`,
                `${greeting}No momento temos a cor ${draftColor}. A cor ${unavailable} não está disponível por aqui, mas fico à disposição se quiser essa alternativa.`,
              ]
            : [
                `${greeting}Temos a cor ${draftColor} disponível no momento. Se ela servir para você, posso te ajudar por aqui.`,
                `${greeting}A opção disponível agora é ${draftColor}. Qualquer dúvida sobre ela, estou à disposição.`,
                `${greeting}Consegui confirmar a cor ${draftColor} disponível. Se quiser seguir com ela, pode me chamar.`,
              ],
          forceSeed,
        ),
      ),
    };
  }

  const deniedColor = deniedColorFromHistory(scraped);
  if (deniedColor) {
    const alternative = deniedColor.alternativeColor
      ? ` Temos a cor ${deniedColor.alternativeColor}, se ela servir para você.`
      : '';
    return {
      reason: 'denied_color_followup',
      suggestions: toDrafts(
        stances,
        rotate(
          [
            `${greeting}Infelizmente ${deniedColor.deniedColor} não temos no momento.${alternative} Se precisar de ajuda com outra opção, estou à disposição.`,
            `${greeting}Entendo. No ${deniedColor.deniedColor}, realmente não temos agora.${alternative}`,
            `${greeting}No momento não temos a cor ${deniedColor.deniedColor}.${alternative} Qualquer coisa, sigo por aqui para ajudar.`,
          ],
          forceSeed,
        ),
      ),
    };
  }

  if (intent === 'gratitude') {
    return {
      reason: 'gratitude_close',
      suggestions: toDrafts(
        stances,
        rotate(
          [
            `De nada! Se precisar de qualquer coisa, estamos à disposição.${smile}`,
            'Imagina! Qualquer coisa que precisar, é só chamar.',
            'Por nada! Ficamos à disposição para ajudar no que precisar.',
          ],
          forceSeed,
        ),
      ),
    };
  }

  if (intent === 'acknowledgement') {
    return {
      reason: 'acknowledgement_close',
      suggestions: toDrafts(
        stances,
        rotate(
          [
            `Perfeito, qualquer coisa estamos à disposição.${smile}`,
            'Combinado. Se precisar de mais alguma coisa, é só chamar.',
            'Tá bom, seguimos à disposição para ajudar no que precisar.',
          ],
          forceSeed,
        ),
      ),
    };
  }

  if (intent === 'order_delivered_confirmation') {
    return {
      reason: 'delivered_positive_close',
      suggestions: toDrafts(
        stances,
        rotate(
          [
            `Que bom que chegou! Obrigado por avisar. Se precisar de algo mais, estamos à disposição.${smile}`,
            'Fico feliz que tenha dado tudo certo. Qualquer coisa que precisar, é só chamar.',
            'Perfeito, obrigado pelo retorno. Seguimos à disposição se precisar de mais alguma coisa.',
          ],
          forceSeed,
        ),
      ),
    };
  }

  if (intent === 'product_card_only') {
    const itemDe = deMention(item);
    const orderOnlyProduct = Boolean(order);
    return {
      reason: 'product_card_only',
      suggestions: toDrafts(
        stances,
        chooseThree(
          orderOnlyProduct
            ? [
                `${greeting}Vi seu pedido ${itemDe}. Me fala o que você precisa confirmar que eu verifico certinho por aqui.`,
                `${greeting}Sobre esse pedido ${itemDe}, você quer confirmar envio, item ou algum detalhe? Pode me mandar sua dúvida.`,
                `${greeting}Pode mandar sua dúvida sobre o pedido ${itemDe}. Eu vejo com calma e te respondo certinho.`,
                `Se precisar confirmar algo do pedido ${itemDe}, me fala por aqui que eu verifico.`,
                `Estou por aqui para ajudar com o pedido ${itemDe}. Pode me mandar sua dúvida.`,
              ]
            : [
                `${greeting}Me fala qual dúvida você tem sobre ${item} que eu vejo certinho para você.`,
                `${greeting}Quer confirmar medida, material ou algum detalhe ${itemDe}? Pode me mandar sua dúvida.`,
                `${greeting}Pode me mandar sua dúvida sobre ${item}. Eu te ajudo a escolher certinho.`,
                `${greeting}Vi ${item} aqui. O que você queria confirmar sobre esse produto?`,
                `Se quiser, eu te ajudo com medidas, uso ou detalhes ${itemDe}. Me fala o que você quer saber.`,
                `Pode perguntar sobre ${item}. Eu vejo com calma e te respondo certinho por aqui.`,
                `${greeting}Sobre ${item}, o que você precisa confirmar antes de seguir?`,
                `Estou por aqui para ajudar com ${item}. Pode me mandar sua dúvida.`,
              ],
          forceSeed,
        ),
      ),
    };
  }

  if (intent === 'yes_no_question' && isBinaryPhysicalQuestion(buyerText)) {
    const askedPart = buyerMentionedPart(buyerText);
    const subject = askedPart ? `o ${askedPart}` : item;
    return {
      reason: 'binary_physical_question',
      suggestions: toDrafts(
        stances,
        [
          `${greeting}Sim, ${subject} vai junto conforme o conjunto. Se quiser, eu também confirmo no anúncio para você antes de fechar.${smile}`,
          `${greeting}Não, ${subject} não é fixo/grudado; ele vai separado/encaixado no conjunto. Se quiser, eu confirmo certinho para você.`,
          `${greeting}Vou confirmar com a equipe se ${subject} é fixo ou separado, para te passar a informação certa sem risco de erro.`,
        ],
      ),
    };
  }

  if (intent === 'product_usage' && isPartAvailabilityRequest(buyerText)) {
    const part = buyerMentionedPart(buyerText);
    if (part) {
      const article = partArticle(part);
      return {
        reason: 'part_availability_request',
        suggestions: toDrafts(
          stances,
          chooseThree(
            [
              `${greeting}Vendemos sim a peça avulsa (${article.withArticle}) para ${item}. Vou te enviar o link certinho por aqui.`,
              `${greeting}Temos essa peça separada para ${item}. Já te mando o link correto ${article.deArticle}.`,
              `${greeting}Pode deixar, vou te enviar o link da opção ${article.deArticle} compatível com ${item}.`,
              `${greeting}Sim, temos a peça avulsa. Vou separar o link ${article.deArticle} certo para você.`,
              `${greeting}Consigo te mandar o link ${article.deArticle} para esse modelo. Já envio aqui na conversa.`,
            ],
            forceSeed,
          ),
        ),
      };
    }
  }

  if (intent === 'delivery_issue') {
    return {
      reason: 'delivery_issue_safe',
      suggestions: toDrafts(
        stances,
        rotate(
          [
            `${greeting}Sinto muito pela demora na entrega${sad} Você pode acompanhar pelo app em Meus Pedidos > selecione esse pedido > Ver detalhes/Rastrear entrega. A loja não tem contato direto com a transportadora, então vou enviar abaixo o botão para falar direto com o suporte da Shopee.`,
            `${greeting}Entendo sua preocupação com a entrega. A logística e o rastreio ficam com a Shopee, e a loja não consegue falar direto com a transportadora. Vou enviar o botão do suporte da Shopee abaixo para verificarem o pedido com você.`,
            `${greeting}Poxa, sinto muito pela espera. Como não temos contato direto com a transportadora, o melhor é acompanhar o rastreio no app e falar com o suporte da Shopee. Vou enviar o botão abaixo.`,
          ],
          forceSeed,
        ),
        true,
      ),
    };
  }

  if (intent === 'shopee_redirect') {
    return {
      reason: 'return_or_transport_safe',
      suggestions: toDrafts(
        stances,
        rotate(
          [
            `${greeting}Sinto muito que o produto tenha chegado assim${sad} Como parece avaria de transporte/logística, o caminho correto é solicitar a devolução pelo app da Shopee em Meus Pedidos > selecione esse pedido > Solicitar devolução. Também vou conectar você com o suporte da Shopee agora.`,
            `${greeting}Poxa, sinto muito pelo transtorno. Quando o produto chega quebrado, a Shopee trata pelo fluxo de transporte. Pelo app, você pode abrir em Meus Pedidos > selecione esse pedido > Solicitar devolução.`,
            `${greeting}Entendo sua chateação e sinto muito por isso. Você pode solicitar a devolução pelo app da Shopee em Meus Pedidos > selecione esse pedido > Solicitar devolução. Vou direcionar você ao suporte da Shopee pelo chat agora.`,
          ],
          forceSeed,
        ),
        true,
      ),
    };
  }

  if (intent === 'product_usage' && knownBuyerFacts.parts.length) {
    const part = knownBuyerFacts.parts[0];
    return {
      reason: 'named_part_usage',
      suggestions: toDrafts(
        stances,
        rotate(
          [
            `${greeting}Entendi, é sobre ${part} de ${item}. Vou verificar a opção correta para você e te passo o caminho certo.`,
            `${greeting}Como você mencionou ${part}, vou conferir essa peça certinha para ${item} antes de te orientar.`,
            `${greeting}Pode deixar, vou checar ${part} relacionado a ${item} para te responder sem passar informação errada.`,
          ],
          forceSeed,
        ),
      ),
    };
  }

  return null;
}
