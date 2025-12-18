// ==UserScript==
// @name         Shopee Avaliações IA (OpenAI) — Start/Stop + Pausa Ruins + Manual 3 Opções/Melhorar
// @namespace    https://ambientautilidades.com.br/
// @version      3.1.2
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
    model: "gpt-5-mini",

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
  // Estado
  // =========================
  const STATE = {
    running: false,
    stopping: false,
    busy: false,
    processedIds: new Set(),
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
            <small><span id="shopee-ia-delay">${Math.round(CFG.sendDelayMs/1000)}s</span></small>
          </div>
        </div>
        <div class="shopee-ia-status" id="shopee-ia-status">Pronto. Clique em Start para auto-responder (usa Auto-enviar se ligado). Para manual, abra "Responder" e use os botões do modal.</div>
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
              <div class="sh-ia-help">Use <b>https://api.openai.com/v1</b> (rota <b>/responses</b>).</div>
            </div>

            <div class="sh-ia-field">
              <label>Modelo</label>
              <select id="cfg-model">
                ${["gpt-5-mini"].map(m => `<option value="${m}" ${CFG.model===m?"selected":""}>${m}</option>`).join("")}
              </select>
            </div>

            <div class="sh-ia-field">
              <label>Reasoning effort</label>
              <select id="cfg-effort">
                ${["low","medium","high"].map(e => `<option value="${e}" ${CFG.reasoningEffort===e?"selected":""}>${e}</option>`).join("")}
              </select>
            </div>

            <div class="sh-ia-field">
              <label>Auto-enviar</label>
              <select id="cfg-auto-send">
                <option value="true" ${CFG.autoSend?"selected":""}>Sim</option>
                <option value="false" ${!CFG.autoSend?"selected":""}>Não (só preencher)</option>
              </select>
              <div class="sh-ia-help">Deixe em "Sim" se quer que o script clique em <b>Enviar</b> sozinho.</div>
            </div>

            <div class="sh-ia-field">
              <label>Delay antes de Enviar (ms)</label>
              <input id="cfg-send-delay" type="number" min="0" step="250" value="${CFG.sendDelayMs}"/>
            </div>

            <div class="sh-ia-field">
              <label>Pausar ao detectar comentário ruim</label>
              <select id="cfg-pause-bad">
                <option value="true" ${CFG.pauseOnBad?"selected":""}>Sim</option>
                <option value="false" ${!CFG.pauseOnBad?"selected":""}>Não</option>
              </select>
            </div>

            <div class="sh-ia-field">
              <label>Auto próxima página</label>
              <select id="cfg-next-page">
                <option value="true" ${CFG.autoNextPage?"selected":""}>Sim</option>
                <option value="false" ${!CFG.autoNextPage?"selected":""}>Não</option>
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
            <b>Regras:</b> 3⭐ sem comentário → auto • 4/3 com comentário → IA classifica bom/ruim • 1/2 com comentário → pausa • 4/5 nunca pedem desculpas (forçado).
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

    const d = document.getElementById("shopee-ia-delay");
    if (d) d.textContent = `${Math.round(CFG.sendDelayMs/1000)}s`;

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
  function extractCardContext(anyElInsideCard) {
    try {
      const orderIdEl = anyElInsideCard.querySelector?.("div.underline[id]") || anyElInsideCard.closest?.("div")?.querySelector?.("div.underline[id]");
      const orderId = orderIdEl?.getAttribute("id") || "";

      let cardRoot = orderIdEl ? orderIdEl.closest("div") : anyElInsideCard;
      if (!cardRoot) cardRoot = anyElInsideCard;

      // subir até conter um .eds-react-rate (para pegar o bloco certo)
      for (let i = 0; i < 8; i++) {
        if (!cardRoot?.parentElement) break;
        if (cardRoot.querySelector?.(".eds-react-rate")) break;
        cardRoot = cardRoot.parentElement;
      }

      const productTitleEl = cardRoot?.querySelector?.("div.font-medium.break-all");
      const productTitle = (productTitleEl?.innerText || "").trim();

      let variation = "";
      const divs = Array.from(cardRoot?.querySelectorAll?.("div") || []);
      for (const d of divs) {
        const t = (d.innerText || "").trim();
        if (t.startsWith("Variação:")) { variation = t.replace(/^Variação:\s*/,"").trim(); break; }
      }

      // ⭐⭐⭐⭐⭐: soma as larguras no rate mais próximo do comentário/produto
      const rate = cardRoot?.querySelector?.(".eds-react-rate");
      let stars = 0;
      if (rate) {
        const starNodes = Array.from(rate.querySelectorAll(".eds-react-rate-star"));
        let sumPct = 0;
        for (const star of starNodes) {
          const front = star.querySelector(".eds-react-rate-star__front");
          const st = front?.getAttribute("style") || "";
          const m = st.match(/width:\s*([0-9.]+)%/i);
          const pct = m ? Number(m[1]) : 0;
          sumPct += (Number.isFinite(pct) ? pct : 0);
        }
        // ex: 5 estrelas => 500%
        const raw = sumPct / 100;
        // arredonda para inteiro mais próximo e limita 0..5
        stars = Math.max(0, Math.min(5, Math.round(raw)));
      }

      // Comentário: tenta visible; se vazio, usa textContent e limpa "... Mais"
      let comment = "";
      const commentEl = cardRoot?.querySelector?.("div.break-all.whitespace-pre-wrap");
      if (commentEl) comment = extractCommentText(commentEl);

      return { orderId, stars, productTitle, variation, comment };
    } catch {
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
      clone.querySelectorAll?.('[aria-hidden="true"]').forEach(n => n.remove());
      const txt = (clone.innerText || "").replace(/\s+\n/g,"\n").trim();
      // filtra ruídos muito comuns
      if (!txt) return "";
      if (txt.toLowerCase() === "mais") return "";
      return txt;
    } catch {
      return (el?.innerText || "").trim();
    }
  }

  // =========================
  // Encontrar cards "Responder"
  // =========================
  function findReplyableCards() {
    const orderIdEls = Array.from(document.querySelectorAll("div.underline[id]"));
    const cards = [];

    for (const oid of orderIdEls) {
      const orderId = oid.getAttribute("id") || "";
      if (!orderId) continue;

      let root = oid.closest("div");
      if (!root) continue;

      for (let i = 0; i < 7; i++) {
        if (!root?.parentElement) break;
        const hasResponder = Array.from(root.querySelectorAll("button")).some(b => (b.innerText || "").trim() === "Responder");
        if (hasResponder) break;
        root = root.parentElement;
      }

      const responderBtn = Array.from(root.querySelectorAll("button"))
        .find(b => (b.innerText || "").trim() === "Responder" && !b.disabled);

      if (!responderBtn) continue;
      cards.push({ orderId, root, responderBtn });
    }

    const map = new Map();
    for (const c of cards) if (!map.has(c.orderId)) map.set(c.orderId, c);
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
    toast(CFG.autoSend ? "Auto-enviar ligado: vou clicar em Enviar sozinho depois do delay." : "Auto-enviar desligado: só vou preencher o campo.", "info", 5200);
    log("Rodando… procurando avaliações 'Responder'.");

    while (STATE.running && !STATE.stopping) {
      try {
        await tick();
      } catch (err) {
        STATE.running = false;
        STATE.stopping = true;
        toast(`Loop abortado por erro: ${String(err?.message || err)}`, "bad", 8000);
        log(`Loop abortado por erro: ${String(err?.message || err)}`);
        break;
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
      log("Página atual já processada (sessão).");
      await maybeGoToNextPage("página já processada");
      return;
    }

    STATE.busy = true;
    try {
      const ctx = extractCardContext(next.root);
      if (!ctx.orderId) {
        STATE.processedIds.add(next.orderId);
        return;
      }

      const hasComment = !!(ctx.comment || "").trim();
      const stars = ctx.stars || 0;

      // segurança adicional: se stars vier 0, não inventa: pausa.
      if (stars === 0) {
        toast("Não consegui ler as estrelas com confiança (0). Pausando por segurança.", "warn", 8000);
        stopLoop();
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
          toast(`Comentário possivelmente RUIM detectado (${stars}⭐). Loop pausado.`, "bad", 8000);
          if (CFG.pauseOnBad) { stopLoop(); return; }
        }
      }

      // 1⭐/2⭐ com comentário: sempre pausa
      if (stars <= 2 && hasComment) {
        toast(`Avaliação ${stars}⭐ com comentário — por segurança, não respondo automaticamente.`, "warn", 8000);
        stopLoop();
        return;
      }

      // Gerar + validar por estrela
      let answer = await generateReply(ctx);
      answer = await enforceStarTone(ctx, answer); // <- FIX principal

      const safeAnswer = sanitizeAnswerWithContext(ctx, answer);
      if (!safeAnswer) {
        toast("IA retornou resposta inválida/arriscada (não inseri). Veja console.", "bad", 8000);
        console.log("[Shopee IA] Resposta bruta:", answer, "CTX:", ctx);
        stopLoop();
        return;
      }

      // Abrir modal (AUTO)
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

        const sendBtn = await waitFor(() => {
          const btn = findSendButton(modal);
          if (!btn) return null;
          if (btn.disabled || btn.getAttribute("aria-disabled") === "true") return null;
          return btn;
        }, { timeout: 12000, interval: 200 });

        if (!sendBtn) throw new Error("Não achei o botão Enviar habilitado.");
        sendBtn.click();

        await waitFor(() => !findShopeeReplyModal(), { timeout: 12000, interval: 250 });
        await sleep(CFG.betweenActionsMs);
        toast("Enviado ✅", "ok", 2500);
      }

      STATE.processedIds.add(ctx.orderId);
      log(`OK: ${ctx.orderId} (${stars}⭐) — comentário: "${(ctx.comment || "").slice(0,40)}"`);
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

  function findSendButton(modal) {
    if (!modal) return null;
    const candidates = Array.from(modal.querySelectorAll("button"));
    const match = candidates.find((b) => {
      const text = (b.innerText || b.textContent || "").trim().toLowerCase();
      const aria = (b.getAttribute("aria-label") || "").toLowerCase();
      if (b.disabled || b.getAttribute("aria-disabled") === "true") return false;
      if (text.includes("enviar") || text.includes("responder")) return true;
      if (aria.includes("enviar") || aria.includes("responder")) return true;
      const testId = (b.getAttribute("data-testid") || "").toLowerCase();
      if (testId.includes("submit") || testId.includes("reply") || testId.includes("send")) return true;
      return false;
    });
    if (match) return match;

    // fallback: botão primário visível
    return candidates.find((b) => {
      if (b.disabled || b.getAttribute("aria-disabled") === "true") return false;
      const rect = b.getBoundingClientRect();
      if (rect.width < 10 || rect.height < 10) return false;
      const styles = window.getComputedStyle(b);
      if (styles.display === "none" || styles.visibility === "hidden" || styles.opacity === "0") return false;
      return styles.backgroundColor.includes("238, 77, 45") || styles.backgroundColor.includes("ee4d2d");
    }) || null;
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

        const ctx = STATE.lastContext || { stars: 5, comment: "", productTitle: "", variation: "" };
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
    textarea.focus();
    textarea.value = v;
    textarea.dispatchEvent(new Event("input", { bubbles: true }));
    textarea.dispatchEvent(new Event("change", { bubbles: true }));
    textarea.dispatchEvent(new KeyboardEvent("keyup", { bubbles: true, key: "Enter" }));
    textarea.dispatchEvent(new Event("blur", { bubbles: true }));
  }

  // =========================
  // OpenAI — Responses API only
  // =========================
  async function openaiGenerateText({ purpose, system, user, maxTokens }) {
    const apiKey = CFG.openaiApiKey;
    if (!apiKey) throw new Error("OpenAI API Key ausente.");

    const url = `${CFG.apiBase.replace(/\/$/,"")}/responses`;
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
    return `
Você é ${CFG.persona} do e-commerce "${CFG.brand}".

Regras obrigatórias:
- NUNCA mencione nome de usuário, nome da pessoa, nem @.
- Não invente informações (prazo, garantia, troca, detalhes do pedido). Se precisar, seja genérica.
- Referencie o produto e/ou variação de forma natural quando informado (ex: "seu jogo de panelas").
- Tom: simpático, acolhedor, com 2 a 3 frases curtas em português do Brasil, entregando mais calor humano.
- Estrutura sugerida: 1) agradecimento e referência ao produto, 2) gesto de apoio/ajuda, 3) convite rápido ao chat se fizer sentido.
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
    const product = (ctx.productTitle || "").trim();
    const variation = (ctx.variation || "").trim();

    const caseDesc =
      stars === 5 ? "Avaliação 5 estrelas. Resposta deve ser de agradecimento e disponibilidade." :
      stars === 4 ? "Avaliação 4 estrelas. Resposta deve agradecer e se colocar à disposição." :
      stars === 3 ? "Avaliação 3 estrelas. Resposta deve agradecer e, se não houver queixa, perguntar com delicadeza o que melhorar." :
      "Avaliação geral.";

    const noApologyRule = (stars >= 4 || (!comment && stars === 3))
      ? "PROIBIDO pedir desculpas (não use 'sinto muito', 'desculpe', 'não foi satisfatória')."
      : "Peça desculpas SOMENTE se o comentário indicar problema real (senão, evite).";

    const productLine = product ? `Produto: ${product}` : "Produto: [não informado]";
    const variationLine = variation ? `Variação: ${variation}` : "Variação: [não informada]";

    return `
Crie UMA resposta curta para avaliação na Shopee.

${caseDesc}
${noApologyRule}

Se o comentário for curto e positivo (ex: "lg", "legal", "top"), trate como elogio.
Se não houver comentário, trate como avaliação positiva.

Inclua referência breve ao produto/variação se existirem.
Use 2 a 3 frases curtas que soem humanas (não robóticas), convidando para chat se precisar.
Evite respostas minimalistas demais (traga um pouco mais de cuidado e calor).

Estrelas: ${stars}
Comentário: ${comment || "[sem comentário]"}
${productLine}
${variationLine}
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
Use 2 a 3 frases por opção, mencionando o produto/variação quando existir, com pequenas variações de voz.
Mantenha calor humano e convide para o chat se houver dúvida ou problema.

Formato EXATO:
1) ...
2) ...
3) ...

