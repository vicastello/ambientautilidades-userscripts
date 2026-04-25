/**
 * Volt — Content script (skeleton).
 *
 * This iteration only verifies the message bridge with the service worker.
 * The real Shopee panel (DOM observers, floating UI, response injection)
 * is delivered in the next iteration.
 */

import { sendMessage } from '@/shared/messages';

console.log('[Volt] content script loaded');

(async () => {
  try {
    const pong = await sendMessage({ type: 'ping' });
    console.log('[Volt] ping → pong', pong);

    const auth = await sendMessage({ type: 'auth:getUser' });
    if (auth.authenticated && auth.user) {
      console.log('[Volt] authenticated as', auth.user.email);
    } else {
      console.log('[Volt] not authenticated — abrir popup pra logar');
    }
  } catch (err) {
    console.warn('[Volt] bridge test failed', err);
  }
})();
