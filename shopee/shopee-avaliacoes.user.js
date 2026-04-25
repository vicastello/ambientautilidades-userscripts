// ==UserScript==
// @name         Shopee Avaliações IA (OpenAI) — Start/Stop + Pausa Ruins + Manual 3 Opções/Melhorar
// @namespace    https://ambientautilidades.com.br/
// @version      3.1.0
// @description  Auto-responde avaliações da Shopee com IA (OpenAI Responses API). Start/Stop, delay antes de enviar, pausa em comentários ruins, e botões no modal para gerar 3 opções/melhorar resposta (manual).
// @match        https://seller.shopee.com.br/portal/settings/shop/rating*
// @run-at       document-idle
// @grant        none
// ==/UserScript==

(() => {
  "use strict";

  if (!location.href.startsWith("https://seller.shopee.com.br/portal/settings/shop/rating")) return;

  // =========================
  // Config (persistência)
  // =========================
  const LS_KEY = "shopee_ia_openai_config_v3";
  const DEFAULT_CFG = {
    openaiApiKey: "",
    apiBase: "https://api.openai.com/v1",
    model: "gpt-4o-mini",

    reasoningEffort: "low",
    maxOutputTokensClassify: 200,
    maxOutputTokensGenerate: 260,
    maxOutputTokensImprove: 260,
    maxOutputTokens3Options: 360,

    autoSend: true,
    sendDelayMs: 6000,
    betweenActionsMs: 1200,
    scanIntervalMs: 1500,
    autoNextPage: false,

    pauseOnBad: true,

    autoReply5: true,
    autoReply4NoComment: true,
    autoReply3NoComment: true,

    classifyStars: [4, 3, 2, 1],

    neverMentionUserName: true,

    persona: "atendente mulher, simpática, objetiva e profissional",
    brand: "Ambienta Utilidades",
    maxEmojis: 2,
    sizeGoal: "curta" // curta, média, completa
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
  // Estado
  // =========================
  const STATE = {
    running: false,
    stopping: false,
    busy: false,
    processedIds: new Set(),
    processedCount: 0,
    consecutiveProcessedScans: 0,
    lastManualClick: false,
    lastAutoOpen: false,
    lastContext: null,
    lastNextPageAt: 0,
  };

  // =========================
  // Logger + Toasts
  // =========================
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
    .shopee-ia-title{ display:flex; flex-direction:column; gap:2px; min-width:0; }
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
    .sh-ia-settings-header h2{ margin:0; font-size: 14px; letter-spacing:.2px; }
    .sh-ia-settings-content{ padding: 14px 16px 16px; }
    .sh-ia-grid{ display:grid; grid-template-columns: 1fr 1fr; gap: 12px; }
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
  // UI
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
            <small><span id="shopee-ia-delay">${Math.round(CFG.sendDelayMs / 1000)}s</span></small>
          </div>
        </div>
        <div class="shopee-ia-status" id="shopee-ia-status">Pronto. Clique em Start quando quiser.</div>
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
              <div class="sh-ia-help">Salva só no seu navegador (localStorage).</div>
            </div>

            <div class="sh-ia-field">
              <label>API Base (Responses)</label>
              <input id="cfg-api-base" type="text" value="${escapeHtml(CFG.apiBase)}"/>
              <div class="sh-ia-help">Use <b>https://api.openai.com/v1</b>.</div>
            </div>

            <div class="sh-ia-field">
              <label>Tom / Persona</label>
              <input id="cfg-persona" type="text" value="${escapeHtml(CFG.persona)}"/>
              <div class="sh-ia-help">Ex: atendente mulher, simpática, profissional.</div>
            </div>

            <div class="sh-ia-field">
              <label>Tamanho da Mensagem</label>
              <select id="cfg-size">
                <option value="curta" ${CFG.sizeGoal === "curta" ? "selected" : ""}>Curta (1 frase)</option>
                <option value="média" ${CFG.sizeGoal === "média" ? "selected" : ""}>Média (2-3 frases)</option>
                <option value="completa" ${CFG.sizeGoal === "completa" ? "selected" : ""}>Completa (detalhada)</option>
              </select>
            </div>

            <div class="sh-ia-field">
              <label>Limite de Emojis</label>
              <input id="cfg-emojis" type="number" min="0" max="10" value="${CFG.maxEmojis || 0}"/>
            </div>

            <div class="sh-ia-field">
              <label>Modelo</label>
              <select id="cfg-model">
                ${["gpt-4o-mini", "gpt-3.5-turbo"].map(m => `<option value="${m}" ${CFG.model === m ? "selected" : ""}>${m}</option>`).join("")}
              </select>
            </div>

            <div class="sh-ia-field">
              <label>Reasoning effort</label>
              <select id="cfg-effort">
                ${["low", "medium", "high"].map(e => `<option value="${e}" ${CFG.reasoningEffort === e ? "selected" : ""}>${e}</option>`).join("")}
              </select>
            </div>

            <div class="sh-ia-field">
              <label>Auto-enviar</label>
              <select id="cfg-auto-send">
                <option value="true" ${CFG.autoSend ? "selected" : ""}>Sim</option>
                <option value="false" ${!CFG.autoSend ? "selected" : ""}>Não (só preencher)</option>
              </select>
            </div>

            <div class="sh-ia-field">
              <label>Delay antes de Enviar (ms)</label>
              <input id="cfg-send-delay" type="number" min="0" step="250" value="${CFG.sendDelayMs}"/>
            </div>

            <div class="sh-ia-field">
              <label>Pausar ao detectar comentário ruim</label>
              <select id="cfg-pause-bad">
                <option value="true" ${CFG.pauseOnBad ? "selected" : ""}>Sim</option>
                <option value="false" ${!CFG.pauseOnBad ? "selected" : ""}>Não</option>
              </select>
            </div>

            <div class="sh-ia-field">
              <label>Auto próxima página</label>
              <select id="cfg-next-page">
                <option value="true" ${CFG.autoNextPage ? "selected" : ""}>Sim</option>
                <option value="false" ${!CFG.autoNextPage ? "selected" : ""}>Não</option>
              </select>
            </div>

            <div class="sh-ia-field">
              <label>Intervalo entre ações (ms)</label>
              <input id="cfg-between" type="number" min="200" step="100" value="${CFG.betweenActionsMs}"/>
            </div>

            <div class="sh-ia-field">
              <label>Intervalo do loop (ms)</label>
              <input id="cfg-scan" type="number" min="500" step="100" value="${CFG.scanIntervalMs}"/>
            </div>
          </div>

          <div class="sh-ia-help" style="margin-top:12px;">
            <b>Regras:</b> 3⭐ sem comentário → auto • 4/3 com comentário → IA classifica bom/ruim • 1/2 com comentário → pula • 4/5 nunca pedem desculpas (forçado).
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

    document.getElementById("shopee-ia-start").addEventListener("click", startLoop);
    document.getElementById("shopee-ia-stop").addEventListener("click", stopLoop);
    document.getElementById("shopee-ia-settings-btn").addEventListener("click", openSettings);

    document.getElementById("shopee-ia-settings-close").addEventListener("click", closeSettings);
    mask.addEventListener("click", (e) => { if (e.target === mask) closeSettings(); });

    document.getElementById("shopee-ia-save").addEventListener("click", () => applySettings(false));
    document.getElementById("shopee-ia-save-close").addEventListener("click", () => applySettings(true));
    document.getElementById("shopee-ia-reset").addEventListener("click", () => {
      if (STATE.running) { toast("Pare o loop antes de resetar.", "warn"); return; }
      CFG = { ...DEFAULT_CFG };
      saveCfg(CFG);
      toast("Config resetada. Recarregue a página.", "ok");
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
        if ((txt || "").trim().toUpperCase().includes("OK")) toast("API OK ✅", "ok");
        else { toast("API respondeu diferente (veja console).", "warn"); console.log("[Shopee IA] Test API:", txt); }
      } catch (err) {
        toast(String(err?.message || err), "bad", 6500);
      }
    });

    // Captura clique manual em "Responder"
    document.addEventListener("click", (e) => {
      const btn = e.target?.closest?.("button");
      if (!btn) return;
      if ((btn.innerText || "").trim() === "Responder") {
        STATE.lastManualClick = true;
        STATE.lastAutoOpen = false;

        const card = btn.closest("div");
        const ctx = card ? extractCardContext(card) : null;
        STATE.lastContext = ctx;
      }
    }, true);

    observeShopeeModal();
  }

  function uiSetStatus(msg) {
    const el = document.getElementById("shopee-ia-status");
    if (!el) return;
    el.textContent = msg;
  }

  function openSettings() {
    const mask = document.getElementById("shopee-ia-settings-mask");
    if (mask) mask.style.display = "flex";
  }
  function closeSettings() {
    const mask = document.getElementById("shopee-ia-settings-mask");
    if (mask) mask.style.display = "none";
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

    const persona = document.getElementById("cfg-persona").value.trim();
    const sizeGoal = document.getElementById("cfg-size").value;
    const maxEmojis = clampInt(document.getElementById("cfg-emojis").value, 0, 20, 2);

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

    CFG.persona = persona || DEFAULT_CFG.persona;
    CFG.sizeGoal = sizeGoal;
    CFG.maxEmojis = maxEmojis;

    saveCfg(CFG);

    const d = document.getElementById("shopee-ia-delay");
    if (d) d.textContent = `${Math.round(CFG.sendDelayMs / 1000)}s`;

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
  // Helpers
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
  // Extract do card (⭐ + comentário “lg” etc)
  // =========================
  function extractCardContext(cardRoot) {
    if (!cardRoot) return { orderId: "", stars: 0, productTitle: "", variation: "", comment: "" };
    try {
      // 1. Order ID
      // Procura texto "ID do pedido" e pega o que vem depois
      let orderId = "";
      const idNode = Array.from(cardRoot.querySelectorAll("span, div")).find(el => el.innerText.includes("ID do pedido"));
      if (idNode) {
        const text = idNode.innerText || idNode.textContent || "";
        const m = text.match(/ID do pedido\s+([A-Z0-9]+)/i);
        if (m) orderId = m[1].trim();
        // Fallback para IDs longos numéricos/alfanuméricos se o match falhar
        if (!orderId) {
          const m2 = text.match(/[A-Z0-9]{10,20}/);
          if (m2) orderId = m2[0];
        }
      }

      // 2. Product Title
      // Geralmente é o primeiro link ou o div com font-medium na área de produto (coluna 1)
      const productTitleEl = cardRoot.querySelector("div.font-medium.break-all") || cardRoot.querySelector("a[href*='product']");
      const productTitle = (productTitleEl?.innerText || "").trim();

      // 3. Variation
      let variation = "";
      const variationNode = Array.from(cardRoot.querySelectorAll("*")).find(el => (el.innerText || "").includes("Variação:"));
      if (variationNode) {
        variation = variationNode.innerText.replace(/Variação:\s*/i, "").trim();
      }

      // 4. ⭐⭐⭐⭐⭐
      const rate = cardRoot.querySelector(".eds-react-rate") || cardRoot.querySelector("[class*='rating']");
      let stars = 0;
      if (rate) {
        const starNodes = Array.from(rate.querySelectorAll(".eds-react-rate-star"));
        if (starNodes.length > 0) {
          let sumPct = 0;
          for (const star of starNodes) {
            const front = star.querySelector(".eds-react-rate-star__front") || star.querySelector("[class*='front']");
            const st = front?.getAttribute("style") || "";
            const m = st.match(/width:\s*([0-9.]+)%/i);
            const pct = m ? Number(m[1]) : 0;
            sumPct += pct;
          }
          stars = Math.max(0, Math.min(5, Math.round(sumPct / 100)));
        }
      }

      // 5. Comentário
      let comment = "";
      const commentEl = cardRoot.querySelector("div.break-all.whitespace-pre-wrap") || cardRoot.querySelector("div[style*='white-space: pre-wrap']");
      if (commentEl) comment = extractCommentText(commentEl);

      return { orderId, stars, productTitle, variation, comment };
    } catch (e) {
      console.error("Erro extraindo contexto:", e);
      return { orderId: "", stars: 0, productTitle: "", variation: "", comment: "" };
    }
  }

  function extractCommentText(el) {
    // 1) tenta texto “visível” (sem aria-hidden)
    const visible = cleanVisibleText(el);
    if (visible) return visible;

    // 2) fallback: textContent (às vezes o “lg” está só em span aria-hidden)
    let raw = (el.textContent || "").trim();
    if (!raw) return "";

    // remove marcadores comuns do truncamento
    raw = raw.replace(/\.\.\.\s*/g, " ");
    raw = raw.replace(/\bMais\b/gi, " ");
    raw = raw.replace(/\s+/g, " ").trim();

    // se sobrar muito curto, ainda vale (ex: "lg")
    return raw.slice(0, 240).trim();
  }

  function cleanVisibleText(el) {
    try {
      const clone = el.cloneNode(true);
      // Remove elementos explicitamente escondidos (Shopee usa aria-hidden e visibility: hidden para 'lg')
      clone.querySelectorAll?.('[aria-hidden="true"], [style*="visibility: hidden"], [style*="display: none"]').forEach(n => n.remove());

      let txt = (clone.innerText || "").replace(/\s+\n/g, "\n").trim();

      // Se innerText falhar em esconder algo que contentContent pega:
      if (!txt || txt === "lg") {
        // Se o resultado for só "lg" ou vazio, verificamos se há algum nó de texto legítimo
        txt = Array.from(clone.childNodes)
          .filter(n => n.nodeType === Node.TEXT_NODE)
          .map(n => n.textContent.trim())
          .join(" ")
          .trim();
      }

      // Filtros finais de ruído
      if (!txt || txt.toLowerCase() === "mais" || txt.toLowerCase() === "lg") return "";
      return txt;
    } catch {
      return (el?.innerText || "").trim().replace(/^lg$/i, "");
    }
  }

  function closestWithAllClasses(el, classes, maxDepth = 10) {
    let cur = el;
    for (let i = 0; i <= maxDepth && cur; i++) {
      const cls = cur.classList;
      if (cls && classes.every(c => cls.contains(c))) return cur;
      cur = cur?.parentElement;
    }
    return null;
  }

  // =========================
  // Encontrar cards "Responder"
  // =========================
  function findReplyableCards() {
    // Nova estratégia: encontrar os containers de card primeiro.
    // O seletor div.border-solid.rounded é o container EDS padrão para cada review.
    const containers = Array.from(document.querySelectorAll('div.border-solid.border-\\[1px\\].border-\\[\\#e8e8e8\\].rounded'));

    // Se não achar nada pelo seletor específico, tenta um fallback mais genérico que contenha "ID do pedido"
    let cardContainers = containers;
    if (!cardContainers.length) {
      cardContainers = Array.from(document.querySelectorAll("div")).filter(el => {
        // Deve ter o texto ID do pedido e o botão Responder dentro
        return el.innerText.includes("ID do pedido") && Array.from(el.querySelectorAll("button")).some(b => b.innerText.includes("Responder"));
      });
    }

    const cards = cardContainers.map((root, idx) => {
      // Tenta extrair ID do pedido para servir de chave única
      const ctx = extractCardContext(root);
      const orderId = ctx.orderId || `pseudo-${idx}-${Date.now()}`;

      const responderBtn = Array.from(root.querySelectorAll("button")).find(b => (b.innerText || "").trim() === "Responder" && !b.disabled);

      if (!responderBtn) return null;

      return { orderId, root, responderBtn };
    }).filter(Boolean);

    // Remove duplicados de OrderId (raro mas possível se o seletor capturar containers aninhados)
    const map = new Map();
    for (const c of cards) {
      if (!map.has(c.orderId)) map.set(c.orderId, c);
    }
    return Array.from(map.values());
  }

  const NEXT_PAGE_COOLDOWN_MS = 4000;

  function findNextPageButton() {
    const candidates = Array.from(document.querySelectorAll("button, a"));

    return candidates.find(btn => {
      const text = (btn.innerText || "").trim().toLowerCase();
      const aria = (btn.getAttribute("aria-label") || "").trim().toLowerCase();
      if (btn.disabled || btn.getAttribute("aria-disabled") === "true") return false;

      if (aria.includes("próximo") || aria.includes("próxima") || aria.includes("next")) return true;
      if (["próximo", "próxima", "next", "next page"].includes(text)) return true;
      return false;
    }) || null;
  }

  async function maybeGoToNextPage(reason = "") {
    if (!CFG.autoNextPage) return false;

    const now = Date.now();
    if (now - STATE.lastNextPageAt < NEXT_PAGE_COOLDOWN_MS) return false;

    const btn = findNextPageButton();
    if (!btn) {
      log(`Auto-próxima página ligada, mas não achei botão (${reason || "motivo desconhecido"}).`);
      return false;
    }

    STATE.lastNextPageAt = now;
    STATE.processedIds.clear();
    STATE.busy = false;
    STATE.lastManualClick = false;
    STATE.lastAutoOpen = false;

    btn.click();
    toast("Indo para a próxima página…", "info", 2600);
    await sleep(CFG.betweenActionsMs + 400);
    return true;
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
        // Se tick terminou sem erro, resetamos contador de erros se tivéssemos um
      } catch (err) {
        // Em vez de abortar o loop todo, logamos o erro e continuamos para a próxima tentativa
        const errMsg = String(err?.message || err);
        log(`Erro no processamento (tentarei novamente): ${errMsg}`);
        toast(`Erro em uma avaliação: ${errMsg.slice(0, 50)}...`, "bad", 5000);

        // Pequena pausa extra em caso de erro para não inundar em loop infinito de erro
        await sleep(3000);
      }
      await sleep(CFG.scanIntervalMs);
    }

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
  // Tick (1 por vez)
  // =========================
  async function tick() {
    if (!STATE.running || STATE.stopping) return;
    if (STATE.busy) return;

    const cards = findReplyableCards();
    if (!cards.length) {
      log("Nenhuma avaliação com 'Responder' encontrada nesta página.");
      await maybeGoToNextPage("nenhuma avaliação para responder");
      return;
    }

    const next = cards.find(c => !STATE.processedIds.has(c.orderId));
    if (!next) {
      STATE.consecutiveProcessedScans++;

      if (STATE.consecutiveProcessedScans % 5 === 0) {
        log(`Aguardando Shopee esconder ${cards.length} cards já respondidos...`);
      }

      // Se ficar muito tempo preso na mesma página com cards que deveriam sumir
      if (STATE.consecutiveProcessedScans > 30) {
        log("Preso há muito tempo nos mesmos cards. Tentando recarregar a página...");
        toast("Recarregando para atualizar lista...", "info");
        location.reload();
        return;
      }

      await maybeGoToNextPage("página já processada");
      return;
    }

    STATE.consecutiveProcessedScans = 0;

    STATE.busy = true;
    try {
      const ctx = extractCardContext(next.root);
      if (!ctx.orderId) {
        STATE.processedIds.add(next.orderId);
        return;
      }

      const hasComment = !!(ctx.comment || "").trim();
      const stars = ctx.stars || 0;

      // segurança adicional: se stars vier 0, não inventa: pula.
      if (stars === 0) {
        log(`Não consegui ler as estrelas para o pedido ${ctx.orderId || "desconhecido"}. Pulando por segurança.`);
        STATE.processedIds.add(next.orderId);
        return;
      }

      // Regras sem comentário
      if (!hasComment) {
        if (stars === 3 && !CFG.autoReply3NoComment) { STATE.processedIds.add(ctx.orderId); return; }
        if (stars === 4 && !CFG.autoReply4NoComment) { STATE.processedIds.add(ctx.orderId); return; }
        if (stars === 5 && !CFG.autoReply5) { STATE.processedIds.add(ctx.orderId); return; }
      }

      // Classificação só quando há comentário e estrelas estão no grupo
      let mustClassify = hasComment && CFG.classifyStars.includes(stars);
      if (stars === 5) mustClassify = false;

      if (mustClassify) {
        const verdict = await classifyComment(ctx);
        if (verdict.label === "bad") {
          toast(`Comentário RUIM detectado (${stars}⭐). Pulando avaliação.`, "bad", 5000);
          STATE.processedIds.add(ctx.orderId);
          return;
        }
      }

      // 1⭐/2⭐ com comentário: pula
      if (stars <= 2 && hasComment) {
        toast(`Avaliação ${stars}⭐ com comentário — ignorando automaticamente.`, "warn", 5000);
        STATE.processedIds.add(ctx.orderId);
        return;
      }

      // Gerar + validar por estrela
      let answer = await generateReply(ctx);
      answer = await enforceStarTone(ctx, answer); // <- FIX principal

      const safeAnswer = sanitizeAnswerWithContext(ctx, answer);
      if (!safeAnswer) {
        toast("IA retornou resposta inválida/arriscada. Pulando.", "bad", 5000);
        console.log("[Shopee IA] Resposta bruta:", answer, "CTX:", ctx);
        STATE.processedIds.add(ctx.orderId);
        return;
      }

      // Inserir Texto + Abrir modal (AUTO)
      // VERIFICAÇÃO DE SINCRONIA: O card pode ter mudado durante a geração do prompt
      const syncCheck = extractCardContext(next.root);
      if (syncCheck.orderId !== ctx.orderId) {
        throw new Error(`Conflito de contexto! O card mudou durante a geração (esperava ${ctx.orderId}, achei ${syncCheck.orderId}).`);
      }

      STATE.lastManualClick = false;
      STATE.lastAutoOpen = true;
      STATE.lastContext = ctx;

      next.responderBtn.click();
      await sleep(CFG.betweenActionsMs);

      const modal = await waitFor(() => findShopeeReplyModal(), { timeout: 12000 });
      if (!modal) throw new Error("Não achei o modal de Responder a tempo.");

      const textarea = modal.querySelector('textarea[name="comment"]');
      if (!textarea) throw new Error("Modal aberto, mas não achei o textarea.");

      setTextareaValue(textarea, safeAnswer);

      toast(`Resposta gerada (${stars}⭐). ${CFG.autoSend ? "Vou enviar após delay…" : "Preenchido (sem enviar)."} `, "ok", 3500);

      if (CFG.autoSend) {
        await sleep(CFG.sendDelayMs);
        if (STATE.stopping) return;

        const sendBtn = Array.from(modal.querySelectorAll("button"))
          .find(b => {
            const txt = (b.innerText || b.textContent || "").toLowerCase();
            // Botão primário geralmente tem classes específicas no EDS ou é submit
            // Mas o texto "Enviar" é o mais confiável no contexto BR
            return txt.includes("enviar") && !b.disabled;
          });
        if (!sendBtn) throw new Error("Não achei o botão Enviar no modal.");
        sendBtn.click();

        await waitFor(() => !findShopeeReplyModal(), { timeout: 12000, interval: 250 });
        await sleep(CFG.betweenActionsMs);
        toast("Enviado ✅", "ok", 2500);
      }

      STATE.processedIds.add(ctx.orderId);
      log(`OK: ${ctx.orderId} (${stars}⭐) — comentário: "${(ctx.comment || "").slice(0, 40)}"`);
    } finally {
      STATE.busy = false;
    }
  }

  // =========================
  // Modal Shopee: inject manual tools
  // =========================
  function observeShopeeModal() {
    const mo = new MutationObserver(() => {
      const modal = findShopeeReplyModal();
      if (!modal) return;
      if (modal.querySelector(".shopee-ia-modalbar")) return;
      if (!STATE.lastManualClick) return;
      injectManualTools(modal);
    });
    mo.observe(document.body, { childList: true, subtree: true });
  }

  function findShopeeReplyModal() {
    const containers = Array.from(document.querySelectorAll(".eds-react-modal__container"));
    for (const c of containers) {
      const title = c.querySelector(".eds-react-modal__title");
      if (title && (title.innerText || "").trim() === "Responder") return c;
    }
    return null;
  }

  function extractContextFromModal(modal) {
    try {
      // Extrai estrelas do modal
      let stars = 0;
      const rateEl = modal.querySelector(".eds-react-rate");
      if (rateEl) {
        const starNodes = Array.from(rateEl.querySelectorAll(".eds-react-rate-star"));
        if (starNodes.length > 0) {
          let sumPct = 0;
          for (const star of starNodes) {
            const front = star.querySelector(".eds-react-rate-star__front");
            const st = front?.getAttribute("style") || "";
            const m = st.match(/width:\s*([0-9.]+)%/i);
            const pct = m ? Number(m[1]) : 0;
            sumPct += pct;
          }
          stars = Math.max(0, Math.min(5, Math.round(sumPct / 100)));
        }
      }

      // Extrai comentário do modal
      let comment = "";
      const commentEls = Array.from(modal.querySelectorAll("div, p, span")).filter(el => {
        const txt = (el.innerText || "").trim();
        return txt.length > 20 && txt.length < 500 && !txt.includes("Responder") && !txt.includes("Cancelar");
      });
      if (commentEls.length > 0) {
        comment = commentEls[0].innerText.trim();
      }

      // Tenta extrair título do produto
      let productTitle = "";
      const titleCandidates = Array.from(modal.querySelectorAll("div.font-medium, a[href*='product']"));
      if (titleCandidates.length > 0) {
        productTitle = (titleCandidates[0].innerText || "").trim();
      }

      return { stars, comment, productTitle, variation: "", orderId: "" };
    } catch (e) {
      console.error("Erro extraindo contexto do modal:", e);
      return { stars: 5, comment: "", productTitle: "", variation: "", orderId: "" };
    }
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

        // Extrai contexto fresco do modal
        const ctx = extractContextFromModal(modal);
        log("Contexto extraído do modal para 3 opções:", ctx);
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
        optionsWrap.style.display = "flex";
        optionsWrap.appendChild(hint);

        for (const o0 of opts.slice(0, 3)) {
          const o = sanitizeAnswerWithContext(ctx, o0) || o0;
          const optEl = document.createElement("div");
          optEl.className = "shopee-ia-option";
          optEl.textContent = o;
          optEl.addEventListener("click", () => setTextareaValue(textarea, o));
          optionsWrap.appendChild(optEl);
        }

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

        // Extrai contexto fresco do modal
        const ctx = extractContextFromModal(modal);
        log("Contexto extraído do modal para melhorar:", ctx);
        toast("Melhorando sua resposta…", "info", 2500);

        const txt = await openaiGenerateText({
          purpose: "manual_improve",
          system: baseSystemPrompt(),
          user: buildImprovePrompt(ctx, current),
          maxTokens: CFG.maxOutputTokensImprove
        });

        const improved = await enforceStarTone(ctx, txt);
        const finalTxt = sanitizeAnswerWithContext(ctx, improved);

        if (!finalTxt) {
          toast("A melhoria veio inválida/arriscada (não inseri). Veja console.", "bad", 8000);
          console.log("[Shopee IA] improve bruto:", txt);
          return;
        }

        setTextareaValue(textarea, finalTxt);
        toast("Melhoria aplicada ✅", "ok", 2500);
      } catch (err) {
        toast(String(err?.message || err), "bad", 8000);
      }
    });

    bar.appendChild(btn3);
    bar.appendChild(btnImprove);

    textarea.parentElement?.appendChild(bar);
    textarea.parentElement?.appendChild(optionsWrap);
  }

  function setTextareaValue(textarea, value) {
    const v = String(value || "").trim();
    if (!v) return;

    // Força o valor via setter nativo para que o React detecte a mudança
    try {
      const nativeValueSetter = Object.getOwnPropertyDescriptor(window.HTMLTextAreaElement.prototype, "value").set;
      nativeValueSetter.call(textarea, v);
    } catch (e) {
      textarea.value = v;
    }

    textarea.dispatchEvent(new Event("input", { bubbles: true }));
    textarea.dispatchEvent(new Event("change", { bubbles: true }));
    textarea.dispatchEvent(new Event("blur", { bubbles: true }));
  }

  // =========================
  // OpenAI — Responses API only
  // =========================
  async function openaiGenerateText({ purpose, system, user, maxTokens }) {
    const apiKey = CFG.openaiApiKey;
    if (!apiKey) throw new Error("OpenAI API Key ausente.");

    const url = `${CFG.apiBase.replace(/\/$/, "")}/responses`;
    const input = [
      { role: "developer", content: system },
      { role: "user", content: user }
    ];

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
        reasoning: { effort: CFG.reasoningEffort }
      };

      if (a.shrink) {
        body.input = [
          { role: "developer", content: system },
          { role: "user", content: user.slice(0, 900) }
        ];
      }

      let raw = await doOpenAIFetch(url, apiKey, body, purpose);
      lastRaw = raw;

      if (raw.status === 400 && raw.json?.error?.message?.toLowerCase?.().includes("reasoning")) {
        const body2 = { ...body };
        delete body2.reasoning;
        raw = await doOpenAIFetch(url, apiKey, body2, purpose + "_noreasoning");
        lastRaw = raw;
      }

      if (raw.status < 200 || raw.status >= 300) {
        const msg = raw.json?.error?.message || `HTTP ${raw.status}`;
        if (i === attempts.length - 1) {
          console.log("[Shopee IA] OpenAI raw (fail):", raw);
          throw new Error(`OpenAI: ${msg}`);
        }
        continue;
      }

      const resp = raw.json;
      const text = extractResponsesText(resp);
      if (text && text.trim()) return text.trim();

      const st = resp?.status;
      console.warn("[Shopee IA] OpenAI 2xx sem texto (status=" + st + "). Retentando…", resp);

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
    if (purpose === "test") console.log("[Shopee IA] OpenAI raw (test)", raw);
    return raw;
  }

  function extractResponsesText(resp) {
    if (!resp) return "";
    if (typeof resp.output_text === "string" && resp.output_text.trim()) return resp.output_text;

    const out = Array.isArray(resp.output) ? resp.output : [];
    const chunks = [];

    for (const item of out) {
      if (!item) continue;
      if (item.type === "message" && Array.isArray(item.content)) {
        for (const c of item.content) {
          if (!c) continue;
          if (c.type === "output_text" && typeof c.text === "string") chunks.push(c.text);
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
    const sizeDesc =
      CFG.sizeGoal === "curta" ? "MUITO CURTO (máximo 1 frase objetiva)." :
        CFG.sizeGoal === "média" ? "CURTO (2 a 3 frases simpáticas)." :
          "COMPLETO e detalhado (porém sem enrolação).";

    return `
Você é ${CFG.persona} do e-commerce "${CFG.brand}".

Regras obrigatórias:
- NUNCA mencione nome de usuário, nome da pessoa, nem @.
- Não invente informações (prazo, garantia, troca, detalhes do pedido). Se precisar, seja genérica.
- Tamanho: ${sizeDesc}
- Emojis: Use no máximo ${CFG.maxEmojis || 0} emojis por resposta. Se o limite for 0, não use nenhum.
- Produto: Se mencionar o produto, use apenas o nome comum/curto (ex: "fruteira" em vez de "Fruteira de Chão 4 Andares").
- Tom: ${CFG.persona}, português do Brasil.
- Sem markdown, sem listas longas.
- Máximo 450 caracteres.
`.trim();
  }

  function buildClassifierPrompt(ctx) {
    return `
Classifique o comentário do cliente como GOOD ou BAD para decidir se é seguro responder automaticamente.
BAD inclui: reclamação, defeito, atraso, ironia, xingamento, ameaça, pedido de reembolso/troca, insatisfação.
GOOD inclui: elogio, neutro, curto ("ok", "bom", "legal", "top"), sem queixa.

Retorne APENAS JSON:
{"label":"good"|"bad","why_short":"..."}

Estrelas: ${ctx.stars}
Comentário: ${(ctx.comment || "").trim()}
`.trim();
  }

  function buildGeneratePrompt(ctx) {
    const stars = ctx.stars || 0;
    const comment = (ctx.comment || "").trim();

    const caseDesc =
      stars === 5 ? "Avaliação 5 estrelas. Resposta deve ser de agradecimento e disponibilidade." :
        stars === 4 ? "Avaliação 4 estrelas. Resposta deve agradecer e se colocar à disposição." :
          stars === 3 ? "Avaliação 3 estrelas. Resposta deve agradecer e, se não houver queixa, perguntar com delicadeza o que melhorar." :
            "Avaliação geral.";

    const noApologyRule = (stars >= 4 || (!comment && stars === 3))
      ? "PROIBIDO pedir desculpas (não use 'sinto muito', 'desculpe', 'não foi satisfatória')."
      : "Peça desculpas SOMENTE se o comentário indicar problema real (senão, evite).";

    return `
Crie UMA resposta curta para avaliação na Shopee.
Mencione o produto pelo nome comum (ex: "fruteira") de forma natural se fizer sentido.

${caseDesc}
${noApologyRule}

Se o comentário for curto e positivo (ex: "lg", "legal", "top"), trate como elogio.
Se não houver comentário, trate como avaliação positiva.

Produto: ${ctx.productTitle || "[não identificado]"}
Estrelas: ${stars}
Comentário: ${comment || "[sem comentário]"}
`.trim();
  }

  function buildRewritePositivePrompt(ctx, badText) {
    return `
Reescreva a resposta abaixo para ficar adequada ao caso.

Regras:
- É uma avaliação de ${ctx.stars} estrelas e NÃO há reclamação.
- Portanto: agradeça e se coloque à disposição.
- PROIBIDO pedir desculpas e PROIBIDO sugerir que a experiência foi ruim.
- 1 a 3 frases, até 450 caracteres, PT-BR.

Texto a reescrever:
${badText}
`.trim();
  }

  function build3OptionsPrompt(ctx) {
    return `
Gere 3 opções diferentes de resposta curtas para avaliação da Shopee.
Regras: sem nome do cliente, sem inventar detalhes, tom de atendente simpática, e sem pedir desculpas se ${ctx.stars}⭐ e sem reclamação.
Mencione o produto pelo nome comum (ex: "fruteira") se fizer sentido.

Formato EXATO:
1) ...
2) ...
3) ...

Produto: ${ctx.productTitle || "[não identificado]"}
Estrelas: ${ctx.stars}
Comentário: ${(ctx.comment || "").trim() || "[sem comentário]"}
`.trim();
  }

  function buildImprovePrompt(ctx, current) {
    return `
Melhore o texto abaixo para soar mais simpático e profissional (atendente mulher), sem aumentar muito.
Regras: não mencionar nome do cliente, não inventar detalhes, máximo 450 caracteres.
Se ${ctx.stars}⭐ e não há reclamação, não peça desculpas.
Foque no produto: ${ctx.productTitle || "[não identificado]"} (use apenas nome comum na resposta).

Estrelas: ${ctx.stars}
Comentário: ${(ctx.comment || "").trim() || "[sem comentário]"}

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

    const low = (txt || "").toLowerCase();
    return { label: low.includes("bad") ? "bad" : "good", why_short: "fallback" };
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
      const m = s.match(/\{[\s\S]*\}/);
      if (!m) return null;
      return JSON.parse(m[0]);
    } catch { return null; }
  }

  function parse3Options(txt) {
    const s = String(txt || "").trim();
    const lines = s.split("\n").map(l => l.trim()).filter(Boolean);
    const opts = [];
    for (const l of lines) {
      const m = l.match(/^(?:1|2|3)\)\s*(.+)$/);
      if (m && m[1]) opts.push(m[1].trim());
    }
    if (opts.length >= 3) return opts.slice(0, 3);
    return lines.filter(l => l.length > 10).slice(0, 3);
  }

  // =========================
  // Enforce por estrelas (FIX)
  // =========================
  const APOLOGY_RE = /\b(sinto muito|desculp|não (tenha sido|foi) satisfat|lamento|peço desculp)\b/i;
  const BAD_ASSUMPTION_RE = /\b(experi[eê]ncia .*ruim|não tenha gostado|não ficou satisfeit)\b/i;

  function safeTemplate(ctx) {
    const stars = ctx.stars || 5;
    const hasComment = !!(ctx.comment || "").trim();

    if (stars === 5) {
      return "Muito obrigada pela avaliação! 😊 Fico feliz que tenha gostado. Se precisar de algo, é só me chamar no chat da Shopee.";
    }
    if (stars === 4 && !hasComment) {
      return "Obrigada pela avaliação! 😊 Se tiver alguma sugestão pra gente melhorar ainda mais, me conta. Estou à disposição no chat da Shopee.";
    }
    if (stars === 4) {
      return "Obrigada pelo feedback! 😊 Fico feliz que tenha gostado. Qualquer coisa, estou à disposição no chat da Shopee.";
    }
    if (stars === 3 && !hasComment) {
      return "Obrigada pela avaliação! 😊 Se puder me dizer o que podemos melhorar, vou adorar entender e ajudar. É só me chamar no chat da Shopee.";
    }
    return "Obrigada pelo feedback! 😊 Se quiser me contar um pouco mais, estou à disposição no chat da Shopee.";
  }

  async function enforceStarTone(ctx, answer) {
    const stars = ctx.stars || 0;
    const comment = (ctx.comment || "").trim();

    // Caso “lg / legal / top” em 4⭐/5⭐: nunca pode ter desculpa
    const noComplaint = !comment || isLikelyPositiveShort(comment);

    const mustBePositive = (stars >= 4) || (stars === 3 && noComplaint);

    if (!mustBePositive) return answer;

    // se vier pedindo desculpas/assumindo ruim → reescreve
    const a = String(answer || "").trim();
    if (APOLOGY_RE.test(a) || BAD_ASSUMPTION_RE.test(a)) {
      try {
        const rewritten = await openaiGenerateText({
          purpose: "rewrite_positive",
          system: baseSystemPrompt(),
          user: buildRewritePositivePrompt(ctx, a),
          maxTokens: 200
        });
        const r = String(rewritten || "").trim();
        // se ainda estiver errado, template
        if (APOLOGY_RE.test(r) || BAD_ASSUMPTION_RE.test(r)) return safeTemplate(ctx);
        return r;
      } catch {
        return safeTemplate(ctx);
      }
    }

    return answer;
  }

  function isLikelyPositiveShort(c) {
    const t = c.toLowerCase().trim();
    if (t.length <= 4 && /^[a-z0-9]+$/.test(t)) return true; // "lg", "top"
    return ["legal", "top", "ótimo", "otimo", "bom", "amei", "show", "perfeito", "ok"].some(w => t === w || t.includes(w));
  }

  // =========================
  // Sanitização com contexto
  // =========================
  function sanitizeAnswerWithContext(ctx, txt) {
    if (!txt) return "";
    let s = String(txt).trim();
    s = s.replace(/^["“”]+/, "").replace(/["“”]+$/, "").trim();

    const badSignals = ["OpenAI:", "Unsupported parameter", "Traceback", "TypeError", "ReferenceError", "HTTP "];
    for (const b of badSignals) if (s.includes(b)) return "";

    if (CFG.neverMentionUserName) {
      if (s.includes("@")) s = s.replace(/@\S+/g, "");
      s = s.replace(/^(olá|oi)\s*,?\s*[A-ZÁÀÂÃÉÈÊÍÌÎÓÒÔÕÚÙÛÇ][^\n,!.]{1,20}[,!\.]\s*/i, (m) => {
        return m.toLowerCase().startsWith("oi") ? "Oi! " : "Olá! ";
      }).trim();
    }

    // se for 4/5 e vier com desculpa, mata (pra nunca inserir isso no campo)
    if ((ctx.stars || 0) >= 4 && (APOLOGY_RE.test(s) || BAD_ASSUMPTION_RE.test(s))) return "";

    if (s.length > 480) s = s.slice(0, 480).trim();
    if (s.length < 6) return "";
    return s;
  }

  // =========================
  // Open modal helpers
  // =========================


  // =========================
  // Bootstrap
  // =========================
  mountUI();
  toast("Script carregado. Clique em Start quando quiser.", "ok", 2500);
  log("Script carregado.");

})();
