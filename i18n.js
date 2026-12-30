'use strict';
/* i18n: every UI string goes through t(key, params). English ships in v1.
   To add a language later: fill in its dict below (same keys), set
   available:true, and it appears in Settings automatically.
   Note content is user data and is never translated. */
(function (global) {
  var en = {
    appName: 'Secu Notes',
    // Setup / unlock
    setupTitle: 'Create your passcode',
    setupIntro: 'Secu Notes keeps your notes encrypted on this phone only. Set a 6-digit passcode to protect them. There is no account and no recovery service: if you forget the passcode, you will need an encrypted backup to restore.',
    setupEnter: 'Enter a 6-digit passcode',
    setupConfirm: 'Enter it again to confirm',
    setupMismatch: 'The two passcodes do not match. Start again.',
    setupWeak: 'That passcode is too easy to guess. Choose a less obvious one.',
    unlockTitle: 'Enter passcode',
    unlockWrong: 'Wrong passcode.',
    unlockCooldown: 'Too many wrong attempts. Try again in {seconds} seconds.',
    unlockBiometric: 'Unlock with fingerprint / face',
    unlockBiometricFailed: 'Biometric unlock failed. Use your passcode.',
    forgotPasscode: 'Forgot passcode?',
    forgotTitle: 'Forgot your passcode?',
    forgotBody: 'Notes are encrypted with a key only your passcode (or biometric) can unlock, so the passcode cannot be reset. The only way back is to erase this local vault and restore from an encrypted backup ZIP with its long password. Without a backup, the notes on this phone cannot be recovered.',
    eraseTypePrompt: 'Type ERASE to confirm erasing the local vault.',
    eraseConfirmWord: 'ERASE',
    eraseVault: 'Erase local vault',
    erasedToast: 'Local vault erased. Set a new passcode, then import your backup.',
    working: 'Working…',
    unlocking: 'Unlocking…',
    // List
    notesTitle: 'Notes',
    searchPlaceholder: 'Search notes',
    newNote: 'New note',
    noNotes: 'No notes yet. Tap + to write your first note.',
    noResults: 'No notes match your search.',
    pinned: 'Pinned',
    untitled: 'Untitled',
    trash: 'Trash',
    settings: 'Settings',
    lockNow: 'Lock now',
    lock: 'Lock',
    edit: 'Edit',
    clear: 'Clear',
    backupReminderNever: 'You have never made an encrypted backup. If this phone or its browser data is lost, your notes are gone.',
    backupReminderOld: 'Your last encrypted backup was {days} days ago.',
    backupNow: 'Back up now',
    dismiss: 'Dismiss',
    // Editor
    titlePlaceholder: 'Title',
    bodyPlaceholder: 'Write your note…',
    back: 'Back',
    pin: 'Pin',
    unpin: 'Unpin',
    share: 'Share',
    delete: 'Delete',
    history: 'History',
    format: 'Format',
    bold: 'Bold',
    italic: 'Italic',
    underline: 'Underline',
    strikethrough: 'Strikethrough',
    heading: 'Heading',
    bulletList: 'Bullet list',
    numberedList: 'Numbered list',
    blockquote: 'Quote',
    codeBlock: 'Code block',
    mask: 'Mask',
    maskHint: 'Select some text first, then tap Mask.',
    maskedPlaceholder: '••••••',
    copySecret: 'Copy secret',
    hideSecret: 'Hide',
    secretCopied: 'Secret copied. Clipboard will be cleared in 30 seconds.',
    undo: 'Undo',
    redo: 'Redo',
    saved: 'Saved',
    saving: 'Saving…',
    noteDeleted: 'Note moved to trash.',
    moveToTrashTitle: 'Move to Trash?',
    moveToTrashBody: '“{title}” will move to Trash. You can restore it from Trash.',
    selectNoteTitle: 'No note selected',
    selectNoteBody: 'Select a note from the list, or create a new one.',
    notePinned: 'Note pinned.',
    noteUnpinned: 'Note unpinned.',
    // Trash
    trashTitle: 'Trash',
    trashEmpty: 'Trash is empty. Deleted notes stay here until you delete them permanently.',
    restore: 'Restore',
    deleteForever: 'Delete forever',
    emptyTrash: 'Empty trash',
    confirmDeleteForever: 'Permanently delete this note? This cannot be undone.',
    confirmEmptyTrash: 'Permanently delete all {count} notes in trash? This cannot be undone.',
    noteRestored: 'Note restored.',
    noteDeletedForever: 'Note permanently deleted.',
    trashEmptied: 'Trash emptied.',
    // History
    historyTitle: 'Version history',
    historyEmpty: 'No earlier versions yet. A version is saved when you leave the editor after changing the note.',
    historyVersionOf: 'Version from {date}',
    restoreVersion: 'Restore this version',
    versionRestored: 'Version restored.',
    previewingVersion: 'Previewing version from {date} (read-only)',
    backToCurrent: 'Back to current',
    closeHistory: 'Close history',
    viewVersion: 'View',
    // Share
    shareTitle: 'Share note',
    shareWarning: 'This note will be shared as unencrypted plain text. Anyone who receives it can read it.',
    shareMaskedQuestion: 'This note contains masked (secret) content:',
    shareMaskedHidden: 'Hide secrets — replace with [Hidden] (recommended)',
    shareMaskedIncluded: 'Include the secrets in plain text',
    shareHiddenMarker: '[Hidden]',
    shareCopied: 'Note copied to clipboard as plain text.',
    // Export / import
    exportTitle: 'Export encrypted backup',
    exportIntro: 'Creates an AES-256 encrypted ZIP containing export.html (readable in any browser) and backup.json (for re-import). Only active notes are included — not trash or history.',
    exportPassword: 'Backup password (at least 12 characters, letters / numbers / symbols only)',
    exportPasswordConfirm: 'Enter the backup password again',
    exportPasswordShort: 'Backup password must be at least 12 characters.',
    exportPasswordAscii: 'Backup password may only contain ASCII letters, numbers, and symbols, so every unzip tool can open it.',
    exportPasswordMismatch: 'The two backup passwords do not match.',
    exportDo: 'Create backup',
    exportDone: 'Backup created.',
    exportFailed: 'Export failed: {error}',
    importTitle: 'Import backup',
    importPassword: 'Enter the backup password',
    importDo: 'Decrypt and preview',
    importFailed: 'Import failed: {error}',
    importWrongPassword: 'Could not decrypt the backup. Check the password and the file.',
    importPreview: 'Backup from {date} with {count} notes. How should it be imported?',
    importKeepBoth: 'Merge, keep both (duplicates become copies)',
    importKeepNewer: 'Merge, keep newer version of each note',
    importOverwrite: 'Replace everything (delete current notes, trash, and history)',
    importConfirmOverwrite: 'This deletes all current notes, trash, and history, then imports the backup. Your passcode and settings are kept. Continue?',
    importDone: 'Import complete: {added} added, {updated} updated, {skipped} skipped.',
    lastBackup: 'Last backup: {date}',
    lastBackupNever: 'Last backup: never',
    // Settings
    settingsTitle: 'Settings',
    language: 'Language',
    languageEn: 'English',
    languageZhHant: '繁體中文 (coming soon)',
    languageZhHans: '简体中文 (coming soon)',
    autoLock: 'Auto-lock after background',
    autoLockImmediate: 'Immediately',
    autoLock30s: '30 seconds',
    autoLock1m: '1 minute',
    autoLock5m: '5 minutes',
    autoLock15m: '15 minutes',
    autoLockManual: 'Manual only',
    vibrate: 'Vibration on PIN pad and long-press',
    biometric: 'Biometric unlock',
    biometricOn: 'On (passkey with PRF)',
    biometricOff: 'Off',
    biometricEnable: 'Enable biometric',
    biometricDisable: 'Disable biometric',
    biometricEnabledToast: 'Biometric unlock enabled and tested.',
    biometricDisabledToast: 'Biometric unlock disabled.',
    biometricUnavailable: 'This device or browser did not provide a WebAuthn PRF key, so biometric unlock cannot be enabled securely. Your passcode still works.',
    biometricIntro: 'Creates a passkey (stored in Google Password Manager) and tests that it can really derive an encryption key before enabling. Your passcode keeps working as a fallback.',
    changePasscode: 'Change passcode',
    changePasscodeCurrent: 'Enter current passcode',
    changePasscodeNew: 'Enter new 6-digit passcode',
    changePasscodeConfirm: 'Enter new passcode again',
    passcodeChanged: 'Passcode changed.',
    currentPasscodeWrong: 'Current passcode is wrong.',
    exportBackup: 'Export encrypted backup',
    importBackup: 'Import backup',
    version: 'Version',
    checkUpdates: 'Check for updates',
    clearCache: 'Clear cache & reload',
    clearCacheNote: 'Clears only the app program cache. Your notes are not deleted.',
    clearCacheConfirm: 'Clear the app cache and reload? Your notes will be kept.',
    updateAvailable: 'A new version is available.',
    updateReload: 'Reload to update',
    updateChecking: 'Checking…',
    updateLatest: 'You are on the latest version ({version}). If an update was just published, wait a minute and check again.',
    updateFound: 'New version {version} found. Updating…',
    updateDownloading: 'New version is downloading. You will be prompted when it is ready.',
    updateFailed: 'Update check failed (maybe no network): {error}',
    updateDeferred: 'A new version is ready, but you are editing. Reload after you leave the editor, or tap Reload to update now (your note is autosaved).',
    noServiceWorker: 'No service worker in this environment; reloading the page gets the latest version.',
    dangerZone: 'Danger zone',
    eraseVaultNote: 'Erase all notes and keys on this phone. Restore afterwards from an encrypted backup.',
    installHint: 'In Chrome, use “Install app” / “Add to Home screen” to install Secu Notes for offline use.',
    storagePersistent: 'Browser granted persistent storage.',
    storageNotPersistent: 'Browser has not granted persistent storage. Keep regular encrypted backups.',
    // Generic
    cancel: 'Cancel',
    confirm: 'Confirm',
    ok: 'OK',
    close: 'Close',
    errorGeneric: 'Something went wrong: {error}',
    // export.html
    exportHtmlTitle: 'Secu Notes backup',
    exportHtmlIntro: 'Exported {date} · {count} notes. Masked secrets are hidden; tap •••••• to reveal.',
    exportHtmlSearch: 'Search notes'
  };

  var LOCALES = {
    'en': { labelKey: 'languageEn', available: true, dict: en },
    'zh-Hant': { labelKey: 'languageZhHant', available: false, dict: null },
    'zh-Hans': { labelKey: 'languageZhHans', available: false, dict: null }
  };

  var current = 'en';
  function setLocale(code) {
    if (LOCALES[code] && LOCALES[code].available) current = code;
    return current;
  }
  function getLocale() { return current; }
  function t(key, params) {
    var dict = (LOCALES[current] && LOCALES[current].dict) || en;
    var s = dict[key] != null ? dict[key] : (en[key] != null ? en[key] : key);
    if (params) {
      s = s.replace(/\{(\w+)\}/g, function (m, name) {
        return params[name] != null ? String(params[name]) : m;
      });
    }
    return s;
  }
  /* Apply translations to static markup: data-i18n="key" sets textContent,
     data-i18n-attr="placeholder:key,aria-label:key" sets attributes. */
  function applyI18n(root) {
    root = root || global.document;
    if (!root || !root.querySelectorAll) return;
    root.querySelectorAll('[data-i18n]').forEach(function (el) {
      el.textContent = t(el.getAttribute('data-i18n'));
    });
    root.querySelectorAll('[data-i18n-attr]').forEach(function (el) {
      el.getAttribute('data-i18n-attr').split(',').forEach(function (pair) {
        var idx = pair.indexOf(':');
        if (idx > 0) el.setAttribute(pair.slice(0, idx).trim(), t(pair.slice(idx + 1).trim()));
      });
    });
  }

  var api = { LOCALES: LOCALES, t: t, setLocale: setLocale, getLocale: getLocale, applyI18n: applyI18n, en: en };
  global.SecuI18n = api;
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
})(typeof window !== 'undefined' ? window : globalThis);
