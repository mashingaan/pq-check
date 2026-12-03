// PQ Check — a scaffold of the quantum exposure scanner + scoring.
// Public data only: an address/pubkey goes in, read-only queries go out.
// No seed phrase now, no seed phrase ever.
// Rows render as skeletons immediately and update as the APIs respond.

const MEMPOOL = 'https://mempool.space/api';
const ETH_RPC = 'https://ethereum-rpc.publicnode.com';

// For privacy, point this at your own mempool.space instance or an Electrum bridge.
const TYPE_LABELS = {
  'p2pk-pubkey': 'P2PK (pubkey exposed)',
  'p2tr': 'P2TR (Taproot)',
  'p2wpkh': 'P2WPKH (SegWit)',
  'p2wsh': 'P2WSH',
  'p2sh': 'P2SH',
  'p2pkh': 'P2PKH (legacy)',
  'bech32-other': 'bech32',
  'unknown': 'unknown format',
  'eoa': 'EOA (Ethereum)'
};

const STATUS = {
  exposed: { label: 'Exposed', chip: 'exposed' },
  window: { label: 'Attack window on spend', chip: 'window' },
  clean: { label: 'Empty', chip: 'clean' },
  loading: { label: 'Checking…', chip: 'loading' },
  error: { label: 'Error', chip: 'error' }
};

const $ = (sel) => document.querySelector(sel);

const state = []; // rows of the current scan
let seq = 0;

document.addEventListener('DOMContentLoaded', () => {
  $('#scan').addEventListener('click', run);
  $('#demo').addEventListener('click', fillDemo);
  $('#rows').addEventListener('click', (e) => {
    const btn = e.target.closest('[data-retry]');
    if (btn) retry(Number(btn.dataset.retry));
  });
  $('#input').addEventListener('keydown', (e) => {
    if (e.key === 'Enter' && (e.ctrlKey || e.metaKey)) run();
  });
});

// Toasts instead of alert(): they don't block the flow or steal focus
function toast(msg, kind = 'info') {
  const box = document.createElement('div');
  box.className = 'toast ' + kind;
  box.textContent = msg;
  $('#toasts').appendChild(box);
  setTimeout(() => box.remove(), 4500);
}

function fillDemo() {
  $('#input').value = [
    // coinbase of block 1: P2PK, the pubkey has been public for 15+ years
    '04678afdb0fe5548271967f1a67130b7105cd6a828e03909a67962e0ea1f61deb649f6bc3f4cef38c4f35504e51ec112de5c384df7ba0b8d578a4c702b6bf11d5f',
    // genesis address: tons of incoming, no outgoing ever
    '1A1zP1eP5QGefi2DMPTfTL5SLmv7DivfNa',
    // an active EOA with a long spending history
    '0xd8dA6BF26964aF9D7eEd9e03E53415D37aA96045'
  ].join('\n');
  toast('Demo data filled in. Hit "Scan".', 'success');
}

function parseInput(text) {
  const lines = [...new Set(
    text.split(/\r?\n/).map((s) => s.trim()).filter(Boolean)
  )];
  const btc = [];
  const eth = [];
  for (const line of lines) {
    if (/^0x[0-9a-fA-F]{40}$/.test(line)) eth.push(line);
    else btc.push(line);
  }
  return { btc, eth };
}

function isPubkeyHex(s) {
  return /^(02|03)[0-9a-fA-F]{64}$/.test(s) || /^04[0-9a-fA-F]{128}$/.test(s);
}

function classifyAddress(addr) {
  if (isPubkeyHex(addr)) return 'p2pk-pubkey';
  if (addr.startsWith('bc1p')) return 'p2tr';
  if (addr.startsWith('bc1q')) return addr.length === 62 ? 'p2wsh' : 'p2wpkh';
  if (addr.startsWith('bc1')) return 'bech32-other';
  if (addr.startsWith('3')) return 'p2sh';
  if (addr.startsWith('1')) return 'p2pkh';
  return 'unknown';
}

async function rpc(method, params) {
  const res = await fetch(ETH_RPC, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ jsonrpc: '2.0', id: 1, method, params })
  });
  if (!res.ok) throw new Error('RPC returned ' + res.status);
  const j = await res.json();
  if (j.error) throw new Error(j.error.message || 'RPC error');
  return j.result;
}

