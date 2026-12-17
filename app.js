"use strict";
/* Local LLM Console — a universal console for local inference engines.
   Reads the richer Basalt endpoints (/metrics + /slots + /api/logs/stream + /api/monitor)
   and falls back to /metrics (Strata), /api/ps (Ollama) or /v1/models (OpenAI-compatible). */

const $ = id => document.getElementById(id);

/* ------------------------------------------------------------------ state */
const S = {
  base: localStorage.getItem('llmc.base') || 'http://127.0.0.1:8080',
  kind: null,
  m: null,            // /metrics payload
  slots: [],
  models: [],
  model: '',
  ctx: 0,
  view: 'console',
  tab: 'req',
  logs: [],
  logWarn: 0,
  logFilter: 'all',
  logAbort: null,
  logFollow: true,
  monitor: { requests: [], in_flight: 0, capacity: 0 },
  reqFilter: '',
  reqMode: 'all',
  selReq: null,
  thread: [],          // chat messages
  busy: false,
  think: true,
  ctxUsed: 0,
  connected: false,
  timer: null,
};

/* ------------------------------------------------------------------ utils */
const fmt = (v, d = 0) => (v == null || isNaN(v)) ? '-' : (d ? Number(v).toFixed(d) : Math.round(Number(v)).toLocaleString('en-US'));
const num = v => v != null && !isNaN(v);
const kt = n => n >= 1e6 ? ((n / 1e6).toFixed(n % 1e6 ? 1 : 0) + 'M') : n >= 1000 ? Math.round(n / 1000) + 'K' : String(Math.round(n));
const dur = ms => ms == null ? '-' : ms < 1000 ? Math.round(ms) + ' ms' : (ms / 1000).toFixed(2) + ' s';
const hms = t => new Date(t * 1000).toLocaleTimeString('zh-CN', { hour12: false });
const hms2 = ms => new Date(ms).toLocaleTimeString('zh-CN', { hour12: false });
function esc(s) { return String(s ?? '').replace(/[&<>"]/g, c => ({ '<': '&lt;', '>': '&gt;', '&': '&amp;', '"': '&quot;' }[c])); }
function tail(a) { return a || []; }
function niceMax(v) { return v <= 0 ? 20 : Math.ceil(v / 20) * 20; }

/* ------------------------------------------------------------------ transport */
function proxied(u) {
  return (location.protocol === 'http:' || location.protocol === 'https:')
    ? '/proxy?url=' + encodeURIComponent(u) : u;
}
async function getJson(path, ms = 4000) {
  const ctl = new AbortController();
  const to = setTimeout(() => ctl.abort(), ms);
  try {
    const r = await fetch(proxied(S.base + path), { signal: ctl.signal, cache: 'no-store' });
    if (!r.ok) return null;
    return await r.json();
  } catch (e) { return null; }
  finally { clearTimeout(to); }
}

/* ------------------------------------------------------------------ charts */
function miniChart(el, data, color, fill, last) {
  const arr = (data || []).map(v => (v > 0 ? v : 0));
  if (!arr.length) { el.innerHTML = ''; return; }
  const n = arr.length;
  const max = niceMax(Math.max(...arr, last || 0));
  const step = n > 1 ? 100 / (n - 1) : 100;
  const ys = arr.map(v => 100 - 4 - Math.min(v, max) / max * 90);
  let line = '';
  for (let i = 0; i < n; i++) line += (i ? 'L' : 'M') + (i * step).toFixed(2) + ' ' + ys[i].toFixed(1);
  const area = line + 'L100 100L0 100Z';
  el.innerHTML = '<svg viewBox="0 0 100 100" preserveAspectRatio="none">'
    + '<path d="' + area + '" fill="' + fill + '"/>'
    + '<path d="' + line + '" fill="none" stroke="' + color + '" stroke-width="1.4" vector-effect="non-scaling-stroke" stroke-linejoin="round"/>'
    + '</svg>';
}

/* ------------------------------------------------------------------ engine adapters */
const T_VRAM = 'var(--t-vram)', T_PEER = 'var(--t-peer)', T_CPU = 'var(--t-cpu)', T_SSD = 'var(--warn)';
const TIER_CLASS = ['t0', 't1', 't2', 't3'];

function readRate(r) {   // a real read: the portion of the prompt not served from cache, over its prompt time
  if (!r || !r.prompt_ms || !num(r.prompt_tokens)) return null;
  const fresh = (r.prompt_tokens || 0) - (r.reused || 0);
  if (fresh <= 0) return null;
  return fresh / (r.prompt_ms / 1000);
}

function buildBasalt(m, slots) {
  const eng = m.engine || {}, live = m.live || {}, reqs = m.requests || [], best = m.best || {}, total = m.totals || {};
  S.model = eng.model || (S.models[0] && S.models[0].id) || '';
  S.ctx = eng.max_context || 0;

  const last = reqs[0] || null;
  const generating = live.state === 'generating', reading = live.state === 'reading';
  const r0 = reqs.find(r => num(r.decode_tok_s));
  const lastDec = r0 ? r0.decode_tok_s : null;
  const dec = generating && num(live.tok_s) ? live.tok_s : lastDec;

  const rp = reqs.find(r => readRate(r));
  const lastPre = rp ? readRate(rp) : null;
  const livePre = reading && num(live.prefill_tok_s_mean) && live.prefill_tok_s_mean > 0;
  const pre = livePre ? live.prefill_tok_s_mean : lastPre;

  /* decode figure */
  const decK = $('dec-k');
  decK.innerHTML = '解码' + (!(generating && num(live.tok_s))
    ? (lastDec != null ? '<span>上次请求</span>' : '')
    : '<span>最近 2 秒</span>');
  const decV = $('dec-v');
  decV.innerHTML = num(dec) ? (Number(dec).toFixed(1) + '<small>tok/s</small>') : '-';
  decV.classList.toggle('idle', !(generating && num(live.tok_s)));
  const act = (slots || []).filter(s => s && s.is_processing).length;
  const nslots = (slots || []).length;
  $('dec-sub').textContent = nslots > 1 ? (act ? nslots + ' 个槽位 · ' + act + ' 个忙' : nslots + ' 个槽位 · 空闲')
    : (act ? '1 个槽位 · 使用中' : '1 个槽位 · 空闲');
  miniChart($('dec-chart'), tail((m.history || {}).tok_s), generating ? 'var(--accent)' : 'var(--fg-2)',
    generating ? 'rgba(255,122,61,.12)' : 'rgba(154,164,173,.07)', dec);

  /* prefill figure */
  const preK = $('pre-k');
  preK.innerHTML = '预填充' + (!livePre && lastPre != null ? '<span>' + (rp === reqs[0] ? '上次请求' : '上次读取') + '</span>' : '');
  const preV = $('pre-v');
  preV.innerHTML = num(pre) ? (fmt(pre) + '<small>tok/s</small>') : '-';
  preV.classList.toggle('idle', !livePre);
  const pa = tail((m.history || {}).prefill_tok_s_mean).map(v => v > 0 ? v : (v === 0 ? 0 : null)).filter(v => v !== null);
  miniChart($('pre-chart'), pa, livePre ? 'var(--accent)' : 'var(--fg-2)', 'rgba(154,164,173,.07)', pre);
  if (last && num(last.prompt_tokens)) {
    const sec = num(last.prompt_ms) ? (last.prompt_ms / 1000).toFixed(2) : null;
    const hitp = last.prompt_tokens > 0 && num(last.reused) ? Math.round(last.reused / last.prompt_tokens * 100) : null;
    let sub = '上次提示词 ' + fmt(last.prompt_tokens) + ' tok';
    if (sec != null) sub += '，用时 ' + sec + ' s';
    if (hitp != null) sub += ' · ' + hitp + '% 已缓存';
    $('pre-sub').textContent = sub;
  } else $('pre-sub').textContent = '';

  /* experts column */
  const spill = eng.spill;
  const resident = !spill && num(eng.expert_slots) && num(eng.expert_total) && eng.expert_total > 0 && eng.expert_slots >= eng.expert_total;
  const peer = last && num(last.pcie_share) ? last.pcie_share : null;
  const hit = resident ? 1 : (last && num(last.hit_rate) ? last.hit_rate : null);
  const ssd = spill ? (last && num(last.ssd_share) ? last.ssd_share : (hit == null ? null : 0)) : 0;
  const vram = hit == null ? null : hit * (1 - (peer || 0));
  const cpu = hit == null ? null : Math.max(0, (1 - hit) * (1 - (peer || 0)) - (ssd || 0));
  const expV = $('exp-v');
  expV.innerHTML = vram != null ? ((vram * 100).toFixed(1) + '%<small>VRAM</small>') : '-';
  const expLeg = [];
  const sw = (cls, label, val) => '<span class="sw" style="--c:' + cls + '"><i></i>' + esc(label) + ' <b>' + (val == null ? '-' : (val * 100).toFixed(1) + '%') + '</b></span>';
  if (peer != null) expLeg.push(sw(T_PEER, '经 PCIe', peer));
  expLeg.push(sw(T_CPU, 'CPU', cpu));
  if (spill) expLeg.push(sw(T_SSD, 'SSD', ssd));
  $('exp-leg').innerHTML = expLeg.join('');
  $('exp-k').innerHTML = '专家' + (last ? '<span>上次请求</span>' : '');

  /* warning line */
  const w = $('exp-warn');
  if (spill && spill.experts > 0) {
    const gb = (spill.bytes / 1024 ** 3).toFixed(1);
    w.hidden = false;
    w.innerHTML = '<b>' + fmt(spill.experts) + ' 个专家在 SSD (' + gb + ' GiB)</b> · 还需 ' + gb + ' GiB 内存';
  } else { w.hidden = true; w.innerHTML = ''; }

  /* hex map */
  drawMap(m.experts_map);

  /* tab badges */
  const warnCount = S.logWarn || 0;
  drawTabs({ req: reqs.length, active: act, slots: nslots, gpus: ((m.hardware || {}).gpus || []).length, warn: warnCount, logCount: S.logs.length });

  /* active pane */
  drawPane(m, slots, reqs, best, total);
}

function drawMap(map) {
  const el = $('exp-map');
  if (!map) { el.innerHTML = ''; return; }
  if (map.kind !== 'experts' && map.kind !== 'weights') { el.innerHTML = ''; return; }
  const N = (map.tier || []).length;
  if (!N) { el.innerHTML = ''; return; }
  const W = el.clientWidth || 520, H = el.clientHeight || 200;
  const g = 2;
  /* pick column count: prefer 36 when the block is 576 */
  let c = 36;
  if (N === 576) {
    const shapes = [72, 64, 48, 36, 32, 24, 18, 16, 12];
    let best = null;
    for (const cc of shapes) {
      const r = N / cc, wW = W / (cc + 0.5) - g, wH = ((H - r * g * 0.87) / (r * 0.75 + 0.25)) / 1.1547;
      const w = Math.max(3, Math.min(wW, wH));
      if (!best || w > best.w + 0.01 || (Math.abs(w - best.w) <= 0.01 && cc === 36)) best = { c: cc, r, w, h: w * 1.1547 };
    }
    c = best.c;
    const { r, w, h } = best;
    const sx = w + g, sy = h * 0.75 + g * 0.87;
    const usedW = c * sx + sx / 2 - g, usedH = r * sy + h * 0.25;
    const ox = 1, oy = Math.max(0, (H - usedH) / 2);
    const pts = (cx, cy) => [0, 1, 2, 3, 4, 5].map(k => {
      const a = Math.PI / 3 * k - Math.PI / 2;
      return (cx + Math.cos(a) * h / 2).toFixed(1) + ',' + (cy + Math.sin(a) * h / 2).toFixed(1);
    }).join(' ');
    const recent = map.recent || [];
    const sorted = [...recent].sort((a, b) => a - b);
    const med = sorted[sorted.length >> 1] || 1;
    let s = '';
    for (let i = 0; i < N; i++) {
      const row = Math.floor(i / c), col = i % c;
      const cx = ox + w / 2 + col * sx + (row % 2 ? sx / 2 : 0);
      const cy = oy + h / 2 + row * sy;
      const cls = TIER_CLASS[map.tier[i]] || 't2';
      const v = recent[i] || 0;
      const op = (0.14 + 0.26 * (1 - Math.exp(-v / med / 6))).toFixed(2);
      s += '<polygon class="' + cls + '" points="' + pts(cx, cy) + '" style="fill-opacity:' + op + '"/>';
    }
    el.innerHTML = '<svg viewBox="0 0 ' + W + ' ' + H + '" preserveAspectRatio="xMidYMid meet">' + s + '</svg>';
    return;
  }
  /* non-576: simple grid */
  const cols = 24, rows = Math.ceil(N / cols);
  const w = W / cols, h = w * 1.1;
  let s = '';
  for (let i = 0; i < N; i++) {
    const row = Math.floor(i / cols), col = i % cols;
    const cx = col * w + w / 2, cy = row * h + h / 2;
    const cls = TIER_CLASS[map.tier[i]] || 't2';
    s += '<polygon class="' + cls + '" points="' + [0, 1, 2, 3, 4, 5].map(k => {
      const a = Math.PI / 3 * k - Math.PI / 2;
      return (cx + Math.cos(a) * h / 2).toFixed(1) + ',' + (cy + Math.sin(a) * h / 2).toFixed(1);
    }).join(' ') + '" style="fill-opacity:.2"/>';
  }
  el.innerHTML = '<svg viewBox="0 0 ' + W + ' ' + (rows * h) + '" preserveAspectRatio="xMidYMid meet">' + s + '</svg>';
}

/* ------------------------------------------------------------------ tabs & panes */
const TABS = [['req', '请求'], ['stats', '统计'], ['slots', '槽位'], ['hw', '硬件'], ['logs', '日志']];

function drawTabs(info) {
  const el = $('tabs');
  if (!el.dataset.built) {
    el.innerHTML = TABS.map(t => '<button type="button" role="tab" data-t="' + t[0] + '"><span>' + t[1] + '</span><em></em></button>').join('');
    el.dataset.built = '1';
    el.addEventListener('click', e => {
      const b = e.target.closest('button[data-t]');
      if (b) { S.tab = b.dataset.t; drawTabs(info); drawPane(S.m, S.slots, (S.m && S.m.requests) || [], (S.m && S.m.best) || {}, (S.m && S.m.totals) || {}); }
    });
  }
  [...el.children].forEach(b => {
    const t = b.dataset.t;
    b.setAttribute('aria-selected', t === S.tab ? 'true' : 'false');
    const em = b.querySelector('em');
    let txt = '';
    let cls = '';
    if (t === 'req') txt = info.req ? String(info.req) : '';
    else if (t === 'slots') { txt = info.slots > 1 ? (info.active ? info.active + '/' + info.slots : String(info.slots)) : '1'; cls = info.active ? 'hot' : ''; }
    else if (t === 'hw') { txt = info.gpus ? info.gpus + ' GPU' : ''; }
    else if (t === 'logs') { if (info.warn) { txt = info.warn + ' 警告'; cls = 'warn'; } else if (info.logCount) txt = String(info.logCount); }
    em.textContent = txt; em.className = cls;
  });
  TABS.forEach(t => { const p = $('p-' + t[0]); if (p) p.hidden = t[0] !== S.tab; });
  $('lfilter').hidden = S.tab !== 'logs';
  $('jump').hidden = S.tab !== 'logs';
}

function drawPane(m, slots, reqs, best, total) {
  if (S.tab === 'req') drawReqPane(m, reqs);
  else if (S.tab === 'stats') drawStatsPane(reqs, best, total);
  else if (S.tab === 'slots') drawSlotsPane(slots);
  else if (S.tab === 'hw') drawHwPane(m);
  else if (S.tab === 'logs') drawLogPane();
}

function drawReqPane(m, reqs) {
  const rows = (reqs || []).map(r => {
    const t = r.time ? hms(r.time) : '-';
    const path = (r.path || '').replace('/v1/', '').replace('chat/completions', 'chat');
    return '<tr><td>' + esc(t) + '</td><td>' + esc(path) + '</td><td>' + fmt(r.prompt_tokens) + '</td><td>' + fmt(r.output_tokens)
      + '</td><td>' + fmt(r.decode_tok_s, 1) + '</td><td>' + (num(r.hit_rate) ? (r.hit_rate * 100).toFixed(1) + '%' : '-')
      + '</td><td>' + (num(r.ttft_s) ? r.ttft_s.toFixed(2) + 's' : '-') + '</td></tr>';
  }).join('');
  $('p-req').innerHTML = '<table><thead><tr><th>时间</th><th>端点</th><th class="r">提示词</th><th class="r">生成</th><th class="r">解码 tok/s</th><th class="r">命中</th><th class="r">TTFT</th></tr></thead><tbody>'
    + (rows || '<tr><td colspan="7" class="dim">暂无请求</td></tr>') + '</tbody></table>';
}

function drawStatsPane(reqs, best, total) {
  const r = reqs[0] || null;
  const bd = (best && best.decode) || null;
  let bp = (best && best.prefill) || null;
  if (!bp) { let mx = null; for (const x of reqs) { const v = readRate(x); if (v != null && (mx == null || v > mx)) mx = v; } if (mx != null) bp = { tok_s: mx }; }
  const kv = (k, v) => '<dt>' + k + '</dt><dd>' + v + '</dd>';
  const lastHtml = '<h3>上次请求</h3><dl class="kv">'
    + kv('提示词', r && num(r.prompt_tokens) ? (fmt(r.prompt_tokens) + ' tok' + (num(r.prompt_ms) ? ' · ' + (r.prompt_ms / 1000).toFixed(2) + ' s' : '')) : '-')
    + kv('前缓存命中', r && r.prompt_tokens > 0 && num(r.reused) ? Math.round(r.reused / r.prompt_tokens * 100) + '%' : '-')
    + kv('解码', r && num(r.decode_tok_s) ? r.decode_tok_s.toFixed(1) + ' tok/s' : '-')
    + '</dl><h3>服务器启动以来最佳</h3><dl class="kv">'
    + kv('解码', bd && num(bd.tok_s) ? fmt(bd.tok_s, 1) + ' tok/s' : '-')
    + kv('预填充', bp && num(bp.tok_s) ? fmt(bp.tok_s) + ' tok/s' : '-')
    + '</dl>';
  const n = total && num(total.requests) ? total : null;
  const since = n && num(n.since) && n.since > 0 ? new Date(n.since * 1000).toLocaleString('zh-CN', { year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit' }) : '-';
  const totHtml = '<h3>总计</h3><dl class="kv">'
    + (n
      ? kv('已处理请求', fmt(n.requests)) + kv('已生成 token', fmt(n.written)) + kv('提示词 token', fmt(n.prompt)) + kv('缓存复用', fmt(n.reused))
      + kv('读取耗时', dur(n.prompt_ms)) + kv('生成耗时', dur(n.decode_ms))
      + kv('平均解码', n.decode_ms > 0 ? (n.written / (n.decode_ms / 1000)).toFixed(1) + ' <span class="u">tok/s</span>' : '-')
      + kv('平均读取', n.prompt_ms > 0 ? fmt((n.prompt - n.reused) / (n.prompt_ms / 1000)) + ' <span class="u">tok/s</span>' : '-')
      + kv('统计起始时间', since)
      : kv('已处理请求', '-'))
    + '</dl>';
  $('p-stats').innerHTML = '<div class="stats"><div>' + lastHtml + '</div><div>' + totHtml + '</div></div>';
}

function drawSlotsPane(slots) {
  if (!slots || !slots.length) { $('p-slots').innerHTML = '<div class="empty-note">该引擎不暴露槽位信息</div>'; return; }
  const html = slots.map(s => {
    const run = s.is_processing;
    const state = !run ? '空闲' : s.state === 'prefill' ? '读取中' : '解码中';
    const hit = s.hit || {};
    const ctx = s.n_ctx ? (s.ctx_used || 0) / s.n_ctx : 0;
    return '<div class="slot"><div class="row"><b>槽位 ' + (s.id + 1) + ' · ' + state + '</b><span class="grow"></span>'
      + '<span class="rate">' + fmt(s.tok_s, 1) + '<small>tok/s</small></span></div>'
      + '<dl class="kv" style="margin-top:10px">'
      + '<dt>上下文</dt><dd>' + kt(s.ctx_used || 0) + ' / ' + kt(s.n_ctx || 0) + ' (' + (ctx * 100).toFixed(1) + '%)</dd>'
      + '<dt>生成</dt><dd>' + fmt(s.generated) + (num(s.max_tokens) ? ' / ' + fmt(s.max_tokens) : '') + '</dd>'
      + '<dt>提示词</dt><dd>' + (num(s.prompt_tokens) ? fmt(s.prompt_tokens) + ' tok' : '-') + '</dd>'
      + '<dt>缓存命中</dt><dd>' + (num(s.prompt_tokens) && s.prompt_tokens > 0 && num(s.reused) ? Math.round(s.reused / s.prompt_tokens * 100) + '%' : '-') + '</dd>'
      + '<dt>草稿接受</dt><dd>' + (num(s.drafts_offered) && s.drafts_offered > 0 ? Math.round(s.drafts_accepted / s.drafts_offered * 100) + '% · ' + fmt(s.drafts_accepted) + '/' + fmt(s.drafts_offered) : '-') + '</dd>'
      + '<dt>VRAM / CPU / PCIe</dt><dd>' + (num(hit.vram) ? (hit.vram * 100).toFixed(1) + '% / ' + ((hit.cpu || 0) * 100).toFixed(1) + '% / ' + ((hit.peer || 0) * 100).toFixed(1) + '%' : '-') + '</dd>'
      + '</dl><div class="bar4"><i style="width:' + (Math.min(ctx, 1) * 100).toFixed(1) + '%"></i></div></div>';
  }).join('');
  $('p-slots').innerHTML = html;
}

function drawHwPane(m) {
  const hw = m.hardware || {}, hs = m.hardware_static || {};
  const g = (hw.gpus || [])[0], gs = (hs.gpus || [])[0] || {};
  if (!g) { $('p-hw').innerHTML = '<div class="empty-note">该引擎不暴露硬件信息</div>'; return; }
  const gi = b => (b / 1024 ** 3).toFixed(2) + ' GiB';
  $('p-hw').innerHTML = '<div class="hw">'
    + '<div class="hwcard"><h4>GPU · ' + esc(gs.name || 'GPU') + '</h4>'
    + '<div class="big2">' + (g.util != null ? g.util + '<small>% 利用率</small>' : '-') + '</div>'
    + '<dl class="kv">'
    + '<dt>显存</dt><dd>' + gi(g.mem_used || 0) + ' / ' + gi(g.mem_total || 0) + '</dd>'
    + '<dt>温度</dt><dd>' + (g.temp != null ? g.temp + ' °C' : '-') + '</dd>'
    + '<dt>功耗</dt><dd>' + (g.power != null ? g.power.toFixed(0) + ' W' : '-') + (num(g.power_limit) ? ' / ' + g.power_limit + ' W' : '') + '</dd>'
    + '<dt>PCIe</dt><dd>' + (num(g.pcie_gen_max) ? 'Gen' + g.pcie_gen_max + ' x' + (g.pcie_width || '?') : '-') + '</dd>'
    + '<dt>SM / 显存频率</dt><dd>' + (num(g.sm_clock) ? g.sm_clock + ' / ' + (g.mem_clock || '?') + ' MHz' : '-') + '</dd>'
    + '</dl></div>'
    + '<div class="hwcard"><h4>CPU / 内存</h4>'
    + '<div class="big2">' + (hw.cpu != null ? hw.cpu + '<small>% CPU</small>' : '-') + '</div>'
    + '<dl class="kv">'
    + '<dt>内存已用</dt><dd>' + gi(hw.ram_used || 0) + ' / ' + gi(hw.ram_total || 0) + '</dd>'
    + '<dt>磁盘读取</dt><dd>' + (hw.disk_read_mb != null ? hw.disk_read_mb.toFixed(2) + ' MB/s' : '-') + '</dd>'
    + '<dt>核心 / 线程</dt><dd>' + (hs.cores || '-') + ' / ' + (hs.threads || '-') + '</dd>'
    + '<dt>CPU 型号</dt><dd style="font-size:11px">' + esc(hs.cpu_name || '-') + '</dd>'
    + '</dl></div>'
    + '<div class="hwcard"><h4>系统</h4><dl class="kv">'
    + '<dt>驱动</dt><dd>' + esc(hs.driver || '-') + '</dd>'
    + '<dt>CUDA</dt><dd>' + esc(hs.cuda || '-') + '</dd>'
    + '<dt>引擎版本</dt><dd>' + esc((m.engine || {}).version || '-') + '</dd>'
    + '<dt>模型</dt><dd>' + esc((m.engine || {}).model || '-') + '</dd>'
    + '<dt>量化</dt><dd>' + esc((m.engine || {}).quant || '-') + '</dd>'
    + '<dt>KV</dt><dd>' + esc((m.engine || {}).kv || '-') + '</dd>'
    + '</dl></div></div>';
}

/* ------------------------------------------------------------------ logs */
function addLogLine(l) {
  if (!l || l.id == null) return;
  if (S.logs.length && S.logs[S.logs.length - 1].id === l.id) return;
  S.logs.push(l);
  if (S.logs.length > 600) S.logs.shift();
  if (l.lvl === 'warn') S.logWarn++;
  const t = l.t ? hms(l.t) : '';
  const line = '<div class="ln ' + (l.lvl === 'warn' ? 'warn' : l.lvl === 'error' ? 'err' : '') + '"><span class="t">' + t + '</span><span class="src">' + esc(l.src || '') + '</span>' + esc(l.msg || '') + '</div>';
  if (S.tab === 'logs' && S.logFilter !== 'warn' || (S.tab === 'logs' && l.lvl === 'warn')) {
    const box = $('log');
    box.insertAdjacentHTML('beforeend', line);
    if (box.children.length > 600) box.removeChild(box.firstChild);
    if (S.logFollow) box.scrollTop = box.scrollHeight;
  }
  /* footer ticker */
  $('ticker').textContent = '› ' + (l.msg || '');
}

function drawLogPane() {
  const box = $('log');
  const want = S.logs.filter(x => S.logFilter === 'all' || x.lvl === 'warn' || x.lvl === 'error');
  box.innerHTML = want.map(l => '<div class="ln ' + (l.lvl === 'warn' ? 'warn' : l.lvl === 'error' ? 'err' : '') + '"><span class="t">' + (l.t ? hms(l.t) : '') + '</span><span class="src">' + esc(l.src || '') + '</span>' + esc(l.msg || '') + '</div>').join('');
  if (S.logFollow) box.scrollTop = box.scrollHeight;
}

async function startLogStream() {
  if (S.logAbort) { try { S.logAbort.abort(); } catch (e) {} }
  S.logAbort = new AbortController();
  try {
    const r = await fetch(proxied(S.base + '/api/logs/stream'), { signal: S.logAbort.signal });
    if (!r.ok || !r.body) return;
    const reader = r.body.getReader();
    const dec = new TextDecoder();
    let buf = '';
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      buf += dec.decode(value, { stream: true });
      let i;
      while ((i = buf.indexOf('\n\n')) >= 0) {
        const frame = buf.slice(0, i); buf = buf.slice(i + 2);
        const data = frame.split('\n').filter(x => x.startsWith('data: ')).map(x => x.slice(6)).join('\n');
        if (!data) continue;
        try {
          const obj = JSON.parse(data);
          if (Array.isArray(obj.lines)) {
            for (const l of obj.lines) addLogLine(l);
            drawTabs({ req: ((S.m || {}).requests || []).length, active: 0, slots: S.slots.length, gpus: (((S.m || {}).hardware || {}).gpus || []).length, warn: S.logWarn, logCount: S.logs.length });
          }
        } catch (e) {}
      }
    }
  } catch (e) { /* aborted or network */ }
}

/* ------------------------------------------------------------------ requests view */
function drawRequestsView() {
  const box = $('rows');
  const all = (S.monitor.requests || []).slice();
  const q = S.reqFilter.toLowerCase();
  const filtered = all.filter(r => {
    if (S.reqMode === 'active' && r.state !== 'active' && r.state !== 'in_flight' && r.state !== 'running') return false;
    if (S.reqMode === 'error' && !(r.error || (r.http_status && r.http_status >= 400))) return false;
    if (q && !(String(r.id || '') + ' ' + (r.path || '') + ' ' + (r.model || '')).toLowerCase().includes(q)) return false;
    return true;
  });
  $('n-all').textContent = all.length;
  $('n-active').textContent = all.filter(r => r.state === 'active' || r.state === 'in_flight' || r.state === 'running' || r.state === 'queued').length;
  $('n-error').textContent = all.filter(r => r.error || (r.http_status && r.http_status >= 400)).length;
  if (!filtered.length) {
    box.innerHTML = '<div class="mon-empty">暂无请求。API 调用会实时显示在这里。</div>';
    return;
  }
  box.innerHTML = filtered.map(r => {
    const bad = r.error || (r.http_status && r.http_status >= 400);
    const u = r.usage || {}, t = r.timings || {};
    const dur = r.wallclock_s != null ? r.wallclock_s : (r.finished_at && r.started_at ? r.finished_at - r.started_at : null);
    return '<div class="mrow' + (S.selReq === r.id ? ' sel' : '') + '" data-id="' + esc(r.id) + '">'
      + '<div class="m1"><span class="id">' + esc(r.id) + '</span><span>' + esc((r.path || '').replace('/v1/', '')) + '</span>'
      + '<span class="' + (bad ? 'bad' : 'ok') + '">' + (bad ? '✗' : '●') + '</span><span class="grow"></span><span>' + (dur != null ? dur.toFixed(2) + 's' : '') + '</span></div>'
      + '<div class="m2"><span>' + esc(r.model || '') + '</span><span>pp ' + (u.prompt_tokens != null ? u.prompt_tokens : '-') + '</span>'
      + '<span>tg ' + (u.completion_tokens != null ? u.completion_tokens : '-') + '</span>'
      + (t.predicted_per_second ? '<span>' + t.predicted_per_second.toFixed(1) + ' t/s</span>' : '')
      + (r.started_at ? '<span>' + hms(r.started_at) + '</span>' : '') + '</div></div>';
  }).join('');
  box.querySelectorAll('.mrow').forEach(el => {
    el.addEventListener('click', () => { S.selReq = S.selReq === el.dataset.id ? null : el.dataset.id; drawRequestsView(); });
  });

  const sel = $('sel'), empty = $('empty');
  if (S.selReq) {
    const r = all.find(x => x.id === S.selReq);
    if (r) {
      empty.hidden = true; sel.hidden = false;
      const u = r.usage || {}, t = r.timings || {};
      const kv = (k, v) => '<dt>' + k + '</dt><dd>' + v + '</dd>';
      sel.innerHTML = '<h3 class="mono-dim">请求 ' + esc(r.id) + ' · ' + esc(r.path || '') + '</h3>'
        + '<dl class="kv">'
        + kv('状态', esc(r.state || '-') + (r.http_status ? ' · HTTP ' + r.http_status : ''))
        + kv('模型', esc(r.model || '-'))
        + kv('墙钟耗时', r.wallclock_s != null ? r.wallclock_s.toFixed(2) + ' s' : '-')
        + kv('首 token', r.first_token_s != null ? r.first_token_s.toFixed(2) + ' s' : '-')
        + kv('提示词 tokens', u.prompt_tokens != null ? fmt(u.prompt_tokens) : '-')
        + kv('生成 tokens', u.completion_tokens != null ? fmt(u.completion_tokens) : '-')
        + kv('缓存命中 tokens', u.prompt_tokens_details ? fmt(u.prompt_tokens_details.cached_tokens || 0) : '-')
        + kv('推理 tokens', u.completion_tokens_details ? fmt(u.completion_tokens_details.reasoning_tokens || 0) : '-')
        + kv('读取速度', t.prompt_per_second != null ? t.prompt_per_second.toFixed(1) + ' tok/s' : '-')
        + kv('解码速度', t.predicted_per_second != null ? t.predicted_per_second.toFixed(1) + ' tok/s' : '-')
        + kv('草稿接受', t.draft_n != null ? fmt(t.draft_n_accepted || 0) + ' / ' + fmt(t.draft_n) : '-')
        + kv('stream', r.stream ? '是' : '否')
        + (r.error ? kv('错误', '<span class="bad">' + esc(JSON.stringify(r.error).slice(0, 200)) + '</span>') : '')
        + '</dl>';
    }
  } else {
    sel.hidden = true; empty.hidden = false;
    empty.innerHTML = S.thread.length ? renderThreadMini() : '发条消息试试已加载的模型。';
  }
}

function renderThreadMini() {
  return S.thread.map(m => '<div class="msg ' + m.role + '"><div class="who">' + (m.role === 'user' ? '你' : '模型') + '</div>'
    + (m.reasoning ? '<div class="think-text">' + esc(m.reasoning.slice(0, 400)) + '</div>' : '')
    + '<div class="txt">' + esc(m.content || '') + '</div></div>').join('');
}

/* ------------------------------------------------------------------ chat */
function renderChat() {
  const html = S.thread.map(m => '<div class="msg ' + m.role + '"><div class="who">' + (m.role === 'user' ? '你' : '模型') + '</div>'
    + (m.reasoning ? '<div class="think-text">' + esc(m.reasoning) + '</div>' : '')
    + '<div class="txt">' + esc(m.content || '') + '</div>'
    + (m.meta ? '<div class="meta">' + esc(m.meta) + '</div>' : '') + '</div>').join('');
  $('chatlog').innerHTML = html;
  $('chatlog').scrollTop = $('chatlog').scrollHeight;
  if (!$('view-requests').hidden) drawRequestsView();
}

function ctxCounter() {
  const used = S.ctxUsed || 0;
  const t = kt(used) + ' / ' + (S.ctx ? kt(S.ctx) : '?');
  $('chatCtx').textContent = t; $('reqCtx').textContent = t;
}

async function sendChat(text) {
  text = (text || '').trim();
  if (!text || S.busy) return;
  S.busy = true; $('chatSend').disabled = true; $('reqSend').disabled = true;
  S.thread.push({ role: 'user', content: text });
  const msg = { role: 'assistant', content: '', reasoning: '', meta: '' };
  S.thread.push(msg);
  renderChat();
  try {
    const body = {
      model: S.model || undefined,
      messages: S.thread.filter(m => m.role === 'user' || (m.role === 'assistant' && m.content)).map(m => ({ role: m.role, content: m.content })),
      stream: true,
      max_tokens: 1024,
      reasoning_effort: S.think ? 'high' : 'none',
    };
    const r = await fetch(proxied(S.base + '/v1/chat/completions'), {
      method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body),
    });
    if (!r.ok || !r.body) { msg.content = '(请求失败 HTTP ' + r.status + ')'; }
    else {
      const reader = r.body.getReader(); const dec = new TextDecoder();
      let buf = ''; const t0 = performance.now(); let first = null; let usage = null;
      while (true) {
        const { done, value } = await reader.read();
        if (done) break;
        buf += dec.decode(value, { stream: true });
        let i;
        while ((i = buf.indexOf('\n')) >= 0) {
          const line = buf.slice(0, i).trim(); buf = buf.slice(i + 1);
          if (!line.startsWith('data:')) continue;
          const data = line.slice(5).trim();
          if (data === '[DONE]') continue;
          try {
            const o = JSON.parse(data);
            if (o.usage) usage = o.usage;
            const d = (o.choices && o.choices[0] && o.choices[0].delta) || {};
            if (d.content) { if (first == null) first = performance.now(); msg.content += d.content; }
            if (d.reasoning_content) msg.reasoning += d.reasoning_content;
            renderChat();
          } catch (e) {}
        }
      }
      const dt = (performance.now() - t0) / 1000;
      if (usage && usage.total_tokens) S.ctxUsed = usage.total_tokens;
      msg.meta = (usage ? usage.completion_tokens + ' tok · ' : '') + dt.toFixed(1) + 's' + (first != null ? ' · 首 token ' + ((first - t0) / 1000).toFixed(2) + 's' : '');
      ctxCounter();
    }
  } catch (e) { msg.content = '(错误: ' + e.message + ')'; }
  S.busy = false; $('chatSend').disabled = false; $('reqSend').disabled = false;
  renderChat();
}

/* ------------------------------------------------------------------ footer */
function drawFooter() {
  const t = S.totalsPayload;
  if (!t) return;
}

/* ------------------------------------------------------------------ polling loop */
async function detectEngine() {
  const st = await getJson('/v1/status');
  if (st && st.service === 'basalt') return 'basalt';
  const m = await getJson('/metrics');
  if (m && m.engine) {
    if (m.engine.expert_total !== undefined || m.engine.expert_slots !== undefined) return 'basalt';
    return 'strata';
  }
  const tags = await getJson('/api/tags');
  if (tags && tags.models) return 'ollama';
  const models = await getJson('/v1/models');
  if (models && models.data) return 'openai';
  return null;
}

async function poll() {
  if (!S.kind) {
    S.kind = await detectEngine();
    if (!S.kind) { $('dot').classList.remove('ok'); $('modelPill').textContent = '未连接'; return; }
    if (S.kind === 'basalt') startLogStream();
  }
  if (S.kind === 'basalt') {
    const [m, sl, mon] = await Promise.all([getJson('/metrics'), getJson('/slots'), getJson('/api/monitor')]);
    if (!m) { $('dot').classList.remove('ok'); return; }
    S.m = m; S.slots = Array.isArray(sl) ? sl : S.slots;
    if (mon && mon.requests) S.monitor = mon;
    S.connected = true;
    $('dot').classList.add('ok');
    const eng = m.engine || {};
    $('modelPill').textContent = eng.model || 'basalt';
    buildBasalt(m, S.slots);
    if (S.slots[0] && S.slots[0].ctx_used != null) { S.ctxUsed = S.slots[0].ctx_used; ctxCounter(); }
    drawRequestsView();
    drawFooter();
  } else if (S.kind === 'strata') {
    const m = await getJson('/metrics');
    if (!m) { $('dot').classList.remove('ok'); return; }
    S.m = m; S.connected = true; $('dot').classList.add('ok');
    buildStrata(m);
  } else {
    $('dot').classList.add('ok');
    S.connected = true;
    $('modelPill').textContent = S.kind;
  }
}

function buildStrata(m) {
  const e = m.engine || {}, reqs = m.requests || [], last = reqs[0] || null;
  S.model = e.model || S.model; S.ctx = e.max_context || S.ctx;
  $('modelPill').textContent = e.model || 'strata';
  const dec = last && num(last.decode_tok_s) ? last.decode_tok_s : null;
  $('dec-v').innerHTML = num(dec) ? dec.toFixed(1) + '<small>tok/s</small>' : '-';
  $('dec-sub').textContent = 'strata 引擎';
  $('dec-k').innerHTML = '解码' + (dec != null ? '<span>上次请求</span>' : '');
  miniChart($('dec-chart'), tail((m.history || {}).tok_s), 'var(--fg-2)', 'rgba(154,164,173,.07)', dec);
  $('pre-v').innerHTML = '-'; $('pre-sub').textContent = '该引擎 /metrics 字段不同，仅显示基础指标';
  const expV = $('exp-v');
  expV.innerHTML = (last && num(last.hit_rate) ? (last.hit_rate * 100).toFixed(1) + '%<small>VRAM</small>' : '-');
  $('exp-leg').innerHTML = '';
  $('exp-warn').hidden = true;
  $('exp-map').innerHTML = '';
  drawTabs({ req: reqs.length, active: 0, slots: 1, gpus: 1, warn: 0, logCount: 0 });
  $('p-req').innerHTML = '<table><thead><tr><th>生成</th><th>提示词</th><th>复用</th><th>decode</th><th>TTFT</th></tr></thead><tbody>'
    + (reqs.slice(0, 12).map(r => '<tr><td>' + fmt(r.output_tokens) + '</td><td>' + fmt(r.prompt_tokens) + '</td><td>' + fmt(r.reused) + '</td><td>' + fmt(r.decode_tok_s, 1) + '</td><td>' + (num(r.first_engine_token_s) ? r.first_engine_token_s.toFixed(2) + 's' : '-') + '</td></tr>').join('') || '<tr><td colspan="5" class="dim">暂无请求</td></tr>')
    + '</tbody></table>';
}

/* ------------------------------------------------------------------ views wiring */
function switchView(v) {
  S.view = v;
  ['console', 'requests', 'chat'].forEach(x => { $('view-' + x).hidden = x !== v; });
  $('views').querySelectorAll('button').forEach(b => b.classList.toggle('on', b.dataset.view === v));
  if (v === 'requests') drawRequestsView();
  if (v === 'chat') renderChat();
}

function boot() {
  $('base').value = S.base;
  $('views').addEventListener('click', e => {
    const b = e.target.closest('button[data-view]'); if (b) switchView(b.dataset.view);
  });
  $('connect').addEventListener('click', () => {
    S.base = $('base').value.trim().replace(/\/$/, '');
    localStorage.setItem('llmc.base', S.base);
    S.kind = null; S.logs = []; S.logWarn = 0; S.m = null; S.slots = [];
    poll();
  });
  $('base').addEventListener('keydown', e => { if (e.key === 'Enter') $('connect').click(); });

  $('lfilter').addEventListener('click', e => {
    const b = e.target.closest('button[data-f]'); if (!b) return;
    S.logFilter = b.dataset.f;
    [...$('lfilter').querySelectorAll('button')].forEach(x => x.classList.toggle('on', x === b));
    drawLogPane();
  });
  $('jump').addEventListener('click', () => { S.logFollow = true; const b = $('log'); b.scrollTop = b.scrollHeight; });
  $('log').addEventListener('scroll', () => {
    const b = $('log'); S.logFollow = (b.scrollHeight - b.scrollTop - b.clientHeight) < 30;
  });
  $('ticker').addEventListener('click', () => { S.tab = 'logs'; S.view = 'console'; switchView('console'); drawTabs({}); drawLogPane(); });

  /* monitor filters */
  $('search').addEventListener('input', e => { S.reqFilter = e.target.value; drawRequestsView(); });
  $('mfilter').addEventListener('click', e => {
    const b = e.target.closest('button[data-f]'); if (!b) return;
    S.reqMode = b.dataset.f;
    [...$('mfilter').querySelectorAll('button')].forEach(x => x.classList.toggle('on', x === b));
    drawRequestsView();
  });
  $('clear').addEventListener('click', async () => {
    try { await fetch(proxied(S.base + '/api/monitor/clear'), { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{}' }); } catch (e) {}
    S.monitor.requests = []; S.selReq = null; drawRequestsView();
  });

  /* composers */
  $('chatSend').addEventListener('click', () => { const v = $('chatInput').value; $('chatInput').value = ''; sendChat(v); });
  $('chatInput').addEventListener('keydown', e => { if (e.key === 'Enter') $('chatSend').click(); });
  $('reqSend').addEventListener('click', () => { const v = $('reqInput').value; $('reqInput').value = ''; sendChat(v); });
  $('reqInput').addEventListener('keydown', e => { if (e.key === 'Enter') $('reqSend').click(); });
  $('chatThink').addEventListener('click', () => { S.think = !S.think; $('chatThink').classList.toggle('on', S.think); $('reqThink').classList.toggle('on', S.think); });
  $('reqThink').addEventListener('click', () => { S.think = !S.think; $('chatThink').classList.toggle('on', S.think); $('reqThink').classList.toggle('on', S.think); });
  $('chatThink').classList.add('on'); $('reqThink').classList.add('on');

  window.addEventListener('hashchange', () => {});
  document.addEventListener('click', e => {
    if (e.target.closest('.views')) return;
  });

  applyHash();
  window.addEventListener('hashchange', applyHash);

  poll();
  S.timer = setInterval(poll, 1000);
}

function applyHash() {
  const h = (location.hash || '').replace(/^#\/?/, '');
  if (h === 'requests' || h === 'chat') { switchView(h); return; }
  if (TABS.some(t => t[0] === h)) { S.tab = h; switchView('console'); }
  else if (h === 'console' || !h) { /* keep */ }
}

boot();
