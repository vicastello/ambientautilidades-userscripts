// ==UserScript==
// @name         Shopee Avaliações IA (OpenAI) — Start/Stop + Pausa Ruins + Manual 3 Opções/Melhorar
// @namespace    https://ambientautilidades.com.br/
// @version      3.0.0
// @description  Auto-responde avaliações da Shopee com IA (OpenAI Responses API). Start/Stop, delay antes de enviar, pausa em comentários ruins, e botões no modal para gerar 3 opções/melhorar resposta (manual).
// @match        https://seller.shopee.com.br/portal/settings/shop/rating*
// @run-at       document-idle
// @grant        none
// ==/UserScript==

(() => {
  "use strict";

  // =========================
  // Guard de URL (extra)
  // =========================
  if (!location.href.startsWith("https://seller.shopee.com.br/portal/settings/shop/rating")) return;

  // =========================
  // Config (persistência)
  // =========================
  const LS_KEY = "shopee_ia_openai_config_v3";
  const DEFAULT_CFG = {
    openaiApiKey: "",
    apiBase: "https://api.openai.com/v1",
    model: "gpt-5-mini",

    reasoningEffort: "low", // "low" | "medium" | "high" (se o modelo aceitar)
    maxOutputTokensClassify: 180,
    maxOutputTokensGenerate: 260,
    maxOutputTokensImprove: 260,
    maxOutputTokens3Options: 340,

    autoSend: true,
    sendDelayMs: 6000,        // tempo pra você ler antes de clicar em Enviar
    betweenActionsMs: 1200,   // respiro entre cliques
    scanIntervalMs: 1500,     // loop
    autoNextPage: false,      // segurança: por padrão não passa página sozinho

    pauseOnBad: true,
    // Regras de stars:
    autoReply5: true,
    autoReply4NoComment: true,
    autoReply3NoComment: true,
    // 4⭐ e 3⭐ com comentário: passa pelo classificador. Se "bad" => pausa.
    classifyStars: [4,3,2,1], // estrelas que exigem classificação quando há comentário

    // Respostas não podem mencionar nomes
    neverMentionUserName: true,

    // Tom
    persona: "atendente mulher, simpática, objetiva e profissional",
    brand: "Ambienta Utilidades"
  };

  function loadCfg() {
    try {
      const raw = localStorage.getItem(LS_KEY);
      if (!raw) return { ...DEFAULT_CFG };
      const parsed = JSON.parse(raw);
      return { ...DEFAULT_CFG, ...parsed };
    } catch {
      return { ...DEFAULT_CFG };
    }
  }
  function saveCfg(cfg) {
    localStorage.setItem(LS_KEY, JSON.stringify(cfg));
  }

  let CFG = loadCfg();

  // =========================
  // Estado do loop
  // =========================
  const STATE = {
    running: false,
    stopping: false,
    busy: false,
    processedIds: new Set(), // orderId já tratado nesta sessão
    lastManualClick: false,
    lastAutoOpen: false,
    lastContext: null, // contexto do card que abriu o modal
  };

  // =========================
  // Logger + Toasts
  // =========================
  function nowStr() {
    const d = new Date();
    const hh = String(d.getHours()).padStart(2, "0");
    const mm = String(d.getMinutes()).padStart(2, "0");
    const ss = String(d.getSeconds()).padStart(2, "0");
    return `${hh}:${mm}:${ss}`;
  }
  function log(msg) {
    console.log(`[Shopee IA] ${msg}`);
    uiSetStatus(msg);
  }
  function toast(msg, type = "info", ms = 4200) {
    const wrap = document.getElementById("shopee-ia-toasts");
    if (!wrap) return alert(msg);

    const el = document.createElement("div");
    el.className = `shopee-ia-toast shopee-ia-toast--${type}`;
    el.textContent = msg;

    wrap.appendChild(el);
    requestAnimationFrame(() => el.classList.add("show"));

    setTimeout(() => {
      el.classList.remove("show");
      setTimeout(() => el.remove(), 250);
    }, ms);
  }

  // =========================
  // CSS (glassmorphism com contraste)
  // =========================
  const style = document.createElement("style");
  style.textContent = `
    :root{
      --sh-ia-bg: rgba(14, 18, 28, 0.78);
      --sh-ia-bg2: rgba(14, 18, 28, 0.92);
      --sh-ia-border: rgba(255,255,255,0.16);
      --sh-ia-text: rgba(255,255,255,0.92);
      --sh-ia-muted: rgba(255,255,255,0.70);
      --sh-ia-accent: #EE4D2D;
      --sh-ia-ok: #2ECC71;
      --sh-ia-warn: #F1C40F;
      --sh-ia-bad: #E74C3C;
      --sh-ia-shadow: 0 18px 55px rgba(0,0,0,0.45);
      --sh-ia-radius: 16px;
      --sh-ia-font: ui-sans-serif, system-ui, -apple-system, Segoe UI, Roboto, Arial;
    }
    #shopee-ia-panel{
      position: fixed;
      z-index: 999999;
      right: 18px;
      bottom: 18px;
      width: 360px;
      font-family: var(--sh-ia-font);
      color: var(--sh-ia-text);
      background: var(--sh-ia-bg);
      border: 1px solid var(--sh-ia-border);
      border-radius: var(--sh-ia-radius);
      box-shadow: var(--sh-ia-shadow);
      backdrop-filter: blur(14px);
      -webkit-backdrop-filter: blur(14px);
      overflow: hidden;
    }
    #shopee-ia-panel *{ box-sizing: border-box; }
    .shopee-ia-header{
      padding: 12px 14px;
      display: flex;
      align-items: center;
      justify-content: space-between;
      gap: 10px;
      border-bottom: 1px solid rgba(255,255,255,0.10);
      background: linear-gradient(180deg, rgba(255,255,255,0.06), rgba(255,255,255,0.00));
    }
    .shopee-ia-title{
      display:flex; flex-direction:column; gap:2px;
      min-width: 0;
    }
    .shopee-ia-title strong{
      font-size: 13px; letter-spacing: .2px;
      white-space: nowrap; overflow: hidden; text-overflow: ellipsis;
    }
    .shopee-ia-title span{
      font-size: 12px;
      color: var(--sh-ia-muted);
      white-space: nowrap; overflow: hidden; text-overflow: ellipsis;
    }
    .shopee-ia-actions{ display:flex; gap:8px; flex-shrink:0; }

    .shopee-ia-btn{
      appearance:none;
      border: 1px solid rgba(255,255,255,0.18);
      background: rgba(255,255,255,0.08);
      color: var(--sh-ia-text);
      border-radius: 12px;
      padding: 9px 10px;
      font-size: 12px;
      cursor: pointer;
      transition: transform .05s ease, background .15s ease, border-color .15s ease;
      user-select:none;
    }
    .shopee-ia-btn:hover{ background: rgba(255,255,255,0.12); border-color: rgba(255,255,255,0.28); }
    .shopee-ia-btn:active{ transform: translateY(1px); }
    .shopee-ia-btn--primary{
      border-color: rgba(238,77,45,0.45);
      background: rgba(238,77,45,0.20);
    }
    .shopee-ia-btn--primary:hover{ background: rgba(238,77,45,0.28); }
    .shopee-ia-btn--danger{
      border-color: rgba(231,76,60,0.45);
      background: rgba(231,76,60,0.20);
    }
    .shopee-ia-body{ padding: 12px 14px; }
    .shopee-ia-row{ display:flex; align-items:center; justify-content:space-between; gap:10px; }
    .shopee-ia-kv{ display:flex; flex-direction:column; gap:2px; }
    .shopee-ia-kv b{ font-size: 12px; }
    .shopee-ia-kv small{ font-size: 12px; color: var(--sh-ia-muted); }
    .shopee-ia-status{
      margin-top: 10px;
      padding: 10px 12px;
      border-radius: 14px;
      background: rgba(0,0,0,0.22);
      border: 1px solid rgba(255,255,255,0.12);
      color: var(--sh-ia-muted);
      font-size: 12px;
      line-height: 1.35;
      min-height: 44px;
      display:flex;
      align-items:center;
    }

    /* Toasts */
    #shopee-ia-toasts{
      position: fixed;
      z-index: 999999;
      right: 18px;
      bottom: 400px;
      display: flex;
      flex-direction: column;
      gap: 10px;
      width: 360px;
      pointer-events: none;
    }
    .shopee-ia-toast{
      pointer-events: none;
      opacity: 0;
      transform: translateY(8px);
      transition: opacity .18s ease, transform .18s ease;
      padding: 10px 12px;
      border-radius: 14px;
      border: 1px solid rgba(255,255,255,0.14);
      background: var(--sh-ia-bg2);
      box-shadow: var(--sh-ia-shadow);
      color: var(--sh-ia-text);
      font-size: 12px;
      line-height: 1.35;
    }
    .shopee-ia-toast.show{ opacity:1; transform: translateY(0); }
    .shopee-ia-toast--ok{ border-color: rgba(46,204,113,0.35); }
    .shopee-ia-toast--warn{ border-color: rgba(241,196,15,0.35); }
    .shopee-ia-toast--bad{ border-color: rgba(231,76,60,0.35); }

    /* Settings modal */
    #shopee-ia-settings-mask{
      position: fixed;
      z-index: 999999;
      inset: 0;
      background: rgba(0,0,0,0.55);
      display: none;
      align-items: center;
      justify-content: center;
      padding: 18px;
    }
    #shopee-ia-settings{
      width: min(840px, 96vw);
      max-height: 92vh;
      overflow: auto;
      border-radius: 18px;
      background: rgba(14, 18, 28, 0.88);
      border: 1px solid rgba(255,255,255,0.16);
      box-shadow: var(--sh-ia-shadow);
      backdrop-filter: blur(16px);
      -webkit-backdrop-filter: blur(16px);
      color: var(--sh-ia-text);
      font-family: var(--sh-ia-font);
    }
    .sh-ia-settings-header{
      padding: 14px 16px;
      display:flex;
      align-items:center;
      justify-content: space-between;
      border-bottom: 1px solid rgba(255,255,255,0.10);
    }
    .sh-ia-settings-header h2{
      margin:0;
      font-size: 14px;
      letter-spacing:.2px;
    }
    .sh-ia-settings-content{ padding: 14px 16px 16px; }
    .sh-ia-grid{
      display:grid;
      grid-template-columns: 1fr 1fr;
      gap: 12px;
    }
    .sh-ia-field{
      background: rgba(0,0,0,0.22);
      border: 1px solid rgba(255,255,255,0.12);
      border-radius: 14px;
      padding: 12px;
    }
    .sh-ia-field label{
      display:block;
      font-size: 12px;
      color: var(--sh-ia-muted);
      margin-bottom: 6px;
    }
    .sh-ia-field input, .sh-ia-field select{
      width: 100%;
      padding: 10px 10px;
      border-radius: 12px;
      border: 1px solid rgba(255,255,255,0.14);
      background: rgba(255,255,255,0.06);
      color: var(--sh-ia-text);
      outline: none;
      font-size: 12px;
    }
    .sh-ia-field input::placeholder{ color: rgba(255,255,255,0.45); }
    .sh-ia-help{
      margin-top: 8px;
      font-size: 12px;
      color: var(--sh-ia-muted);
      line-height: 1.35;
    }
    .sh-ia-settings-footer{
      padding: 12px 16px 16px;
      display:flex;
      align-items:center;
      justify-content: space-between;
      gap: 10px;
      border-top: 1px solid rgba(255,255,255,0.10);
    }
    .sh-ia-actions-left{ display:flex; gap:10px; flex-wrap: wrap; }
    .sh-ia-actions-right{ display:flex; gap:10px; }

    /* Modal inject (Shopee modal) */
    .shopee-ia-modalbar{
      margin-top: 10px;
      padding: 10px 10px;
      border-radius: 14px;
      border: 1px solid rgba(0,0,0,0.08);
      background: rgba(14,18,28,0.10);
      display:flex;
      gap: 10px;
      flex-wrap: wrap;
      align-items: center;
      justify-content: flex-start;
    }
    .shopee-ia-chip{
      border: 1px solid rgba(238,77,45,0.28);
      background: rgba(238,77,45,0.10);
      color: rgba(14,18,28,0.92);
      padding: 8px 10px;
      border-radius: 999px;
      font-size: 12px;
      cursor: pointer;
      user-select:none;
    }
    .shopee-ia-chip:hover{ background: rgba(238,77,45,0.16); }
    .shopee-ia-chip--ghost{
      border-color: rgba(0,0,0,0.12);
      background: rgba(255,255,255,0.65);
      color: rgba(14,18,28,0.92);
    }
    .shopee-ia-options{
      width:100%;
      display:flex;
      flex-direction: column;
      gap: 8px;
      margin-top: 10px;
    }
    .shopee-ia-option{
      background: rgba(255,255,255,0.75);
      border: 1px solid rgba(0,0,0,0.10);
      border-radius: 14px;
      padding: 10px 10px;
      cursor:pointer;
      color: rgba(14,18,28,0.92);
      font-size: 12px;
      line-height: 1.35;
    }
    .shopee-ia-option:hover{ background: rgba(255,255,255,0.85); }
  `;
  document.head.appendChild(style);

  // =========================
  // UI Panel + Settings Modal
  // =========================
  function mountUI() {
    if (document.getElementById("shopee-ia-panel")) return;

    const panel = document.createElement("div");
    panel.id = "shopee-ia-panel";
    panel.innerHTML = `
      <div class="shopee-ia-header">
        <div class="shopee-ia-title">
          <strong>🤖 Shopee IA — Avaliações</strong>
          <span>Modelo: <b style="color: var(--sh-ia-text)">${CFG.model}</b> • ${CFG.autoSend ? "Auto-enviar" : "Só preencher"}</span>
        </div>
        <div class="shopee-ia-actions">
          <button class="shopee-ia-btn shopee-ia-btn--primary" id="shopee-ia-start">Start</button>
          <button class="shopee-ia-btn shopee-ia-btn--danger" id="shopee-ia-stop" disabled>Stop</button>
          <button class="shopee-ia-btn" id="shopee-ia-settings-btn">Config</button>
        </div>
      </div>
      <div class="shopee-ia-body">
        <div class="shopee-ia-row">
          <div class="shopee-ia-kv">
            <b>Regras</b>
            <small>3⭐ sem comentário: auto • Ruins: pausa</small>
          </div>
          <div class="shopee-ia-kv" style="text-align:right">
            <b>Delay envio</b>
            <small><span id="shopee-ia-delay">${Math.round(CFG.sendDelayMs/1000)}s</span></small>
          </div>
        </div>
        <div class="shopee-ia-status" id="shopee-ia-status">Pronto. Clique em <b style="color:var(--sh-ia-text)">&nbsp;Start&nbsp;</b> quando quiser.</div>
      </div>
    `;
    document.body.appendChild(panel);

    const toasts = document.createElement("div");
    toasts.id = "shopee-ia-toasts";
    document.body.appendChild(toasts);

    const mask = document.createElement("div");
    mask.id = "shopee-ia-settings-mask";
    mask.innerHTML = `
      <div id="shopee-ia-settings">
        <div class="sh-ia-settings-header">
          <h2>Configurações — Shopee IA (OpenAI)</h2>
          <button class="shopee-ia-btn" id="shopee-ia-settings-close">Fechar</button>
        </div>

        <div class="sh-ia-settings-content">
          <div class="sh-ia-grid">
            <div class="sh-ia-field">
              <label>OpenAI API Key</label>
              <input id="cfg-api-key" type="password" placeholder="sk-..." value="${escapeHtml(CFG.openaiApiKey)}"/>
              <div class="sh-ia-help">Fica salva só no seu navegador (localStorage). Se preferir, cole e clique em “Salvar”.</div>
            </div>

            <div class="sh-ia-field">
              <label>API Base (Responses)</label>
              <input id="cfg-api-base" type="text" value="${escapeHtml(CFG.apiBase)}"/>
              <div class="sh-ia-help">Use <b>https://api.openai.com/v1</b>. A rota usada é <b>/responses</b>.</div>
            </div>

            <div class="sh-ia-field">
              <label>Modelo</label>
              <select id="cfg-model">
                ${["gpt-5-mini"].map(m => `<option value="${m}" ${CFG.model===m?"selected":""}>${m}</option>`).join("")}
              </select>
              <div class="sh-ia-help">Padrão: <b>gpt-5-mini</b>.</div>
            </div>

            <div class="sh-ia-field">
              <label>Reasoning effort</label>
              <select id="cfg-effort">
                ${["low","medium","high"].map(e => `<option value="${e}" ${CFG.reasoningEffort===e?"selected":""}>${e}</option>`).join("")}
              </select>
              <div class="sh-ia-help">Para respostas rápidas e curtas, <b>low</b> costuma ser melhor.</div>
            </div>

            <div class="sh-ia-field">
              <label>Auto-enviar (clicar “Enviar” sozinho)</label>
              <select id="cfg-auto-send">
                <option value="true" ${CFG.autoSend?"selected":""}>Sim</option>
                <option value="false" ${!CFG.autoSend?"selected":""}>Não (só preencher)</option>
              </select>
              <div class="sh-ia-help">Mesmo em auto, o script espera o delay abaixo antes de enviar.</div>
            </div>

            <div class="sh-ia-field">
              <label>Delay antes de Enviar (ms)</label>
              <input id="cfg-send-delay" type="number" min="0" step="250" value="${CFG.sendDelayMs}"/>
              <div class="sh-ia-help">Ex.: 6000 = 6 segundos para você ler.</div>
            </div>

            <div class="sh-ia-field">
              <label>Pausar ao detectar comentário ruim</label>
              <select id="cfg-pause-bad">
                <option value="true" ${CFG.pauseOnBad?"selected":""}>Sim (recomendado)</option>
                <option value="false" ${!CFG.pauseOnBad?"selected":""}>Não</option>
              </select>
              <div class="sh-ia-help">Se a IA marcar como ruim, o loop para e você decide manualmente.</div>
            </div>

            <div class="sh-ia-field">
              <label>Auto ir para próxima página</label>
              <select id="cfg-next-page">
                <option value="true" ${CFG.autoNextPage?"selected":""}>Sim</option>
                <option value="false" ${!CFG.autoNextPage?"selected":""}>Não (padrão)</option>
              </select>
              <div class="sh-ia-help">Por segurança, vem desligado.</div>
            </div>

            <div class="sh-ia-field">
              <label>Intervalo entre ações (ms)</label>
              <input id="cfg-between" type="number" min="200" step="100" value="${CFG.betweenActionsMs}"/>
              <div class="sh-ia-help">Evita cliques rápidos demais.</div>
            </div>

            <div class="sh-ia-field">
              <label>Intervalo do loop (ms)</label>
              <input id="cfg-scan" type="number" min="500" step="100" value="${CFG.scanIntervalMs}"/>
              <div class="sh-ia-help">Quanto ele espera para procurar o próximo “Responder”.</div>
            </div>

          </div>

          <div class="sh-ia-help" style="margin-top:12px;">
            <b>Regras aplicadas:</b>
            3⭐ sem comentário → responde automático • 4⭐/3⭐ com comentário → IA classifica bom/ruim • 1⭐/2⭐ com comentário ruim → pausa (não responde).
            <br/>
            <b>Importante:</b> as respostas <u>não usam</u> nome de usuário nem inventam informações do pedido.
          </div>
        </div>

        <div class="sh-ia-settings-footer">
          <div class="sh-ia-actions-left">
            <button class="shopee-ia-btn" id="shopee-ia-test-api">Testar API</button>
            <button class="shopee-ia-btn" id="shopee-ia-reset">Resetar</button>
          </div>
          <div class="sh-ia-actions-right">
            <button class="shopee-ia-btn" id="shopee-ia-save">Salvar</button>
            <button class="shopee-ia-btn shopee-ia-btn--primary" id="shopee-ia-save-close">Salvar e fechar</button>
          </div>
        </div>
      </div>
    `;
    document.body.appendChild(mask);

    // Wire panel
    document.getElementById("shopee-ia-start").addEventListener("click", startLoop);
    document.getElementById("shopee-ia-stop").addEventListener("click", stopLoop);
    document.getElementById("shopee-ia-settings-btn").addEventListener("click", openSettings);

    // Wire settings
    document.getElementById("shopee-ia-settings-close").addEventListener("click", closeSettings);
    mask.addEventListener("click", (e) => { if (e.target === mask) closeSettings(); });

    document.getElementById("shopee-ia-save").addEventListener("click", () => { applySettings(false); });
    document.getElementById("shopee-ia-save-close").addEventListener("click", () => { applySettings(true); });
    document.getElementById("shopee-ia-reset").addEventListener("click", () => {
      if (STATE.running) { toast("Pare o loop antes de resetar.", "warn"); return; }
      CFG = { ...DEFAULT_CFG };
      saveCfg(CFG);
      toast("Config resetada. Recarregue a página para ver tudo atualizado.", "ok");
    });
    document.getElementById("shopee-ia-test-api").addEventListener("click", async () => {
      try {
        applySettings(false);
        toast("Testando API…", "info", 2500);
        const txt = await openaiGenerateText({
          purpose: "test",
          system: baseSystemPrompt(),
          user: "Responda somente com: OK",
          maxTokens: 64
        });
        if ((txt || "").trim().toUpperCase().includes("OK")) {
          toast("API OK ✅", "ok");
        } else {
          toast("API respondeu diferente do esperado (veja console).", "warn");
          console.log("[Shopee IA] Test API retorno:", txt);
        }
      } catch (err) {
        toast(String(err?.message || err), "bad", 6500);
      }
    });

    // Intercepta clique manual em "Responder"
    document.addEventListener("click", (e) => {
      const btn = e.target?.closest?.("button");
      if (!btn) return;
      if ((btn.innerText || "").trim() === "Responder") {
        // Se é manual (usuário clicou), marcamos
        STATE.lastManualClick = true;
        STATE.lastAutoOpen = false;

        // tenta capturar contexto do card
        const card = btn.closest("div");
        const ctx = card ? extractCardContext(card) : null;
        STATE.lastContext = ctx;
        // injeta quando modal aparecer (observer fará)
      }
    }, true);

    // Observer para modal Shopee
    observeShopeeModal();
  }

  function uiSetStatus(msg) {
    const el = document.getElementById("shopee-ia-status");
    if (!el) return;
    el.textContent = msg;
  }

  function openSettings() {
    const mask = document.getElementById("shopee-ia-settings-mask");
    if (!mask) return;
    mask.style.display = "flex";
  }
  function closeSettings() {
    const mask = document.getElementById("shopee-ia-settings-mask");
    if (!mask) return;
    mask.style.display = "none";
  }

  function applySettings(closeAfter) {
    const apiKey = document.getElementById("cfg-api-key").value.trim();
    const apiBase = document.getElementById("cfg-api-base").value.trim();
    const model = document.getElementById("cfg-model").value;
    const effort = document.getElementById("cfg-effort").value;

    const autoSend = document.getElementById("cfg-auto-send").value === "true";
    const sendDelayMs = clampInt(document.getElementById("cfg-send-delay").value, 0, 600000, DEFAULT_CFG.sendDelayMs);
    const pauseOnBad = document.getElementById("cfg-pause-bad").value === "true";
    const autoNextPage = document.getElementById("cfg-next-page").value === "true";
    const betweenActionsMs = clampInt(document.getElementById("cfg-between").value, 200, 60000, DEFAULT_CFG.betweenActionsMs);
    const scanIntervalMs = clampInt(document.getElementById("cfg-scan").value, 500, 60000, DEFAULT_CFG.scanIntervalMs);

    CFG.openaiApiKey = apiKey;
    CFG.apiBase = apiBase;
    CFG.model = model;
    CFG.reasoningEffort = effort;

    CFG.autoSend = autoSend;
    CFG.sendDelayMs = sendDelayMs;
    CFG.pauseOnBad = pauseOnBad;
    CFG.autoNextPage = autoNextPage;
    CFG.betweenActionsMs = betweenActionsMs;
    CFG.scanIntervalMs = scanIntervalMs;

    saveCfg(CFG);

    document.getElementById("shopee-ia-delay").textContent = `${Math.round(CFG.sendDelayMs/1000)}s`;
    toast("Config salva.", "ok");

    if (closeAfter) closeSettings();
  }

  function clampInt(v, min, max, fallback) {
    const n = Number(v);
    if (!Number.isFinite(n)) return fallback;
    return Math.max(min, Math.min(max, Math.round(n)));
  }

  function escapeHtml(str) {
    return String(str || "")
      .replaceAll("&", "&amp;")
      .replaceAll("<", "&lt;")
      .replaceAll(">", "&gt;")
      .replaceAll('"', "&quot;")
      .replaceAll("'", "&#039;");
  }

  // =========================
  // Helpers: wait/sleep
  // =========================
  const sleep = (ms) => new Promise(r => setTimeout(r, ms));

  async function waitFor(fn, { timeout = 12000, interval = 200 } = {}) {
    const start = Date.now();
    while (Date.now() - start < timeout) {
      const v = fn();
      if (v) return v;
      await sleep(interval);
      if (STATE.stopping) return null;
    }
    return null;
  }

  // =========================
  // Extract do card (SEM seletores com classes tipo text-[#666])
  // =========================
  function extractCardContext(anyElInsideCard) {
    try {
      // Encontrar o orderId: no HTML vem como <div id="2512..." class="underline px-1">...</div>
      const orderIdEl = anyElInsideCard.querySelector?.("div.underline[id]") || anyElInsideCard.closest?.("div")?.querySelector?.("div.underline[id]");
      const orderId = orderIdEl?.getAttribute("id") || "";

      // Card raiz aproximado: sobe até encontrar algo que contenha esse orderIdEl
      const cardRoot = orderIdEl ? orderIdEl.closest("div") : anyElInsideCard;

      // Produto: título costuma estar em um <div class="min-w-0 font-medium break-all">...</div>
      const productTitleEl = cardRoot?.querySelector?.("div.font-medium.break-all");
      const productTitle = (productTitleEl?.innerText || "").trim();

      // Variação: <div class="text-[#888] ...">Variação: ...</div> (não dá pra usar text-[#888] no selector)
      // então pegamos o próximo div com "Variação:"
      let variation = "";
      const divs = Array.from(cardRoot?.querySelectorAll?.("div") || []);
      for (const d of divs) {
        const t = (d.innerText || "").trim();
        if (t.startsWith("Variação:")) { variation = t.replace(/^Variação:\s*/,"").trim(); break; }
      }

      // Stars: contar fronts com width > 0
      const starFronts = Array.from(cardRoot?.querySelectorAll?.(".eds-react-rate-star__front") || []);
      let stars = 0;
      for (const s of starFronts) {
        const w = (s.getAttribute("style") || "").match(/width:\s*([0-9.]+)%/i);
        const pct = w ? Number(w[1]) : 0;
        if (pct > 0) stars++;
      }
      stars = Math.min(Math.max(stars, 0), 5);

      // Comentário: procurar bloco com texto visível (sem aria-hidden)
      let comment = "";
      const commentCandidates = Array.from(cardRoot?.querySelectorAll?.("div.break-all.whitespace-pre-wrap") || []);
      for (const el of commentCandidates) {
        const txt = cleanVisibleText(el);
        if (!txt) continue;
        // Filtra ruídos
        if (txt === "lg") continue;
        if (txt.toLowerCase() === "mais") continue;
        // Se for um trecho grande com "Resposta do Vendedor", isso é outro bloco
        if (txt.includes("Resposta do Vendedor")) continue;
        comment = txt;
        break;
      }

      return { orderId, stars, productTitle, variation, comment };
    } catch {
      return { orderId: "", stars: 0, productTitle: "", variation: "", comment: "" };
    }
  }

  function cleanVisibleText(el) {
    try {
      const clone = el.cloneNode(true);
      // remove aria-hidden
      clone.querySelectorAll?.('[aria-hidden="true"]').forEach(n => n.remove());
      const txt = (clone.innerText || "").replace(/\s+\n/g,"\n").trim();
      return txt;
    } catch {
      return (el?.innerText || "").trim();
    }
  }

  // =========================
  // Encontrar cards "Para Responder"
  // =========================
  function findReplyableCards() {
    // Pega todos orderIdEls e sobe para o card maior
    const orderIdEls = Array.from(document.querySelectorAll("div.underline[id]"));
    const cards = [];

    for (const oid of orderIdEls) {
      const orderId = oid.getAttribute("id") || "";
      if (!orderId) continue;

      // Card raiz: sobe até encontrar um container que tenha o botão "Responder"
      let root = oid.closest("div");
      if (!root) continue;

      // subir um pouco para garantir pegar bloco todo
      for (let i = 0; i < 6; i++) {
        if (!root?.parentElement) break;
        const hasResponder = Array.from(root.querySelectorAll("button")).some(b => (b.innerText || "").trim() === "Responder");
        if (hasResponder) break;
        root = root.parentElement;
      }

      // Botão responder habilitado?
      const responderBtn = Array.from(root.querySelectorAll("button"))
        .find(b => (b.innerText || "").trim() === "Responder" && !b.disabled);

      if (!responderBtn) continue;

      cards.push({ orderId, root, responderBtn });
    }

    // remove duplicados por orderId
    const map = new Map();
    for (const c of cards) if (!map.has(c.orderId)) map.set(c.orderId, c);
    return Array.from(map.values());
  }

  // =========================
  // Start/Stop
  // =========================
  async function startLoop() {
    if (STATE.running) return;

    CFG = loadCfg();

    if (!CFG.openaiApiKey) {
      toast("Cole sua OpenAI API Key em Config antes de iniciar.", "warn", 6000);
      openSettings();
      return;
    }

    STATE.running = true;
    STATE.stopping = false;
    STATE.busy = false;
    STATE.processedIds.clear();

    const startBtn = document.getElementById("shopee-ia-start");
    const stopBtn = document.getElementById("shopee-ia-stop");
    if (startBtn) startBtn.disabled = true;
    if (stopBtn) stopBtn.disabled = false;

    toast("Loop iniciado ✅", "ok");
    log("Rodando… procurando avaliações 'Responder'.");

    while (STATE.running && !STATE.stopping) {
      try {
        await tick();
      } catch (err) {
        // qualquer erro aborta o loop (pra não fazer besteira)
        STATE.running = false;
        STATE.stopping = true;
        toast(`Loop abortado por erro: ${String(err?.message || err)}`, "bad", 8000);
        log(`Loop abortado por erro: ${String(err?.message || err)}`);
        break;
      }
      await sleep(CFG.scanIntervalMs);
    }

    // cleanup
    STATE.running = false;
    STATE.stopping = false;
    STATE.busy = false;

    if (startBtn) startBtn.disabled = false;
    if (stopBtn) stopBtn.disabled = true;

    log("Parado.");
  }

  function stopLoop() {
    if (!STATE.running) return;
    STATE.stopping = true;
    toast("Parando…", "warn", 2500);
    log("Parando…");
  }

  // =========================
  // Tick: processa 1 card por vez
  // =========================
  async function tick() {
    if (!STATE.running || STATE.stopping) return;
    if (STATE.busy) return;

    const cards = findReplyableCards();
    if (!cards.length) {
      log("Nenhuma avaliação com 'Responder' encontrada nesta página.");
      if (CFG.autoNextPage) {
        const moved = await goNextPage();
        if (moved) log("Indo para próxima página…");
      }
      return;
    }

    // escolhe a primeira não processada
    const next = cards.find(c => !STATE.processedIds.has(c.orderId));
    if (!next) {
      log("Página atual já processada (sessão).");
      if (CFG.autoNextPage) {
        const moved = await goNextPage();
        if (moved) log("Indo para próxima página…");
      }
      return;
    }

    STATE.busy = true;
    try {
      const ctx = extractCardContext(next.root);
      if (!ctx.orderId) {
        STATE.processedIds.add(next.orderId);
        return;
      }

      // Decide regra
      const hasComment = !!(ctx.comment || "").trim();
      const stars = ctx.stars || 0;

      // 1⭐/2⭐: se tem comentário, classifica e normalmente pausa.
      // 3⭐: sem comentário => auto. com comentário => classifica.
      // 4⭐: sem comentário => auto. com comentário => classifica.
      // 5⭐: auto (sem classificar).
      let mustClassify = hasComment && CFG.classifyStars.includes(stars);

      // Se for 5 estrelas, pode pular classificação
      if (stars === 5) mustClassify = false;

      // se não tem comentário:
      if (!hasComment) {
        if (stars === 3 && !CFG.autoReply3NoComment) {
          STATE.processedIds.add(ctx.orderId);
          return;
        }
        if (stars === 4 && !CFG.autoReply4NoComment) {
          STATE.processedIds.add(ctx.orderId);
          return;
        }
        if (stars === 5 && !CFG.autoReply5) {
          STATE.processedIds.add(ctx.orderId);
          return;
        }
      }

      // Classificação (se necessário)
      if (mustClassify) {
        const verdict = await classifyComment(ctx);
        if (verdict.label === "bad") {
          const msg = `Comentário possivelmente RUIM detectado (${stars}⭐). Loop pausado.`;
          toast(msg, "bad", 8000);
          log(msg);
          if (CFG.pauseOnBad) {
            stopLoop();
            // não marca como processado — fica para você decidir depois
            return;
          }
        }
      }

      // Se 1⭐/2⭐ e tem comentário, mesmo que classificador falhe, melhor pausar
      if (stars <= 2 && hasComment) {
        const msg = `Avaliação ${stars}⭐ com comentário — por segurança, não respondo automaticamente.`;
        toast(msg, "warn", 7000);
        log(msg);
        stopLoop();
        return;
      }

      // Gerar resposta
      const answer = await generateReply(ctx);

      // Valida antes de inserir
      const safeAnswer = sanitizeAnswer(answer);
      if (!safeAnswer) {
        toast("IA retornou uma resposta inválida/arriscada (não inseri nada). Veja console.", "bad", 8000);
        console.log("[Shopee IA] Resposta bruta:", answer);
        stopLoop();
        return;
      }

      // Abre modal (AUTO)
      STATE.lastManualClick = false;
      STATE.lastAutoOpen = true;
      STATE.lastContext = ctx;

      next.responderBtn.click();
      await sleep(CFG.betweenActionsMs);

      // espera textarea no modal
      const modal = await waitFor(() => findShopeeReplyModal(), { timeout: 12000 });
      if (!modal) throw new Error("Não achei o modal de Responder a tempo.");

      const textarea = modal.querySelector('textarea[name="comment"]');
      if (!textarea) throw new Error("Modal aberto, mas não achei o textarea.");

      setTextareaValue(textarea, safeAnswer);

      toast(`Resposta gerada (${stars}⭐). ${CFG.autoSend ? "Vou enviar após delay…" : "Preenchido (sem enviar)."} `, "ok", 3500);

      if (CFG.autoSend) {
        // tempo para você ler
        await sleep(CFG.sendDelayMs);
        if (STATE.stopping) return;

        const sendBtn = Array.from(modal.querySelectorAll("button")).find(b => (b.innerText || "").trim() === "Enviar");
        if (!sendBtn) throw new Error("Não achei o botão Enviar no modal.");
        sendBtn.click();

        // espera modal fechar
        await waitFor(() => !findShopeeReplyModal(), { timeout: 12000, interval: 250 });
        await sleep(CFG.betweenActionsMs);
        toast("Enviado ✅", "ok", 2500);
      }

      STATE.processedIds.add(ctx.orderId);
      log(`OK: ${ctx.orderId} (${stars}⭐)`);
    } finally {
      STATE.busy = false;
    }
  }

  // =========================
  // Modal Shopee: detectar e injetar botões no modo MANUAL
  // =========================
  function observeShopeeModal() {
    const mo = new MutationObserver(() => {
      const modal = findShopeeReplyModal();
      if (!modal) return;

      // Evita reinjetar
      if (modal.querySelector(".shopee-ia-modalbar")) return;

      // Só injeta no fluxo MANUAL (usuário clicou "Responder")
      if (!STATE.lastManualClick) return;

      injectManualTools(modal);
    });

    mo.observe(document.body, { childList: true, subtree: true });
  }

  function findShopeeReplyModal() {
    // estrutura: .eds-react-modal__container / .eds-react-modal__box e título "Responder"
    const containers = Array.from(document.querySelectorAll(".eds-react-modal__container"));
    for (const c of containers) {
      const title = c.querySelector(".eds-react-modal__title");
      if (title && (title.innerText || "").trim() === "Responder") return c;
    }
    return null;
  }

  function injectManualTools(modal) {
    const textarea = modal.querySelector('textarea[name="comment"]');
    if (!textarea) return;

    const bar = document.createElement("div");
    bar.className = "shopee-ia-modalbar";

    const btn3 = document.createElement("div");
    btn3.className = "shopee-ia-chip";
    btn3.textContent = "✨ Gerar 3 opções (IA)";

    const btnImprove = document.createElement("div");
    btnImprove.className = "shopee-ia-chip shopee-ia-chip--ghost";
    btnImprove.textContent = "🪄 Melhorar minha resposta";

    const hint = document.createElement("div");
    hint.style.fontSize = "12px";
    hint.style.color = "rgba(14,18,28,0.75)";
    hint.textContent = "Dica: clique em uma opção para preencher o campo.";

    const optionsWrap = document.createElement("div");
    optionsWrap.className = "shopee-ia-options";
    optionsWrap.style.display = "none";

    btn3.addEventListener("click", async () => {
      try {
        CFG = loadCfg();
        if (!CFG.openaiApiKey) { toast("Configure a API Key primeiro.", "warn"); return; }

        const ctx = STATE.lastContext || { stars: 5, comment: "", productTitle: "", variation: "" };
        toast("Gerando 3 opções…", "info", 2500);

        const txt = await openaiGenerateText({
          purpose: "manual_3",
          system: baseSystemPrompt(),
          user: build3OptionsPrompt(ctx),
          maxTokens: CFG.maxOutputTokens3Options
        });

        const opts = parse3Options(txt);
        if (!opts.length) {
          toast("Não consegui extrair 3 opções. Veja console.", "warn", 6500);
          console.log("[Shopee IA] 3 opções bruto:", txt);
          return;
        }

        optionsWrap.innerHTML = "";
        for (const o of opts) {
          const optEl = document.createElement("div");
          optEl.className = "shopee-ia-option";
          optEl.textContent = o;
          optEl.addEventListener("click", () => setTextareaValue(textarea, o));
          optionsWrap.appendChild(optEl);
        }
        optionsWrap.style.display = "flex";
        optionsWrap.prepend(hint);

        toast("Pronto: selecione uma opção 👇", "ok", 3000);
      } catch (err) {
        toast(String(err?.message || err), "bad", 8000);
      }
    });

    btnImprove.addEventListener("click", async () => {
      try {
        CFG = loadCfg();
        if (!CFG.openaiApiKey) { toast("Configure a API Key primeiro.", "warn"); return; }

        const current = (textarea.value || "").trim();
        if (!current) { toast("Digite algo no campo antes de melhorar.", "warn"); return; }

        toast("Melhorando sua resposta…", "info", 2500);

        const ctx = STATE.lastContext || { stars: 5, comment: "", productTitle: "", variation: "" };
        const txt = await openaiGenerateText({
          purpose: "manual_improve",
          system: baseSystemPrompt(),
          user: buildImprovePrompt(ctx, current),
          maxTokens: CFG.maxOutputTokensImprove
        });

        const improved = sanitizeAnswer(txt);
        if (!improved) {
          toast("A melhoria veio inválida/arriscada (não inseri). Veja console.", "bad", 8000);
          console.log("[Shopee IA] improve bruto:", txt);
          return;
        }
        setTextareaValue(textarea, improved);
        toast("Melhoria aplicada ✅", "ok", 2500);
      } catch (err) {
        toast(String(err?.message || err), "bad", 8000);
      }
    });

    bar.appendChild(btn3);
    bar.appendChild(btnImprove);

    // inserir logo acima do textarea (ou após)
    textarea.parentElement?.appendChild(bar);
    textarea.parentElement?.appendChild(optionsWrap);
  }

  function setTextareaValue(textarea, value) {
    // segurança: nunca inserir texto com "Erro", "OpenAI", stack traces etc
    const v = String(value || "").trim();
    if (!v) return;

    textarea.focus();
    textarea.value = v;

    // dispara eventos para React
    textarea.dispatchEvent(new Event("input", { bubbles: true }));
    textarea.dispatchEvent(new Event("change", { bubbles: true }));
  }

  // =========================
  // Navegação próxima página (opcional)
  // =========================
  async function goNextPage() {
    const nextBtn = document.querySelector(".eds-react-pagination-pager__button-next:not(.disabled)");
    if (!nextBtn) return false;

    nextBtn.click();
    await sleep(2000);
    STATE.processedIds.clear();
    return true;
  }

  // =========================
  // OpenAI — SOMENTE Responses API
  // =========================
  async function openaiGenerateText({ purpose, system, user, maxTokens }) {
    const apiKey = CFG.openaiApiKey;
    if (!apiKey) throw new Error("OpenAI API Key ausente.");

    const url = `${CFG.apiBase.replace(/\/$/,"")}/responses`;
    const input = [
      { role: "developer", content: system },
      { role: "user", content: user }
    ];

    // tentativas: 1) normal 2) fallback (mais tokens + prompt mais curto)
    const attempts = [
      { max_output_tokens: Math.max(64, Number(maxTokens || 200)), shrink: false },
      { max_output_tokens: Math.max(160, Math.floor(Number(maxTokens || 200) * 1.8)), shrink: true }
    ];

    let lastRaw = null;

    for (let i = 0; i < attempts.length; i++) {
      const a = attempts[i];

      const body = {
        model: CFG.model,
        input,
        max_output_tokens: a.max_output_tokens,
        // não enviar temperature
        // reasoning é opcional; se der 400, tentamos sem
        reasoning: { effort: CFG.reasoningEffort }
      };

      // se shrink, reduz user prompt (evitar status=incomplete sem output)
      if (a.shrink) {
        body.input = [
          { role: "developer", content: system },
          { role: "user", content: user.slice(0, 900) }
        ];
      }

      // 1) tenta com reasoning
      let raw = await doOpenAIFetch(url, apiKey, body, purpose);
      lastRaw = raw;

      // se der erro de parâmetro (reasoning não suportado), tenta sem reasoning
      if (raw.status === 400 && raw.json?.error?.message?.toLowerCase?.().includes("reasoning")) {
        const body2 = { ...body };
        delete body2.reasoning;
        raw = await doOpenAIFetch(url, apiKey, body2, purpose + "_noreasoning");
        lastRaw = raw;
      }

      if (raw.status < 200 || raw.status >= 300) {
        const msg = raw.json?.error?.message || `HTTP ${raw.status}`;
        // tenta próxima tentativa
        if (i === attempts.length - 1) {
          console.log("[Shopee IA] OpenAI raw (fail):", raw);
          throw new Error(`OpenAI: ${msg}`);
        }
        continue;
      }

      const resp = raw.json;
      const text = extractResponsesText(resp);

      if (text && text.trim()) return text.trim();

      // status incomplete sem texto => tenta novamente
      const st = resp?.status;
      if (st === "incomplete") {
        console.warn("[Shopee IA] OpenAI status=incomplete. Retentando…", resp);
      } else {
        console.warn("[Shopee IA] OpenAI 2xx sem texto. Retentando…", resp);
      }

      // se última tentativa, falha
      if (i === attempts.length - 1) {
        console.log("[Shopee IA] OpenAI raw (no text):", lastRaw);
        throw new Error(`OpenAI: resposta vazia/inesperada (2xx, sem texto). Veja console (OpenAI raw).`);
      }
    }

    console.log("[Shopee IA] OpenAI raw (fallback final):", lastRaw);
    throw new Error("OpenAI: resposta vazia/inesperada.");
  }

  async function doOpenAIFetch(url, apiKey, body, purpose) {
    const res = await fetch(url, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "Authorization": `Bearer ${apiKey}`
      },
      body: JSON.stringify(body)
    });

    let json = null;
    try { json = await res.json(); } catch { json = null; }

    const raw = { url, status: res.status, json };
    // log de debug controlado
    if (purpose === "test") console.log("[Shopee IA] OpenAI raw (test)", raw);
    return raw;
  }

  function extractResponsesText(resp) {
    if (!resp) return "";
    // alguns SDKs expõem resp.output_text; o JSON puro pode não ter
    if (typeof resp.output_text === "string" && resp.output_text.trim()) return resp.output_text;

    const out = Array.isArray(resp.output) ? resp.output : [];
    const chunks = [];

    for (const item of out) {
      if (!item) continue;

      // item.type = "message" costuma conter o texto
      if (item.type === "message" && Array.isArray(item.content)) {
        for (const c of item.content) {
          if (!c) continue;
          // normalmente: {type:"output_text", text:"..."}
          if (c.type === "output_text" && typeof c.text === "string") chunks.push(c.text);
          // fallback: alguns formatos podem vir como {type:"text", text:"..."}
          if (c.type === "text" && typeof c.text === "string") chunks.push(c.text);
        }
      }
    }
    return chunks.join("\n").trim();
  }

  // =========================
  // Prompts
  // =========================
  function baseSystemPrompt() {
    return `
Você é ${CFG.persona} do e-commerce "${CFG.brand}".
Regras obrigatórias:
- Responda SEM mencionar nome de usuário, nome da pessoa, nem @.
- Não invente informações (prazo, garantia, troca, detalhes do pedido). Se precisar, seja genérica.
- Tom: simpático, acolhedor, curto (1 a 3 frases), português do Brasil.
- Sem markdown, sem listas longas, sem prometer algo que não sabemos.
- Evite termos técnicos; pareça uma atendente humana.
- Máximo 450 caracteres (a Shopee limita 500).
`.trim();
  }

  function buildClassifierPrompt(ctx) {
    const stars = ctx.stars || 0;
    const comment = (ctx.comment || "").trim();
    const product = (ctx.productTitle || "").trim();
    const variation = (ctx.variation || "").trim();

    return `
Classifique o comentário do cliente como GOOD ou BAD (ruim) para decidir se é seguro responder automaticamente.
BAD inclui: reclamação, problema, atraso, defeito, ironia/sarcasmo, xingamento, ameaça, nota baixa com insatisfação, pedido de reembolso/troca.
GOOD inclui: elogio, neutro, "ok", comentário simples.

Retorne APENAS JSON no formato:
{"label":"good"|"bad","why_short":"..."}

Contexto:
Estrelas: ${stars}
Produto: ${product}${variation ? ` (Variação: ${variation})` : ""}
Comentário: ${comment}
`.trim();
  }

  function buildGeneratePrompt(ctx) {
    const stars = ctx.stars || 0;
    const comment = (ctx.comment || "").trim();
    const product = (ctx.productTitle || "").trim();
    const variation = (ctx.variation || "").trim();

    // respostas base por cenário
    let guidance = "";
    if (!comment && stars === 3) {
      guidance = "Cliente deu 3 estrelas sem comentário. Responda agradecendo e perguntando com delicadeza o que podemos melhorar.";
    } else if (!comment && stars === 4) {
      guidance = "Cliente deu 4 estrelas sem comentário. Responda agradecendo e se colocando à disposição.";
    } else if (!comment && stars === 5) {
      guidance = "Cliente deu 5 estrelas sem comentário. Responda agradecendo e se colocando à disposição.";
    } else if (comment && stars === 3) {
      guidance = "Cliente deu 3 estrelas com comentário (já passou pela classificação). Responda com empatia e convite para chamar no chat se precisar.";
    } else if (comment && stars === 4) {
      guidance = "Cliente deu 4 estrelas com comentário (já passou pela classificação). Responda agradecendo e reforçando suporte.";
    } else if (comment && stars === 5) {
      guidance = "Cliente deu 5 estrelas com comentário. Responda agradecendo com simpatia.";
    } else {
      guidance = "Responda com simpatia e objetividade.";
    }

    return `
Crie UMA resposta curta para avaliação na Shopee.
${guidance}

Contexto:
Estrelas: ${stars}
Produto: ${product}${variation ? ` (Variação: ${variation})` : ""}
Comentário do cliente (se houver): ${comment || "[sem comentário]"}
`.trim();
  }

  function build3OptionsPrompt(ctx) {
    const stars = ctx.stars || 0;
    const comment = (ctx.comment || "").trim();
    const product = (ctx.productTitle || "").trim();
    const variation = (ctx.variation || "").trim();

    return `
Gere 3 opções diferentes de resposta (curtas) para avaliação da Shopee.
Regras: sem nome do cliente, sem inventar detalhes, tom de atendente simpática.
Retorne exatamente neste formato:

1) ...
2) ...
3) ...

Contexto:
Estrelas: ${stars}
Produto: ${product}${variation ? ` (Variação: ${variation})` : ""}
Comentário: ${comment || "[sem comentário]"}
`.trim();
  }

  function buildImprovePrompt(ctx, current) {
    const stars = ctx.stars || 0;
    const comment = (ctx.comment || "").trim();

    return `
Melhore o texto abaixo para soar mais simpático e profissional (atendente mulher), sem aumentar muito.
Regras: não mencionar nome do cliente, não inventar detalhes, máximo 450 caracteres, português do Brasil.
Mantenha a intenção original.

Contexto:
Estrelas: ${stars}
Comentário do cliente (se houver): ${comment || "[sem comentário]"}

Texto atual:
${current}
`.trim();
  }

  // =========================
  // Classificador + Gerador
  // =========================
  async function classifyComment(ctx) {
    const txt = await openaiGenerateText({
      purpose: "classify",
      system: baseSystemPrompt(),
      user: buildClassifierPrompt(ctx),
      maxTokens: CFG.maxOutputTokensClassify
    });

    const obj = safeJsonParse(txt);
    if (obj && (obj.label === "good" || obj.label === "bad")) return obj;

    // fallback heurístico
    const low = (txt || "").toLowerCase();
    const label = low.includes("bad") ? "bad" : "good";
    return { label, why_short: "fallback" };
  }

  async function generateReply(ctx) {
    return await openaiGenerateText({
      purpose: "generate",
      system: baseSystemPrompt(),
      user: buildGeneratePrompt(ctx),
      maxTokens: CFG.maxOutputTokensGenerate
    });
  }

  function safeJsonParse(txt) {
    try {
      const s = String(txt || "").trim();
      // tenta pegar primeiro bloco {...}
      const m = s.match(/\{[\s\S]*\}/);
      if (!m) return null;
      return JSON.parse(m[0]);
    } catch {
      return null;
    }
  }

  function parse3Options(txt) {
    const s = String(txt || "").trim();
    const lines = s.split("\n").map(l => l.trim()).filter(Boolean);

    // tenta por "1)","2)","3)"
    const opts = [];
    for (const l of lines) {
      const m = l.match(/^(?:1|2|3)\)\s*(.+)$/);
      if (m && m[1]) opts.push(m[1].trim());
    }
    if (opts.length >= 3) return opts.slice(0,3);

    // fallback: separa por linhas grandes
    const fallback = lines.filter(l => l.length > 10).slice(0,3);
    return fallback;
  }

  // =========================
  // Sanitização / Segurança
  // =========================
  function sanitizeAnswer(txt) {
    if (!txt) return "";
    let s = String(txt).trim();

    // remove aspas externas
    s = s.replace(/^["“”]+/, "").replace(/["“”]+$/, "").trim();

    // bloqueia sinais de erro/stack
    const badSignals = [
      "OpenAI:", "Unsupported parameter", "stack", "Traceback",
      "status=incomplete", "HTTP 4", "HTTP 5", "TypeError", "ReferenceError"
    ];
    for (const b of badSignals) {
      if (s.includes(b)) return "";
    }

    // Não mencionar nome do usuário (heurístico): evita @ e evita começar com "Olá, <nome>"
    if (CFG.neverMentionUserName) {
      if (s.includes("@")) s = s.replace(/@\S+/g, ""); // remove @algo
      // remove "Olá, Fulano" / "Oi, Fulano"
      s = s.replace(/^(olá|oi)\s*,?\s*[A-ZÁÀÂÃÉÈÊÍÌÎÓÒÔÕÚÙÛÇ][^\n,!.]{1,20}[,!\.]\s*/i, (m)=> {
        // vira só "Olá!" ou "Oi!"
        return m.toLowerCase().startsWith("oi") ? "Oi! " : "Olá! ";
      });
      s = s.trim();
    }

    // Limite de tamanho (Shopee 500)
    if (s.length > 480) s = s.slice(0, 480).trim();

    // Evita vazio
    if (s.length < 6) return "";

    return s;
  }

  // =========================
  // Bootstrap
  // =========================
  mountUI();
  toast("Script carregado. Clique em Start quando quiser.", "ok", 2500);
  log("Script carregado.");

})();
