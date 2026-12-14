(function () {
  const grid = document.getElementById('swapTokenGrid');
    const overlay = document.getElementById('tokenPickerOverlay'); if (overlay && overlay.parentNode !== document.body) document.body.appendChild(overlay);
  if (!grid || !overlay) return;

  const list = document.getElementById('tokenPickerList');
  const searchInput = document.getElementById('tokenPickerSearch');
  const closeBtn = document.getElementById('tokenPickerClose');
  const fromBtn = document.getElementById('swapFromTokenBtn');
  const toBtn = document.getElementById('swapToTokenBtn');
  const fromIcon = document.getElementById('swapFromTokenIcon');
  const fromSym = document.getElementById('swapFromTokenSym');
  const toIcon = document.getElementById('swapToTokenIcon');
  const toSym = document.getElementById('swapToTokenSym');
  const tabsWrap = document.getElementById('swapTabs');
  const dirBtn = document.getElementById('swapDirectionBtn');

  let tokensData = [];

  function iconHTML(logo, sym) {
    const initial = (sym || '?').charAt(0);
    if (!logo) { const cl = window.CCY_LOGO || { BNB: 'img/1.png', USDT: 'img/usdt.png', USDC: 'img/usdc.png', USDG: 'img/usdg.png', ETH: 'img/eth.png' }; logo = cl[String(sym || '').toUpperCase()] || ''; }
    if (!logo) return '<span class="token-pill-fallback">' + initial + '</span>';
    return '<img src="' + logo + '" alt="" onerror="this.outerHTML=\'<span class=&quot;token-pill-fallback&quot;>' + initial + '</span>\'">';
  }

  function readTokensFromGrid() {
    const chips = grid.querySelectorAll('.swap-token-chip');
    if (!chips.length) return;
    tokensData = Array.from(chips).map(c => ({
      addr: c.dataset.addr, sym: c.dataset.sym, name: c.dataset.name, logo: c.dataset.logo || ''
    }));
    renderList(searchInput.value);
    syncPills();
  }

  let payMode = false;
  function renderList(filter) {
    if (payMode) return renderPayList(filter);
    const f = (filter || '').trim().toLowerCase();
    const items = tokensData.filter(t => !f || t.sym.toLowerCase().includes(f) || t.name.toLowerCase().includes(f));
    list.innerHTML = items.length ? items.map(t =>
      '<button type="button" class="token-picker-row" data-addr="' + t.addr + '">' +
        '<span class="token-pill-icon">' + iconHTML(t.logo, t.sym) + '</span>' +
        '<span class="token-picker-row-text"><span class="token-picker-row-sym">' + t.sym + '</span><span class="token-picker-row-name">' + t.name + '</span></span>' +
      '</button>'
    ).join('') : ("<div class=\"token-picker-empty\">"+I18N.t("js.no_token_found")+"</div>");

    list.querySelectorAll('.token-picker-row').forEach(row => {
      row.addEventListener('click', () => {
        const chip = grid.querySelector('.swap-token-chip[data-addr="' + row.dataset.addr + '"]');
        if (chip) chip.click(); // reusa 100% da lógica de seleção já existente
        closePicker();
      });
    });
  }

  function isBuyActive() {
    const b = tabsWrap && tabsWrap.querySelector('.trade-tab[data-ptab="buy"]');
    return !!(b && b.classList.contains('active'));
  }

  function syncPills() {
    const activeChip = grid.querySelector('.swap-token-chip.active');
    const stockSym = activeChip ? activeChip.dataset.sym : '—';
    const stockLogo = activeChip ? (activeChip.dataset.logo || '') : '';
    const quoteSym = cfg('SWAP_QUOTE_SYMBOL') || 'ETH';
    const quoteLogo = cfg('SWAP_QUOTE_LOGO') || '';

    const buy = isBuyActive();
    // Buy: você paga QUOTE, recebe o stock -> from = quote (fixo), to = stock (seletor)
    // Sell: inverso
    const pi = window.__swapPay && window.__swapPay.get();
    const fromData = buy ? (pi ? { sym: pi.symbol, logo: pi.logo } : { sym: quoteSym, logo: quoteLogo }) : { sym: stockSym, logo: stockLogo };
    const toData   = buy ? { sym: stockSym, logo: stockLogo } : { sym: quoteSym, logo: quoteLogo };

    fromIcon.innerHTML = iconHTML(fromData.logo, fromData.sym);
    fromSym.textContent = fromData.sym || '—';
    toIcon.innerHTML = iconHTML(toData.logo, toData.sym);
    toSym.textContent = toData.sym || '—';

    // o lado do ativo de liquidação (quote) é fixo — não abre o seletor
    fromBtn.disabled = false; // buy: abre o seletor de moeda de pagamento; sell: abre o de ativos
    toBtn.disabled = !buy;
  }

  /* ---- seletor da moeda de pagamento (buy) ---- */
  // lê CONFIG sem estourar se o script principal não rodou (ex.: Web3 bloqueado)
  function cfg(k) { try { return CONFIG[k]; } catch (e) { return undefined; } }
  function ethRow() { return { address: '', symbol: cfg('SWAP_QUOTE_SYMBOL') || 'ETH', logo: cfg('SWAP_QUOTE_LOGO') || '', native: true }; }
  function esc(t) { return String(t).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c])); }
  let payItems = [];
  function renderPayList(filter) {
    const f = (filter || '').trim();
    const api = window.__swapPay;
    payItems = [ethRow()].concat(api ? api.list() : []);
    let rows = payItems.filter(t => !f || t.symbol.toLowerCase().includes(f.toLowerCase()) || (t.address && t.address.toLowerCase() === f.toLowerCase()));
    let html = rows.map(t => {
      const i = payItems.indexOf(t);
      return '<button type="button" class="token-picker-row" data-pay="' + i + '"><span class="token-pill-icon">' + iconHTML(t.logo, t.symbol) + '</span>' +
        '<span class="token-picker-row-text"><span class="token-picker-row-sym">' + esc(t.symbol) + '</span><span class="token-picker-row-name">' +
        (t.native ? (I18N.t("js.native_no_approval_needed")) : esc(t.address.slice(0, 6) + '…' + t.address.slice(-4))) + '</span></span></button>';
    }).join('');
    if (/^0x[0-9a-fA-F]{40}$/.test(f)) {
      html += '<button type="button" class="token-picker-row" data-custom="' + f + '"><span class="token-pill-icon">' + iconHTML('', '+') + '</span>' +
        '<span class="token-picker-row-text"><span class="token-picker-row-sym">Use this token</span><span class="token-picker-row-name">' + esc(f) + '</span></span></button>';
    }
    if (!html) html = '<div class="token-picker-empty">Paste a token address (0x…) to pay with any ERC-20</div>';
    list.innerHTML = html;
    list.querySelectorAll('[data-pay]').forEach(row => row.addEventListener('click', async () => {
      const t = payItems[Number(row.dataset.pay)];
      closePicker();
      const st0 = document.getElementById('swapStatus'); if (st0 && st0.classList.contains('error')) { st0.className = 'status'; st0.textContent = ''; }
      try { await window.__swapPay.set(t.native ? null : t); }
      catch (e) {
        console.warn('[swap] pay set:', e && e.message ? e.message : e);
        const st = document.getElementById('swapStatus');
        if (st) { st.className = 'status error'; st.textContent = 'Could not load ' + (t && t.symbol ? t.symbol : 'this token') + ': ' + String((e && e.message) || e).slice(0, 220); }
      }
    }));
    list.querySelectorAll('[data-custom]').forEach(row => row.addEventListener('click', async () => {
      row.querySelector('.token-picker-row-sym').textContent = 'Reading token…';
      try { const t = await window.__swapPay.lookup(row.dataset.custom); closePicker(); await window.__swapPay.set(t); }
      catch (e) { row.querySelector('.token-picker-row-sym').textContent = 'Not a valid ERC-20 on this network'; }
    }));
  }
  function openPayPicker() {
    payMode = true;
    searchInput.value = '';
    searchInput.placeholder = 'Pay with… or paste a token address (0x…)';
    renderPayList('');
    overlay.classList.add('open');
    setTimeout(() => searchInput.focus(), 30);
  }
  document.addEventListener('swappaychange', syncPills);

  function openPicker() {
    payMode = false; searchInput.placeholder = 'Search name or symbol';
    searchInput.value = '';
    renderList('');
    overlay.classList.add('open');
    setTimeout(() => searchInput.focus(), 30);
  }
  function closePicker() { overlay.classList.remove('open'); payMode = false; searchInput.placeholder = 'Search name or symbol'; }

  fromBtn.addEventListener('click', () => { if (isBuyActive()) openPayPicker(); else openPicker(); });
  toBtn.addEventListener('click', () => { if (!toBtn.disabled) openPicker(); });
  closeBtn.addEventListener('click', closePicker);
  overlay.addEventListener('click', (e) => { if (e.target === overlay) closePicker(); });
  document.addEventListener('keydown', (e) => { if (e.key === 'Escape') closePicker(); });
  searchInput.addEventListener('input', () => renderList(searchInput.value));
  if (tabsWrap) tabsWrap.addEventListener('click', () => setTimeout(syncPills, 0));
  if (dirBtn) dirBtn.addEventListener('click', () => setTimeout(syncPills, 0));

  new MutationObserver(readTokensFromGrid)
    .observe(grid, { childList: true, subtree: true, attributes: true, attributeFilter: ['class'] });

  readTokensFromGrid();
  syncPills();
})();
