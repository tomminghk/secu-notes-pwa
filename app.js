'use strict';
/* Secu Notes v5 — local-first encrypted notes PWA.
   Plain HTML/CSS/JS, no framework, no CDN. See ../SPEC.md and ../README.md. */
const APP_VERSION = 'v5';
window.__secuAppVersion = APP_VERSION;
const C = window.SecuCore;
const t = window.SecuI18n.t;
const $ = id => document.getElementById(id);
const esc = C.escapeHtml;

/* ---------------- state ---------------- */
let db = null;
let meta = null;          // vault metadata (wraps, settings, cooldown) — no note content
let dek = null;           // Uint8Array, memory only, zeroed on lock
let notes = new Map();    // id -> plaintext note, memory only while unlocked
let currentView = 'lock';
let suppressLockCount = 0;
let hiddenAt = null;
let autoLockTimer = null;
let backupBannerDismissed = false;
let swRegistration = null;
let reloadOnControllerChange = false;
let navSentinel = false;   // one extra history entry so system back is ours to handle
let backBusy = false;
let pendingBack = false;
let formatExpanded = false;
let sheetNoteId = null;
let openSwipeEl = null;
/* Wide-screen History panel (v5): push-in right panel with read-only
   version preview in the centre editor. previewReturn holds the current
   content while previewing so Esc/X restore it untouched. */
const historyPanel = { open: false, versions: [], preview: null, previewReturn: null };
let suppressNoteClickUntil = 0;
const svgIcon = name => '<svg class="icon" aria-hidden="true"><use href="#icon-' + name + '"/></svg>';
function vibrate(ms) {
  if (meta && meta.settings && meta.settings.vibrate === false) return;
  if (navigator.vibrate) { try { navigator.vibrate(ms || 10); } catch { /* best effort */ } }
}
const nextPaint = () => new Promise(r => requestAnimationFrame(() => setTimeout(r, 0)));

const editor = {
  note: null,            // working copy {id,title,html,pinned,trashed,createdAt,updatedAt}
  isNew: false,
  persisted: false,
  snapshot: null,        // {title, html} as opened — becomes a version on leave if changed
  lastSaved: null,       // serialized {title, html} last autosaved
  saveTimer: null,
  skipVersionOnLeave: false,
  revealedSpan: null
};

