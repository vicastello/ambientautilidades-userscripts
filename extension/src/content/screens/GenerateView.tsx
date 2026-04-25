/**
 * Volt — Generate view.
 *
 * Shows the active buyer, product context, recent messages, and the
 * generation controls (tone, length, fidelity, custom instruction).
 *
 * Cmd/Ctrl+Enter inside the textarea triggers generation.
 */

import { useState, type KeyboardEvent } from 'react';
import type { Length, Plan, Tone } from '@/shared/types';
import { sendMessage } from '@/shared/messages';
import { panelStore } from '../state/panelStore';
import { Button } from '../components/Button';
import { Segmented, type SegmentedOption } from '../components/Segmented';
import { Slider } from '../components/Slider';
import { Sparkles, ChevronDown, ChevronUp } from '../components/Icons';
import type { ScrapedMessage } from '../dom/shopee';

interface GenerateViewProps {
  onGenerate: () => void;
  generating: boolean;
  error: string | null;
  errorCode: string | null;
  userPlan: Plan | null;
}

const PLAN_NEXT_TIER: Record<Plan, Plan | null> = {
  free: 'pro',
  starter: 'pro',
  pro: 'scale',
  scale: 'enterprise',
  enterprise: null,
};

const PLAN_LABEL: Record<Plan, string> = {
  free: 'Free',
  starter: 'Starter',
  pro: 'Pro',
  scale: 'Scale',
  enterprise: 'Enterprise',
};

async function openPlansPopup() {
  try {
    await sendMessage({ type: 'ui:openPopup', payload: { view: 'plans' } });
  } catch {
    /* swallow — already best-effort */
  }
}

function PlanGatingError({ message, plan }: { message: string; plan: Plan | null }) {
  const next = plan ? PLAN_NEXT_TIER[plan] : 'pro';
  const cta = next ? `Ver ${PLAN_LABEL[next]}` : 'Ver planos';
  return (
    <div role="alert" className="volt-alert volt-alert-upgrade">
      <p style={{ margin: 0 }}>{message}</p>
      <div className="volt-row" style={{ gap: 6, marginTop: 8 }}>
        <button
          type="button"
          className="volt-btn volt-btn-primary volt-btn-sm"
          onClick={() => void openPlansPopup()}
        >
          {cta}
        </button>
      </div>
    </div>
  );
}

const TONE_OPTIONS: SegmentedOption<Tone>[] = [
  { value: 'amigavel', label: 'Amigável' },
  { value: 'profissional', label: 'Profissional' },
  { value: 'formal', label: 'Formal' },
  { value: 'empolgado', label: 'Empolgado' },
  { value: 'direto', label: 'Direto' },
];

const LENGTH_OPTIONS: SegmentedOption<Length>[] = [
  { value: 'curto', label: 'Curto' },
  { value: 'medio', label: 'Médio' },
  { value: 'longo', label: 'Longo' },
];

function lastN<T>(arr: T[], n: number): T[] {
  return arr.length <= n ? arr : arr.slice(-n);
}

function MessagePreview({ messages }: { messages: ScrapedMessage[] }) {
  const [expanded, setExpanded] = useState(false);
  if (messages.length === 0) {
    return (
      <p className="volt-muted">
        Nenhuma mensagem detectada ainda nessa conversa.
      </p>
    );
  }
  const visible = expanded ? messages : lastN(messages, 3);
  return (
    <div className="volt-stack" style={{ gap: 6 }}>
      <div className="volt-msglist">
        {visible.map((m, i) => (
          <div
            key={`${i}-${m.text.slice(0, 16)}`}
            className={
              m.role === 'buyer' ? 'volt-msg volt-msg-buyer' : 'volt-msg volt-msg-seller'
            }
          >
            {m.text}
          </div>
        ))}
      </div>
      {messages.length > 3 && (
        <button
          type="button"
          className="volt-btn volt-btn-ghost volt-btn-sm"
          style={{ alignSelf: 'flex-start', padding: '0 6px', height: 26 }}
          onClick={() => setExpanded((v) => !v)}
          aria-expanded={expanded}
        >
          {expanded ? <ChevronUp /> : <ChevronDown />}
          <span>
            {expanded
              ? 'Recolher histórico'
              : `Ver histórico completo (${messages.length} mensagens)`}
          </span>
        </button>
      )}
    </div>
  );
}