async function scanBtcAddress(raw) {
  const type = classifyAddress(raw);
  if (type === 'p2pk-pubkey') {
    // The pubkey is exposed by definition — attackable today.
    // Public REST APIs don't resolve raw pubkeys, so the balance is n/a.
    return { kind: 'btc', type, balanceSats: null, txCount: null, everSpent: null, status: 'exposed' };
  }
  const res = await fetch(`${MEMPOOL}/address/${encodeURIComponent(raw)}`);
  if (!res.ok) throw new Error('mempool.space returned ' + res.status);
  const d = await res.json();
  const c = d.chain_stats || {};
  const m = d.mempool_stats || {};
  const balanceSats =
    (c.funded_txo_sum || 0) - (c.spent_txo_sum || 0) +
    (m.funded_txo_sum || 0) - (m.spent_txo_sum || 0);
  const everSpent = (c.spent_txo_count || 0) > 0 || (m.spent_txo_count || 0) > 0;
  const txCount = (c.tx_count || 0) + (m.tx_count || 0);
  let status = 'clean';
  if (balanceSats > 0) {
    // the pubkey is already revealed: either P2PK, or the address was spent from
    status = (type === 'p2pk-pubkey' || everSpent) ? 'exposed' : 'window';
  }
  return { kind: 'btc', type, balanceSats, txCount, everSpent, status };
}

async function scanEthAddress(addr) {
  const [balHex, nonceHex] = await Promise.all([
    rpc('eth_getBalance', [addr, 'latest']),
    rpc('eth_getTransactionCount', [addr, 'latest'])
  ]);
  const balanceWei = BigInt(balHex);
  const nonce = parseInt(nonceHex, 16);
  let status = 'clean';
  if (balanceWei > 0n) status = nonce > 0 ? 'exposed' : 'window';
  // If the account ever sent a transaction, its pubkey is recoverable
  // from the signature (ecrecover) — the funds are attackable today.
  return { kind: 'eth', type: 'eoa', balanceWei, nonce, status };
}

async function scanOne(row) {
  if (/^0x[0-9a-fA-F]{40}$/.test(row.input)) return scanEthAddress(row.input);
  return scanBtcAddress(row.input);
}

async function run() {
  const items = parseInput($('#input').value);
  const total = items.btc.length + items.eth.length;
  if (total === 0) {
    toast('Enter at least one address or public key', 'error');
    return;
  }
  $('#scan').disabled = true;
  state.length = 0;
  for (const input of [...items.btc, ...items.eth]) {
    state.push({ id: ++seq, input, done: false });
  }
  $('#results').hidden = false;
  $('#gauges').innerHTML = '';
  renderVerdict('warn', 'Scanning ' + state.length + ' address(es)…');
  renderRows();

  let doneCount = 0;
  await Promise.all(state.map(async (row) => {
    try {
      Object.assign(row, await scanOne(row), { done: true });
    } catch (e) {
      row.error = e && e.message ? e.message : String(e);
      row.done = true;
    }
    doneCount++;
    if (doneCount < state.length) {
      renderVerdict('warn', 'Checked ' + doneCount + ' of ' + state.length + '…');
    }
    renderRows();
  }));

  renderSummary();
  $('#scan').disabled = false;
  $('#results-title').focus({ preventScroll: true });
}

// Retry only the failed row: input and the other results stay intact
async function retry(rowId) {
  const row = state.find((r) => r.id === rowId);
  if (!row || !row.done) return;
  delete row.error;
  row.done = false;
  renderRows();
  try {
    Object.assign(row, await scanOne(row), { done: true });
    toast('Row rechecked', 'success');
  } catch (e) {
    row.error = e && e.message ? e.message : String(e);
    row.done = true;
  }
  renderRows();
  renderSummary();
}

function shortAddr(a) {
  return a.length > 24 ? a.slice(0, 10) + '…' + a.slice(-8) : a;
}

function fmtBtc(sats) {
  return (sats / 1e8).toLocaleString('en-US', { maximumFractionDigits: 8 });
}

function fmtEth(wei) {
  return (Number(wei) / 1e18).toLocaleString('en-US', { maximumFractionDigits: 6 });
}

function rowBalance(row) {
  if (row.error) return null;
  return row.kind === 'btc' ? row.balanceSats : row.balanceWei;
}

function renderVerdict(kind, text) {
  $('#verdict').innerHTML = '<div class="verdict ' + kind + '">' + text + '</div>';
}