/* ---------------- IndexedDB ---------------- */
function openDb() {
  return new Promise((resolve, reject) => {
    const req = indexedDB.open('secu-notes', 1);
    req.onupgradeneeded = () => {
      const d = req.result;
      d.createObjectStore('meta', { keyPath: 'key' });
      d.createObjectStore('notes', { keyPath: 'id' });
      const vs = d.createObjectStore('versions', { keyPath: 'id' });
      vs.createIndex('noteId', 'noteId', { unique: false });
    };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
}
function idb(store, mode, fn) {
  return new Promise((resolve, reject) => {
    const tx = db.transaction(store, mode);
    const req = fn(tx.objectStore(store));
    tx.oncomplete = () => resolve(req && req.result);
    tx.onerror = () => reject(tx.error);
    tx.onabort = () => reject(tx.error);
  });
}
const metaGet = async () => (await idb('meta', 'readonly', s => s.get('vault')))?.value || null;
const metaPut = () => idb('meta', 'readwrite', s => s.put({ key: 'vault', value: meta }));
async function persistNote(note) {
  const rec = await C.encryptJson(dek, note, C.noteAad(note.id));
  await idb('notes', 'readwrite', s => s.put({ id: note.id, iv: rec.iv, ct: rec.ct }));
}
async function loadAllNotes() {
  const records = await idb('notes', 'readonly', s => s.getAll());
  notes = new Map();
  for (const rec of records) {
    const note = await C.decryptJson(dek, rec, C.noteAad(rec.id));
    notes.set(note.id, note);
  }
}

/* ---------------- sanitization ---------------- */
const ALLOWED_TAGS = ['p', 'br', 'div', 'b', 'strong', 'i', 'em', 'u', 's', 'strike',
  'h1', 'h2', 'h3', 'ul', 'ol', 'li', 'blockquote', 'pre', 'code', 'span'];
function sanitizeHtml(html) {
  const clean = window.DOMPurify.sanitize(String(html || ''), {
    ALLOWED_TAGS, ALLOWED_ATTR: ['class', 'data-secret']
  });
  // Normalize: only masked spans may keep class/data-secret, always shown as dots.
  const tpl = document.createElement('template');
  tpl.innerHTML = clean;
  tpl.content.querySelectorAll('*').forEach(el => {
    const secret = el.getAttribute('data-secret');
    if (el.tagName === 'SPAN' && secret && /^[A-Za-z0-9\-_]+$/.test(secret)) {
      el.className = 'masked';
      el.textContent = C.MASKED_TEXT;
      el.removeAttribute('contenteditable');
    } else {
      el.removeAttribute('class');
      el.removeAttribute('data-secret');
      el.removeAttribute('contenteditable');
    }
  });
  return tpl.innerHTML;
}

/* ---------------- modal & toast ---------------- */
let modalResolve = null;
function closeModal(result) {
  $('modal-root').innerHTML = '';
  if (modalResolve) { const r = modalResolve; modalResolve = null; r(result); }
}
/* opts: {title, body, fields:[{id,label,type,inputmode}], radios:{options:[{value,label,checked}]},
          confirmLabel, danger} -> Promise<null | {values, radio}> */
function showModal(opts) {
  return new Promise(resolve => {
    modalResolve = resolve;
    const root = $('modal-root');
    root.innerHTML = '';
    const backdrop = document.createElement('div');
    backdrop.className = 'modal-backdrop';
    const box = document.createElement('div');
    box.className = 'modal';
    box.setAttribute('role', 'dialog');
    box.setAttribute('aria-modal', 'true');
    const h = document.createElement('h2');
    h.textContent = opts.title;
    box.appendChild(h);
    if (opts.body) {
      const p = document.createElement('p');
      p.textContent = opts.body;
      box.appendChild(p);
    }
    const inputs = {};
    (opts.fields || []).forEach(f => {
      const label = document.createElement('label');
      label.textContent = f.label;
      label.htmlFor = 'modal-field-' + f.id;
      const input = document.createElement('input');
      input.id = 'modal-field-' + f.id;
      input.type = f.type || 'text';
      if (f.inputmode) input.inputMode = f.inputmode;
      input.autocomplete = 'off';
      input.autocorrect = 'off';
      input.autocapitalize = 'off';
      input.spellcheck = false;
      box.appendChild(label);
      box.appendChild(input);
      inputs[f.id] = input;
    });
    let radioName = null;
    if (opts.radios) {
      radioName = 'modal-radio';
      opts.radios.options.forEach((o, i) => {
        const row = document.createElement('label');
        row.className = 'radio-row';
        const input = document.createElement('input');
        input.type = 'radio';
        input.name = radioName;
        input.value = o.value;
        input.checked = !!o.checked || i === 0 && !opts.radios.options.some(x => x.checked);
        const span = document.createElement('span');
        span.textContent = o.label;
        row.appendChild(input);
        row.appendChild(span);
        box.appendChild(row);
      });
    }
    const msg = document.createElement('p');
    msg.className = 'msg';
    msg.setAttribute('role', 'status');
    box.appendChild(msg);
    const actions = document.createElement('div');
    actions.className = 'modal-actions';
    const cancel = document.createElement('button');
    cancel.type = 'button';
    cancel.className = 'btn ghost';
    cancel.textContent = t('cancel');
    cancel.addEventListener('click', () => closeModal(null));
    const confirm = document.createElement('button');
    confirm.type = 'button';
    confirm.className = 'btn ' + (opts.danger ? 'danger' : 'primary');
    confirm.textContent = opts.confirmLabel || t('confirm');
    confirm.addEventListener('click', async () => {
      const values = {};
      Object.keys(inputs).forEach(k => { values[k] = inputs[k].value; });
      let radio = null;
      if (radioName) {
        const checked = box.querySelector('input[name="' + radioName + '"]:checked');
        radio = checked ? checked.value : null;
      }
      if (opts.validate) {
        const err = await opts.validate(values, radio);
        if (err) { msg.textContent = err; return; }
      }
      closeModal({ values, radio });
    });
    actions.appendChild(cancel);
    actions.appendChild(confirm);
    box.appendChild(actions);
    backdrop.appendChild(box);
    backdrop.addEventListener('click', e => { if (e.target === backdrop) closeModal(null); });
    root.appendChild(backdrop);
    ensureSentinel();
    const first = box.querySelector('input');
    if (first) setTimeout(() => first.focus(), 50);
  });
}
let toastTimer = null;
function showToast(text, undoFn) {
  $('toast-text').textContent = text;
  const btn = $('toast-action');
  btn.hidden = !undoFn;
  btn.onclick = undoFn ? async () => { hideToast(); await undoFn(); } : null;
  $('toast').hidden = false;
  clearTimeout(toastTimer);
  toastTimer = setTimeout(hideToast, 6000);
}
function hideToast() { $('toast').hidden = true; clearTimeout(toastTimer); }

/* ---------------- navigation (Android back) ----------------
   One sentinel history entry is kept while unlocked. System back pops it;
   handleBack() then closes the topmost layer (modal -> sheet -> revealed
   secret -> swipe row -> formatting row) or walks editor -> list -> lock.
   In-app back buttons call handleBack() directly and never push duplicate
   states, so repeated back presses move monotonically and never bounce. */
const isWide = () => window.matchMedia('(min-width: 720px)').matches;
function ensureSentinel() {
  if (!navSentinel) {
    history.pushState({ view: currentView, sentinel: true }, '');
    navSentinel = true;
  }
}
function showView(name) {
  currentView = name;
  const wide = isWide();
  document.querySelectorAll('.view').forEach(v => {
    let active = v.id === 'view-' + name;
    // Two-pane (>=720px): list pane stays visible beside the right pane;
    // 'list' itself means nothing selected -> empty right pane.
    if (wide && name !== 'lock' && v.id === 'view-list') active = true;
    if (wide && name === 'list' && v.id === 'view-empty') active = true;
    v.classList.toggle('active', active);
  });
  const nav = $('bottom-nav');
  nav.hidden = wide ? name === 'lock' : !['list', 'trash', 'settings'].includes(name);
  const navActive = ['editor', 'history'].includes(name) ? 'list' : name;
  nav.querySelectorAll('.nav-btn').forEach(b => b.classList.toggle('active', b.dataset.nav === navActive));
  if (!wide) window.scrollTo(0, 0);
  // Formatting toolbar is always visible on large screens.
  $('editor-toolbar').hidden = !(formatExpanded || wide);
}
async function goView(name) {
  if (name === 'editor' && !editor.note) name = 'list';
  // Wide screens: History is a push-in panel beside the editor, not a view.
  if (name === 'history' && isWide() && editor.note) {
    showView('editor');
    ensureSentinel();
    await openHistoryPanel();
    return;
  }
  if (name !== 'editor') closeHistoryPanel(); // exits any preview first
  if (currentView === 'editor' && name !== 'editor' && name !== 'history') {
    await leaveEditor();
  }
  showView(name);
  if (name !== 'lock') ensureSentinel();
  if (name === 'list') renderList();
  if (name === 'trash') renderTrash();
  if (name === 'settings') renderSettings();
  if (name === 'history') await renderHistory();
  if (isWide() && dek) renderList(); // keep list pane + highlight in sync
}
const navigate = goView;
async function handleBackOnce(inApp) {
  // In-app back buttons always leave the page; only system back closes
  // layers (formatting row, revealed secret, swipe row) first.
  if (modalResolve) { closeModal(null); return; }
  if (sheetNoteId) { closeSheet(); return; }
  // Esc / system back steps through the History panel layer by layer:
  // exit preview to current first, then close the panel, then page back.
  if (!inApp && historyPanel.open) {
    if (historyPanel.preview) exitPreview();
    else closeHistoryPanel();
    return;
  }
  if (!inApp && currentView === 'editor' && editor.revealedSpan) {
    editor.revealedSpan.classList.remove('revealed');
    editor.revealedSpan.textContent = C.MASKED_TEXT;
    hideSecretBar();
    return;
  }
  if (!inApp && openSwipeEl) { closeSwipe(); return; }
  if (!inApp && !isWide() && currentView === 'editor' && formatExpanded) { setFormatExpanded(false); return; }
  if (currentView === 'editor') { await goView('list'); return; }
  if (currentView === 'history') { await goView('editor'); return; }
  if (currentView === 'trash' || currentView === 'settings') { await goView('list'); return; }
  if (currentView === 'list') { await flushAutosave(); lockApp(); return; }
  // lock screen: do nothing (next system back exits the app)
}
async function handleBack(inApp) {
  if (backBusy) { pendingBack = true; return; }
  backBusy = true;
  try {
    do { pendingBack = false; await handleBackOnce(inApp); } while (pendingBack);
  } finally { backBusy = false; }
}
window.addEventListener('popstate', async () => {
  navSentinel = false;
  await handleBack();
  if (currentView !== 'lock') ensureSentinel();
});

/* ---------------- setup / unlock / lock ---------------- */
let pinBuffer = '';
let pinMode = 'unlock'; // setup1 | setup2 | unlock
let setupFirstPin = '';
let pinBusy = false;
let cooldownTimer = null;

function renderPin() {
  const dots = $('pin-dots').children;
  for (let i = 0; i < 6; i++) dots[i].classList.toggle('filled', i < pinBuffer.length);
}
function setLockMsg(text) { $('lock-msg').textContent = text || ''; }
function refreshLockScreen() {
  const isSetup = !meta;
  pinMode = isSetup ? 'setup1' : 'unlock';
  pinBuffer = '';
  setupFirstPin = '';
  renderPin();
  setLockMsg('');
  $('lock-intro').hidden = !isSetup;
  $('lock-prompt').textContent = isSetup ? t('setupEnter') : t('unlockTitle');
  $('biometric-btn').hidden = !(meta && meta.biometric);
  $('forgot-btn').hidden = isSetup;
  updateCooldownUi();
}
function updateCooldownUi() {
  clearInterval(cooldownTimer);
  const until = meta && meta.cooldownUntil ? meta.cooldownUntil : 0;
  const pad = $('pin-pad');
  const tick = () => {
    const remain = Math.ceil((until - Date.now()) / 1000);
    if (remain > 0) {
      setLockMsg(t('unlockCooldown', { seconds: remain }));
      $('lock-msg').dataset.cooldown = '1';
      pad.querySelectorAll('button').forEach(b => { b.disabled = true; });
    } else {
      clearInterval(cooldownTimer);
      pad.querySelectorAll('button').forEach(b => { b.disabled = false; });
      // Only clear our own cooldown message, never e.g. "Wrong passcode."
      if ($('lock-msg').dataset.cooldown) { setLockMsg(''); delete $('lock-msg').dataset.cooldown; }
    }
  };
  tick();
  if (until > Date.now()) cooldownTimer = setInterval(tick, 500);
}
async function onPinComplete(pin) {
  if (pinBusy) return;
  pinBusy = true;
  try {
    if (pinMode === 'setup1') {
      if (C.isWeakPasscode(pin)) {
        setLockMsg(t('setupWeak'));
        pinBuffer = ''; renderPin();
        return;
      }
      setupFirstPin = pin;
      pinMode = 'setup2';
      pinBuffer = ''; renderPin();
      $('lock-prompt').textContent = t('setupConfirm');
      setLockMsg('');
      return;
    }
    if (pinMode === 'setup2') {
      if (pin !== setupFirstPin) {
        setLockMsg(t('setupMismatch'));
        pinMode = 'setup1'; setupFirstPin = '';
        pinBuffer = ''; renderPin();
        $('lock-prompt').textContent = t('setupEnter');
        return;
      }
      setLockMsg(t('working'));
      await nextPaint();
      await createVault(pin);
      await enterApp();
      return;
    }
    // unlock
    if (meta.cooldownUntil && Date.now() < meta.cooldownUntil) { updateCooldownUi(); return; }
    setLockMsg(t('unlocking'));
    await nextPaint();
    const ok = await tryUnlockWithPasscode(pin);
    pinBuffer = ''; renderPin();
    if (ok) {
      meta.failedAttempts = 0;
      meta.cooldownUntil = 0;
      await metaPut();
      await enterApp();
    } else {
      meta.failedAttempts = (meta.failedAttempts || 0) + 1;
      const cd = C.cooldownMs(meta.failedAttempts);
      meta.cooldownUntil = cd ? Date.now() + cd : 0;
      await metaPut();
      setLockMsg(t('unlockWrong'));
      updateCooldownUi();
    }
  } catch (err) {
    setLockMsg(t('errorGeneric', { error: err.message }));
    pinBuffer = ''; renderPin();
  } finally {
    pinBusy = false;
  }
}
async function createVault(passcode) {
  dek = C.randomBytes(32);
  const salt = C.randomBytes(16);
  const kek = await C.derivePasscodeKek(passcode, salt, C.ARGON2_PARAMS);
  const wrap = await C.wrapDek(kek, dek, 'dek-wrap-passcode');
  meta = {
    version: 1,
    createdAt: Date.now(),
    passcodeWrap: { salt: C.bytesToB64(salt), params: C.ARGON2_PARAMS, iv: wrap.iv, ct: wrap.ct },
    biometric: null,
    settings: { locale: 'en', autoLock: '60', vibrate: true, formatExpanded: false },
    lastBackupAt: null,
    failedAttempts: 0,
    cooldownUntil: 0
  };
  await metaPut();
  notes = new Map();
}
async function tryUnlockWithPasscode(passcode) {
  try {
    const w = meta.passcodeWrap;
    const kek = await C.derivePasscodeKek(passcode, C.b64ToBytes(w.salt), w.params);
    dek = await C.unwrapDek(kek, w, 'dek-wrap-passcode');
    return true;
  } catch { dek = null; return false; }
}
async function verifyPasscode(passcode) {
  try {
    const w = meta.passcodeWrap;
    const kek = await C.derivePasscodeKek(passcode, C.b64ToBytes(w.salt), w.params);
    const unwrapped = await C.unwrapDek(kek, w, 'dek-wrap-passcode');
    const same = unwrapped.length === dek.length && unwrapped.every((b, i) => b === dek[i]);
    unwrapped.fill(0);
    return same;
  } catch { return false; }
}
async function enterApp() {
  await loadAllNotes();
  window.SecuI18n.setLocale(meta.settings.locale || 'en');
  window.SecuI18n.applyI18n(document);
  showView('list');
  ensureSentinel();
  renderList();
  checkBackupBanner();
  if (navigator.storage && navigator.storage.persist) {
    navigator.storage.persist().catch(() => {});
  }
}
function lockApp() {
  if (dek) dek.fill(0);
  dek = null;
  notes = new Map();
  editor.note = null;
  editor.snapshot = null;
  editor.lastSaved = null;
  clearTimeout(editor.saveTimer);
  $('editor-title').value = '';
  $('editor-body').innerHTML = '';
  $('search-input').value = '';
  $('notes-list').innerHTML = '';
  $('trash-list').innerHTML = '';
  $('history-list').innerHTML = '';
  closeHistoryPanel(true); // discard: never restore plaintext into the DOM on lock
  $('history-panel-list').innerHTML = '';
  editor.revealedSpan = null;
  hideToast();
  closeModal(null);
  closeSheet();
  openSwipeEl = null;
  hideSecretBar();
  setSaveStatus('');
  $('blur-overlay').hidden = true;
  showView('lock');
  refreshLockScreen();
}

/* ---------------- notes list ---------------- */
function formatDate(ts) {
  return new Intl.DateTimeFormat(window.SecuI18n.getLocale(), {
    year: 'numeric', month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit'
  }).format(new Date(ts));
}
function noteItemHtml(note) {
  const title = esc(C.displayTitle(note, t('untitled')));
  const snip = esc(C.snippet(note));
  const pin = note.pinned ? '<span class="pin-mark">' + svgIcon('pin') + '</span>' : '';
  return '<div class="note-title">' + pin + title + '</div>' +
    (snip ? '<div class="note-snippet">' + snip + '</div>' : '') +
    '<div class="note-date">' + esc(formatDate(note.updatedAt)) + '</div>';
}
function closeSwipe() {
  if (!openSwipeEl) return;
  const item = openSwipeEl.querySelector('.note-item');
  if (item) { item.style.transition = ''; item.style.transform = ''; }
  openSwipeEl = null;
}
function openSwipe(wrap) {
  if (openSwipeEl && openSwipeEl !== wrap) closeSwipe();
  openSwipeEl = wrap;
  const item = wrap.querySelector('.note-item');
  item.style.transition = '';
  item.style.transform = 'translateX(-216px)';
}
async function togglePinStored(note) {
  if (editor.note && editor.note.id === note.id) await flushAutosave();
  note.pinned = !note.pinned;
  await persistNote(note);
  if (editor.note && editor.note.id === note.id) {
    editor.note.pinned = note.pinned;
    updatePinButton();
  }
  renderList();
  const nowPinned = note.pinned;
  showToast(t(nowPinned ? 'notePinned' : 'noteUnpinned'), async () => {
    note.pinned = !nowPinned;
    await persistNote(note);
    if (editor.note && editor.note.id === note.id) {
      editor.note.pinned = note.pinned;
      updatePinButton();
    }
    renderList();
  });
}
async function confirmMoveToTrash(noteLike) {
  const res = await showModal({
    title: t('moveToTrashTitle'),
    body: t('moveToTrashBody', { title: C.displayTitle(noteLike, t('untitled')) }),
    confirmLabel: t('delete'), danger: true
  });
  return !!res;
}
/* Every move-to-trash route confirms first (editor, sheet, swipe, hover).
   Deleting the open note clears the editor before navigating so a pending
   autosave can never resurrect it. */
async function trashStoredNote(note, opts = {}) {
  if (!opts.skipConfirm && !(await confirmMoveToTrash(note))) return false;
  const wasOpen = !!(editor.note && editor.note.id === note.id);
  if (wasOpen) {
    closeHistoryPanel(true); // discard preview; note is going away
    clearTimeout(editor.saveTimer);
    editor.note = null;
    editor.snapshot = null;
    editor.lastSaved = null;
    hideSecretBar();
    $('editor-title').value = '';
    $('editor-body').innerHTML = '';
  }
  note.trashed = true;
  note.updatedAt = Date.now();
  await persistNote(note);
  if (wasOpen) await goView('list'); else renderList();
  showToast(t('noteDeleted'), async () => {
    note.trashed = false;
    await persistNote(note);
    renderList();
  });
  return true;
}
function closeSheet() {
  sheetNoteId = null;
  suppressNoteClickUntil = 0; // suppression was only for the long-press release click
  $('sheet-root').innerHTML = '';
}
function openSheet(noteId) {
  const note = notes.get(noteId);
  if (!note) return;
  hideToast();
  sheetNoteId = noteId;
  ensureSentinel();
  const root = $('sheet-root');
  root.innerHTML = '';
  const backdrop = document.createElement('div');
  backdrop.className = 'sheet-backdrop';
  const sheet = document.createElement('div');
  sheet.className = 'sheet';
  sheet.setAttribute('role', 'dialog');
  sheet.setAttribute('aria-modal', 'true');
  const title = document.createElement('div');
  title.className = 'sheet-title';
  title.textContent = C.displayTitle(note, t('untitled'));
  sheet.appendChild(title);
  const actions = [
    ['edit', 'edit', '', () => openEditor(noteId)],
    ['pin', note.pinned ? 'unpin' : 'pin', '', () => togglePinStored(note)],
    ['share', 'share', '', () => shareStoredNote(note)],
    ['trash', 'delete', ' danger', () => trashStoredNote(note)]
  ];
  actions.forEach(([icon, labelKey, cls, fn]) => {
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = 'sheet-btn' + cls;
    btn.dataset.sheetAction = labelKey;
    btn.innerHTML = svgIcon(icon) + '<span>' + esc(t(labelKey)) + '</span>';
    btn.addEventListener('click', async () => { closeSheet(); await fn(); });
    sheet.appendChild(btn);
  });
  const cancel = document.createElement('button');
  cancel.type = 'button';
  cancel.className = 'sheet-btn sheet-cancel';
  cancel.textContent = t('cancel');
  cancel.addEventListener('click', closeSheet);
  sheet.appendChild(cancel);
  backdrop.appendChild(sheet);
  backdrop.addEventListener('click', e => { if (e.target === backdrop) closeSheet(); });
  root.appendChild(backdrop);
}
function attachNoteGestures(wrap, item, note) {
  let startX = 0, startY = 0, dx = 0, base = 0;
  let horizontal = false, vertical = false, moved = false, longTimer = null, pointerId = null;
  item.addEventListener('contextmenu', e => {
    e.preventDefault(); // only on note rows; elsewhere the menu is untouched
    if (isWide() && currentView !== 'lock') {
      suppressNoteClickUntil = Date.now() + 600;
      closeSwipe();
      openSheet(note.id);
    }
  });
  item.addEventListener('pointerdown', e => {
    if (!e.isPrimary || (e.pointerType === 'mouse' && e.button !== 0)) return;
    pointerId = e.pointerId;
    startX = e.clientX; startY = e.clientY; dx = 0;
    base = openSwipeEl === wrap ? -216 : 0;
    horizontal = false; vertical = false; moved = false;
    clearTimeout(longTimer);
    longTimer = setTimeout(() => {
      if (!moved && !horizontal && (currentView === 'list' || isWide())) {
        suppressNoteClickUntil = Date.now() + 600;
        vibrate(15);
        closeSwipe();
        openSheet(note.id);
      }
    }, 520);
  });
  item.addEventListener('pointermove', e => {
    if (e.pointerId !== pointerId) return;
    dx = e.clientX - startX;
    const dy = e.clientY - startY;
    if (Math.abs(dx) > 10 || Math.abs(dy) > 10) { moved = true; clearTimeout(longTimer); }
    if (!horizontal && !vertical) {
      if (Math.abs(dx) > 12 && Math.abs(dx) > Math.abs(dy) * 1.3) {
        horizontal = true;
        if (openSwipeEl && openSwipeEl !== wrap) closeSwipe();
        try { item.setPointerCapture(e.pointerId); } catch { /* noop */ }
      } else if (Math.abs(dy) > 12) {
        vertical = true;
      }
    }
    if (horizontal) {
      e.preventDefault();
      item.style.transition = 'none';
      const x = Math.max(-216, Math.min(0, base + dx));
      item.style.transform = 'translateX(' + x + 'px)';
    }
  });
  const finish = e => {
    if (e.pointerId !== pointerId) return;
    clearTimeout(longTimer);
    pointerId = null;
    if (horizontal) {
      suppressNoteClickUntil = Date.now() + 400;
      if (base + dx < -70) openSwipe(wrap);
      else { item.style.transition = ''; item.style.transform = ''; if (openSwipeEl === wrap) openSwipeEl = null; }
    }
    horizontal = false; vertical = false;
  };
  item.addEventListener('pointerup', finish);
  item.addEventListener('pointercancel', finish);
  item.addEventListener('click', e => {
    if (e.target.closest('.hover-actions')) return;
    if (Date.now() < suppressNoteClickUntil) return;
    if (openSwipeEl) { closeSwipe(); return; }
    openEditor(note.id);
  });
}
function renderList() {
  const query = $('search-input').value;
  const active = C.sortNotes([...notes.values()].filter(n => !n.trashed));
  const shown = active.filter(n => C.noteMatchesSearch(n, query));
  const list = $('notes-list');
  const scrollTop = list.scrollTop;
  list.innerHTML = '';
  openSwipeEl = null;
  shown.forEach(note => {
    const wrap = document.createElement('li');
    wrap.className = 'note-wrap';
    wrap.dataset.noteId = note.id;
    const actions = document.createElement('div');
    actions.className = 'swipe-actions';
    [['share', 'share', 'swipe-share', () => shareStoredNote(note)],
     ['pin', note.pinned ? 'unpin' : 'pin', 'swipe-pin', () => togglePinStored(note)],
     ['trash', 'delete', 'swipe-delete', () => trashStoredNote(note)]].forEach(([icon, labelKey, cls, fn]) => {
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = cls;
      btn.dataset.swipeAction = labelKey;
      btn.innerHTML = svgIcon(icon) + '<span>' + esc(t(labelKey)) + '</span>';
      btn.addEventListener('click', async e => { e.stopPropagation(); closeSwipe(); await fn(); });
      actions.appendChild(btn);
    });
    const item = document.createElement('div');
    item.className = 'note-item' +
      (editor.note && editor.note.id === note.id && ['editor', 'history'].includes(currentView) ? ' selected' : '');
    item.innerHTML = noteItemHtml(note);
    // Desktop hover actions (CSS shows them only on hover-capable wide screens)
    const hover = document.createElement('div');
    hover.className = 'hover-actions';
    [['pin', note.pinned ? 'unpin' : 'pin', 'hover-pin', () => togglePinStored(note)],
     ['share', 'share', 'hover-share', () => shareStoredNote(note)],
     ['trash', 'delete', 'hover-delete', () => trashStoredNote(note)]].forEach(([icon, labelKey, cls, fn]) => {
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = cls;
      btn.dataset.hoverAction = labelKey;
      btn.setAttribute('aria-label', t(labelKey));
      btn.title = t(labelKey);
      btn.innerHTML = svgIcon(icon);
      btn.addEventListener('click', async e => { e.stopPropagation(); await fn(); });
      hover.appendChild(btn);
    });
    item.appendChild(hover);
    wrap.append(actions, item);
    attachNoteGestures(wrap, item, note);
    list.appendChild(wrap);
  });
  list.scrollTop = scrollTop;
  $('notes-empty').hidden = active.length !== 0;
  $('notes-no-results').hidden = !(active.length && !shown.length);
}
function checkBackupBanner() {
  const banner = $('backup-banner');
  if (backupBannerDismissed || notes.size === 0) { banner.hidden = true; return; }
  if (!meta.lastBackupAt) {
    $('backup-banner-text').textContent = t('backupReminderNever');
    banner.hidden = false;
    return;
  }
  const days = Math.floor((Date.now() - meta.lastBackupAt) / 86400000);
  if (days > 30) {
    $('backup-banner-text').textContent = t('backupReminderOld', { days });
    banner.hidden = false;
  } else banner.hidden = true;
}

/* ---------------- editor ---------------- */
function serializeEditor() {
  const clone = $('editor-body').cloneNode(true);
  clone.querySelectorAll('span.masked').forEach(span => {
    span.classList.remove('revealed');
    span.removeAttribute('contenteditable');
    span.textContent = C.MASKED_TEXT;
  });
  return { title: $('editor-title').value, html: sanitizeHtml(clone.innerHTML) };
}
function setEditorContent(title, html) {
  $('editor-title').value = title || '';
  $('editor-body').innerHTML = sanitizeHtml(html || '');
  markMaskedSpans($('editor-body'));
  $('editor-body').dataset.placeholder = t('bodyPlaceholder');
  hideSecretBar();
}
function markMaskedSpans(root) {
  root.querySelectorAll('span.masked').forEach(span => {
    span.setAttribute('contenteditable', 'false');
    if (!span.classList.contains('revealed')) span.textContent = C.MASKED_TEXT;
  });
}
async function openEditor(noteId) {
  // Switching notes (two-pane click, Ctrl+N, sheet) leaves the current
  // editor first: autosave + version-on-leave, exactly like phone back.
  if (editor.note && noteId && editor.note.id === noteId) {
    if (currentView !== 'editor') { showView('editor'); ensureSentinel(); }
    return;
  }
  closeHistoryPanel(); // switching notes cancels preview + panel
  if (editor.note) await leaveEditor();
  const now = Date.now();
  if (noteId && notes.has(noteId)) {
    editor.note = { ...notes.get(noteId) };
    editor.isNew = false;
    editor.persisted = true;
  } else {
    editor.note = { id: C.newId(), title: '', html: '', pinned: false, trashed: false, createdAt: now, updatedAt: now };
    editor.isNew = true;
    editor.persisted = false;
  }
  editor.snapshot = { title: editor.note.title || '', html: sanitizeHtml(editor.note.html || '') };
  editor.lastSaved = { ...editor.snapshot };
  editor.skipVersionOnLeave = false;
  setEditorContent(editor.note.title, editor.note.html);
  updatePinButton();
  setSaveStatus('');
  setFormatExpanded(!!(meta && meta.settings && meta.settings.formatExpanded), false);
  showView('editor');
  ensureSentinel();
  renderList(); // selected-row highlight in the list pane
  if (editor.isNew) setTimeout(() => $('editor-title').focus(), 60);
}
function updatePinButton() {
  const pinned = !!(editor.note && editor.note.pinned);
  $('editor-pin').classList.toggle('pinned', pinned);
  $('editor-pin').setAttribute('aria-label', pinned ? t('unpin') : t('pin'));
  $('editor-pin').querySelector('span').textContent = pinned ? t('unpin') : t('pin');
}
function setFormatExpanded(expanded, persist = true) {
  formatExpanded = !!expanded;
  $('editor-toolbar').hidden = !(formatExpanded || isWide());
  $('editor-format').setAttribute('aria-expanded', String(formatExpanded));
  if (persist && meta) {
    meta.settings.formatExpanded = formatExpanded;
    metaPut().catch(() => {});
  }
}
let savePillTimer = null;
function setSaveStatus(text) {
  const el = $('editor-saved');
  clearTimeout(savePillTimer);
  el.textContent = text || '';
  el.classList.toggle('show', !!text);
  if (text === t('saved')) {
    savePillTimer = setTimeout(() => el.classList.remove('show'), 1600);
  }
}
function scheduleAutosave() {
  if (historyPanel.preview) return; // preview is read-only; never save it
  setSaveStatus(t('saving'));
  clearTimeout(editor.saveTimer);
  editor.saveTimer = setTimeout(() => { flushAutosave().catch(() => {}); }, 600);
}
async function flushAutosave() {
  clearTimeout(editor.saveTimer);
  if (!editor.note || !dek || historyPanel.preview) return;
  const cur = serializeEditor();
  if (editor.lastSaved && cur.title === editor.lastSaved.title && cur.html === editor.lastSaved.html) {
    setSaveStatus(editor.persisted ? t('saved') : '');
    return;
  }
  if (!editor.persisted && C.isEmptyNote(cur.title, cur.html)) {
    editor.lastSaved = cur;
    setSaveStatus('');
    return;
  }
  editor.note.title = cur.title;
  editor.note.html = cur.html;
  editor.note.updatedAt = Date.now();
  await persistNote(editor.note);
  notes.set(editor.note.id, { ...editor.note });
  editor.persisted = true;
  editor.lastSaved = cur;
  setSaveStatus(t('saved'));
  if (isWide()) renderList(); // title/snippet/order live in the list pane
}
/* Leaving the editor: autosave, discard empty new note, and save ONE history
   version (the content as opened) if content changed. Autosave alone never
   creates a version. */
async function leaveEditor() {
  if (!editor.note) return;
  await flushAutosave();
  const cur = serializeEditor();
  if (editor.isNew && C.isEmptyNote(cur.title, cur.html)) {
    if (editor.persisted) {
      await idb('notes', 'readwrite', s => s.delete(editor.note.id));
      notes.delete(editor.note.id);
    }
    editor.note = null;
    return;
  }
  const changed = cur.title !== editor.snapshot.title || cur.html !== editor.snapshot.html;
  const snapshotEmpty = C.isEmptyNote(editor.snapshot.title, editor.snapshot.html);
  if (changed && !snapshotEmpty && !editor.skipVersionOnLeave && editor.persisted) {
    await saveVersion(editor.note.id, editor.snapshot);
  }
  editor.note = null;
  editor.snapshot = null;
}
async function saveVersion(noteId, snapshot) {
  const version = {
    noteId, title: snapshot.title, html: snapshot.html, savedAt: Date.now()
  };
  const vid = noteId + ':' + version.savedAt + ':' + C.bytesToB64Url(C.randomBytes(6));
  const rec = await C.encryptJson(dek, version, C.versionAad(vid));
  await idb('versions', 'readwrite', s => s.put({ id: vid, noteId, iv: rec.iv, ct: rec.ct }));
  // prune to last 3
  const all = await loadVersions(noteId);
  for (const old of all.slice(3)) {
    await idb('versions', 'readwrite', s => s.delete(old.id));
  }
}
async function loadVersions(noteId) {
  const records = await idb('versions', 'readonly', s => s.index('noteId').getAll(noteId));
  const versions = [];
  for (const rec of records) {
    const v = await C.decryptJson(dek, rec, C.versionAad(rec.id));
    versions.push({ id: rec.id, ...v });
  }
  return versions.sort((a, b) => b.savedAt - a.savedAt);
}
function editorDirty() {
  if (!editor.note || currentView !== 'editor' || historyPanel.preview) return false;
  const cur = serializeEditor();
  return !editor.lastSaved || cur.title !== editor.lastSaved.title || cur.html !== editor.lastSaved.html;
}

/* masking */
function hideSecretBar() {
  $('secret-bar').hidden = true;
  editor.revealedSpan = null;
}
function onMaskedClick(e) {
  if (historyPanel.preview) return; // masked stays masked in preview
  const span = e.target.closest('span.masked');
  if (!span) return;
  e.preventDefault();
  if (span.classList.contains('revealed')) {
    span.classList.remove('revealed');
    span.textContent = C.MASKED_TEXT;
    hideSecretBar();
  } else {
    document.querySelectorAll('#editor-body span.masked.revealed, #history-list span.masked.revealed')
      .forEach(s => { s.classList.remove('revealed'); s.textContent = C.MASKED_TEXT; });
    span.classList.add('revealed');
    span.textContent = C.decodeSecret(span.getAttribute('data-secret'));
    if (currentView === 'editor') {
      editor.revealedSpan = span;
      $('secret-bar').hidden = false;
    }
  }
}
async function copySecret() {
  const span = editor.revealedSpan;
  if (!span) return;
  const secret = C.decodeSecret(span.getAttribute('data-secret'));
  try {
    await navigator.clipboard.writeText(secret);
    showToast(t('secretCopied'));
    setTimeout(async () => {
      try {
        const current = await navigator.clipboard.readText().catch(() => null);
        if (current === null || current === secret) await navigator.clipboard.writeText('');
      } catch { /* best effort */ }
    }, 30000);
  } catch (err) {
    showToast(t('errorGeneric', { error: err.message }));
  }
}
function maskSelection() {
  const sel = window.getSelection();
  if (!sel || sel.isCollapsed || !sel.rangeCount) { showToast(t('maskHint')); return; }
  const range = sel.getRangeAt(0);
  if (!$('editor-body').contains(range.commonAncestorContainer)) { showToast(t('maskHint')); return; }
  if (range.commonAncestorContainer.parentElement &&
      range.commonAncestorContainer.parentElement.closest('span.masked')) { showToast(t('maskHint')); return; }
  const text = sel.toString();
  if (!text) { showToast(t('maskHint')); return; }
  const html = '<span class="masked" contenteditable="false" data-secret="' +
    C.encodeSecret(text) + '">' + C.MASKED_TEXT + '</span>';
  document.execCommand('insertHTML', false, html);
  markMaskedSpans($('editor-body'));
  scheduleAutosave();
}

/* ---------------- history: wide panel + phone view ----------------
   Wide (>=720px): push-in right panel (overlay drawer 720-1023px) with
   read-only preview in the centre editor. Esc steps back layer by layer
   (exit preview, then close panel); X / History toggle closes everything
   and returns to the current version at once. Phone keeps the full-screen
   history view with back chevron. */
function setPreviewUi(on) {
  $('preview-banner').hidden = !on;
  $('editor-title').readOnly = on;
  $('editor-body').contentEditable = on ? 'false' : 'true';
  $('editor-body').classList.toggle('previewing', on);
  document.querySelectorAll('#editor-toolbar button').forEach(b => { b.disabled = on; });
  ['editor-delete', 'editor-share', 'editor-pin', 'editor-format'].forEach(id => { $(id).disabled = on; });
  if (on) hideSecretBar();
}
function renderHistoryPanel() {
  const list = $('history-panel-list');
  list.innerHTML = '';
  $('history-panel-empty').hidden = historyPanel.versions.length !== 0;
  historyPanel.versions.forEach(v => {
    const card = document.createElement('button');
    card.type = 'button';
    card.className = 'history-card' +
      (historyPanel.preview && historyPanel.preview.id === v.id ? ' selected' : '');
    card.dataset.versionId = v.id;
    const time = document.createElement('div');
    time.className = 'version-time';
    time.textContent = formatDate(v.savedAt);
    const title = document.createElement('div');
    title.className = 'version-title';
    title.textContent = C.displayTitle(v, t('untitled'));
    card.append(time, title);
    const snip = C.snippet(v, 140); // masked spans stay •••••• in snippets
    if (snip) {
      const body = document.createElement('div');
      body.className = 'version-snippet';
      body.textContent = snip;
      card.appendChild(body);
    }
    card.addEventListener('click', () => previewVersion(v));
    list.appendChild(card);
  });
}
async function openHistoryPanel() {
  if (!editor.note || historyPanel.open) return;
  await flushAutosave();
  historyPanel.versions = await loadVersions(editor.note.id);
  historyPanel.open = true;
  document.body.classList.add('history-open');
  $('history-panel').hidden = false;
  $('history-backdrop').hidden = false;
  $('editor-history').classList.add('active');
  $('editor-history').setAttribute('aria-expanded', 'true');
  renderHistoryPanel();
}
function exitPreview() {
  if (!historyPanel.preview) return;
  const ret = historyPanel.previewReturn;
  historyPanel.preview = null;
  historyPanel.previewReturn = null;
  setPreviewUi(false);
  if (ret) setEditorContent(ret.title, ret.html);
  if (historyPanel.open) renderHistoryPanel();
}
function closeHistoryPanel(discard = false) {
  if (historyPanel.preview) {
    if (discard) {
      historyPanel.preview = null;
      historyPanel.previewReturn = null;
      setPreviewUi(false);
    } else exitPreview();
  }
  historyPanel.open = false;
  historyPanel.versions = [];
  document.body.classList.remove('history-open');
  $('history-panel').hidden = true;
  $('history-backdrop').hidden = true;
  $('editor-history').classList.remove('active');
  $('editor-history').setAttribute('aria-expanded', 'false');
}
async function previewVersion(v) {
  if (!editor.note) return;
  if (historyPanel.preview && historyPanel.preview.id === v.id) return;
  if (!historyPanel.preview) {
    await flushAutosave(); // current content (incl. unsaved edits) is safe
    historyPanel.previewReturn = serializeEditor();
  }
  historyPanel.preview = v;
  setEditorContent(v.title, v.html);
  setPreviewUi(true);
  $('preview-banner-text').textContent =
    t('previewingVersion', { date: formatDate(v.savedAt) });
  renderHistoryPanel();
}
/* Restore (panel + phone): the pre-restore current content is saved into
   history first (max-3 pruning applies), so restoring is itself undoable. */
async function restoreVersion(v) {
  if (!editor.note || !v) return;
  if (!historyPanel.preview) await flushAutosave();
  const current = historyPanel.preview ? historyPanel.previewReturn : serializeEditor();
  const same = current.title === (v.title || '') &&
    sanitizeHtml(current.html) === sanitizeHtml(v.html || '');
  if (!same && !C.isEmptyNote(current.title, current.html) && editor.persisted) {
    await saveVersion(editor.note.id, current);
  }
  historyPanel.preview = null;
  historyPanel.previewReturn = null;
  setPreviewUi(false);
  setEditorContent(v.title, v.html);
  editor.snapshot = { title: v.title || '', html: sanitizeHtml(v.html || '') };
  editor.isNew = false;
  editor.lastSaved = null; // force autosave to persist the restored content
  await flushAutosave();
  closeHistoryPanel();
  showToast(t('versionRestored'));
}
async function renderHistory() {
  const list = $('history-list');
  list.innerHTML = '';
  if (!editor.note) { $('history-empty').hidden = false; return; }
  const versions = await loadVersions(editor.note.id);
  $('history-empty').hidden = versions.length !== 0;
  versions.forEach(v => {
    const card = document.createElement('div');
    card.className = 'version-card';
    const head = document.createElement('div');
    head.className = 'muted small';
    head.textContent = t('historyVersionOf', { date: formatDate(v.savedAt) });
    const title = document.createElement('div');
    title.innerHTML = '<strong>' + esc(C.displayTitle(v, t('untitled'))) + '</strong>';
    const body = document.createElement('div');
    body.className = 'version-body';
    body.innerHTML = sanitizeHtml(v.html);
    markMaskedSpans(body);
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = 'btn';
    btn.textContent = t('restoreVersion');
    btn.addEventListener('click', async () => {
      await restoreVersion(v); // saves pre-restore current into history first
      await navigate('editor');
    });
    card.append(head, title, body, btn);
    list.appendChild(card);
  });
}

/* ---------------- trash ---------------- */
function renderTrash() {
  const trashed = C.sortNotes([...notes.values()].filter(n => n.trashed));
  const list = $('trash-list');
  list.innerHTML = '';
  trashed.forEach(note => {
    const li = document.createElement('li');
    li.className = 'note-item';
    li.innerHTML = noteItemHtml(note);
    const actions = document.createElement('div');
    actions.className = 'trash-actions';
    const restoreBtn = document.createElement('button');
    restoreBtn.type = 'button';
    restoreBtn.className = 'btn';
    restoreBtn.innerHTML = svgIcon('restore') + '<span>' + esc(t('restore')) + '</span>';
    restoreBtn.addEventListener('click', async () => {
      note.trashed = false;
      note.updatedAt = Date.now();
      await persistNote(note);
      renderTrash();
      showToast(t('noteRestored'), async () => {
        note.trashed = true;
        await persistNote(note);
        if (currentView === 'trash') renderTrash(); else renderList();
      });
    });
    const deleteBtn = document.createElement('button');
    deleteBtn.type = 'button';
    deleteBtn.className = 'btn danger-ghost';
    deleteBtn.innerHTML = svgIcon('trash') + '<span>' + esc(t('deleteForever')) + '</span>';
    deleteBtn.addEventListener('click', async () => {
      const res = await showModal({
        title: t('deleteForever'), body: t('confirmDeleteForever'),
        confirmLabel: t('deleteForever'), danger: true
      });
      if (!res) return;
      await deleteNoteForever(note.id);
      renderTrash();
      showToast(t('noteDeletedForever'));
    });
    actions.append(restoreBtn, deleteBtn);
    li.appendChild(actions);
    list.appendChild(li);
  });
  if (isWide() && dek) renderList();
  $('trash-empty').hidden = trashed.length !== 0;
  $('trash-empty-btn').hidden = trashed.length === 0;
}
async function deleteNoteForever(noteId) {
  await idb('notes', 'readwrite', s => s.delete(noteId));
  const versions = await idb('versions', 'readonly', s => s.index('noteId').getAllKeys(noteId));
  for (const vid of versions) await idb('versions', 'readwrite', s => s.delete(vid));
  notes.delete(noteId);
}

/* ---------------- export / import / share ---------------- */
async function withSuppressedLock(fn) {
  suppressLockCount += 1;
  try { return await fn(); } finally { suppressLockCount -= 1; }
}
async function exportBackup() {
  const res = await showModal({
    title: t('exportTitle'), body: t('exportIntro'),
    fields: [
      { id: 'pw1', label: t('exportPassword'), type: 'password' },
      { id: 'pw2', label: t('exportPasswordConfirm'), type: 'password' }
    ],
    confirmLabel: t('exportDo'),
    validate: values => {
      const err = C.validateExportPassword(values.pw1);
      if (err === 'short') return t('exportPasswordShort');
      if (err === 'ascii') return t('exportPasswordAscii');
      if (values.pw1 !== values.pw2) return t('exportPasswordMismatch');
      return null;
    }
  });
  if (!res) return;
  await withSuppressedLock(async () => {
    try {
      const active = [...notes.values()].filter(n => !n.trashed)
        .map(n => ({ ...n, html: sanitizeHtml(n.html) }));
      const exportedAt = Date.now();
      const backup = C.buildBackup(active, exportedAt);
      const exportHtml = C.buildExportHtml(active, {
        title: t('exportHtmlTitle'),
        intro: t('exportHtmlIntro', { date: '{date}', count: '{count}' }),
        search: t('exportHtmlSearch'),
        untitled: t('untitled')
      }, formatDate(exportedAt), formatDate);
      window.zip.configure({ useWebWorkers: false });
      const writer = new window.zip.ZipWriter(new window.zip.BlobWriter('application/zip'));
      const opts = { password: res.values.pw1, encryptionStrength: 3 }; // 3 = AES-256, AE-2
      await writer.add('export.html', new window.zip.TextReader(exportHtml), opts);
      await writer.add('backup.json', new window.zip.TextReader(JSON.stringify(backup, null, 2)), opts);
      const blob = await writer.close();
      const filename = C.backupFilename(new Date());
      const file = new File([blob], filename, { type: 'application/zip' });
      let shared = false;
      if (navigator.canShare && navigator.canShare({ files: [file] })) {
        try {
          await navigator.share({ files: [file], title: filename });
          shared = true;
        } catch (e) {
          if (e && e.name === 'AbortError') return; // user cancelled: not a backup
        }
      }
      if (!shared) {
        const url = URL.createObjectURL(blob);
        const a = document.createElement('a');
        a.href = url;
        a.download = filename;
        document.body.appendChild(a);
        a.click();
        a.remove();
        setTimeout(() => URL.revokeObjectURL(url), 10000);
      }
      meta.lastBackupAt = exportedAt;
      await metaPut();
      backupBannerDismissed = false;
      checkBackupBanner();
      if (currentView === 'settings') renderSettings();
      showToast(t('exportDone'));
    } catch (err) {
      showToast(t('exportFailed', { error: err.message }));
    }
  });
}
async function importBackupFile(file) {
  await withSuppressedLock(async () => {
    const pwRes = await showModal({
      title: t('importTitle'),
      fields: [{ id: 'pw', label: t('importPassword'), type: 'password' }],
      confirmLabel: t('importDo')
    });
    if (!pwRes) return;
    let backup;
    try {
      window.zip.configure({ useWebWorkers: false });
      const reader = new window.zip.ZipReader(new window.zip.BlobReader(file));
      const entries = await reader.getEntries();
      const entry = entries.find(e => e.filename === 'backup.json');
      if (!entry) throw new Error('backup.json not found in ZIP');
      const text = await entry.getData(new window.zip.TextWriter(), { password: pwRes.values.pw });
      await reader.close();
      backup = C.validateBackup(JSON.parse(text));
    } catch (err) {
      showToast(t('importWrongPassword'));
      return;
    }
    const imported = backup.notes.map(n => ({ ...n, html: sanitizeHtml(n.html), pinned: !!n.pinned }));
    const choice = await showModal({
      title: t('importTitle'),
      body: t('importPreview', {
        date: backup.exportedAt ? formatDate(backup.exportedAt) : '',
        count: imported.length
      }),
      radios: { options: [
        { value: 'keep-both', label: t('importKeepBoth'), checked: true },
        { value: 'keep-newer', label: t('importKeepNewer') },
        { value: 'overwrite', label: t('importOverwrite') }
      ] },
      confirmLabel: t('confirm')
    });
    if (!choice) return;
    if (choice.radio === 'overwrite') {
      const confirmRes = await showModal({
        title: t('importOverwrite'), body: t('importConfirmOverwrite'),
        confirmLabel: t('importOverwrite'), danger: true
      });
      if (!confirmRes) return;
    }
    try {
      const result = C.mergeNotes([...notes.values()], imported, choice.radio, C.newId, ' (imported)');
      if (result.clearAll) {
        await idb('notes', 'readwrite', s => s.clear());
        await idb('versions', 'readwrite', s => s.clear());
        notes = new Map();
      }
      for (const note of result.put) {
        await persistNote(note);
        notes.set(note.id, { ...note });
      }
      renderList();
      showToast(t('importDone', { added: result.added, updated: result.updated, skipped: result.skipped }));
    } catch (err) {
      showToast(t('importFailed', { error: err.message }));
    }
  });
}
async function shareCurrentNote() {
  if (!editor.note || historyPanel.preview) return;
  await flushAutosave();
  const cur = serializeEditor();
  await shareNoteData({ ...editor.note, title: cur.title, html: cur.html });
}
async function shareStoredNote(note) {
  // Sharing the open note from list/hover/sheet includes unsaved edits.
  if (editor.note && editor.note.id === note.id) {
    await flushAutosave();
    const cur = serializeEditor();
    await shareNoteData({ ...editor.note, title: cur.title, html: cur.html });
    return;
  }
  await shareNoteData(note);
}
async function shareNoteData(note) {
  const cur = { title: note.title, html: note.html };
  const masked = C.hasMasked(cur.html);
  const res = await showModal({
    title: t('shareTitle'),
    body: t('shareWarning') + (masked ? '\n' + t('shareMaskedQuestion') : ''),
    radios: masked ? { options: [
      { value: 'hidden', label: t('shareMaskedHidden'), checked: true },
      { value: 'include', label: t('shareMaskedIncluded') }
    ] } : null,
    confirmLabel: t('share')
  });
  if (!res) return;
  const mode = masked && res.radio === 'include' ? 'include' : 'hidden-marker';
  const bodyText = C.htmlToText(cur.html, mode, t('shareHiddenMarker'));
  const title = C.displayTitle(note, t('untitled'));
  const text = title + (bodyText ? '\n\n' + bodyText : '');
  await withSuppressedLock(async () => {
    if (navigator.share) {
      try { await navigator.share({ title, text }); return; }
      catch (e) { if (e && e.name === 'AbortError') return; }
    }
    try {
      await navigator.clipboard.writeText(text);
      showToast(t('shareCopied'));
    } catch (err) {
      showToast(t('errorGeneric', { error: err.message }));
    }
  });
}

/* ---------------- biometric (WebAuthn PRF) ---------------- */
async function prfAssertion(credentialIdBytes, prfSaltBytes) {
  const cred = await navigator.credentials.get({
    publicKey: {
      challenge: C.randomBytes(32),
      allowCredentials: [{ type: 'public-key', id: credentialIdBytes }],
      userVerification: 'required',
      timeout: 60000,
      extensions: { prf: { eval: { first: prfSaltBytes } } }
    }
  });
  const ext = cred.getClientExtensionResults();
  const first = ext && ext.prf && ext.prf.results && ext.prf.results.first;
  if (!first) return null;
  return new Uint8Array(first);
}
async function enableBiometric() {
  const pwRes = await showModal({
    title: t('biometricEnable'),
    fields: [{ id: 'pw', label: t('changePasscodeCurrent'), type: 'password', inputmode: 'numeric' }],
    confirmLabel: t('confirm')
  });
  if (!pwRes) return;
  if (!(await verifyPasscode(pwRes.values.pw))) { showToast(t('currentPasscodeWrong')); return; }
  await withSuppressedLock(async () => {
    try {
      if (!window.PublicKeyCredential) throw new Error('no-webauthn');
      const prfSalt = C.randomBytes(32);
      const cred = await navigator.credentials.create({
        publicKey: {
          challenge: C.randomBytes(32),
          rp: { name: t('appName') },
          user: { id: C.randomBytes(16), name: 'secu-notes-user', displayName: t('appName') },
          pubKeyCredParams: [
            { type: 'public-key', alg: -7 },
            { type: 'public-key', alg: -257 }
          ],
          authenticatorSelection: {
            authenticatorAttachment: 'platform',
            userVerification: 'required',
            residentKey: 'required'
          },
          timeout: 60000,
          extensions: { prf: { eval: { first: prfSalt } } }
        }
      });
      const credentialId = new Uint8Array(cred.rawId);
      // Require a real PRF output from an assertion before enabling anything.
      const prf = await prfAssertion(credentialId, prfSalt);
      if (!prf) { showToast(t('biometricUnavailable')); return; }
      const kek = await C.derivePrfKek(prf, credentialId);
      const wrap = await C.wrapDek(kek, dek, 'dek-wrap-biometric');
      // Verify the wrap actually unwraps to the same DEK before marking enabled.
      const check = await C.unwrapDek(kek, wrap, 'dek-wrap-biometric');
      const same = check.length === dek.length && check.every((b, i) => b === dek[i]);
      check.fill(0);
      if (!same) { showToast(t('biometricUnavailable')); return; }
      meta.biometric = {
        credentialId: C.bytesToB64(credentialId),
        prfSalt: C.bytesToB64(prfSalt),
        iv: wrap.iv, ct: wrap.ct,
        createdAt: Date.now()
      };
      await metaPut();
      renderSettings();
      showToast(t('biometricEnabledToast'));
    } catch (err) {
      showToast(t('biometricUnavailable'));
    }
  });
}
async function disableBiometric() {
  const pwRes = await showModal({
    title: t('biometricDisable'),
    fields: [{ id: 'pw', label: t('changePasscodeCurrent'), type: 'password', inputmode: 'numeric' }],
    confirmLabel: t('confirm')
  });
  if (!pwRes) return;
  if (!(await verifyPasscode(pwRes.values.pw))) { showToast(t('currentPasscodeWrong')); return; }
  meta.biometric = null;
  await metaPut();
  renderSettings();
  showToast(t('biometricDisabledToast'));
}
async function unlockWithBiometric() {
  if (!meta || !meta.biometric) return;
  await withSuppressedLock(async () => {
    try {
      setLockMsg(t('working'));
      const credentialId = C.b64ToBytes(meta.biometric.credentialId);
      const prf = await prfAssertion(credentialId, C.b64ToBytes(meta.biometric.prfSalt));
      if (!prf) throw new Error('no-prf');
      const kek = await C.derivePrfKek(prf, credentialId);
      dek = await C.unwrapDek(kek, meta.biometric, 'dek-wrap-biometric');
      meta.failedAttempts = 0;
      meta.cooldownUntil = 0;
      await metaPut();
      await enterApp();
    } catch {
      dek = null;
      setLockMsg(t('unlockBiometricFailed'));
    }
  });
}

/* ---------------- settings actions ---------------- */
function renderSettings() {
  const langSelect = $('lang-select');
  langSelect.innerHTML = '';
  Object.entries(window.SecuI18n.LOCALES).forEach(([code, loc]) => {
    const opt = document.createElement('option');
    opt.value = code;
    opt.textContent = t(loc.labelKey);
    opt.disabled = !loc.available;
    langSelect.appendChild(opt);
  });
  langSelect.value = window.SecuI18n.getLocale();
  $('autolock-select').value = meta.settings.autoLock || '60';
  $('vibrate-toggle').checked = meta.settings.vibrate !== false;
  const bioOn = !!meta.biometric;
  $('biometric-status').textContent = bioOn ? t('biometricOn') : t('biometricOff');
  $('biometric-enable').hidden = bioOn;
  $('biometric-disable').hidden = !bioOn;
  $('last-backup').textContent = meta.lastBackupAt
    ? t('lastBackup', { date: formatDate(meta.lastBackupAt) })
    : t('lastBackupNever');
  $('app-version').textContent = APP_VERSION;
  if (navigator.storage && navigator.storage.persisted) {
    navigator.storage.persisted().then(granted => {
      $('storage-status').textContent = granted ? t('storagePersistent') : t('storageNotPersistent');
    }).catch(() => {});
  }
}
async function changePasscode() {
  const res = await showModal({
    title: t('changePasscode'),
    fields: [
      { id: 'current', label: t('changePasscodeCurrent'), type: 'password', inputmode: 'numeric' },
      { id: 'next', label: t('changePasscodeNew'), type: 'password', inputmode: 'numeric' },
      { id: 'confirm', label: t('changePasscodeConfirm'), type: 'password', inputmode: 'numeric' }
    ],
    confirmLabel: t('confirm'),
    validate: values => {
      if (!C.isValidPasscode(values.next)) return t('setupEnter');
      if (C.isWeakPasscode(values.next)) return t('setupWeak');
      if (values.next !== values.confirm) return t('setupMismatch');
      return null;
    }
  });
  if (!res) return;
  if (!(await verifyPasscode(res.values.current))) { showToast(t('currentPasscodeWrong')); return; }
  const salt = C.randomBytes(16);
  const kek = await C.derivePasscodeKek(res.values.next, salt, C.ARGON2_PARAMS);
  const wrap = await C.wrapDek(kek, dek, 'dek-wrap-passcode');
  meta.passcodeWrap = { salt: C.bytesToB64(salt), params: C.ARGON2_PARAMS, iv: wrap.iv, ct: wrap.ct };
  await metaPut();
  showToast(t('passcodeChanged'));
}
async function eraseVaultFlow(fromForgot) {
  const res = await showModal({
    title: fromForgot ? t('forgotTitle') : t('eraseVault'),
    body: (fromForgot ? t('forgotBody') + '\n' : '') + t('eraseTypePrompt'),
    fields: [{ id: 'word', label: t('eraseTypePrompt'), type: 'text' }],
    confirmLabel: t('eraseVault'),
    danger: true,
    validate: values => values.word === t('eraseConfirmWord') ? null : t('eraseTypePrompt')
  });
  if (!res) return;
  await withSuppressedLock(async () => {
    if (db) db.close();
    await new Promise(resolve => {
      const req = indexedDB.deleteDatabase('secu-notes');
      req.onsuccess = req.onerror = req.onblocked = () => resolve();
    });
    location.reload();
  });
}

/* ---------------- auto-lock ---------------- */
document.addEventListener('visibilitychange', () => {
  if (document.visibilityState === 'hidden') {
    $('blur-overlay').hidden = false;
    hiddenAt = Date.now();
    if (dek && suppressLockCount === 0 && meta) {
      const setting = meta.settings.autoLock || '60';
      if (setting === '0') {
        // Lock on background, but flush any pending autosave first.
        flushAutosave().finally(() => lockApp());
      } else if (setting !== 'manual') {
        clearTimeout(autoLockTimer);
        autoLockTimer = setTimeout(() => { if (dek) flushAutosave().finally(() => lockApp()); },
          parseInt(setting, 10) * 1000);
      }
    }
  } else {
    $('blur-overlay').hidden = true;
    clearTimeout(autoLockTimer);
    if (dek && meta && suppressLockCount === 0 && hiddenAt) {
      const setting = meta.settings.autoLock || '60';
      if (setting !== 'manual' && Date.now() - hiddenAt >= parseInt(setting, 10) * 1000) {
        flushAutosave().finally(() => lockApp());
        return;
      }
    }
    hiddenAt = null;
    if (swRegistration) swRegistration.update().catch(() => {});
  }
});

/* ---------------- service worker / updates (expense app v24 pattern) ---------------- */
async function setupServiceWorker() {
  if (!('serviceWorker' in navigator)) return;
  try {
    swRegistration = await navigator.serviceWorker.register('sw.js', { updateViaCache: 'none' });
    const showUpdate = () => { $('update-banner').hidden = false; };
    if (swRegistration.waiting && navigator.serviceWorker.controller) showUpdate();
    swRegistration.addEventListener('updatefound', () => {
      const worker = swRegistration.installing;
      if (!worker) return;
      worker.addEventListener('statechange', () => {
        if (worker.state === 'installed' && navigator.serviceWorker.controller) showUpdate();
      });
    });
    const hadController = !!navigator.serviceWorker.controller;
    navigator.serviceWorker.addEventListener('controllerchange', () => {
      if (!hadController) return; // first install, not an update: never reload mid-setup
      if (reloadOnControllerChange) { location.reload(); return; }
      if (pinBuffer) { showUpdate(); return; } // don't interrupt passcode entry
      if (!dek || !editorDirty()) {
        // Locked or nothing unsaved: safe to reload into the new version.
        if (currentView === 'lock' || !editor.note) location.reload();
        else showUpdate();
      } else {
        showUpdate();
        showToast(t('updateDeferred'));
      }
    });
    swRegistration.update().catch(() => {});
  } catch { /* file:// etc.: app still works without SW */ }
}
async function checkForUpdate() {
  const msg = $('update-msg');
  if (!swRegistration) { msg.textContent = t('noServiceWorker'); return; }
  msg.textContent = t('updateChecking');
  try {
    let liveVersion = null;
    try {
      const res = await fetch('sw.js?check=' + Date.now(), { cache: 'no-store' });
      const m = (await res.text()).match(/VERSION = '(v\d+)'/);
      if (m) liveVersion = m[1];
    } catch { /* fall through to registration update */ }
    await swRegistration.update();
    if (liveVersion && liveVersion !== APP_VERSION && !swRegistration.waiting && !swRegistration.installing) {
      msg.textContent = t('updateFound', { version: liveVersion });
      if (editorDirty()) { $('update-banner').hidden = false; showToast(t('updateDeferred')); return; }
      await flushAutosave();
      window.__secuForceRefresh();
      return;
    }
    if (swRegistration.waiting) {
      if (editorDirty()) { $('update-banner').hidden = false; showToast(t('updateDeferred')); return; }
      await flushAutosave();
      reloadOnControllerChange = true;
      swRegistration.waiting.postMessage({ type: 'SKIP_WAITING' });
      msg.textContent = t('updateFound', { version: liveVersion || '' });
    } else if (swRegistration.installing) {
      msg.textContent = t('updateDownloading');
    } else {
      msg.textContent = t('updateLatest', { version: APP_VERSION });
    }
  } catch (err) {
    msg.textContent = t('updateFailed', { error: err.message });
  }
}

/* ---------------- wiring ---------------- */
function wireEvents() {
  // PIN pad registers on pointerdown, not click: a fast tap or a finger
  // sliding off the key after touching it still counts (v1 dropped taps).
  // Pointer clicks are ignored (already counted); keyboard activation
  // (click with detail 0) still works.
  let pinLongTimer = null;
  const pinDigit = d => {
    if (pinBusy || pinBuffer.length >= 6) return;
    pinBuffer += d;
    renderPin();
    if (pinBuffer.length === 6) onPinComplete(pinBuffer);
  };
  const pinPress = btn => {
    if (!btn || btn.disabled || pinBusy) return;
    btn.classList.add('pressed');
    setTimeout(() => btn.classList.remove('pressed'), 140);
    vibrate(10);
    if (btn.id === 'pin-back') {
      pinBuffer = pinBuffer.slice(0, -1);
      renderPin();
      clearTimeout(pinLongTimer);
      pinLongTimer = setTimeout(() => { pinBuffer = ''; renderPin(); vibrate(25); }, 550);
    } else if (btn.id === 'pin-clear') {
      pinBuffer = '';
      renderPin();
    } else if (btn.dataset.digit) {
      pinDigit(btn.dataset.digit);
    }
  };
  $('pin-pad').addEventListener('pointerdown', e => {
    const btn = e.target.closest('button');
    if (!btn) return;
    e.preventDefault();
    pinPress(btn);
  });
  ['pointerup', 'pointercancel', 'pointerleave'].forEach(ev =>
    $('pin-pad').addEventListener(ev, () => clearTimeout(pinLongTimer)));
  $('pin-pad').addEventListener('click', e => {
    if (e.detail !== 0) return; // pointer taps already counted on pointerdown
    pinPress(e.target.closest('button'));
  });
  $('pin-pad').addEventListener('contextmenu', e => e.preventDefault());
  document.addEventListener('keydown', e => {
    if (currentView !== 'lock' || modalResolve) return;
    if (/^[0-9]$/.test(e.key)) pinDigit(e.key);
    else if (e.key === 'Backspace' && !pinBusy) {
      pinBuffer = pinBuffer.slice(0, -1);
      renderPin();
    }
  });
  $('biometric-btn').addEventListener('click', unlockWithBiometric);
  $('forgot-btn').addEventListener('click', () => eraseVaultFlow(true));

  $('search-input').addEventListener('input', renderList);
  /* Desktop keyboard: Ctrl/Cmd+K search, Ctrl/Cmd+N new note, Esc walks
     back exactly like system back (modal/sheet/layer -> editor/history/
     trash/settings -> list -> lock). Plain keys are never stolen while
     typing; only Ctrl/Cmd combos and Esc are handled. */
  document.addEventListener('keydown', async e => {
    if (currentView === 'lock' || !dek) return;
    const mod = e.ctrlKey || e.metaKey;
    if (mod && !e.altKey && e.key.toLowerCase() === 'k') {
      e.preventDefault();
      if (!isWide() && currentView !== 'list') await goView('list');
      const input = $('search-input');
      input.focus();
      input.select();
    } else if (mod && !e.altKey && e.key.toLowerCase() === 'n') {
      e.preventDefault();
      if (!modalResolve && !sheetNoteId) await openEditor(null);
    } else if (e.key === 'Escape') {
      e.preventDefault();
      await handleBack(false);
    }
  });
  $('new-note-btn').addEventListener('click', () => openEditor(null));
  $('new-note-header-btn').addEventListener('click', () => openEditor(null));
  $('empty-new-btn').addEventListener('click', () => openEditor(null));
  $('notes-list').addEventListener('scroll', () => { if (openSwipeEl) closeSwipe(); }, { passive: true });
  $('bottom-nav').addEventListener('click', async e => {
    const btn = e.target.closest('[data-nav]');
    if (!btn) return;
    const target = btn.dataset.nav;
    if (target === 'lock') { closeHistoryPanel(); await flushAutosave(); lockApp(); return; }
    if (target === currentView) { closeSwipe(); return; }
    await goView(target);
  });
  $('backup-banner-btn').addEventListener('click', exportBackup);
  $('backup-banner-dismiss').addEventListener('click', () => {
    backupBannerDismissed = true;
    $('backup-banner').hidden = true;
  });

  $('editor-back').addEventListener('click', () => handleBack(true));
  // Two-pane: tapping/clicking the reading-column margins focuses the body.
  $('view-editor').addEventListener('click', e => {
    if (!isWide() || currentView !== 'editor' || !editor.note || historyPanel.preview) return;
    if (e.target.closest('button,input,#editor-body,#secret-bar')) return;
    $('editor-body').focus();
  });
  $('editor-format').addEventListener('click', () => setFormatExpanded(!formatExpanded));
  $('editor-dock').addEventListener('mousedown', e => e.preventDefault());
  $('editor-title').addEventListener('input', scheduleAutosave);
  $('editor-body').addEventListener('input', scheduleAutosave);
  $('editor-body').addEventListener('compositionend', scheduleAutosave);
  $('editor-body').addEventListener('click', onMaskedClick);
  $('history-list').addEventListener('click', onMaskedClick);
  $('secret-copy').addEventListener('click', copySecret);
  $('secret-hide').addEventListener('click', () => {
    if (editor.revealedSpan) {
      editor.revealedSpan.classList.remove('revealed');
      editor.revealedSpan.textContent = C.MASKED_TEXT;
    }
    hideSecretBar();
  });
  $('editor-pin').addEventListener('click', async () => {
    if (!editor.note) return;
    editor.note.pinned = !editor.note.pinned;
    updatePinButton();
    await flushAutosave();
    if (editor.persisted) {
      await persistNote(editor.note);
      notes.set(editor.note.id, { ...editor.note });
    }
    const nowPinned = editor.note.pinned;
    showToast(t(nowPinned ? 'notePinned' : 'noteUnpinned'), async () => {
      if (editor.note) {
        editor.note.pinned = !nowPinned;
        updatePinButton();
        if (editor.persisted) {
          await persistNote(editor.note);
          notes.set(editor.note.id, { ...editor.note });
        }
      }
    });
  });
  $('editor-delete').addEventListener('click', async () => {
    if (!editor.note) return;
    const cur = serializeEditor();
    if (!(await confirmMoveToTrash({ title: cur.title, html: cur.html }))) return;
    await flushAutosave();
    if (editor.persisted && notes.has(editor.note.id)) {
      await trashStoredNote(notes.get(editor.note.id), { skipConfirm: true });
    } else {
      // Empty / never-saved note: discard without resurrecting via autosave.
      clearTimeout(editor.saveTimer);
      editor.note = null;
      editor.snapshot = null;
      await goView('list');
    }
  });
  $('editor-share').addEventListener('click', shareCurrentNote);
  $('editor-history').addEventListener('click', async () => {
    if (isWide()) {
      // Toggle: closing exits any preview and returns to current at once.
      if (historyPanel.open) closeHistoryPanel();
      else await openHistoryPanel();
      return;
    }
    await flushAutosave();
    await goView('history');
  });
  $('history-panel-close').addEventListener('click', () => closeHistoryPanel());
  $('history-backdrop').addEventListener('click', () => closeHistoryPanel());
  $('preview-back').addEventListener('click', () => exitPreview());
  $('preview-restore').addEventListener('click', async () => {
    if (historyPanel.preview) await restoreVersion(historyPanel.preview);
  });
  $('history-back').addEventListener('click', () => handleBack(true));
  $('trash-back').addEventListener('click', () => handleBack(true));
  $('trash-empty-btn').addEventListener('click', async () => {
    const trashed = [...notes.values()].filter(n => n.trashed);
    if (!trashed.length) return;
    const res = await showModal({
      title: t('emptyTrash'),
      body: t('confirmEmptyTrash', { count: trashed.length }),
      confirmLabel: t('emptyTrash'), danger: true
    });
    if (!res) return;
    for (const note of trashed) await deleteNoteForever(note.id);
    renderTrash();
    showToast(t('trashEmptied'));
  });
  $('settings-back').addEventListener('click', () => handleBack(true));

  // Toolbar: mousedown preventDefault keeps the text selection alive.
  $('editor-toolbar').addEventListener('mousedown', e => e.preventDefault());
  $('editor-toolbar').addEventListener('click', e => {
    const btn = e.target.closest('button');
    if (!btn) return;
    if (btn.id === 'toolbar-mask') { maskSelection(); return; }
    const cmd = btn.dataset.cmd;
    $('editor-body').focus();
    if (cmd === 'heading') {
      const cur = (document.queryCommandValue('formatBlock') || '').toLowerCase();
      const next = cur === 'h1' ? 'h2' : cur === 'h2' ? 'h3' : cur === 'h3' ? 'p' : 'h1';
      document.execCommand('formatBlock', false, next);
    } else if (cmd === 'blockquote' || cmd === 'code') {
      const tag = cmd === 'code' ? 'pre' : 'blockquote';
      const cur = (document.queryCommandValue('formatBlock') || '').toLowerCase();
      document.execCommand('formatBlock', false, cur === tag ? 'p' : tag);
    } else {
      document.execCommand(cmd, false, null);
    }
    scheduleAutosave();
  });
  $('editor-body').addEventListener('keydown', e => {
    if (e.isComposing || e.keyCode === 229) return; // IME composition: never shortcut
    if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'z') {
      e.preventDefault();
      document.execCommand(e.shiftKey ? 'redo' : 'undo', false, null);
      scheduleAutosave();
    } else if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'y') {
      e.preventDefault();
      document.execCommand('redo', false, null);
      scheduleAutosave();
    }
  });

  $('lang-select').addEventListener('change', async e => {
    window.SecuI18n.setLocale(e.target.value);
    meta.settings.locale = window.SecuI18n.getLocale();
    await metaPut();
    window.SecuI18n.applyI18n(document);
    renderSettings();
    renderList();
  });
  $('autolock-select').addEventListener('change', async e => {
    meta.settings.autoLock = e.target.value;
    await metaPut();
  });
  $('vibrate-toggle').addEventListener('change', async e => {
    meta.settings.vibrate = e.target.checked;
    await metaPut();
    if (e.target.checked) vibrate(15);
  });
  $('biometric-enable').addEventListener('click', enableBiometric);
  $('biometric-disable').addEventListener('click', disableBiometric);
  $('change-passcode-btn').addEventListener('click', changePasscode);
  $('export-btn').addEventListener('click', exportBackup);
  $('import-btn').addEventListener('click', () => {
    suppressLockCount += 1;
    $('import-file').click();
    setTimeout(() => { suppressLockCount = Math.max(0, suppressLockCount - 1); }, 60000);
  });
  $('import-file').addEventListener('change', async e => {
    suppressLockCount = Math.max(0, suppressLockCount - 1);
    const file = e.target.files[0];
    e.target.value = '';
    if (file) await importBackupFile(file);
  });
  $('erase-btn').addEventListener('click', () => eraseVaultFlow(false));
  $('check-update').addEventListener('click', checkForUpdate);
  $('force-refresh').addEventListener('click', async () => {
    closeHistoryPanel();
    await flushAutosave();
    window.__secuForceRefresh();
  });
  $('update-banner-btn').addEventListener('click', async () => {
    closeHistoryPanel();
    await flushAutosave();
    if (swRegistration && swRegistration.waiting) {
      reloadOnControllerChange = true;
      swRegistration.waiting.postMessage({ type: 'SKIP_WAITING' });
    } else {
      location.reload();
    }
  });
}

