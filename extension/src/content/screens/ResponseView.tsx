/**
 * Volt — Response view.
 *
 * Post-generation state: editable draft, credit/BYOK badges, and action
 * buttons that tie back into the Shopee textarea and the feedback endpoint.
 */

import { useState } from 'react';
import type { ChatResponse, FeedbackAction } from '@/shared/types';
import { sendMessage } from '@/shared/messages';
import { panelStore } from '../state/panelStore';
import { Button } from '../components/Button';
import {
  clickSend,
  getTextarea,
  setTextareaValue,
} from '../dom/shopee';
import { Copy, RefreshCw, Send, Trash } from '../components/Icons';
import { LoadingDots } from '../components/LoadingDots';

interface ResponseViewProps {
  response: ChatResponse;
  onRegenerate: () => void;
  onDiscard: () => void;
  regenerating: boolean;
}

export function ResponseView({
  response,
  onRegenerate,
  onDiscard,
  regenerating,
}: ResponseViewProps) {
  const { buyerId, responseDraft, feedbackSent } = panelStore.getState();
  const [busy, setBusy] = useState<null | 'insert' | 'send' | 'copy'>(null);
  const [localError, setLocalError] = useState<string | null>(null);

  const hasEdit = responseDraft.trim() !== response.content.trim();

  async function postFeedback(action: FeedbackAction, finalText?: string) {
    if (!buyerId || feedbackSent) return;
    try {
      await sendMessage({
        type: 'conversation:feedback',
        payload: {
          buyerId,
          messageId: response.id,
          action,
          finalText: finalText ?? null,
        },
      });
      panelStore.set('feedbackSent', true);
    } catch (err) {
      // Feedback failure shouldn't block the seller — log it and move on.
      console.warn('[Volt] feedback falhou', err);
    }
  }

  async function insertIntoShopee(): Promise<boolean> {
    const ta = getTextarea();
    if (!ta) {
      setLocalError(
        'Não encontrei a caixa de mensagem do Shopee. Abra uma conversa e tente de novo.',
      );
      return false;
    }
    setLocalError(null);
    setTextareaValue(ta, responseDraft);
    return true;
  }

  async function handleInsertAndSend() {
    setBusy('send');
    try {
      const ok = await insertIntoShopee();
      if (!ok) return;
      // Short delay so React picks up the value before we click send.
      await new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)));
      const sent = clickSend();
      if (!sent) {
        setLocalError(
          'Mensagem inserida, mas não achei o botão de enviar. Envie manualmente.',
        );
      }
      await postFeedback(hasEdit ? 'edited' : 'accepted', hasEdit ? responseDraft : undefined);
    } finally {
      setBusy(null);
    }
  }

  async function handleInsertOnly() {
    setBusy('insert');
    try {
      const ok = await insertIntoShopee();
      if (!ok) return;
      await postFeedback(hasEdit ? 'edited' : 'accepted', hasEdit ? responseDraft : undefined);
    } finally {
      setBusy(null);
    }
  }

  async function handleCopy() {
    setBusy('copy');
    try {
      await navigator.clipboard.writeText(responseDraft);
    } catch {
      setLocalError('Não consegui copiar. Selecione e copie manualmente.');
    } finally {
      setBusy(null);
    }
  }

  async function handleDiscard() {
    await postFeedback('rejected');
    onDiscard();
  }

  return (
    <div className="volt-stack">
      <div className="volt-card">
        <div
          className="volt-row"
          style={{ justifyContent: 'space-between', alignItems: 'center' }}
        >
          <div className="volt-card-title">Resposta gerada</div>
          <div className="volt-row" style={{ gap: 6 }}>
            {response.usedByok ? (
              <span className="volt-badge volt-badge-spark">BYOK</span>
            ) : (
              <span className="volt-badge">
                −{response.creditsUsed} crédito
                {response.creditsUsed === 1 ? '' : 's'}
              </span>
            )}
            <span className="volt-badge">
              {response.creditsRemaining} restantes
            </span>
          </div>
        </div>

        <textarea
          className="volt-textarea volt-scroll"
          rows={8}
          value={responseDraft}
          onChange={(e) => panelStore.set('responseDraft', e.target.value)}
          spellCheck
        />

        {hasEdit && (
          <p className="volt-muted" style={{ fontSize: 11 }}>
            Texto editado — vamos registrar como exemplo preferido ao enviar.
          </p>
        )}

        {regenerating && <LoadingDots label="Gerando nova versão…" />}
      </div>

      {localError && (
        <div role="alert" className="volt-alert">
          {localError}
        </div>
      )}

      <div className="volt-row-wrap">
        <Button
          variant="primary"
          size="md"
          leadingIcon={<Send size={14} />}
          onClick={() => void handleInsertAndSend()}
          loading={busy === 'send'}
          disabled={regenerating || !responseDraft.trim()}
        >
          Inserir e enviar
        </Button>
        <Button
          variant="secondary"
          size="md"
          onClick={() => void handleInsertOnly()}
          loading={busy === 'insert'}
          disabled={regenerating || !responseDraft.trim()}
        >
          Inserir sem enviar
        </Button>
        <Button
          variant="ghost"
          size="sm"
          leadingIcon={<Copy size={14} />}
          onClick={() => void handleCopy()}
          loading={busy === 'copy'}
        >
          Copiar
        </Button>
        <Button
          variant="ghost"
          size="sm"
          leadingIcon={<RefreshCw size={14} />}
          onClick={onRegenerate}
          disabled={regenerating}
        >
          Regenerar
        </Button>
        <Button
          variant="ghost"
          size="sm"
          leadingIcon={<Trash size={14} />}
          onClick={() => void handleDiscard()}
        >
          Descartar
        </Button>
      </div>
    </div>
  );
}