Estrelas: ${ctx.stars}
Comentário: ${(ctx.comment || "").trim() || "[sem comentário]"}
Produto: ${(ctx.productTitle || "").trim() || "[não informado]"}
Variação: ${(ctx.variation || "").trim() || "[não informada]"}
`.trim();
  }

  function buildImprovePrompt(ctx, current) {
    return `
Melhore o texto abaixo para soar mais simpático e profissional (atendente mulher), sem aumentar muito.
Regras: não mencionar nome do cliente, não inventar detalhes, máximo 450 caracteres.
Se ${ctx.stars}⭐ e não há reclamação, não peça desculpas.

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
    if (opts.length >= 3) return opts.slice(0,3);
    return lines.filter(l => l.length > 10).slice(0,3);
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
      s = s.replace(/^(olá|oi)\s*,?\s*[A-ZÁÀÂÃÉÈÊÍÌÎÓÒÔÕÚÙÛÇ][^\n,!.]{1,20}[,!\.]\s*/i, (m)=> {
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
  function setTextareaValue(textarea, value) {
    const v = String(value || "").trim();
    if (!v) return;
    textarea.focus();
    textarea.value = v;
    textarea.dispatchEvent(new Event("input", { bubbles: true }));
    textarea.dispatchEvent(new Event("change", { bubbles: true }));
    textarea.dispatchEvent(new KeyboardEvent("keyup", { bubbles: true, key: "Enter" }));
    textarea.dispatchEvent(new Event("blur", { bubbles: true }));
  }

  // =========================
  // Bootstrap
  // =========================
  mountUI();
  toast("Script carregado. Clique em Start quando quiser.", "ok", 2500);
  log("Script carregado.");

})();