function syncAppHeight() {
  const h = window.visualViewport ? window.visualViewport.height : window.innerHeight;
  document.documentElement.style.setProperty('--app-height', h + 'px');
}
async function init() {
  syncAppHeight();
  if (window.visualViewport) {
    window.visualViewport.addEventListener('resize', syncAppHeight);
    window.visualViewport.addEventListener('scroll', syncAppHeight);
  }
  window.addEventListener('resize', syncAppHeight);
  let wasWide = isWide();
  window.addEventListener('resize', async () => {
    const wide = isWide();
    if (wide === wasWide) return;
    wasWide = wide;
    // Rotate/resize across the breakpoint: keep view, open note, unsaved
    // edits, search text and lock state; just re-apply pane visibility.
    // History converts between phone full-screen view and wide panel;
    // push<->overlay within wide is pure CSS, panel/preview state stays.
    if (!wide && historyPanel.open) closeHistoryPanel();
    if (wide && currentView === 'history' && editor.note) {
      showView('editor');
      await openHistoryPanel();
    } else {
      showView(currentView);
    }
    if (dek) renderList();
  });
  window.addEventListener('orientationchange', syncAppHeight);
  window.SecuI18n.applyI18n(document);
  db = await openDb();
  meta = await metaGet();
  if (meta && meta.settings && meta.settings.locale) {
    window.SecuI18n.setLocale(meta.settings.locale);
    window.SecuI18n.applyI18n(document);
  }
  wireEvents();
  showView('lock');
  history.replaceState({ view: 'lock' }, '');
  refreshLockScreen();
  setupServiceWorker();
}
document.addEventListener('DOMContentLoaded', () => {
  init().catch(err => {
    document.body.insertAdjacentHTML('beforeend',
      '<p style="padding:16px">' + esc(t('errorGeneric', { error: err.message })) + '</p>');
  });
});
