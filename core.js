'use strict';
/* Secu Notes core: pure logic + crypto, shared by the browser app and the
   Node tests. No DOM access here. UI strings are passed in by callers. */
(function (global) {
  var subtle = (global.crypto && global.crypto.subtle) || null;
  var ARGON2_PARAMS = { memorySize: 65536, iterations: 3, parallelism: 1, hashLength: 32 };
  var MASKED_TEXT = '••••••';

  /* ---------- byte helpers ---------- */
  function utf8Encode(s) { return new TextEncoder().encode(s); }
  function utf8Decode(b) { return new TextDecoder().decode(b); }
  function randomBytes(n) { var b = new Uint8Array(n); global.crypto.getRandomValues(b); return b; }
  function bytesToB64(bytes) {
    var bin = '';
    for (var i = 0; i < bytes.length; i += 0x8000) {
      bin += String.fromCharCode.apply(null, bytes.subarray(i, i + 0x8000));
    }
    return global.btoa(bin);
  }
  function b64ToBytes(b64) {
    var bin = global.atob(b64);
    var out = new Uint8Array(bin.length);
    for (var i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
    return out;
  }
  function bytesToB64Url(bytes) {
    return bytesToB64(bytes).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
  }
  function b64UrlToBytes(s) {
    var b64 = String(s).replace(/-/g, '+').replace(/_/g, '/');
    while (b64.length % 4) b64 += '=';
    return b64ToBytes(b64);
  }
  function newId() {
    if (global.crypto.randomUUID) return global.crypto.randomUUID();
    return bytesToB64Url(randomBytes(16));
  }

  /* ---------- crypto: DEK wrap / note encryption (AES-256-GCM) ---------- */
  function importAesKey(raw) {
    return subtle.importKey('raw', raw, { name: 'AES-GCM' }, false, ['encrypt', 'decrypt']);
  }
  async function aesEncrypt(keyRaw, plaintextBytes, aad) {
    var key = await importAesKey(keyRaw);
    var iv = randomBytes(12);
    var ct = await subtle.encrypt(
      { name: 'AES-GCM', iv: iv, additionalData: utf8Encode(aad) }, key, plaintextBytes);
    return { iv: bytesToB64(iv), ct: bytesToB64(new Uint8Array(ct)) };
  }
  async function aesDecrypt(keyRaw, ivB64, ctB64, aad) {
    var key = await importAesKey(keyRaw);
    var pt = await subtle.decrypt(
      { name: 'AES-GCM', iv: b64ToBytes(ivB64), additionalData: utf8Encode(aad) },
      key, b64ToBytes(ctB64));
    return new Uint8Array(pt);
  }
  /* Wrap the DEK with a KEK. aad distinguishes passcode vs biometric wraps. */
  function wrapDek(kekRaw, dekRaw, aad) { return aesEncrypt(kekRaw, dekRaw, aad); }
  function unwrapDek(kekRaw, wrap, aad) { return aesDecrypt(kekRaw, wrap.iv, wrap.ct, aad); }

  async function encryptJson(dekRaw, obj, aad) {
    return aesEncrypt(dekRaw, utf8Encode(JSON.stringify(obj)), aad);
  }
  async function decryptJson(dekRaw, record, aad) {
    return JSON.parse(utf8Decode(await aesDecrypt(dekRaw, record.iv, record.ct, aad)));
  }
  function noteAad(id) { return 'note:' + id; }
  function versionAad(id) { return 'version:' + id; }

  /* Argon2id via hash-wasm (vendored). params stored alongside the salt. */
  async function derivePasscodeKek(passcode, saltBytes, params, argon2idFn) {
    var fn = argon2idFn || (global.hashwasm && global.hashwasm.argon2id);
    if (!fn) throw new Error('Argon2id library not loaded');
    var p = params || ARGON2_PARAMS;
    var out = await fn({
      password: passcode, salt: saltBytes,
      parallelism: p.parallelism, iterations: p.iterations,
      memorySize: p.memorySize, hashLength: p.hashLength, outputType: 'binary'
    });
    return new Uint8Array(out);
  }
  /* HKDF-SHA-256 from WebAuthn PRF output to a KEK. */
  async function derivePrfKek(prfBytes, credentialIdBytes) {
    var ikm = await subtle.importKey('raw', prfBytes, 'HKDF', false, ['deriveBits']);
    var bits = await subtle.deriveBits({
      name: 'HKDF', hash: 'SHA-256', salt: credentialIdBytes,
      info: utf8Encode('secu-notes-dek-wrap-v1')
    }, ikm, 256);
    return new Uint8Array(bits);
  }

  /* ---------- passcode / password rules ---------- */
  function isValidPasscode(p) { return /^[0-9]{6}$/.test(p); }
  function isWeakPasscode(p) {
    if (/^(\d)\1{5}$/.test(p)) return true;
    if ('0123456789'.indexOf(p) >= 0 || '9876543210'.indexOf(p) >= 0) return true;
    return ['123456', '654321', '111111', '000000', '121212', '123123'].indexOf(p) >= 0;
  }
  function validateExportPassword(pw) {
    if (!pw || pw.length < 12) return 'short';
    if (!/^[\x20-\x7E]+$/.test(pw)) return 'ascii';
    return null;
  }
  /* Cooldown after N consecutive failures (persisted by caller). */
  function cooldownMs(failures) {
    if (failures < 5) return 0;
    if (failures === 5) return 30 * 1000;
    if (failures === 6) return 60 * 1000;
    if (failures === 7) return 5 * 60 * 1000;
    return 15 * 60 * 1000;
  }

  /* ---------- masked secrets inside note HTML ---------- */
  function encodeSecret(text) { return bytesToB64Url(utf8Encode(text)); }
  function decodeSecret(encoded) {
    try { return utf8Decode(b64UrlToBytes(encoded)); } catch (e) { return ''; }
  }
  var MASKED_SPAN_RE = /<span[^>]*\bdata-secret="([A-Za-z0-9\-_]+)"[^>]*>[\s\S]*?<\/span>/gi;
  function hasMasked(html) { MASKED_SPAN_RE.lastIndex = 0; return MASKED_SPAN_RE.test(html || ''); }
  function replaceMasked(html, mode, hiddenMarker) {
    return String(html || '').replace(MASKED_SPAN_RE, function (m, encoded) {
      if (mode === 'include') return escapeHtml(decodeSecret(encoded));
      if (mode === 'hidden-marker') return escapeHtml(hiddenMarker || '[Hidden]');
      return MASKED_TEXT; /* mode 'dots' (previews / snippets) */
    });
  }

  /* ---------- HTML -> plain text (share, snippet, search) ---------- */
  function escapeHtml(s) {
    return String(s == null ? '' : s)
      .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;').replace(/'/g, '&#39;');
  }
  function decodeEntities(s) {
    return String(s)
      .replace(/&#x([0-9a-fA-F]+);/g, function (m, h) { return String.fromCodePoint(parseInt(h, 16)); })
      .replace(/&#(\d+);/g, function (m, d) { return String.fromCodePoint(parseInt(d, 10)); })
      .replace(/&nbsp;/g, ' ').replace(/&lt;/g, '<').replace(/&gt;/g, '>')
      .replace(/&quot;/g, '"').replace(/&#39;|&apos;/g, "'").replace(/&amp;/g, '&');
  }
  /* maskedMode: 'dots' | 'hidden-marker' | 'include'. hiddenMarker for share. */
  function htmlToText(html, maskedMode, hiddenMarker) {
    var s = replaceMasked(html || '', maskedMode || 'dots', hiddenMarker);
    var out = [];
    var listStack = []; /* {type:'ul'|'ol', n:number} */
    var tokenRe = /<(\/?)([a-zA-Z][a-zA-Z0-9]*)[^>]*>|([^<]+)/g;
    var m;
    function newline() {
      var joined = out.join('');
      if (joined && !/\n$/.test(joined)) out.push('\n');
    }
    while ((m = tokenRe.exec(s)) !== null) {
      if (m[3] != null) { out.push(decodeEntities(m[3])); continue; }
      var closing = m[1] === '/';
      var tag = m[2].toLowerCase();
      if (tag === 'br' && !closing) out.push('\n');
      else if (tag === 'ul' || tag === 'ol') {
        if (!closing) { newline(); listStack.push({ type: tag, n: 0 }); }
        else { listStack.pop(); newline(); }
      } else if (tag === 'li' && !closing) {
        newline();
        var top = listStack[listStack.length - 1];
        if (top && top.type === 'ol') { top.n += 1; out.push(top.n + '. '); }
        else out.push('- ');
      } else if (['p', 'div', 'h1', 'h2', 'h3', 'h4', 'blockquote', 'pre'].indexOf(tag) >= 0) {
        newline();
        if (!closing && tag === 'blockquote') out.push('> ');
      }
    }
    return out.join('')
      .replace(/[ \t]+\n/g, '\n')
      .replace(/\n{3,}/g, '\n\n')
      .trim();
  }
  function displayTitle(note, untitled) {
    if (note.title && note.title.trim()) return note.title.trim();
    var firstLine = htmlToText(note.html, 'dots').split('\n')[0].trim();
    return firstLine || untitled || 'Untitled';
  }
  function snippet(note, maxLen) {
    var text = htmlToText(note.html, 'dots').replace(/\s+/g, ' ').trim();
    var title = (note.title || '').trim();
    if (title && text.indexOf(title) === 0) text = text.slice(title.length).trim();
    maxLen = maxLen || 120;
    return text.length > maxLen ? text.slice(0, maxLen) + '…' : text;
  }
  function normalizeForSearch(s) {
    return String(s || '').normalize('NFC').toLowerCase();
  }
  /* Search may match masked plaintext (after unlock) — callers must only
     ever render previews via snippet(), which hides masked content. */
  function noteMatchesSearch(note, query) {
    var q = normalizeForSearch(query).trim();
    if (!q) return true;
    var hay = normalizeForSearch((note.title || '') + '\n' + htmlToText(note.html, 'include'));
    return hay.indexOf(q) >= 0;
  }
  function sortNotes(notes) {
    return notes.slice().sort(function (a, b) {
      if (!!a.pinned !== !!b.pinned) return a.pinned ? -1 : 1;
      return (b.updatedAt || 0) - (a.updatedAt || 0);
    });
  }
  function isEmptyNote(title, html) {
    return !(title && title.trim()) && !htmlToText(html, 'include').trim() && !hasMasked(html);
  }

  /* ---------- backup.json ---------- */
  function buildBackup(notes, exportedAt) {
    return {
      app: 'secu-notes', format: 1, exportedAt: exportedAt,
      notes: notes.filter(function (n) { return !n.trashed; }).map(function (n) {
        return {
          id: n.id, title: n.title || '', html: n.html || '',
          pinned: !!n.pinned, createdAt: n.createdAt, updatedAt: n.updatedAt
        };
      })
    };
  }
  function validateBackup(obj) {
    if (!obj || typeof obj !== 'object') throw new Error('backup.json is not an object');
    if (obj.app !== 'secu-notes' || obj.format !== 1) throw new Error('not a Secu Notes backup (format 1)');
    if (!Array.isArray(obj.notes)) throw new Error('backup.json notes is not a list');
    obj.notes.forEach(function (n, i) {
      if (!n || typeof n.id !== 'string' || !n.id) throw new Error('note ' + i + ' has no id');
      if (typeof n.title !== 'string' || typeof n.html !== 'string') {
        throw new Error('note ' + i + ' title/html must be text');
      }
      if (typeof n.createdAt !== 'number' || typeof n.updatedAt !== 'number') {
        throw new Error('note ' + i + ' timestamps must be numbers');
      }
    });
    return obj;
  }
  /* Merge imported notes into existing. Returns {put:[notes], clearAll:bool,
     added, updated, skipped}. Caller sanitizes html and encrypts. */
  function mergeNotes(existing, imported, mode, idFn, importedSuffix) {
    var byId = {};
    existing.forEach(function (n) { byId[n.id] = n; });
    var put = [], added = 0, updated = 0, skipped = 0;
    if (mode === 'overwrite') {
      imported.forEach(function (n) {
        put.push({ id: n.id, title: n.title, html: n.html, pinned: !!n.pinned,
          trashed: false, createdAt: n.createdAt, updatedAt: n.updatedAt });
        added += 1;
      });
      return { put: put, clearAll: true, added: added, updated: 0, skipped: 0 };
    }
    imported.forEach(function (n) {
      var cur = byId[n.id];
      var incoming = { id: n.id, title: n.title, html: n.html, pinned: !!n.pinned,
        trashed: false, createdAt: n.createdAt, updatedAt: n.updatedAt };
      if (!cur) { put.push(incoming); added += 1; return; }
      if (mode === 'keep-newer') {
        if (n.updatedAt > cur.updatedAt) { put.push(incoming); updated += 1; }
        else skipped += 1;
        return;
      }
      /* keep-both */
      var same = cur.title === n.title && cur.html === n.html && !!cur.pinned === !!n.pinned && !cur.trashed;
      if (same) { skipped += 1; return; }
      incoming.id = idFn();
      incoming.title = (n.title && n.title.trim())
        ? n.title + (importedSuffix || ' (imported)')
        : (importedSuffix || ' (imported)').trim();
      put.push(incoming); added += 1;
    });
    return { put: put, clearAll: false, added: added, updated: updated, skipped: skipped };
  }

  /* ---------- export.html (self-contained, offline, no external refs) ----------
     Caller must pass sanitized note html. strings = {title, intro, search,
     untitled} from i18n. Masked spans keep data-secret; the inline script
     reveals on click. Search matches visible text only (not secrets). */
  function buildExportHtml(notes, strings, exportedAtIso, formatDate) {
    var active = sortNotes(notes.filter(function (n) { return !n.trashed; }));
    var articles = active.map(function (n) {
      var title = escapeHtml(displayTitle(n, strings.untitled));
      var date = escapeHtml(formatDate ? formatDate(n.updatedAt) : new Date(n.updatedAt).toISOString());
      var body = replaceMasked(n.html || '', 'dots');
      /* re-attach data-secret: replaceMasked('dots') drops the span, so rebuild */
      body = String(n.html || '').replace(MASKED_SPAN_RE, function (m, encoded) {
        return '<span class="masked" data-secret="' + encoded + '" title="">' + MASKED_TEXT + '</span>';
      });
      return '<article class="note" data-search="' +
        escapeHtml(normalizeForSearch((n.title || '') + ' ' + htmlToText(n.html, 'dots'))) + '">' +
        '<h2>' + title + '</h2><p class="date">' + date + '</p>' +
        '<div class="body">' + body + '</div></article>';
    }).join('\n');
    var intro = strings.intro
      .replace('{date}', exportedAtIso).replace('{count}', String(active.length));
    return '<!DOCTYPE html>\n<html lang="en">\n<head>\n<meta charset="utf-8">\n' +
      '<meta name="viewport" content="width=device-width, initial-scale=1">\n' +
      '<title>' + escapeHtml(strings.title) + '</title>\n<style>\n' +
      'body{font-family:system-ui,-apple-system,"Segoe UI",Roboto,"Noto Sans TC","PingFang TC","Microsoft JhengHei",sans-serif;margin:0;padding:16px;line-height:1.55;color:#111;background:#fff}' +
      '@media(prefers-color-scheme:dark){body{color:#eee;background:#111}.note{border-color:#333}input{background:#1c1c1c;color:#eee;border-color:#444}}' +
      'h1{font-size:20px}.intro{opacity:.75}input{width:100%;box-sizing:border-box;padding:10px;font-size:16px;border:1px solid #bbb;border-radius:8px;margin:8px 0 16px}' +
      '.note{border:1px solid #ddd;border-radius:12px;padding:12px 16px;margin:0 0 14px}.note h2{margin:4px 0;font-size:18px}' +
      '.date{opacity:.6;font-size:13px;margin:0 0 8px}.masked{background:#8883;border-radius:6px;padding:0 6px;cursor:pointer;font-family:ui-monospace,monospace}' +
      'pre,code{font-family:ui-monospace,SFMono-Regular,Menlo,Consolas,monospace}pre{overflow-x:auto;background:#8882;padding:10px;border-radius:8px}' +
      'blockquote{border-left:3px solid #8886;margin-left:0;padding-left:12px;opacity:.9}\n</style>\n</head>\n<body>\n' +
      '<h1>' + escapeHtml(strings.title) + '</h1>\n<p class="intro">' + escapeHtml(intro) + '</p>\n' +
      '<input id="q" type="search" placeholder="' + escapeHtml(strings.search) + '">\n' +
      articles + '\n<script>\n' +
      'function dec(s){s=s.replace(/-/g,"+").replace(/_/g,"/");while(s.length%4)s+="=";' +
      'var bin=atob(s),bytes=new Uint8Array(bin.length);for(var i=0;i<bin.length;i++)bytes[i]=bin.charCodeAt(i);' +
      'return new TextDecoder().decode(bytes);}\n' +
      'document.addEventListener("click",function(e){var el=e.target.closest(".masked");if(!el)return;' +
      'if(el.dataset.shown){el.textContent="••••••";delete el.dataset.shown;}' +
      'else{el.textContent=dec(el.dataset.secret);el.dataset.shown="1";}});\n' +
      'document.getElementById("q").addEventListener("input",function(e){' +
      'var q=e.target.value.normalize("NFC").toLowerCase();' +
      'document.querySelectorAll(".note").forEach(function(n){' +
      'n.style.display=n.dataset.search.indexOf(q)>=0?"":"none";});});\n' +
      '<\/script>\n</body>\n</html>\n';
  }

  function backupFilename(date) {
    function p(n) { return String(n).padStart(2, '0'); }
    return 'notes-backup-' + date.getFullYear() + p(date.getMonth() + 1) + p(date.getDate()) +
      '-' + p(date.getHours()) + p(date.getMinutes()) + '.zip';
  }

  var api = {
    ARGON2_PARAMS: ARGON2_PARAMS, MASKED_TEXT: MASKED_TEXT,
    utf8Encode: utf8Encode, utf8Decode: utf8Decode, randomBytes: randomBytes,
    bytesToB64: bytesToB64, b64ToBytes: b64ToBytes,
    bytesToB64Url: bytesToB64Url, b64UrlToBytes: b64UrlToBytes, newId: newId,
    wrapDek: wrapDek, unwrapDek: unwrapDek,
    encryptJson: encryptJson, decryptJson: decryptJson,
    noteAad: noteAad, versionAad: versionAad,
    derivePasscodeKek: derivePasscodeKek, derivePrfKek: derivePrfKek,
    isValidPasscode: isValidPasscode, isWeakPasscode: isWeakPasscode,
    validateExportPassword: validateExportPassword, cooldownMs: cooldownMs,
    encodeSecret: encodeSecret, decodeSecret: decodeSecret,
    hasMasked: hasMasked, replaceMasked: replaceMasked,
    escapeHtml: escapeHtml, htmlToText: htmlToText,
    displayTitle: displayTitle, snippet: snippet,
    normalizeForSearch: normalizeForSearch, noteMatchesSearch: noteMatchesSearch,
    sortNotes: sortNotes, isEmptyNote: isEmptyNote,
    buildBackup: buildBackup, validateBackup: validateBackup, mergeNotes: mergeNotes,
    buildExportHtml: buildExportHtml, backupFilename: backupFilename
  };
  global.SecuCore = api;
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
})(typeof window !== 'undefined' ? window : globalThis);
