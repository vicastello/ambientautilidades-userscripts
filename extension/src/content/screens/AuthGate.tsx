/**
 * Volt — AuthGate.
 *
 * Rendered when the user is not authenticated. Offers a single action to
 * open the Volt popup (or a fallback tab with the popup HTML when
 * `chrome.action.openPopup` is disallowed from a content script).
 */

import { Button } from '../components/Button';
import { Bolt } from '../components/Icons';

interface AuthGateProps {
  onRefresh: () => void;
}

async function openVoltPopup() {
  try {
    // Warm up the SW so the popup boots fast.
    await chrome.runtime.sendMessage({ type: 'ping' });
  } catch {
    /* ignore */
  }
  try {
    // `chrome.action.openPopup` is only allowed in privileged contexts on
    // some channels — we try it, and fall through on failure.
    const action = chrome.action as typeof chrome.action & {
      openPopup?: () => Promise<void>;
    };
    if (action?.openPopup) await action.openPopup();
  } catch {
    try {
      const url = chrome.runtime.getURL('src/popup/index.html');
      window.open(url, '_blank', 'noopener,noreferrer');
    } catch {
      /* last-resort: do nothing */
    }
  }
}

export function AuthGate({ onRefresh }: AuthGateProps) {
  return (
    <div className="volt-stack" style={{ padding: '4px 0' }}>
      <div className="volt-row" style={{ gap: 10 }}>
        <Bolt size={22} />
        <div className="volt-stack" style={{ gap: 2 }}>
          <h2 className="volt-h2">Entre na Volt pra começar</h2>
          <p className="volt-muted">
            Gere respostas inteligentes pros seus clientes Shopee em um clique.
          </p>
        </div>
      </div>

      <Button
        variant="primary"
        size="md"
        fullWidth
        onClick={() => {
          void openVoltPopup();
        }}
      >
        Entrar na Volt
      </Button>

      <Button variant="ghost" size="sm" fullWidth onClick={onRefresh}>
        Já entrei, verificar de novo
      </Button>
    </div>
  );
}
