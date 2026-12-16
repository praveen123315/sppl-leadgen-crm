/* =====================================================================
   SPPL Lead Hub - Phase 1 (dashboard, manual leads, no AI sending)
   Plain JavaScript + Supabase. All data rules are enforced in the database.
   ===================================================================== */
(function () {
  'use strict';

  const cfg = window.APP_CONFIG;
  const sb = window.supabase.createClient(cfg.supabaseUrl, cfg.supabaseKey);

  // ---------- App state (like a small in-memory sheet) ----------
  const S = {
    user: null, me: null,
    profiles: [], stages: [], leads: [], tasks: [], vendors: [], documents: [], settings: null,
    view: 'dashboard',
    filters: { track: 'all', q: '', industry: '', stage: '', source: '', owner: '' },
    openLeadId: null,
    tenders: null,
    tfilter: { q: '', open: true, gem: false, unassigned: false }
  };

  const TRACK = { domestic_oem: 'Domestic OEM', international_jv: 'International JV' };
  const INDUSTRY = { railway: 'Railway', defence: 'Defence', aerospace: 'Aerospace', oil_gas: 'Oil & Gas', other: 'Other' };
  const VSTATUS = { registered: 'Registered', in_progress: 'In progress', documents_pending: 'Documents pending', not_started: 'Not started' };
  const ACT = {
    email_sent: 'Email sent', follow_up: 'Follow-up', reply_received: 'Reply received', meeting_scheduled: 'Meeting scheduled',
    meeting_done: 'Meeting done', note: 'Note', status_change: 'Stage changed', track_change: 'Track changed', call: 'Call',
    alert: 'Alert', lead_created: 'Lead created'
  };

  // ---------- Small helpers ----------
  const $ = (sel, root = document) => root.querySelector(sel);
  const $$ = (sel, root = document) => Array.from(root.querySelectorAll(sel));
  function esc(v) {
    return String(v == null ? '' : v).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  }
  function fmtDate(d) {
    if (!d) return '';
    const dt = new Date(d);
    return dt.toLocaleDateString('en-IN', { day: '2-digit', month: 'short', year: 'numeric' });
  }
  function fmtDateTime(d) {
    if (!d) return '';
    return new Date(d).toLocaleString('en-IN', { day: '2-digit', month: 'short', year: 'numeric', hour: '2-digit', minute: '2-digit' });
  }
  function daysUntil(d) {
    if (!d) return null;
    const one = 86400000;
    const t = new Date(); t.setHours(0, 0, 0, 0);
    return Math.round((new Date(d + 'T00:00:00') - t) / one);
  }
  // Same rule as the database duplicate check
  function companyKey(name) {
    return String(name || '').toLowerCase()
      .replace(/\b(pvt|private|ltd|limited|llp|inc|gmbh|srl|s\.r\.l|se|co|company|corp|corporation|the)\b/g, '')
      .replace(/[^a-z0-9]+/g, ' ').trim();
  }
  function toast(msg, isErr) {
    const t = $('#toast');
    t.textContent = msg;
    t.className = 'toast' + (isErr ? ' err' : '');
    clearTimeout(toast._t);
    toast._t = setTimeout(() => t.classList.add('hidden'), 3500);
  }
  function fail(err, prefix) {
    console.error(err);
    let msg = (err && err.message) || String(err);
    if (err && err.code === '23505') msg = 'This already exists (duplicate).';
    toast((prefix ? prefix + ': ' : '') + msg, true);
  }
  const isAdmin = () => S.me && S.me.role === 'admin';
  const profileName = id => (S.profiles.find(p => p.id === id) || {}).full_name || '';
  const stageById = id => S.stages.find(s => s.id === id);
  const stagesFor = track => S.stages.filter(s => s.track === track).sort((a, b) => a.sort_order - b.sort_order);
  const leadById = id => S.leads.find(l => l.id === id);

  function sourceBadge(l) {
    return l.source === 'ai_found'
      ? '<span class="badge b-ai" title="Found by the AI agent">Found by AI</span>'
      : '<span class="badge b-manual" title="Added by a person">Added manually</span>';
  }
  function trackBadge(t) {
    return t === 'international_jv' ? '<span class="badge b-intl">International JV</span>' : '<span class="badge b-dom">Domestic OEM</span>';
  }
  function scoreBadge(s) {
    if (!s) return '';
    return `<span class="badge b-${s}">${s.charAt(0).toUpperCase() + s.slice(1)}</span>`;
  }
  function flagBadges(l) {
    let h = '';
    if (l.is_existing_customer) h += '<span class="badge b-green" title="AI will only create alerts for this company, never emails">Existing customer · alerts only</span>';
    if (l.do_not_contact) h += '<span class="badge b-red">Do not contact</span>';
    if (l.exclusivity_offered) h += '<span class="badge b-amber" title="' + esc(l.exclusivity_note || '') + '">Exclusivity offered</span>';
    return h;
  }
  function docStatus(d) {
    const n = daysUntil(d.valid_until);
    if (n === null) return '<span class="badge b-grey">No expiry date</span>';
    if (n < 0) return '<span class="badge b-red">Expired</span>';
    if (n <= 60) return `<span class="badge b-amber">Expires in ${n} days</span>`;
    return '<span class="badge b-green">Valid</span>';
  }

  // ---------- Modal ----------
  function openModal(html, onReady) {
    $('#modal').innerHTML = html;
    $('#modal-bg').classList.remove('hidden');
    $$('[data-close]', $('#modal')).forEach(b => b.addEventListener('click', closeModal));
    if (onReady) onReady($('#modal'));
  }
  function closeModal() { $('#modal-bg').classList.add('hidden'); $('#modal').innerHTML = ''; }

  // ---------- Data loading ----------
  async function loadAll() {
    const [p, st, l, t, v, d, s] = await Promise.all([
      sb.from('profiles').select('*').order('full_name'),
      sb.from('stages').select('*').order('track').order('sort_order'),
      sb.from('leads').select('*').order('updated_at', { ascending: false }),
      sb.from('tasks').select('*').eq('done', false).order('due_at', { ascending: true, nullsFirst: false }),
      sb.from('vendor_registrations').select('*'),
      sb.from('documents').select('*').order('valid_until', { ascending: true, nullsFirst: false }),
      sb.from('app_settings').select('*').eq('id', 1).maybeSingle()
    ]);
    for (const r of [p, st, l, t, v, d, s]) if (r.error) throw r.error;
    S.profiles = p.data; S.stages = st.data; S.leads = l.data; S.tasks = t.data;
    S.vendors = v.data; S.documents = d.data; S.settings = s.data;
    S.me = S.profiles.find(x => x.id === S.user.id) || null;
  }

  // ---------- Auth ----------
  async function boot() {
    const { data } = await sb.auth.getSession();
    if (data.session) await enterApp(data.session.user);
    else showLogin();
    sb.auth.onAuthStateChange((evt) => { if (evt === 'SIGNED_OUT') showLogin(); });
  }
  function showLogin() {
    $('#app').classList.add('hidden');
    $('#login-screen').classList.remove('hidden');
  }
  async function enterApp(user) {
    S.user = user;
    try {
      await loadAll();
    } catch (e) { fail(e, 'Could not load data'); return; }
    if (!S.me || !S.me.is_active) {
      await sb.auth.signOut();
      $('#login-error').textContent = 'Your account is not active in Lead Hub. Please contact the admin.';
      showLogin();
      return;
    }
    $('#login-screen').classList.add('hidden');
    $('#app').classList.remove('hidden');
    $('#me-name').textContent = S.me.full_name || S.me.email;
    $('#me-role').textContent = (S.me.role === 'admin' ? 'Admin' : 'Member') + ' · ' + S.me.email;
    $$('.admin-only').forEach(el => el.classList.toggle('hidden', !isAdmin()));
    render();
  }

  $('#login-form').addEventListener('submit', async (e) => {
    e.preventDefault();
    const btn = $('#login-btn');
    btn.disabled = true; $('#login-error').textContent = '';
    const { data, error } = await sb.auth.signInWithPassword({
      email: $('#login-email').value.trim(), password: $('#login-password').value
    });
    btn.disabled = false;
    if (error) { $('#login-error').textContent = 'Sign in failed: ' + error.message; return; }
    $('#login-password').value = '';
    await enterApp(data.user);
  });
  $('#btn-logout').addEventListener('click', () => sb.auth.signOut());
  $('#btn-password').addEventListener('click', () => {
    openModal(`
      <h3>Change your password</h3>
      <label>New password (at least 10 characters)<input type="password" id="pw1" autocomplete="new-password"></label>
      <label>Repeat new password<input type="password" id="pw2" autocomplete="new-password"></label>
      <p class="error" id="pw-err"></p>
      <div class="modal-actions"><button class="btn" data-close>Cancel</button><button class="btn primary" id="pw-save">Save password</button></div>`,
      (m) => $('#pw-save', m).addEventListener('click', async () => {
        const a = $('#pw1', m).value, b = $('#pw2', m).value;
        if (a.length < 10) { $('#pw-err', m).textContent = 'Use at least 10 characters.'; return; }
        if (a !== b) { $('#pw-err', m).textContent = 'The two passwords do not match.'; return; }
        const { error } = await sb.auth.updateUser({ password: a });
        if (error) { $('#pw-err', m).textContent = error.message; return; }
        closeModal(); toast('Password changed');
      }));
  });

  // ---------- Navigation ----------
  const TITLES = { dashboard: 'Dashboard', leads: 'Leads', tenders: 'Tenders (Tender Tiger)', tasks: 'Scheduled for you', vendors: 'Vendor registration', documents: 'Document library', users: 'Users' };
  $('#nav').addEventListener('click', (e) => {
    const a = e.target.closest('a[data-view]');
    if (!a) return;
    S.view = a.dataset.view;
    $$('#nav a').forEach(x => x.classList.toggle('active', x === a));
    render();
  });
  $('#btn-add-lead').addEventListener('click', () => openAddLead());
  $('#drawer-bg').addEventListener('click', closeDrawer);
  $('#modal-bg').addEventListener('click', (e) => { if (e.target.id === 'modal-bg') closeModal(); });

  function render() {
    $('#view-title').textContent = TITLES[S.view];
    renderPause();
    renderBanners();
    const myOpen = S.tasks.filter(t => t.assigned_to === S.me.id).length;
    const tb = $('#task-badge');
    tb.textContent = myOpen; tb.classList.toggle('hidden', !myOpen);
    const fn = { dashboard: viewDashboard, leads: viewLeads, tenders: () => viewTenders(true), tasks: viewTasks, vendors: viewVendors, documents: viewDocuments, users: viewUsers }[S.view];
    fn();
  }

  // ---------- Emergency Pause ----------
  function renderPause() {
    const box = $('#pause-box');
    const paused = !S.settings || S.settings.ai_sending_paused;
    box.className = 'pause-box ' + (paused ? 'paused' : 'running');
    box.innerHTML = paused
      ? `<span>⏸ AI sending paused</span><button class="btn small" id="pause-toggle">Resume</button>`
      : `<span>▶ AI sending active</span><button class="btn small danger" id="pause-toggle">PAUSE ALL</button>`;
    $('#pause-toggle').addEventListener('click', togglePause);
  }
  async function togglePause() {
    const paused = !S.settings || S.settings.ai_sending_paused;
    if (paused) {
      openModal(`<h3>Resume AI sending?</h3>
        <p>In Phase 1 the AI does not send any emails yet, so this switch has no effect until Phase 3.</p>
        <p>Only resume when the team has agreed. Anyone can press <b>PAUSE ALL</b> at any time.</p>
        <div class="modal-actions"><button class="btn" data-close>Cancel</button><button class="btn success" id="do-resume">Resume</button></div>`,
        (m) => $('#do-resume', m).addEventListener('click', async () => { closeModal(); await setPause(false, null); }));
    } else {
      await setPause(true, 'Paused by ' + (S.me.full_name || S.me.email));
    }
  }
  async function setPause(val, reason) {
    const { data, error } = await sb.from('app_settings')
      .update({ ai_sending_paused: val, paused_reason: reason, updated_by: S.me.id }).eq('id', 1).select().maybeSingle();
    if (error) return fail(error, 'Could not change the switch');
    S.settings = data; renderPause();
    toast(val ? 'All AI sending paused' : 'AI sending resumed');
  }

  // ---------- Banners (exclusivity conflict, expired documents) ----------
  function renderBanners() {
    let h = '';
    const excl = S.leads.filter(l => l.track === 'international_jv' && l.exclusivity_offered && !(stageById(l.stage_id) || {}).is_closed);
    if (excl.length > 1) {
      h += `<div class="banner warn"><b>Exclusivity conflict:</b> India exclusivity has been offered to ${excl.length} open partners (${excl.map(l => esc(l.company_name)).join(', ')}). Only one can receive it.</div>`;
    }
    const expired = S.documents.filter(d => d.valid_until && daysUntil(d.valid_until) < 0);
    if (expired.length) {
      h += `<div class="banner danger"><b>${expired.length} document(s) expired:</b> ${expired.map(d => esc(d.name)).join(', ')}. Do not send these to customers until renewed copies are uploaded.</div>`;
    }
    $('#banner-area').innerHTML = h;
  }

  // ---------- Dashboard ----------
  function viewDashboard() {
    const L = S.leads;
    const open = L.filter(l => !(stageById(l.stage_id) || {}).is_closed);
    const dom = L.filter(l => l.track === 'domestic_oem').length;
    const intl = L.length - dom;
    const ai = L.filter(l => l.source === 'ai_found').length;
    const myTasks = S.tasks.filter(t => t.assigned_to === S.me.id);
    const expSoon = S.documents.filter(d => { const n = daysUntil(d.valid_until); return n !== null && n >= 0 && n <= 60; });

    const kpi = (n, l) => `<div class="card kpi"><div class="num">${n}</div><div class="lbl">${l}</div></div>`;
    let h = `<div class="grid kpis">
      ${kpi(L.length, 'Total leads')}${kpi(open.length, 'Open leads')}${kpi(dom, 'Domestic OEM')}${kpi(intl, 'International JV')}
      ${kpi(ai, 'Found by AI')}${kpi(L.length - ai, 'Added manually')}${kpi(myTasks.length, 'Scheduled for you')}${kpi(expSoon.length, 'Docs expiring ≤60 days')}
    </div>`;

    for (const track of ['domestic_oem', 'international_jv']) {
      h += `<div class="card" style="margin-bottom:14px"><h3>${TRACK[track]} pipeline</h3><div class="pipeline">`;
      for (const st of stagesFor(track)) {
        const items = L.filter(l => l.stage_id === st.id);
        h += `<div class="stage-col"><h4><span>${esc(st.name)}</span><span>${items.length}</span></h4>
          ${items.map(l => `<div class="stage-card" data-lead="${l.id}"><b>${esc(l.company_name)}</b><div class="badges">${sourceBadge(l)}${scoreBadge(l.lead_score)}</div></div>`).join('')}
        </div>`;
      }
      h += `</div></div>`;
    }

    const nextSteps = open.filter(l => l.next_step).sort((a, b) => (a.next_step_due || '9999').localeCompare(b.next_step_due || '9999')).slice(0, 10);
    h += `<div class="grid two-col">
      <div class="card"><h3>Next steps</h3>${nextSteps.length ? `<table><tbody>${nextSteps.map(l =>
        `<tr class="click" data-lead="${l.id}"><td><b>${esc(l.company_name)}</b><div class="tiny muted">${esc(l.next_step)}</div></td><td class="tiny">${l.next_step_due ? fmtDate(l.next_step_due) : '<span class="muted">No date</span>'}</td></tr>`).join('')}</tbody></table>` : '<div class="empty">No next steps recorded</div>'}</div>
      <div class="card"><h3>Scheduled for you</h3>${myTasks.length ? `<table><tbody>${myTasks.slice(0, 8).map(t =>
        `<tr><td>${esc(t.title)}<div class="tiny muted">${t.lead_id ? esc((leadById(t.lead_id) || {}).company_name || '') : ''}</div></td><td class="tiny">${t.due_at ? fmtDateTime(t.due_at) : ''}</td></tr>`).join('')}</tbody></table>` : '<div class="empty">Nothing scheduled for you</div>'}</div>
    </div>`;
    $('#view').innerHTML = h;
    $$('[data-lead]', $('#view')).forEach(el => el.addEventListener('click', () => openLead(Number(el.dataset.lead))));
  }

  // ---------- Leads list ----------
  function viewLeads() {
    const f = S.filters;
    const stageOpts = f.track === 'all' ? S.stages : stagesFor(f.track);
    let h = `<div class="toolbar">
      <div class="seg" id="seg-track">
        <button data-t="all" class="${f.track === 'all' ? 'on' : ''}">All</button>
        <button data-t="domestic_oem" class="${f.track === 'domestic_oem' ? 'on' : ''}">Domestic OEM</button>
        <button data-t="international_jv" class="${f.track === 'international_jv' ? 'on' : ''}">International JV</button>
      </div>
      <input class="grow" id="f-q" placeholder="Search company, country, notes…" value="${esc(f.q)}">
      <select id="f-industry"><option value="">All industries</option>${Object.entries(INDUSTRY).map(([k, v]) => `<option value="${k}" ${f.industry === k ? 'selected' : ''}>${v}</option>`).join('')}</select>
      <select id="f-stage"><option value="">All stages</option>${stageOpts.map(s => `<option value="${s.id}" ${String(f.stage) === String(s.id) ? 'selected' : ''}>${esc(s.name)}${f.track === 'all' ? ' (' + (s.track === 'domestic_oem' ? 'Dom' : 'Intl') + ')' : ''}</option>`).join('')}</select>
      <select id="f-source"><option value="">AI + manual</option><option value="ai_found" ${f.source === 'ai_found' ? 'selected' : ''}>Found by AI</option><option value="manual" ${f.source === 'manual' ? 'selected' : ''}>Added manually</option></select>
      <select id="f-owner"><option value="">All owners</option><option value="none" ${f.owner === 'none' ? 'selected' : ''}>Unassigned</option>${S.profiles.map(p => `<option value="${p.id}" ${f.owner === p.id ? 'selected' : ''}>${esc(p.full_name)}</option>`).join('')}</select>
      ${isAdmin() ? '<button class="btn" id="bulk-enrich" title="AI researches every lead that has no score yet">✨ Research all unscored</button>' : ''}
    </div>`;

    const q = f.q.toLowerCase();
    const rows = S.leads.filter(l =>
      (f.track === 'all' || l.track === f.track) &&
      (!f.industry || l.industry === f.industry) &&
      (!f.stage || String(l.stage_id) === String(f.stage)) &&
      (!f.source || l.source === f.source) &&
      (!f.owner || (f.owner === 'none' ? !l.assigned_to : l.assigned_to === f.owner)) &&
      (!q || [l.company_name, l.country, l.notes, l.next_step].join(' ').toLowerCase().includes(q))
    );

    h += `<div class="table-wrap"><table><thead><tr>
      <th>Company</th><th>Source</th><th>Track</th><th>Industry</th><th>Country</th><th>Stage</th><th>Owner</th><th>Score</th><th>Next step</th><th>Updated</th>
    </tr></thead><tbody>`;
    h += rows.length ? rows.map(l => `<tr class="click" data-lead="${l.id}">
      <td><b>${esc(l.company_name)}</b><div class="badges">${flagBadges(l)}</div></td>
      <td>${sourceBadge(l)}</td><td>${trackBadge(l.track)}</td><td>${INDUSTRY[l.industry] || ''}</td><td>${esc(l.country)}</td>
      <td>${esc((stageById(l.stage_id) || {}).name || '')}</td><td>${esc(profileName(l.assigned_to)) || '<span class="muted">—</span>'}</td>
      <td>${scoreBadge(l.lead_score)}</td>
      <td class="tiny">${esc(l.next_step || '')}${l.next_step_due ? '<div class="muted">' + fmtDate(l.next_step_due) + '</div>' : ''}</td>
      <td class="tiny muted">${fmtDate(l.updated_at)}</td></tr>`).join('')
      : `<tr><td colspan="10" class="empty">No leads match these filters</td></tr>`;
    h += `</tbody></table></div><p class="tiny muted">${rows.length} of ${S.leads.length} leads</p>`;
    $('#view').innerHTML = h;

    $$('#seg-track button').forEach(b => b.addEventListener('click', () => { f.track = b.dataset.t; f.stage = ''; viewLeads(); }));
    const qi = $('#f-q');
    qi.addEventListener('input', () => { f.q = qi.value; clearTimeout(viewLeads._t); viewLeads._t = setTimeout(() => { viewLeads(); const n = $('#f-q'); n.focus(); n.setSelectionRange(n.value.length, n.value.length); }, 250); });
    $('#f-industry').addEventListener('change', e => { f.industry = e.target.value; viewLeads(); });
    $('#f-stage').addEventListener('change', e => { f.stage = e.target.value; viewLeads(); });
    $('#f-source').addEventListener('change', e => { f.source = e.target.value; viewLeads(); });
    $('#f-owner').addEventListener('change', e => { f.owner = e.target.value; viewLeads(); });
    $$('tr[data-lead]').forEach(tr => tr.addEventListener('click', () => openLead(Number(tr.dataset.lead))));
    const be = $('#bulk-enrich');
    if (be) be.addEventListener('click', bulkEnrich);
  }

  // ---------- AI research (Edge Function "enrich-lead") ----------
  async function enrichLead(id) {
    const { data, error } = await sb.functions.invoke('enrich-lead', { body: { lead_id: id } });
    if (error) {
      let m = error.message;
      try { const j = await error.context.json(); if (j && j.error) m = j.error; } catch (_) { /* keep default */ }
      throw new Error(m);
    }
    if (data && data.error) throw new Error(data.error);
    return data;
  }
  async function refreshLeads() {
    const r = await sb.from('leads').select('*').order('updated_at', { ascending: false });
    if (!r.error) S.leads = r.data;
  }
  function bulkEnrich() {
    const todo = S.leads.filter(l => !l.lead_score && !l.do_not_contact);
    if (!todo.length) return toast('Every lead already has a score');
    openModal(`<h3>Research ${todo.length} leads with AI?</h3>
      <p>The AI will read public web pages for each lead, one after another (about a minute each). It adds a score, a summary and unverified contacts. <b>It does not send any email.</b></p>
      <p class="tiny muted" id="bulk-msg">Keep this window open until it finishes.</p>
      <div class="modal-actions"><button class="btn" data-close id="bulk-cancel">Cancel</button><button class="btn primary" id="bulk-go">Start</button></div>`,
      (m) => $('#bulk-go', m).addEventListener('click', async () => {
        $('#bulk-go', m).disabled = true; let stop = false, done = 0, failed = 0, lastErr = '';
        $('#bulk-cancel', m).addEventListener('click', () => { stop = true; });
        for (const l of todo) {
          if (stop) break;
          $('#bulk-msg', m).textContent = `Researching ${l.company_name}… (${done + failed + 1} of ${todo.length})`;
          try { await enrichLead(l.id); done++; } catch (e) { failed++; lastErr = e.message; if (/GEMINI|API key|429|quota/i.test(lastErr)) break; }
        }
        await refreshLeads(); closeModal(); render();
        toast(`AI research finished: ${done} done${failed ? ', ' + failed + ' failed (' + lastErr.slice(0, 80) + ')' : ''}`, failed > 0 && done === 0);
      }));
  }

  // ---------- Add lead (with duplicate check) ----------
  function openAddLead() {
    openModal(`
      <h3>Add a lead</h3>
      <div class="form-grid">
        <label class="full">Company name<input id="al-name" required></label>
        <p class="error full" id="al-dup"></p>
        <label>Track<select id="al-track"><option value="domestic_oem">Domestic OEM</option><option value="international_jv">International JV</option></select></label>
        <label>Industry<select id="al-ind">${Object.entries(INDUSTRY).map(([k, v]) => `<option value="${k}">${v}</option>`).join('')}</select></label>
        <label>Country<input id="al-country" value="India"></label>
        <label>Website<input id="al-web" placeholder="https://"></label>
        <label>Owner<select id="al-owner"><option value="">Unassigned</option>${S.profiles.map(p => `<option value="${p.id}" ${p.id === S.me.id ? 'selected' : ''}>${esc(p.full_name)}</option>`).join('')}</select></label>
        <label>Stage<select id="al-stage"></select></label>
        <label class="full check"><input type="checkbox" id="al-cust"> Existing customer (AI will only create alerts, never emails)</label>
        <label class="full">Notes<textarea id="al-notes"></textarea></label>
      </div>
      <h4 style="margin:6px 0 8px">First contact (optional)</h4>
      <div class="form-grid">
        <label>Name<input id="al-cname"></label>
        <label>Designation<input id="al-cdes"></label>
        <label>Email<input id="al-cemail" type="email"></label>
        <label>Phone<input id="al-cphone"></label>
      </div>
      <p class="tiny muted">The lead is saved with the source tag <b>Added manually</b>.</p>
      <div class="modal-actions"><button class="btn" data-close>Cancel</button><button class="btn primary" id="al-save">Save lead</button></div>`,
      (m) => {
        const fillStages = () => { $('#al-stage', m).innerHTML = stagesFor($('#al-track', m).value).map(s => `<option value="${s.id}">${esc(s.name)}</option>`).join(''); };
        fillStages();
        $('#al-track', m).addEventListener('change', () => {
          fillStages();
          if ($('#al-track', m).value === 'international_jv' && $('#al-country', m).value === 'India') $('#al-country', m).value = '';
        });
        $('#al-name', m).addEventListener('input', () => {
          const k = companyKey($('#al-name', m).value);
          const dup = k && S.leads.find(l => companyKey(l.company_name) === k);
          $('#al-dup', m).innerHTML = dup ? `Already in Lead Hub as <a data-open="${dup.id}">${esc(dup.company_name)}</a>. Open it instead of adding again.` : '';
          const a = $('[data-open]', m);
          if (a) a.addEventListener('click', () => { closeModal(); openLead(dup.id); });
        });
        $('#al-save', m).addEventListener('click', async () => {
          const name = $('#al-name', m).value.trim();
          if (!name) { $('#al-dup', m).textContent = 'Company name is required.'; return; }
          const track = $('#al-track', m).value;
          const row = {
            company_name: name, track, industry: $('#al-ind', m).value,
            country: $('#al-country', m).value.trim() || 'Unknown',
            timezone: track === 'domestic_oem' ? 'Asia/Kolkata' : 'UTC',
            website: $('#al-web', m).value.trim() || null, source: 'manual',
            discovered_by: S.me.full_name || S.me.email,
            assigned_to: $('#al-owner', m).value || null, stage_id: Number($('#al-stage', m).value),
            is_existing_customer: $('#al-cust', m).checked, notes: $('#al-notes', m).value.trim() || null
          };
          $('#al-save', m).disabled = true;
          const { data, error } = await sb.from('leads').insert(row).select().single();
          if (error) {
            $('#al-save', m).disabled = false;
            if (error.code === '23505') { $('#al-dup', m).textContent = 'This company is already in Lead Hub (duplicate check).'; return; }
            return fail(error, 'Could not save');
          }
          const cname = $('#al-cname', m).value.trim();
          if (cname) {
            const { error: ce } = await sb.from('contacts').insert({
              lead_id: data.id, name: cname, designation: $('#al-cdes', m).value.trim() || null,
              email: $('#al-cemail', m).value.trim() || null, phone: $('#al-cphone', m).value.trim() || null, is_primary: true
            });
            if (ce) fail(ce, 'Lead saved, but contact failed');
          }
          S.leads.unshift(data);
          closeModal(); toast('Lead added'); render(); openLead(data.id);
        });
      });
  }

  // ---------- Lead drawer ----------
  function closeDrawer() { $('#drawer').classList.add('hidden'); $('#drawer-bg').classList.add('hidden'); S.openLeadId = null; }

  async function openLead(id) {
    S.openLeadId = id;
    const l = leadById(id);
    if (!l) return;
    $('#drawer').innerHTML = `<div class="drawer-head"><button class="btn small close" id="dr-close">Close ✕</button><h3>${esc(l.company_name)}</h3><div class="empty">Loading…</div></div>`;
    $('#drawer').classList.remove('hidden'); $('#drawer-bg').classList.remove('hidden');
    $('#dr-close').addEventListener('click', closeDrawer);
    const [c, a, t] = await Promise.all([
      sb.from('contacts').select('*').eq('lead_id', id).order('is_primary', { ascending: false }),
      sb.from('activities').select('*').eq('lead_id', id).order('occurred_at', { ascending: false }),
      sb.from('tasks').select('*').eq('lead_id', id).order('done').order('due_at')
    ]);
    if (c.error || a.error || t.error) return fail(c.error || a.error || t.error, 'Could not load lead');
    if (S.openLeadId !== id) return;
    renderLead(l, c.data, a.data, t.data);
  }

  function renderLead(l, contacts, acts, tasks) {
    const st = stageById(l.stage_id) || {};
    const vreg = S.vendors.find(v => v.lead_id === l.id);
    const intl = l.track === 'international_jv';
    const h = `
    <div class="drawer-head">
      <button class="btn small close" id="dr-close">Close ✕</button>
      <h3>${esc(l.company_name)}</h3>
      <div class="badges">${sourceBadge(l)}${trackBadge(l.track)}<span class="badge b-grey">${esc(st.name || '')}</span>${scoreBadge(l.lead_score)}${flagBadges(l)}</div>
      <div class="tiny muted" style="margin-top:6px">Added by ${esc(l.discovered_by)} on ${fmtDate(l.created_at)} · ${esc(INDUSTRY[l.industry])} · ${esc(l.country)}${l.website ? ` · <a href="${esc(l.website)}" target="_blank" rel="noopener">website</a>` : ''}</div>
    </div>
    <div class="drawer-body">
      <div class="card"><h3>Lead details</h3>
        <div class="enrich-row"><button class="btn small" id="ld-enrich">✨ Research with AI</button>
          <span class="tiny muted" id="ld-enrich-msg">AI reads public web pages only. It adds a score, a summary and unverified contacts. It never sends any email.</span></div>
        <div class="form-grid">
          <label>Stage<select id="ld-stage">${stagesFor(l.track).map(s => `<option value="${s.id}" ${s.id === l.stage_id ? 'selected' : ''}>${esc(s.name)}</option>`).join('')}</select></label>
          <label>Track<select id="ld-track"><option value="domestic_oem" ${!intl ? 'selected' : ''}>Domestic OEM</option><option value="international_jv" ${intl ? 'selected' : ''}>International JV</option></select></label>
          <label>Owner<select id="ld-owner"><option value="">Unassigned</option>${S.profiles.map(p => `<option value="${p.id}" ${p.id === l.assigned_to ? 'selected' : ''}>${esc(p.full_name)}</option>`).join('')}</select></label>
          <label>Industry<select id="ld-ind">${Object.entries(INDUSTRY).map(([k, v]) => `<option value="${k}" ${k === l.industry ? 'selected' : ''}>${v}</option>`).join('')}</select></label>
          <label>Country<input id="ld-country" value="${esc(l.country)}"></label>
          <label>Time zone<input id="ld-tz" value="${esc(l.timezone)}"></label>
          <label>Website<input id="ld-web" value="${esc(l.website || '')}"></label>
          <label>Lead score<select id="ld-score"><option value="">Not scored</option>${['hot', 'warm', 'cold'].map(s => `<option value="${s}" ${l.lead_score === s ? 'selected' : ''}>${s}</option>`).join('')}</select></label>
          <label class="full">Next step<input id="ld-next" value="${esc(l.next_step || '')}"></label>
          <label>Next step due<input type="date" id="ld-due" value="${esc(l.next_step_due || '')}"></label>
          <label>Lost / closed reason<input id="ld-lost" value="${esc(l.lost_reason || '')}"></label>
          <label class="full check"><input type="checkbox" id="ld-cust" ${l.is_existing_customer ? 'checked' : ''}> Existing customer (AI alerts only, never emails)</label>
          <label class="full check"><input type="checkbox" id="ld-dnc" ${l.do_not_contact ? 'checked' : ''}> Do not contact</label>
          <label class="full check"><input type="checkbox" id="ld-excl" ${l.exclusivity_offered ? 'checked' : ''}> India exclusivity offered</label>
          <label class="full">Exclusivity note<input id="ld-excl-note" value="${esc(l.exclusivity_note || '')}"></label>
          ${intl ? `
          <label class="full">Application<input id="ld-app" value="${esc(l.application || '')}"></label>
          <label class="full">Specification<input id="ld-spec" value="${esc(l.specification || '')}"></label>
          <label>Current supplier<input id="ld-sup" value="${esc(l.current_supplier || '')}"></label>
          <label>Annual volume<input id="ld-vol" value="${esc(l.annual_volume || '')}"></label>
          <label class="full">Timing<input id="ld-timing" value="${esc(l.timing || '')}"></label>` : ''}
          <label class="full">Notes<textarea id="ld-notes">${esc(l.notes || '')}</textarea></label>
        </div>
        <div class="modal-actions"><button class="btn primary" id="ld-save">Save changes</button></div>
      </div>

      <div class="card"><h3>Contacts</h3>
        ${contacts.length ? `<table><thead><tr><th>Name</th><th>Designation</th><th>Email</th><th>Phone</th></tr></thead><tbody>
          ${contacts.map(c => `<tr><td>${esc(c.name)}${c.is_primary ? ' <span class="badge b-grey">Primary</span>' : ''}${c.verified ? ' <span class="badge b-green">Verified</span>' : ' <span class="badge b-amber">Not verified yet</span> <a data-verify="' + c.id + '" class="tiny">mark verified</a>'}</td><td>${esc(c.designation || '')}</td><td>${esc(c.email || '')}</td><td>${esc(c.phone || '')}</td></tr>`).join('')}
        </tbody></table>` : '<div class="empty">No contacts yet</div>'}
        <div class="modal-actions"><button class="btn small" id="ld-add-contact">+ Add contact</button></div>
      </div>

      ${l.track === 'domestic_oem' ? `<div class="card"><h3>Vendor registration</h3>
        <div class="form-grid">
          <label>Status<select id="vr-status">${Object.entries(VSTATUS).map(([k, v]) => `<option value="${k}" ${(vreg ? vreg.status : 'not_started') === k ? 'selected' : ''}>${v}</option>`).join('')}</select></label>
          <label>Portal<input id="vr-portal" value="${esc(vreg ? vreg.portal || '' : '')}"></label>
          <label class="full">Notes<input id="vr-notes" value="${esc(vreg ? vreg.notes || '' : '')}"></label>
        </div>
        <div class="modal-actions"><button class="btn small" id="vr-save">Save registration</button></div></div>` : ''}

      <div class="card"><h3>Tasks for this lead</h3>
        ${tasks.length ? `<table><tbody>${tasks.map(t => `<tr><td>${t.done ? '✅' : '⬜'} ${esc(t.title)}<div class="tiny muted">${esc(profileName(t.assigned_to))}${t.created_by_ai ? ' · created by AI' : ''}</div></td><td class="tiny">${t.due_at ? fmtDateTime(t.due_at) : ''}</td></tr>`).join('')}</tbody></table>` : '<div class="empty">No tasks</div>'}
        <div class="modal-actions"><button class="btn small" id="ld-add-task">+ Schedule task</button></div>
      </div>

      <div class="card"><h3>Timeline</h3>
        <div class="form-grid">
          <label>Log type<select id="act-type"><option value="note">Note</option><option value="call">Call</option><option value="email_sent">Email sent (manually)</option><option value="reply_received">Reply received</option><option value="meeting_scheduled">Meeting scheduled</option><option value="meeting_done">Meeting done</option></select></label>
          <label>Subject<input id="act-subj"></label>
          <label class="full">Details<textarea id="act-body"></textarea></label>
        </div>
        <div class="modal-actions"><button class="btn small primary" id="act-save">Add to timeline</button></div>
        <ul class="timeline">${acts.map(a => `<li class="${a.actor_type}">
          <div class="meta">${fmtDateTime(a.occurred_at)} · <b>${esc(ACT[a.type] || a.type)}</b> · ${a.actor_type === 'ai' ? '<span class="badge b-ai">AI</span>' : esc(a.actor_name || '')}</div>
          ${a.subject ? `<div class="subj">${esc(a.subject)}</div>` : ''}
          ${a.content ? `<div class="body">${esc(a.content)}</div>` : ''}</li>`).join('') || '<div class="empty">No activity yet</div>'}</ul>
        <p class="tiny muted">The timeline cannot be edited or deleted. Every entry stays as a permanent record.</p>
      </div>
    </div>`;
    $('#drawer').innerHTML = h;
    $('#dr-close').addEventListener('click', closeDrawer);

    $('#ld-track').addEventListener('change', () => {
      const v = $('#ld-track').value;
      if (v !== l.track) $('#ld-stage').innerHTML = stagesFor(v).map(s => `<option value="${s.id}">${esc(s.name)}</option>`).join('');
    });
    $('#ld-save').addEventListener('click', async () => {
      const g = id => { const e = $('#' + id); return e ? e.value.trim() : undefined; };
      const upd = {
        stage_id: Number(g('ld-stage')), track: g('ld-track'), assigned_to: g('ld-owner') || null, industry: g('ld-ind'),
        country: g('ld-country') || 'Unknown', timezone: g('ld-tz') || 'UTC', website: g('ld-web') || null,
        lead_score: g('ld-score') || null, next_step: g('ld-next') || null, next_step_due: g('ld-due') || null,
        lost_reason: g('ld-lost') || null, is_existing_customer: $('#ld-cust').checked, do_not_contact: $('#ld-dnc').checked,
        exclusivity_offered: $('#ld-excl').checked, exclusivity_note: g('ld-excl-note') || null, notes: g('ld-notes') || null
      };
      if ($('#ld-app')) Object.assign(upd, { application: g('ld-app') || null, specification: g('ld-spec') || null, current_supplier: g('ld-sup') || null, annual_volume: g('ld-vol') || null, timing: g('ld-timing') || null });
      const { data, error } = await sb.from('leads').update(upd).eq('id', l.id).select().single();
      if (error) return fail(error, 'Could not save');
      Object.assign(l, data);
      toast('Saved'); render(); openLead(l.id);
    });
    $('#ld-add-contact').addEventListener('click', () => addContact(l));
    $$('[data-verify]', $('#drawer')).forEach(a => a.addEventListener('click', async () => {
      const { error } = await sb.from('contacts').update({ verified: true }).eq('id', Number(a.dataset.verify));
      if (error) return fail(error, 'Could not update contact');
      toast('Contact marked verified'); openLead(l.id);
    }));
    $('#ld-enrich').addEventListener('click', async () => {
      const btn = $('#ld-enrich'), msg = $('#ld-enrich-msg');
      btn.disabled = true; msg.textContent = 'AI is researching this company on the web… this takes up to a minute.';
      try {
        await enrichLead(l.id);
        toast('AI research added to the timeline'); await refreshLeads(); render(); openLead(l.id);
      } catch (e) {
        btn.disabled = false; msg.textContent = 'AI research failed: ' + e.message;
      }
    });
    $('#ld-add-task').addEventListener('click', () => addTask(l));
    const vrs = $('#vr-save');
    if (vrs) vrs.addEventListener('click', async () => {
      const row = { lead_id: l.id, status: $('#vr-status').value, portal: $('#vr-portal').value.trim() || null, notes: $('#vr-notes').value.trim() || null };
      const { data, error } = await sb.from('vendor_registrations').upsert(row, { onConflict: 'lead_id' }).select().single();
      if (error) return fail(error, 'Could not save registration');
      S.vendors = S.vendors.filter(v => v.lead_id !== l.id).concat(data);
      toast('Registration saved');
    });
    $('#act-save').addEventListener('click', async () => {
      const subj = $('#act-subj').value.trim(), body = $('#act-body').value.trim();
      if (!subj && !body) return toast('Write a subject or details first', true);
      const { error } = await sb.from('activities').insert({
        lead_id: l.id, type: $('#act-type').value, actor_type: 'human', actor_id: S.me.id,
        actor_name: S.me.full_name || S.me.email, subject: subj || null, content: body || null
      });
      if (error) return fail(error, 'Could not add to timeline');
      await sb.from('leads').update({ updated_at: new Date().toISOString() }).eq('id', l.id);
      toast('Added to timeline'); openLead(l.id);
    });
  }

  function addContact(l) {
    openModal(`<h3>Add contact · ${esc(l.company_name)}</h3>
      <div class="form-grid">
        <label>Name<input id="c-name"></label><label>Designation<input id="c-des"></label>
        <label>Department<input id="c-dep"></label><label>Email<input id="c-email" type="email"></label>
        <label>Phone<input id="c-phone"></label>
        <label class="check"><input type="checkbox" id="c-primary"> Primary contact</label>
      </div>
      <div class="modal-actions"><button class="btn" data-close>Cancel</button><button class="btn primary" id="c-save">Save contact</button></div>`,
      (m) => $('#c-save', m).addEventListener('click', async () => {
        const name = $('#c-name', m).value.trim();
        if (!name) return toast('Name is required', true);
        const { error } = await sb.from('contacts').insert({
          lead_id: l.id, name, designation: $('#c-des', m).value.trim() || null, department: $('#c-dep', m).value.trim() || null,
          email: $('#c-email', m).value.trim() || null, phone: $('#c-phone', m).value.trim() || null, is_primary: $('#c-primary', m).checked
        });
        if (error) return fail(error, 'Could not save contact');
        closeModal(); toast('Contact added'); openLead(l.id);
      }));
  }

  function addTask(l) {
    openModal(`<h3>Schedule a task${l ? ' · ' + esc(l.company_name) : ''}</h3>
      <label>Task<input id="t-title" placeholder="e.g. Call purchase head, send TDS"></label>
      <div class="form-grid">
        <label>For<select id="t-who">${S.profiles.map(p => `<option value="${p.id}" ${p.id === S.me.id ? 'selected' : ''}>${esc(p.full_name)}</option>`).join('')}</select></label>
        <label>Due<input type="datetime-local" id="t-due"></label>
      </div>
      <label>Details<textarea id="t-desc"></textarea></label>
      <div class="modal-actions"><button class="btn" data-close>Cancel</button><button class="btn primary" id="t-save">Save task</button></div>`,
      (m) => $('#t-save', m).addEventListener('click', async () => {
        const title = $('#t-title', m).value.trim();
        if (!title) return toast('Write the task first', true);
        const due = $('#t-due', m).value;
        const { data, error } = await sb.from('tasks').insert({
          lead_id: l ? l.id : null, assigned_to: $('#t-who', m).value, title, description: $('#t-desc', m).value.trim() || null,
          due_at: due ? new Date(due).toISOString() : null
        }).select().single();
        if (error) return fail(error, 'Could not save task');
        S.tasks.push(data);
        closeModal(); toast('Task scheduled'); render(); if (l) openLead(l.id);
      }));
  }

  // ---------- Scheduled for you ----------
  function viewTasks() {
    const mine = S.tasks.filter(t => t.assigned_to === S.me.id);
    const others = S.tasks.filter(t => t.assigned_to !== S.me.id);
    const table = (list, showWho) => list.length ? `<div class="table-wrap"><table><thead><tr><th></th><th>Task</th><th>Lead</th>${showWho ? '<th>For</th>' : ''}<th>Due</th></tr></thead><tbody>
      ${list.map(t => { const ld = leadById(t.lead_id); const late = t.due_at && new Date(t.due_at) < new Date();
        return `<tr><td><button class="btn small success" data-done="${t.id}">Done</button></td>
        <td><b>${esc(t.title)}</b>${t.created_by_ai ? ' <span class="badge b-ai">AI</span>' : ''}<div class="tiny muted">${esc(t.description || '')}</div></td>
        <td>${ld ? `<a data-lead="${ld.id}">${esc(ld.company_name)}</a>` : '<span class="muted">—</span>'}</td>
        ${showWho ? `<td>${esc(profileName(t.assigned_to))}</td>` : ''}
        <td class="tiny">${t.due_at ? `<span class="${late ? 'badge b-red' : ''}">${fmtDateTime(t.due_at)}</span>` : ''}</td></tr>`; }).join('')}
      </tbody></table></div>` : '<div class="card empty">Nothing here</div>';
    $('#view').innerHTML = `
      <div class="toolbar"><button class="btn" id="t-new">+ Schedule task</button>
      <span class="tiny muted">Meetings, calls and decisions that need a person. The AI never sends final commercial terms; it puts them here.</span></div>
      <h3 style="margin:6px 0 10px">For you (${mine.length})</h3>${table(mine, false)}
      <h3 style="margin:18px 0 10px">For the rest of the team (${others.length})</h3>${table(others, true)}`;
    $('#t-new').addEventListener('click', () => addTask(null));
    $$('[data-lead]', $('#view')).forEach(a => a.addEventListener('click', () => openLead(Number(a.dataset.lead))));
    $$('[data-done]').forEach(b => b.addEventListener('click', async () => {
      const id = Number(b.dataset.done);
      const { error } = await sb.from('tasks').update({ done: true, done_at: new Date().toISOString() }).eq('id', id);
      if (error) return fail(error, 'Could not update task');
      S.tasks = S.tasks.filter(t => t.id !== id); toast('Task done'); render();
    }));
  }

  // ---------- Tenders (daily Tender Tiger log -> import-tender function -> leads) ----------
  async function loadTenders() {
    const { data, error } = await sb.from('activities')
      .select('id, lead_id, occurred_at, subject, content, metadata')
      .eq('type', 'alert').eq('metadata->>source', 'tender_tiger_log')
      .order('occurred_at', { ascending: false }).limit(1000);
    if (error) { fail(error, 'Could not load tenders'); return []; }
    return (data || []).map(a => {
      const m = a.metadata || {};
      const lines = String(a.content || '').split('\n');
      return {
        id: a.id, lead_id: a.lead_id, found: a.occurred_at, tid: m.tid || '', due: m.due || null,
        gem: m.gem || '', kw: m.keywords || '', partner: !!m.partner_product, sector: m.sector || '',
        req: (lines[0] || '').replace(/^Tender\s+\S+:\s*/, ''),
        loc: ((lines[1] || '').match(/\(([^)]*)\)\s*$/) || [])[1] || ''
      };
    });
  }

  async function viewTenders(reload) {
    const f = S.tfilter;
    if (reload || !S.tenders) {
      $('#view').innerHTML = '<div class="card empty">Loading tenders…</div>';
      S.tenders = await loadTenders();
      if (S.view !== 'tenders') return;
    }
    const all = S.tenders.map(t => ({ t, l: leadById(t.lead_id), d: daysUntil(t.due) }));
    const isOpen = x => x.d === null || x.d >= 0;
    const q = f.q.toLowerCase();
    const rows = all.filter(x =>
      (!f.open || isOpen(x)) && (!f.gem || /^yes/i.test(x.t.gem)) && (!f.unassigned || (x.l && !x.l.assigned_to)) &&
      (!q || [x.t.tid, x.t.req, x.t.kw, x.t.loc, x.t.sector, x.l ? x.l.company_name : ''].join(' ').toLowerCase().includes(q)))
      .sort((a, b) => (isOpen(b) - isOpen(a)) || ((isOpen(a) ? 1 : -1) * ((a.d === null ? 9999 : a.d) - (b.d === null ? 9999 : b.d))));
    const open = all.filter(isOpen), soon = open.filter(x => x.d !== null && x.d <= 3);
    const noOwner = open.filter(x => x.l && !x.l.assigned_to);
    const dueBadge = x => {
      if (x.t.due === null) return '<span class="badge b-grey">No date</span>';
      const txt = x.d < 0 ? 'Closed' : x.d === 0 ? 'Today' : x.d === 1 ? 'Tomorrow' : x.d + ' days';
      const cls = x.d < 0 ? 'b-grey' : x.d <= 2 ? 'b-red' : x.d <= 7 ? 'b-amber' : 'b-green';
      return `<b>${fmtDate(x.t.due)}</b><div><span class="badge ${cls}">${txt}</span></div>`;
    };
    $('#view').innerHTML = `
      <div class="toolbar">
        <input class="grow" id="tn-q" placeholder="Search tender no., organisation, item, keyword…" value="${esc(f.q)}">
        <label class="tiny"><input type="checkbox" id="tn-open" ${f.open ? 'checked' : ''}> Open only</label>
        <label class="tiny"><input type="checkbox" id="tn-gem" ${f.gem ? 'checked' : ''}> GeM only</label>
        <label class="tiny"><input type="checkbox" id="tn-own" ${f.unassigned ? 'checked' : ''}> No owner yet</label>
        <button class="btn small" id="tn-refresh">Refresh</button>
      </div>
      <p class="tiny muted"><b>${open.length}</b> open tenders · <b>${soon.length}</b> closing within 3 days · <b>${noOwner.length}</b> without an owner.
      These come from the daily Tender Tiger log (about 11 AM). The match is by keyword only, so please read the tender before acting.</p>
      <div class="table-wrap"><table><thead><tr><th>Last date</th><th>Tender</th><th>Organisation</th><th>What they want</th><th>Keywords</th><th>GeM</th><th>Owner</th></tr></thead><tbody>
      ${rows.length ? rows.map(x => `<tr class="click" data-lead="${x.t.lead_id}">
        <td>${dueBadge(x)}</td>
        <td class="tiny">${esc(x.t.tid)}<div class="muted">${esc(x.t.sector)}</div></td>
        <td><b>${esc(x.l ? x.l.company_name : '(lead removed)')}</b><div class="tiny muted">${esc(x.t.loc)}</div></td>
        <td class="tiny">${esc(x.t.req)}${x.t.partner ? '<div><span class="badge b-intl" title="CARC / IR-reflective are NVSC products. SPPL does not supply these itself.">Partner product</span></div>' : ''}</td>
        <td class="tiny">${esc(x.t.kw)}</td>
        <td>${/^yes/i.test(x.t.gem) ? '<span class="badge b-green">GeM</span>' : '<span class="muted">—</span>'}</td>
        <td>${x.l && x.l.assigned_to ? esc(profileName(x.l.assigned_to)) : '<span class="muted">—</span>'}</td></tr>`).join('')
        : '<tr><td colspan="7" class="empty">No tenders match. Tenders appear here after the daily import.</td></tr>'}
      </tbody></table></div><p class="tiny muted">${rows.length} of ${all.length} tenders shown</p>`;
    const again = () => viewTenders(false);
    const qi = $('#tn-q');
    qi.addEventListener('input', () => { f.q = qi.value; clearTimeout(viewTenders._t); viewTenders._t = setTimeout(() => { again(); const n = $('#tn-q'); if (n) { n.focus(); n.setSelectionRange(n.value.length, n.value.length); } }, 250); });
    $('#tn-open').addEventListener('change', e => { f.open = e.target.checked; again(); });
    $('#tn-gem').addEventListener('change', e => { f.gem = e.target.checked; again(); });
    $('#tn-own').addEventListener('change', e => { f.unassigned = e.target.checked; again(); });
    $('#tn-refresh').addEventListener('click', () => viewTenders(true));
    $$('tr[data-lead]').forEach(tr => tr.addEventListener('click', () => { if (leadById(Number(tr.dataset.lead))) openLead(Number(tr.dataset.lead)); }));
  }

  // ---------- Vendor registration ----------
  function viewVendors() {
    const dom = S.leads.filter(l => l.track === 'domestic_oem');
    const order = { registered: 0, in_progress: 1, documents_pending: 2, not_started: 3 };
    const rows = dom.map(l => ({ l, v: S.vendors.find(v => v.lead_id === l.id) }))
      .sort((a, b) => order[(a.v || {}).status || 'not_started'] - order[(b.v || {}).status || 'not_started'] || a.l.company_name.localeCompare(b.l.company_name));
    const badge = s => ({ registered: 'b-green', in_progress: 'b-amber', documents_pending: 'b-red', not_started: 'b-grey' }[s]);
    $('#view').innerHTML = `<p class="muted">Big OEMs place orders only after vendor registration. Open a company to update its status.</p>
      <div class="table-wrap"><table><thead><tr><th>Company</th><th>Status</th><th>Portal</th><th>Notes</th><th>Updated</th></tr></thead><tbody>
      ${rows.map(({ l, v }) => { const s = v ? v.status : 'not_started'; return `<tr class="click" data-lead="${l.id}"><td><b>${esc(l.company_name)}</b></td>
        <td><span class="badge ${badge(s)}">${VSTATUS[s]}</span></td><td>${esc(v ? v.portal || '' : '')}</td><td class="tiny">${esc(v ? v.notes || '' : '')}</td>
        <td class="tiny muted">${v ? fmtDate(v.updated_at) : ''}</td></tr>`; }).join('')}
      </tbody></table></div>`;
    $$('tr[data-lead]').forEach(tr => tr.addEventListener('click', () => openLead(Number(tr.dataset.lead))));
  }

  // ---------- Documents ----------
  function viewDocuments() {
    $('#view').innerHTML = `<div class="toolbar"><button class="btn" id="d-new">+ Add document</button>
      <span class="tiny muted">Only documents marked <b>Public</b> may be sent to international contacts.</span></div>
      <div class="table-wrap"><table><thead><tr><th>Document</th><th>Number</th><th>Valid until</th><th>Status</th><th>Public</th><th>Notes</th><th></th></tr></thead><tbody>
      ${S.documents.map(d => `<tr><td><b>${d.file_url ? `<a href="${esc(d.file_url)}" target="_blank" rel="noopener">${esc(d.name)}</a>` : esc(d.name)}</b><div class="tiny muted">${esc(d.category)}</div></td>
        <td class="tiny">${esc(d.doc_number || '')}</td><td>${d.valid_until ? fmtDate(d.valid_until) : '—'}</td><td>${docStatus(d)}</td>
        <td>${d.is_public ? '<span class="badge b-green">Public</span>' : '<span class="badge b-grey">Internal</span>'}</td>
        <td class="tiny">${esc(d.notes || '')}</td><td><button class="btn small" data-doc="${d.id}">Edit</button></td></tr>`).join('')}
      </tbody></table></div>`;
    $('#d-new').addEventListener('click', () => editDoc(null));
    $$('[data-doc]').forEach(b => b.addEventListener('click', () => editDoc(S.documents.find(d => d.id === Number(b.dataset.doc)))));
  }
  function editDoc(d) {
    const cats = ['certificate', 'tds', 'brochure', 'approval', 'profile', 'other'];
    openModal(`<h3>${d ? 'Edit document' : 'Add document'}</h3>
      <div class="form-grid">
        <label class="full">Name<input id="d-name" value="${esc(d ? d.name : '')}"></label>
        <label>Category<select id="d-cat">${cats.map(c => `<option ${d && d.category === c ? 'selected' : ''}>${c}</option>`).join('')}</select></label>
        <label>Number<input id="d-num" value="${esc(d ? d.doc_number || '' : '')}"></label>
        <label>Valid until<input type="date" id="d-valid" value="${esc(d ? d.valid_until || '' : '')}"></label>
        <label>Link (Google Drive)<input id="d-url" value="${esc(d ? d.file_url || '' : '')}"></label>
        <label class="full check"><input type="checkbox" id="d-public" ${d && d.is_public ? 'checked' : ''}> Public (may be sent to international contacts)</label>
        <label class="full">Notes<input id="d-notes" value="${esc(d ? d.notes || '' : '')}"></label>
      </div>
      <div class="modal-actions"><button class="btn" data-close>Cancel</button><button class="btn primary" id="d-save">Save</button></div>`,
      (m) => $('#d-save', m).addEventListener('click', async () => {
        const row = { name: $('#d-name', m).value.trim(), category: $('#d-cat', m).value, doc_number: $('#d-num', m).value.trim() || null,
          valid_until: $('#d-valid', m).value || null, file_url: $('#d-url', m).value.trim() || null, is_public: $('#d-public', m).checked,
          notes: $('#d-notes', m).value.trim() || null };
        if (!row.name) return toast('Name is required', true);
        const q = d ? sb.from('documents').update(row).eq('id', d.id) : sb.from('documents').insert(row);
        const { error } = await q;
        if (error) return fail(error, 'Could not save document');
        const r = await sb.from('documents').select('*').order('valid_until', { ascending: true, nullsFirst: false });
        if (!r.error) S.documents = r.data;
        closeModal(); toast('Document saved'); render();
      }));
  }

  // ---------- Users (admin) ----------
  function viewUsers() {
    if (!isAdmin()) { $('#view').innerHTML = '<div class="card empty">Admins only</div>'; return; }
    $('#view').innerHTML = `<p class="muted">New users are created in Supabase (Authentication → Users). Their profile appears here automatically.</p>
      <div class="table-wrap"><table><thead><tr><th>Name</th><th>Email</th><th>Role</th><th>WhatsApp</th><th>Active</th><th></th></tr></thead><tbody>
      ${S.profiles.map(p => `<tr><td><input data-f="full_name" data-id="${p.id}" value="${esc(p.full_name)}"></td><td>${esc(p.email)}</td>
        <td><select data-f="role" data-id="${p.id}"><option value="member" ${p.role === 'member' ? 'selected' : ''}>Member</option><option value="admin" ${p.role === 'admin' ? 'selected' : ''}>Admin</option></select></td>
        <td><input data-f="whatsapp" data-id="${p.id}" value="${esc(p.whatsapp || '')}"></td>
        <td><input type="checkbox" data-f="is_active" data-id="${p.id}" ${p.is_active ? 'checked' : ''} style="width:auto"></td>
        <td><button class="btn small" data-save-user="${p.id}">Save</button></td></tr>`).join('')}
      </tbody></table></div>`;
    $$('[data-save-user]').forEach(b => b.addEventListener('click', async () => {
      const id = b.dataset.saveUser;
      const v = f => $(`[data-f="${f}"][data-id="${id}"]`);
      const upd = { full_name: v('full_name').value.trim(), role: v('role').value, whatsapp: v('whatsapp').value.trim() || null, is_active: v('is_active').checked };
      if (id === S.me.id && (upd.role !== 'admin' || !upd.is_active)) return toast('You cannot remove your own admin access', true);
      const { data, error } = await sb.from('profiles').update(upd).eq('id', id).select().single();
      if (error) return fail(error, 'Could not save user');
      Object.assign(S.profiles.find(p => p.id === id), data); toast('User saved');
    }));
  }

  boot().catch(e => fail(e, 'Start-up failed'));
})();
