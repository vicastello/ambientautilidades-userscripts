/**
 * Volt — Plans loader.
 *
 * Tenta buscar o catálogo em GET /plans (mesmo endpoint consumido pela extensão).
 * Se falhar (dev, CORS, offline), fica com o HTML hardcoded que já renderizou.
 *
 * Configuração do endpoint:
 *   <body data-volt-api="https://api.voltbr.com">...</body>
 *
 * Sem o atributo, o script tenta o mesmo host (útil se API e site rodam
 * atrás do mesmo domínio com reverse proxy). Falha silenciosa = fallback
 * pro HTML hardcoded.
 */

(function () {
  'use strict';

  const DEFAULT_PRICING_URL = 'https://voltbr.com/precos';

  function getApiBase() {
    const attr = document.body?.dataset?.voltApi;
    if (attr && attr.trim()) return attr.replace(/\/$/, '');
    // Fallback: tenta mesmo origin + /api
    return window.location.origin + '/api';
  }

  function formatPrice(priceBRL) {
    if (!priceBRL) return 'Grátis';
    return `R$ ${priceBRL.toLocaleString('pt-BR')}`;
  }

  function planCard(plan, isHighlighted) {
    const card = document.createElement('article');
    card.className = 'plan' + (plan.highlight ? ' plan--highlight' : '');
    card.dataset.planId = plan.id;

    const isEnterprise = plan.id === 'enterprise';
    const priceLabel = isEnterprise
      ? 'Sob consulta'
      : plan.priceBRL === 0
        ? 'Grátis'
        : formatPrice(plan.priceBRL);
    const priceUnitInline = plan.priceBRL > 0 && !isEnterprise
      ? '<span class="plan__price-unit-inline">/mês</span>'
      : '';
    const quotaLabel = isEnterprise
      ? `${plan.creditsPerMonth.toLocaleString('pt-BR')}+ respostas/mês`
      : plan.id === 'free'
        ? `${plan.creditsPerMonth} respostas`
        : `${plan.creditsPerMonth.toLocaleString('pt-BR')} respostas/mês`;

    const featuresHtml = plan.features
      .map((f) => `<li>${escapeHtml(f)}</li>`)
      .join('');

    const overageHtml =
      plan.overagePerReplyBRL != null
        ? `<li>Excedente: R$ ${plan.overagePerReplyBRL.toString().replace('.', ',')}/resposta</li>`
        : '';

    const ctaHref = isEnterprise
      ? 'mailto:contato@voltbr.com?subject=Plano%20Enterprise'
      : plan.id === 'free'
        ? 'https://chrome.google.com/webstore'
        : `${DEFAULT_PRICING_URL}?plano=${encodeURIComponent(plan.id)}`;
    const ctaClass = plan.highlight ? 'btn btn--primary btn--full' : 'btn btn--secondary btn--full';
    const ctaTarget = isEnterprise || plan.id === 'free' ? ' target="_blank" rel="noopener"' : '';

    card.innerHTML = `
      ${plan.highlight ? '<span class="plan__badge">Mais escolhido</span>' : ''}
      <header class="plan__head">
        <h3 class="plan__name">${escapeHtml(plan.name)}</h3>
        <p class="plan__tag">${escapeHtml(plan.tagline)}</p>
      </header>
      <div class="plan__price">
        <span class="plan__price-value">${priceLabel}${priceUnitInline}</span>
        <span class="plan__price-unit">${quotaLabel}</span>
      </div>
      <ul class="plan__features">
        ${featuresHtml}
        ${overageHtml}
      </ul>
      <a class="${ctaClass}" href="${ctaHref}"${ctaTarget} data-plan="${plan.id}">${escapeHtml(plan.cta)}</a>
    `;

    return card;
  }

  function escapeHtml(s) {
    return String(s).replace(/[&<>"']/g, (ch) => ({
      '&': '&amp;',
      '<': '&lt;',
      '>': '&gt;',
      '"': '&quot;',
      "'": '&#39;',
    }[ch]));
  }

  function renderPlans(plans) {
    const grid = document.querySelector('[data-plans-grid]');
    if (!grid) return;

    // Enterprise vai num card separado (aside), remove da lista principal.
    const visible = plans.filter((p) => p.id !== 'enterprise');
    const enterprise = plans.find((p) => p.id === 'enterprise');

    grid.innerHTML = '';
    for (const p of visible) {
      grid.appendChild(planCard(p));
    }

    if (enterprise) {
      const aside = document.querySelector('[data-enterprise]');
      if (aside) {
        aside.querySelector('[data-enterprise-quota]')?.replaceChildren(
          document.createTextNode(
            `a partir de ${enterprise.creditsPerMonth.toLocaleString('pt-BR')} respostas/mês`,
          ),
        );
      }
    }
  }

  async function loadPlans() {
    const base = getApiBase();
    try {
      const res = await fetch(`${base}/plans`, {
        method: 'GET',
        headers: { Accept: 'application/json' },
      });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const data = await res.json();
      if (Array.isArray(data?.plans) && data.plans.length > 0) {
        renderPlans(data.plans);
      }
    } catch (err) {
      // Silent fallback — HTML hardcoded já está na tela. Logamos em dev.
      // eslint-disable-next-line no-console
      console.debug('[volt] /plans indisponível, usando catálogo estático:', err?.message);
    }
  }

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', loadPlans);
  } else {
    loadPlans();
  }
})();