// Per-status sums for one chain: BTC in sats, ETH in wei
function chainBuckets(kind) {
  const sums = { exposed: 0n, window: 0n, clean: 0n, total: 0n };
  for (const row of state) {
    if (!row.done || row.error || row.kind !== kind) continue;
    const bal = rowBalance(row);
    if (bal === null || bal === undefined) continue;
    const v = BigInt(bal);
    sums[row.status] += v;
    sums.total += v;
  }
  return sums;
}

function gaugeHtml(pct, caption, unknownCount = 0) {
  const v = Math.round(Math.max(0, Math.min(100, pct)));
  const col = v >= 50 ? 'var(--bad)' : v > 0 ? 'var(--warn)' : 'var(--good)';
  const star = unknownCount > 0 ? ' *' : '';
  const note = unknownCount > 0
    ? '<p class="gnote">+' + unknownCount + ' exposed with unknown balance — not in the %</p>'
    : '';
  return (
    '<div class="gauge" data-pct="' + v + '" style="--pct:0;--col:' + col + '">' +
    '<span class="val">0%</span>' +
    '<span class="lbl">' + caption + star + '</span></div>' + note
  );
}

function barHtml(kind, sums) {
  const total = sums.total;
  if (total <= 0n) return '';
  const fmt = kind === 'btc'
    ? (v) => fmtBtc(Number(v)) + ' BTC'
    : (v) => fmtEth(v) + ' ETH';
  const w = (v) => Number(v) / Number(total) * 100;
  return (
    '<div class="segbar" role="img" aria-label="Breakdown: exposed, attack window, empty">' +
    '<span class="seg ex" style="width:' + w(sums.exposed) + '%"></span>' +
    '<span class="seg win" style="width:' + w(sums.window) + '%"></span>' +
    '<span class="seg clean" style="width:' + w(sums.clean) + '%"></span>' +
    '</div>' +
    '<div class="legend">' +
    '<span><i class="dot ex" aria-hidden="true"></i>exposed: ' + fmt(sums.exposed) + '</span>' +
    '<span><i class="dot win" aria-hidden="true"></i>window: ' + fmt(sums.window) + '</span>' +
    '<span><i class="dot clean" aria-hidden="true"></i>empty: ' + fmt(sums.clean) + '</span>' +
    '</div>'
  );
}

function verdictFor(pct, unknownExposed = 0) {
  const caveat = unknownExposed > 0
    ? ' Note: ' + unknownExposed + ' exposed address(es) have an unknown balance and are not counted in the percentage.'
    : '';
  if (pct >= 50) return ['bad', 'High exposure: a quantum-capable attacker will reach a significant share of these funds. Migration is a priority.' + caveat];
  if (pct > 0) return ['warn', 'Medium exposure: part of the funds is already attackable or becomes attackable on spend. Plan the migration.' + caveat];
  if (unknownExposed > 0) return ['warn', 'No counted balance is exposed, but ' + unknownExposed + ' address(es) have an exposed public key with an unknown balance. Treat them as at risk.'];
  return ['good', 'Low exposure: funds sit behind hidden pubkeys or the addresses are empty. Keep the rule "one address — one deposit".'];
}

function adviceFor(row) {
  if (row.error) return '';
  if (row.kind === 'btc') {
    if (row.status === 'exposed') {
      return row.type === 'p2pk-pubkey'
        ? 'Classic P2PK: the pubkey has been public for years (balance not counted in this MVP — check an explorer). Migrate to a fresh P2TR, then wait for BIP-360 / SHRINCS+.'
        : 'The pubkey was revealed by past spends. Move the remainder to a fresh address and never reuse spent ones.';
    }
    if (row.status === 'window') {
      return 'The pubkey is still hidden. The first spend reveals it — send to a fresh P2TR and immediately pick a new address for the change.';
    }
    return 'Zero balance — no risk on this row.';
  }
  if (row.status === 'exposed') {
    return 'This account has sent transactions before: its pubkey is recoverable from signatures. Move the funds to a fresh account.';
  }
  if (row.status === 'window') {
    return 'No outgoing transactions yet. The first spend reveals the pubkey — create a new account for spending.';
  }
  return 'Zero balance.';
}