export function GenerateView({
  onGenerate,
  generating,
  error,
  errorCode,
  userPlan,
}: GenerateViewProps) {
  const state = panelStore.getState();
  const { buyerName, scraped, product, tone, length, fidelity, customInstruction } = state;

  function handleKeyDown(e: KeyboardEvent<HTMLTextAreaElement>) {
    if ((e.metaKey || e.ctrlKey) && e.key === 'Enter') {
      e.preventDefault();
      if (!generating) onGenerate();
    }
  }

  return (
    <div className="volt-stack">
      {/* Buyer + product context */}
      <div className="volt-card">
        <div className="volt-row" style={{ justifyContent: 'space-between' }}>
          <div>
            <div className="volt-card-title">Atendendo</div>
            <div className="volt-h2">{buyerName}</div>
          </div>
          <span className="volt-badge volt-badge-primary">
            {scraped.length} msg{scraped.length === 1 ? '' : 's'}
          </span>
        </div>
        {product?.title && (
          <>
            <div className="volt-divider" />
            <div className="volt-product">
              {product.img ? (
                <img src={product.img} alt="" />
              ) : (
                <div
                  style={{
                    width: 48,
                    height: 48,
                    borderRadius: 'var(--volt-radius-sm)',
                    background: 'var(--volt-neutral-800)',
                  }}
                />
              )}
              <div style={{ minWidth: 0 }}>
                <div className="volt-product-title">{product.title}</div>
                {product.desc && (
                  <div className="volt-product-desc">{product.desc}</div>
                )}
              </div>
            </div>
          </>
        )}
      </div>

      {/* Conversation preview */}
      <div className="volt-card">
        <div className="volt-card-title">Conversa</div>
        <MessagePreview messages={scraped} />
      </div>

      {/* Controls */}
      <div className="volt-stack" style={{ gap: 12 }}>
        <div>
          <div className="volt-field-label">Tom</div>
          <Segmented
            name="tone"
            value={tone}
            options={TONE_OPTIONS}
            onChange={(v) => panelStore.set('tone', v)}
            ariaLabel="Tom da resposta"
          />
        </div>

        <div>
          <div className="volt-field-label">Comprimento</div>
          <Segmented
            name="length"
            value={length}
            options={LENGTH_OPTIONS}
            onChange={(v) => panelStore.set('length', v)}
            ariaLabel="Comprimento da resposta"
          />
        </div>

        <Slider
          label="Fidelidade aos seus exemplos"
          value={fidelity}
          onChange={(v) => panelStore.set('fidelity', v)}
          leftLabel="Criativo"
          rightLabel="Fiel"
          valueLabel={fidelity.toFixed(1)}
        />

        <div>
          <div className="volt-field-label">Instrução personalizada (opcional)</div>
          <textarea
            className="volt-textarea"
            rows={3}
            placeholder="Base pra reescrever — deixe vazio pra gerar do zero. (Cmd/Ctrl + Enter pra gerar)"
            value={customInstruction}
            onChange={(e) => panelStore.set('customInstruction', e.target.value)}
            onKeyDown={handleKeyDown}
          />
        </div>
      </div>

      {error && errorCode === 'model_not_allowed_for_plan' ? (
        <PlanGatingError message={error} plan={userPlan} />
      ) : error && errorCode === 'insufficient_credits' ? (
        <PlanGatingError message={error} plan={userPlan} />
      ) : error ? (
        <div role="alert" className="volt-alert">
          {error}
        </div>
      ) : null}

      <Button
        variant="primary"
        size="lg"
        fullWidth
        loading={generating}
        leadingIcon={<Sparkles size={16} />}
        onClick={onGenerate}
      >
        {generating ? 'Gerando resposta…' : 'Gerar resposta'}
      </Button>
    </div>
  );
}
