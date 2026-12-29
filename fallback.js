'use strict';
/* Anti mixed-version fallback (same idea as expense app): if app.js is stuck
   on an old cached copy or fails to load, the update banner dismiss and the
   clear-cache-and-reload path still work. Program cache only — IndexedDB
   (your notes) is never touched here. Strings come from i18n.js. */
(function () {
  function t(key) {
    return (window.SecuI18n && window.SecuI18n.t(key)) || key;
  }
  function forceRefresh() {
    if (!confirm(t('clearCacheConfirm'))) return;
    var done = function () {
      var url = new URL(location.href);
      url.searchParams.set('refresh', Date.now().toString());
      location.replace(url.toString());
    };
    var jobs = [];
    if ('caches' in window) jobs.push(caches.keys().then(function (ks) {
      return Promise.all(ks.map(function (k) { return caches.delete(k); }));
    }));
    if ('serviceWorker' in navigator) jobs.push(navigator.serviceWorker.getRegistrations().then(function (rs) {
      return Promise.all(rs.map(function (r) { return r.unregister(); }));
    }));
    Promise.all(jobs).then(done, done);
  }
  window.__secuForceRefresh = forceRefresh;
  document.addEventListener('DOMContentLoaded', function () {
    var dismiss = document.getElementById('update-dismiss');
    if (dismiss) dismiss.addEventListener('click', function () {
      document.getElementById('update-banner').hidden = true;
    });
    if (window.__secuAppVersion) return; /* current app.js has taken over */
    ['force-refresh', 'check-update', 'update-banner-btn'].forEach(function (id) {
      var el = document.getElementById(id);
      if (el) el.addEventListener('click', forceRefresh);
    });
  });
})();