function rowHtml(row) {
  if (!row.done) {
    return '<tr>' +
      '<td data-label="Network"><span class="skel w40"></span></td>' +
      '<td class="mono" data-label="Address">' + shortAddr(row.input) + '</td>' +
      '<td data-label="Type"><span class="skel w120"></span></td>' +
      '<td data-label="Balance"><span class="skel w80"></span></td>' +
      '<td data-label="Status"><span class="chip loading">' + STATUS.loading.label + '</span></td>' +
      '<td class="advice" data-label="What to do"><span class="skel w160"></span></td>' +
      '</tr>';
  }
  if (row.error) {
    return '<tr>' +
      '<td data-label="Network">—</td>' +
      '<td class="mono" data-label="Address">' + shortAddr(row.input) + '</td>' +
      '<td data-label="Type">—</td>' +
      '<td data-label="Balance">—</td>' +
      '<td data-label="Status"><button type="button" class="chip error" data-retry="' + row.id + '" ' +
      'title="' + row.error + '">Error · retry</button></td>' +
      '<td class="advice" data-label="What to do">' + row.error + '</td>' +
      '</tr>';
  }
  const isBtc = row.kind === 'btc';
  const amount = isBtc
    ? (row.balanceSats === null ? 'n/a' : fmtBtc(row.balanceSats) + ' BTC')
    : fmtEth(row.balanceWei) + ' ETH';
  const st = STATUS[row.status];
  return '<tr>' +
    '<td data-label="Network">' + (isBtc ? 'BTC' : 'ETH') + '</td>' +
    '<td class="mono" data-label="Address">' + shortAddr(row.input) + '</td>' +
    '<td data-label="Type">' + (TYPE_LABELS[row.type] || row.type) + '</td>' +
    '<td class="mono" data-label="Balance">' + amount + '</td>' +
    '<td data-label="Status"><span class="chip ' + st.chip + '">' + st.label + '</span></td>' +
    '<td class="advice" data-label="What to do">' + adviceFor(row) + '</td>' +
    '</tr>';
}

function renderRows() {
  const has = state.length > 0;
  $('#rows').innerHTML = has
    ? '<table><thead><tr>' +
      '<th scope="col">Network</th><th scope="col">Address</th><th scope="col">Type</th>' +
      '<th scope="col">Balance</th><th scope="col">Status</th><th scope="col">What to do</th>' +
      '</tr></thead><tbody>' +
      state.map(rowHtml).join('') +
      '</tbody></table>'
    : '';
}

function animateGauges() {
  const reduced = matchMedia('(prefers-reduced-motion: reduce)').matches;
  document.querySelectorAll('.gauge').forEach((g) => {
    const target = Number(g.dataset.pct);
    const val = g.querySelector('.val');
    if (reduced) {
      g.style.setProperty('--pct', target);
      val.textContent = target + '%';
      return;
    }
    requestAnimationFrame(() => requestAnimationFrame(() => {
      g.style.setProperty('--pct', target);
    }));
    const t0 = performance.now();
    const dur = 900;
    const tick = (t) => {
      const k = Math.min(1, (t - t0) / dur);
      const eased = 1 - Math.pow(1 - k, 3);
      val.textContent = Math.round(target * eased) + '%';
      if (k < 1) requestAnimationFrame(tick);
    };
    requestAnimationFrame(tick);
  });
}

function renderSummary() {
  const btc = chainBuckets('btc');
  const eth = chainBuckets('eth');
  const pctBtc = btc.total > 0n ? Number(btc.exposed) / Number(btc.total) * 100 : 0;
  const pctEth = eth.total > 0n ? Number(eth.exposed) / Number(eth.total) * 100 : 0;

  // Exposed rows whose balance we cannot read (P2PK pubkeys) are invisible to the
  // percentage. Track them so the verdict never reassures on incomplete data.
  const unknownExposed = state.filter((r) =>
    r.done && !r.error && r.status === 'exposed' &&
    (r.kind === 'btc' ? r.balanceSats === null : false)
  ).length;

  const cols = [];
  if (state.some((r) => r.kind === 'btc')) {
    cols.push('<div class="gcol">' + gaugeHtml(pctBtc, 'BTC exposure', unknownExposed) + barHtml('btc', btc) + '</div>');
  }
  if (state.some((r) => r.kind === 'eth')) {
    cols.push('<div class="gcol">' + gaugeHtml(pctEth, 'ETH exposure') + barHtml('eth', eth) + '</div>');
  }
  $('#gauges').innerHTML = cols.join('');
  animateGauges();

  const worst = Math.max(
    state.some((r) => r.kind === 'btc') ? pctBtc : 0,
    state.some((r) => r.kind === 'eth') ? pctEth : 0
  );
  const errors = state.filter((r) => r.error).length;
  const [cls, text] = verdictFor(worst, unknownExposed);
  renderVerdict(cls, text + (errors ? ' Rows not checked: ' + errors + '.' : ''));
}
