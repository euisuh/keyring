// app.jsx — root: auth routing, vault, tweaks
const TWEAK_DEFAULTS = /*EDITMODE-BEGIN*/{
  "theme": "dark",
  "accent": "#7dd3fc",
  "density": "comfy",
  "layout": "full",
  "lockMinutes": 5
}/*EDITMODE-END*/;

// ── ?demo=1 means "opened without admin" → ephemeral guest session that never
//    touches the saved vault. Presentation state comes from local settings. ──
const KR_PARAMS = new URLSearchParams(location.search);
const KR_DEMO_ONLY = document.documentElement.hasAttribute('data-demo-only');
const KR_DEMO = KR_DEMO_ONLY || KR_PARAMS.get('demo') === '1';
const KR_INIT_TWEAKS = (() => {
  const d = { ...TWEAK_DEFAULTS };
  try {
    const th = localStorage.getItem('ej_theme');
    if (th === 'light' || th === 'dark') d.theme = th;
  } catch (e) {}
  try {
    const saved = localStorage.getItem('kr_tweaks');
    if (saved) {
      const parsed = JSON.parse(saved);
      if (parsed.accent) d.accent = parsed.accent;
      if (parsed.density) d.density = parsed.density;
      if (parsed.layout) d.layout = parsed.layout;
      if ([1, 5, 15].includes(parsed.lockMinutes)) d.lockMinutes = parsed.lockMinutes;
    }
  } catch (e) {}
  return d;
})();
const GUEST = { name: 'Guest', email: 'guest@demo', guest: true };

const BACKUP_AGE_MS = 7 * 24 * 60 * 60 * 1000;

async function vaultFingerprint(snapshot) {
  if (snapshot === null) return null;
  const hash = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(snapshot));
  return b64enc(new Uint8Array(hash));
}

function hasNoStoredVault() {
  try { return localStorage.getItem('kr_vault') === null; }
  catch { return false; }
}

function App() {
  const [t, setTweak] = useTweaks(KR_INIT_TWEAKS);
  const [mobile, setMobile] = React.useState(() => window.innerWidth <= 520);
  React.useEffect(() => {
    const fn = () => setMobile(window.innerWidth <= 520);
    window.addEventListener('resize', fn);
    return () => window.removeEventListener('resize', fn);
  }, []);
  const vaultParams = React.useRef(null); // { key, salt, iter } for sealing the stored vault
  const baseKey = React.useRef(null);     // non-extractable PBKDF2 key, for encrypted imports
  const vaultLoaded = React.useRef(null); // last encrypted storage snapshot
  const legacyRecords = React.useRef(undefined);
  const persistenceRequested = React.useRef(false);
  const [storageStatus, setStorageStatus] = React.useState('');
  const [lastVerifiedBackup, setLastVerifiedBackup] = React.useState(0);
  const requestPersistence = async () => {
    if (persistenceRequested.current) return;
    persistenceRequested.current = true;
    if (!navigator.storage?.persist) {
      setStorageStatus('Persistent storage is unavailable.');
      return;
    }
    try {
      setStorageStatus(await navigator.storage.persist() ? 'Persistent storage granted.' : 'Persistent storage was not granted.');
    } catch { setStorageStatus('Could not request persistent storage.'); }
  };
  const importRef = React.useRef(null);
  const verifyFile = React.useRef(false);
  const [user, setUser] = React.useState(KR_DEMO ? GUEST : null);
  const active = React.useRef(null);
  const pending = React.useRef(null);
  const saving = React.useRef(null);
  const latestVault = React.useRef(KR_DEMO ? { accounts: SEED_ACCOUNTS, backups: SEED_BACKUP } : null);
  const [readOnly, setReadOnly] = React.useState(false);
  const [saveStatus, setSaveStatus] = React.useState('');
  const [stale, setStale] = React.useState(false);
  const [tab, setTab] = React.useState('auth');
  const [query, setQuery] = React.useState('');
  const [accounts, setAccounts] = React.useState(KR_DEMO ? SEED_ACCOUNTS : []);
  const [backups, setBackups] = React.useState(KR_DEMO ? SEED_BACKUP : []);
  const [adding, setAdding] = React.useState(false);
  const [addingBackup, setAddingBackup] = React.useState(false);
  const [editing, setEditing] = React.useState(null);
  const [selection, setSelection] = React.useState(null);
  const selected = React.useMemo(() => new Map(), [selection]);
  const [drafts, setDrafts] = React.useState([]);
  const [lockNotice, setLockNotice] = React.useState('');
  const [verification, setVerification] = React.useState('');
  const [importRetry, setImportRetry] = React.useState(null);
  const [toast, showToast] = useToast();
  const [confirmation, setConfirmation] = React.useState(null);
  const [update, setUpdate] = React.useState(null);
  React.useEffect(() => {
    if (window.krWaiting) setUpdate(window.krWaiting);
    const onUpdate = (event) => setUpdate(event.detail);
    window.addEventListener('kr-update', onUpdate);
    return () => window.removeEventListener('kr-update', onUpdate);
  }, []);
  const applyUpdate = () => {
    if (pending.current) { showToast('Resolve the pending save first'); return; }
    navigator.serviceWorker.addEventListener('controllerchange', () => location.reload(), { once: true });
    update.postMessage('skip-waiting');
  };
  const [recovery, setRecovery] = React.useState(null);
  const confirm = (message, run, alt) => {
    const session = active.current;
    const guard = (fn) => () => { if (active.current === session) fn(); };
    if (session) setConfirmation({ message, run: guard(run), alt: alt && { label: alt.label, run: guard(alt.run) } });
  };

  const handleLogin = async (email, pw, options) => {
    const result = await loadVaultSession(localStorage, pw, options);
    if (!options.isActive()) return;
    vaultParams.current = result.params;
    baseKey.current = result.base;
    vaultLoaded.current = result.snapshot;
    latestVault.current = result.data;
    legacyRecords.current = result.legacyRecords;
    if (result.saved) void requestPersistence();
    try {
      const marker = JSON.parse(localStorage.getItem('kr_last_verified_backup'));
      if (Number.isFinite(marker?.at) && marker.fingerprint &&
          marker.fingerprint === await vaultFingerprint(result.snapshot) && options.isActive()) {
        setLastVerifiedBackup(marker.at);
      }
    } catch {}
    if (!options.isActive()) return;
    setAccounts(result.data.accounts);
    setBackups(result.data.backups);
    setReadOnly(result.readOnly);
    setRecovery(result.readOnly ? { skipped: result.skipped, repaired: result.repaired, salt: result.salt } : null);
    try {
      const savedDrafts = JSON.parse(localStorage.getItem('kr_vault_draft') || '[]');
      if (Array.isArray(savedDrafts)) setDrafts(savedDrafts.filter((item) => typeof item === 'string' && item.startsWith('{')));
    } catch { showToast('Could not read stored encrypted drafts'); }
    setUser({ name: email.split('@')[0] || 'You', email, guest: false });
  };

  const handleGuestLogin = () => { location.href = '?demo=1'; };

  const clearSession = () => {
    active.current = null;
    baseKey.current = null;
    vaultParams.current = null;
    vaultLoaded.current = null;
    legacyRecords.current = undefined;
    pending.current = null;
    saving.current = null;
    latestVault.current = null;
  };

  React.useEffect(() => {
    const onStorage = (event) => {
      if (vaultLoaded.current && (event.key === 'kr_vault' || event.key === null)) {
        setStale(localStorage.getItem('kr_vault') !== vaultLoaded.current);
      }
    };
    if (!KR_DEMO) window.addEventListener('storage', onStorage);
    return () => {
      window.removeEventListener('storage', onStorage);
      clearSession();
    };
  }, []);

  const persist = async () => {
    const draft = pending.current;
    if (!draft || saving.current || !vaultParams.current) return;
    setSaveStatus('Saving vault…');
    const isActive = () => pending.current === draft && !!vaultParams.current;
    const write = saveVaultDraft(localStorage, vaultLoaded.current, draft.data, vaultParams.current, isActive, undefined, legacyRecords.current);
    saving.current = write;
    try {
      const next = await write;
      if (!isActive()) return;
      vaultLoaded.current = next;
      legacyRecords.current = undefined;
      setLastVerifiedBackup(0);
      void requestPersistence();
      pending.current = null;
      setReadOnly(false);
      setRecovery(null);
      setSaveStatus('');
      if (draft.recovered) {
        try { await updateDrafts((items) => items.filter((item) => item !== draft.recovered)); }
        catch { if (vaultParams.current) showToast('Vault saved. Could not remove the encrypted draft.'); }
      }
      if (draft.message && vaultParams.current) showToast(draft.message);
    } catch (error) {
      if (isActive()) {
        setStale(localStorage.getItem('kr_vault') !== vaultLoaded.current);
        setSaveStatus(`Unsaved changes. ${error.message}`);
      }
    } finally {
      if (saving.current === write) saving.current = null;
    }
  };

  const changeVault = (data, message, { replace = false, recovered } = {}) => {
    if (KR_DEMO || !vaultParams.current) return false;
    if (readOnly && !replace) { showToast('Export this read-only vault before making changes'); return false; }
    if (pending.current) { showToast('Resolve the pending save first'); return false; }
    try { data = sanitizeVault(data); }
    catch (error) { showToast(error.message); return false; }
    latestVault.current = data;
    setVerification('');
    setAccounts(data.accounts);
    setBackups(data.backups);
    pending.current = { data, message, recovered };
    void persist();
    return true;
  };

  const updateDrafts = async (update) => {
    const next = await updateDraftList(localStorage, update);
    if (vaultParams.current) setDrafts(next);
  };

  const handleSignOut = (automatic = false, discard = false) => {
    if (KR_DEMO) {
      void clearCopiedSecret();
      location.replace(KR_DEMO_ONLY ? location.pathname + '?demo=1' : location.pathname);
      return true;
    }
    const draft = pending.current;
    if (draft && automatic !== true && !discard) {
      confirm('Lock and discard unsaved changes?', () => handleSignOut(false, true));
      return;
    }
    void clearCopiedSecret();
    if (automatic === true && draft && !draft.recovered) {
      const recovery = retainDraft(localStorage, draft, vaultParams.current, saving.current)
        .then((next) => { if (vaultParams.current) setDrafts(next); });
      void recovery.catch(() => {
        if (vaultParams.current) showToast('Browser storage could not retain the previous unsaved changes');
        else setLockNotice('Locked. Browser storage could not retain the unsaved changes.');
      });
    }
    ReactDOM.flushSync(() => {
      setLockNotice('');
      clearSession();
      setUser(null);
      setAccounts([]);
      setBackups([]);
      setAdding(false);
      setAddingBackup(false);
      setEditing(null);
      setImportRetry(null);
      setVerification('');
      setSelection(null);
      setConfirmation(null);
      setRecovery(null);
      setDrafts([]);
      setQuery('');
      setTab('auth');
      setStale(false);
      setSaveStatus('');
      setLastVerifiedBackup(0);
      showToast('');
    });
    return true;
  };

  React.useEffect(() => {
    if (!user || user.guest) return;
    const timeout = t.lockMinutes * 60_000;
    let last = Date.now(), hidden = document.hidden ? last : null, timer;
    const check = () => {
      clearTimeout(timer);
      const left = Math.min(last, hidden ?? last) + timeout - Date.now();
      if (left <= 0) {
        handleSignOut(true);
      } else timer = setTimeout(check, left);
      return left > 0;
    };
    const activity = () => {
      if (check() && !document.hidden) { last = Date.now(); check(); }
    };
    const visibility = () => {
      if (document.hidden) hidden = Date.now();
      if (check() && !document.hidden) { hidden = null; check(); }
    };
    const beforeUnload = (event) => {
      if (pending.current) { event.preventDefault(); event.returnValue = ''; }
    };
    check();
    window.addEventListener('pointerdown', activity, true);
    window.addEventListener('keydown', activity, true);
    document.addEventListener('visibilitychange', visibility);
    window.addEventListener('beforeunload', beforeUnload);
    return () => {
      clearTimeout(timer);
      window.removeEventListener('pointerdown', activity, true);
      window.removeEventListener('keydown', activity, true);
      document.removeEventListener('visibilitychange', visibility);
      window.removeEventListener('beforeunload', beforeUnload);
    };
  }, [user, t.lockMinutes]);

  const downloadVault = (text, name = 'keyring') => {
    const url = URL.createObjectURL(new Blob([text], { type: 'application/json' }));
    const a = document.createElement('a');
    a.href = url;
    a.download = `${name}-${new Date().toISOString().slice(0, 10)}.json`;
    a.click();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  };

  // ── export / import ──
  // Exports are encrypted v2 envelopes under the vault password. Plaintext
  // v1 exports from older versions can still be imported.
  const exportVault = async () => {
    const session = active.current;
    let text;
    try { text = await buildExport({ accounts, backups }, vaultParams.current); }
    catch { showToast('Export failed'); return; }
    if (active.current !== session) return;
    downloadVault(text);
    showToast('Encrypted backup download requested');
  };
  const importVault = async (text, unlock, oldPassword, verify = false) => {
    if (!unlock || active.current !== unlock) return;
    let imported;
    try { imported = await readExport(text, baseKey.current, oldPassword); }
    catch (error) {
      if (active.current !== unlock) return;
      if (error.name === 'OperationError') {
        setImportRetry({ text, unlock, verify, error: oldPassword === undefined ? '' : 'Could not open the export with that password.' });
      } else {
        setImportRetry(null);
        showToast(error.message);
      }
      return;
    }
    if (active.current !== unlock) return;
    setImportRetry(null);
    if (verify) {
      const { accounts, backups, encrypted, skipped, repaired } = imported;
      if (!encrypted) {
        setVerification('Choose an encrypted Keyring backup to verify.');
        return;
      }
      const current = sanitizeVault(latestVault.current, false);
      const matches = !skipped && !repaired && JSON.stringify({ accounts, backups }) === JSON.stringify(current);
      if (matches && !pending.current && !stale && !KR_DEMO) {
        const snapshot = vaultLoaded.current;
        try {
          const fingerprint = await vaultFingerprint(snapshot);
          if (active.current !== unlock || snapshot !== vaultLoaded.current || pending.current ||
              localStorage.getItem('kr_vault') !== snapshot) return;
          if (fingerprint) {
            const at = Date.now();
            localStorage.setItem('kr_last_verified_backup', JSON.stringify({ at, fingerprint }));
            setLastVerifiedBackup(at);
          }
        } catch {}
      }
      if (active.current !== unlock) return;
      setVerification(matches ? 'Backup matches the open vault.' : 'Backup opened, but differs from the open vault.');
      return;
    }
    if (imported.selective) {
      setSelection(imported);
      return;
    }
    const { accounts: accs, backups: bkps, encrypted, unsupported } = imported;
    const note = (encrypted ? '' : ' This file is unencrypted; delete it after importing.') +
      (unsupported ? ` ${unsupported} non-TOTP entries (HOTP, Steam) will be skipped.` : '');
    confirm(`Import ${accs.length} accounts? This replaces your current vault. Merge keeps it and adds only new entries.${note}`, () => {
      changeVault({ accounts: accs, backups: bkps }, `Imported ${accs.length} accounts`, { replace: true });
    }, { label: 'Merge', run: () => {
      const current = latestVault.current;
      if (!current) return;
      const { data, added } = mergeVault(current, { accounts: accs, backups: bkps });
      if (!added) showToast('These entries are already in the vault');
      else changeVault(data, `Merged ${added} new entries`);
    } });
  };

  const handleImportFile = async (event) => {
    const file = event.target.files?.[0];
    if (!file) return;
    const verify = verifyFile.current;
    verifyFile.current = false;
    if (verify) setVerification('');
    event.target.value = '';
    if (file.size > MAX_RECOVERY_BYTES + 2048) { showToast('Import file is too large'); return; }
    const unlock = active.current;
    try { await importVault(await file.text(), unlock, undefined, verify); }
    catch { if (active.current === unlock) showToast('Could not read this import file'); }
  };

  // apply theme + accent + density to :root; sync theme to shared key
  React.useEffect(() => {
    const r = document.documentElement;
    r.setAttribute('data-theme', t.theme);
    r.style.setProperty('--accent', t.accent);
    r.style.setProperty('--accent-soft', `color-mix(in oklab, ${t.accent} 14%, transparent)`);
    r.style.setProperty('--row-pad', t.density === 'compact' ? '8px 10px' : '13px 12px');
    try { localStorage.setItem('ej_theme', t.theme); } catch (e) {}
    try { localStorage.setItem('kr_tweaks', JSON.stringify({ accent: t.accent, density: t.density, layout: t.layout, lockMinutes: t.lockMinutes })); } catch (e) {}
  }, [t.theme, t.accent, t.density, t.layout, t.lockMinutes]);

  const compact = t.density === 'compact' || mobile;
  const full = t.layout === 'full' && !mobile;
  const iconBtnSize = compact ? 34 : 38;
  const toggleTheme = () => setTweak('theme', t.theme === 'dark' ? 'light' : 'dark');

  // ── account actions ──
  const updateAccounts = (next, message) => changeVault({ accounts: next, backups }, message);
  const toggleFav = (id) => updateAccounts(accounts.map((x) => x.id === id ? { ...x, fav: !x.fav } : x));
  const delAcc = (id) => {
    const account = accounts.find((entry) => entry.id === id);
    if (account) confirm(`Remove ${account.issuer}? Its secret will be deleted from this vault.`, () => {
      updateAccounts(accounts.filter((entry) => entry.id !== id), 'Account removed');
    });
  };
  const addAcc = (acc) => {
    const current = latestVault.current;
    if (current && !mergeVault(current, { accounts: [acc] }).added) {
      showToast('Already in vault');
      setAdding(false);
    } else if (updateAccounts([acc, ...accounts], `${acc.issuer} added`)) setAdding(false);
  };
  const addMigratedAccounts = (entries) => {
    const current = latestVault.current;
    if (!current) return;
    const incoming = entries.map((entry) => ({ ...entry, id: crypto.randomUUID(), tone: autoTone(entry.issuer) }));
    const { data, added } = mergeVault(current, { accounts: incoming });
    if (!added) {
      showToast('These accounts are already in the vault');
      setAdding(false);
    } else if (changeVault(data, `Imported ${added} accounts`)) {
      setAdding(false);
    }
  };
  const saveAcc = (acc) => {
    if (updateAccounts(accounts.map((x) => x.id === acc.id ? { ...x, ...acc } : x), `${acc.issuer} updated`)) setEditing(null);
  };
  const copySession = active.current;
  const copyCode = () => {
    if (active.current === copySession && (copySession || KR_DEMO)) showToast('Code copied');
  };

  const addBk = (bk) => {
    if (changeVault({ accounts, backups: [bk, ...backups] }, `${bk.issuer} backup codes added`)) setAddingBackup(false);
  };
  const toggleUsed = async (bid, idx, code, used) => {
    const session = active.current;
    try { await saving.current; } catch {}
    if (active.current !== session || (!KR_DEMO && !session)) return;
    const next = updateRecoveryUse(latestVault.current ?? { accounts, backups }, bid, idx, code, used);
    if (next) changeVault(next, used ? 'Recovery code copied and marked used' : 'Recovery code marked unused');
  };

  // ── drag reorder ──
  const dragId = React.useRef(null);
  const [overId, setOverId] = React.useState(null);
  const dragHandlers = {
    start: (e, id) => { dragId.current = id; e.dataTransfer.effectAllowed = 'move'; },
    over: (e, id) => { e.preventDefault(); if (id !== overId) setOverId(id); },
    drop: (e, id) => {
      e.preventDefault();
      const from = dragId.current;
      if (!from || from === id) { setOverId(null); return; }
      const next = [...accounts];
      const fi = next.findIndex((x) => x.id === from);
      const ti = next.findIndex((x) => x.id === id);
      if (fi >= 0 && ti >= 0) {
        const [moved] = next.splice(fi, 1);
        next.splice(ti, 0, moved);
        updateAccounts(next);
      }
      setOverId(null); dragId.current = null;
    },
    end: () => { setOverId(null); dragId.current = null; },
  };

  // ── filtered + sorted list (favorites first, preserve order) ──
  const list = React.useMemo(() => {
    const q = query.trim().toLowerCase();
    const f = accounts.filter((a) => !q || a.issuer.toLowerCase().includes(q) || a.account.toLowerCase().includes(q));
    return [...f].sort((a, b) => (b.fav === a.fav) ? 0 : b.fav ? 1 : -1);
  }, [accounts, query]);

  const panel = (
    <TweaksPanel title="Tweaks">
      <TweakSection label="Appearance" />
      <TweakRadio label="Theme" value={t.theme} options={['light', 'dark']} onChange={(v) => setTweak('theme', v)} />
      <TweakColor label="Accent" value={t.accent}
        options={['#7dd3fc', '#84d8ff', '#c9b8ff', '#ffd479', '#ff9eb5']}
        onChange={(v) => setTweak('accent', v)} />
      <TweakSection label="Vault" />
      {!user?.guest && <TweakRadio label="Auto-lock (minutes)" value={String(t.lockMinutes)}
        options={['1', '5', '15']} onChange={(v) => setTweak('lockMinutes', Number(v))} />}
      <TweakRadio label="Layout" value={t.layout} options={['compact', 'full']} onChange={(v) => setTweak('layout', v)} />
      <TweakRadio label="Density" value={t.density} options={['comfy', 'compact']} onChange={(v) => setTweak('density', v)} />
    </TweaksPanel>
  );

  if (!user && KR_DEMO) return null;
  if (!user) return <UnlockForm notice={lockNotice} onDemo={handleGuestLogin}
    creating={hasNoStoredVault()}
    onDownloadUnreadable={(raw) => downloadVault(JSON.stringify(raw), 'keyring-unreadable')}
    onUnlock={async (email, password, oldPassword, confirmPassword, reset, file) => {
      const attempt = {};
      active.current = attempt;
      const isActive = () => active.current === attempt;
      await handleLogin(email, password, {
        oldPassword, confirmPassword, isActive,
        reset: reset ? (stored, salt) => {
          if (file?.size) {
            if (file.size > MAX_RECOVERY_BYTES + 2048) throw new Error('Recovery file is too large.');
            return file.text();
          }
          const backup = { format: 'keyring-local-recovery', version: 1, vault: stored, salt };
          downloadVault(JSON.stringify(backup), 'keyring-recovery');
          throw Object.assign(new Error('Select the downloaded file and enter your new password again to reset.'), { recovery: true });
        } : undefined,
      });
      if (isActive()) setStale(localStorage.getItem('kr_vault') !== vaultLoaded.current);
    }} />;

  const restoreDraft = async (draft, oldPassword) => {
    const session = active.current;
    try {
      const { data } = await openVault(draft, oldPassword === undefined ? baseKey.current : await passwordKey(oldPassword));
      if (active.current === session) setImportRetry(null);
      if (active.current === session) confirm('Replace the current vault with this unsaved draft? Merge keeps the current vault and adds only entries from the draft.', () => {
        changeVault(data, 'Draft restored', { replace: true, recovered: draft });
      }, { label: 'Merge', run: () => {
        const current = latestVault.current;
        if (!current) return;
        const { data: next, added } = mergeVault(current, data);
        if (!added) changeVault(current, 'Draft already in vault', { recovered: draft });
        else changeVault(next, `Merged ${added} draft entries`, { recovered: draft });
      } });
    } catch (error) {
      if (active.current !== session) return;
      // Drafts sealed before a password change need the old password.
      if (error.name === 'OperationError') {
        setImportRetry({ draft, unlock: session, error: oldPassword === undefined ? '' : 'Could not open the draft with that password.' });
      } else {
        setImportRetry(null);
        showToast('Could not read this draft');
      }
    }
  };

  const mergeStale = async () => {
    const draft = pending.current, session = active.current;
    if (!draft || saving.current || !baseKey.current) return;
    try {
      const merged = await mergeIntoStored(localStorage, baseKey.current, draft.data);
      if (active.current !== session || pending.current !== draft) return;
      const data = sanitizeVault(merged.data);
      vaultLoaded.current = merged.snapshot;
      vaultParams.current = merged.params;
      legacyRecords.current = undefined;
      latestVault.current = data;
      pending.current = { ...draft, data, message: 'Merged your changes into the vault' };
      setAccounts(data.accounts);
      setBackups(data.backups);
      setStale(false);
      void persist();
    } catch (error) {
      if (active.current === session) showToast(error.name === 'OperationError' ?
        'Could not open the changed vault. Lock and reopen it with its current password.' : error.message);
    }
  };

  const padX = full ? 32 : 18;
  const themeBtn = (
    <button onClick={toggleTheme} title={t.theme === 'dark' ? 'Light mode' : 'Dark mode'} style={{
      width: iconBtnSize, height: iconBtnSize, border: '1px solid var(--border)', borderRadius: 7,
      background: 'var(--surface-2)', color: 'var(--text-2)', display: 'grid', placeItems: 'center',
    }}
      onMouseEnter={(e) => { e.currentTarget.style.background = 'var(--hover)'; e.currentTarget.style.color = 'var(--text)'; }}
      onMouseLeave={(e) => { e.currentTarget.style.background = 'var(--surface-2)'; e.currentTarget.style.color = 'var(--text-2)'; }}>
      <Icon d={t.theme === 'dark' ? I.sun : I.moon} size={18} />
    </button>
  );

  const Tabs = (
    <div style={{ display: 'flex', gap: 7 }}>
      {[['auth', compact ? 'OTP' : 'Authenticator', accounts.length], ['backup', compact ? 'Backup' : 'Backup codes', backups.length]].map(([k, lbl, n]) => (
        <button key={k} onClick={() => setTab(k)} style={{
          flex: full ? '0 0 auto' : 1, height: 38, padding: full ? '0 18px' : 0,
          border: '1px solid', borderColor: tab === k ? 'transparent' : 'var(--border)',
          borderRadius: 7, background: tab === k ? 'var(--accent)' : 'transparent',
          color: tab === k ? 'var(--bg)' : 'var(--text-2)', fontSize: 13.5, fontWeight: 700,
          display: 'flex', alignItems: 'center', justifyContent: 'center', gap: 7, transition: 'all .15s', whiteSpace: 'nowrap',
        }}>
          {lbl}
          <span style={{ fontSize: 11.5, fontWeight: 700, padding: '1px 6px', borderRadius: 20,
            background: tab === k ? 'rgba(8,9,13,.16)' : 'var(--code-bg)', color: 'inherit' }}>{n}</span>
        </button>
      ))}
    </div>
  );

  const Search = (
    <div style={{ position: 'relative', width: '100%' }}>
      <span style={{ position: 'absolute', left: 12, top: 11, color: 'var(--text-3)' }}><Icon d={I.search} size={17} /></span>
      <input value={query} onChange={(e) => setQuery(e.target.value)} placeholder="Search accounts"
        style={{ width: '100%', height: 40, padding: '0 12px 0 38px', fontSize: 14, fontFamily: 'var(--font-ui)',
          color: 'var(--text)', background: 'var(--surface-2)', border: '1px solid var(--border)', borderRadius: 7, outline: 'none' }}
        onFocus={(e) => { e.target.style.borderColor = 'var(--accent)'; e.target.style.boxShadow = '0 0 0 3px var(--accent-soft)'; }}
        onBlur={(e) => { e.target.style.borderColor = 'var(--border)'; e.target.style.boxShadow = 'none'; }} />
      {query && <button aria-label="Clear search" onClick={() => setQuery('')} style={{ position: 'absolute', right: 8, top: 8, width: 24, height: 24, border: 'none', background: 'transparent', color: 'var(--text-3)', borderRadius: 7, display: 'grid', placeItems: 'center' }}><Icon d={I.x} size={15} /></button>}
    </div>
  );

  const gridStyle = { display: 'grid', gridTemplateColumns: 'repeat(auto-fill, minmax(380px, 1fr))', columnGap: 24, rowGap: compact ? 2 : 4, alignContent: 'start' };
  const colStyle = { display: 'flex', flexDirection: 'column', gap: compact ? 1 : 2 };
  const lockedEdits = readOnly || KR_DEMO;
  const renderAccount = (acc) => (
    <ClockedAccountRow key={acc.id} acc={acc}
      compact={compact} onCopy={copyCode} onCopyError={() => showToast('Clipboard unavailable')} onFav={toggleFav} onEdit={setEditing} onDelete={delAcc}
      dragHandlers={dragHandlers} dragging={dragId.current === acc.id} dropTarget={overId === acc.id && dragId.current !== acc.id}
      lockedEdits={lockedEdits} />
  );

  return (
    <div className="app" style={full ? {
      width: 'min(1080px, 100%)', height: 'calc(100vh - 48px)', borderRadius: 12,
    } : undefined}>
      {/* header */}
      <header style={{ padding: full ? '22px 32px 16px' : '18px 18px 12px', display: 'flex', alignItems: 'center', gap: 11, borderBottom: '1px solid var(--border-2)' }}>
        <Logo size={full ? 28 : 26} />
        <span style={{ fontSize: full ? 20 : 18, fontWeight: 800, letterSpacing: '.01em' }}>Keyring</span>
        <div style={{ flex: 1 }} />
        {themeBtn}
        <button disabled={lockedEdits} onClick={() => tab === 'backup' ? setAddingBackup(true) : setAdding(true)} title={tab === 'backup' ? 'Add backup codes' : 'Add account'} style={{
          width: iconBtnSize, height: iconBtnSize, border: 'none', borderRadius: 7, background: 'var(--accent)',
          color: 'var(--bg)', display: 'grid', placeItems: 'center',
        }}>
          <Icon d={I.plus} size={20} sw={2.2} />
        </button>
        <AccountMenu user={user} size={iconBtnSize} onSignOut={handleSignOut}
          onExport={user.guest ? null : exportVault}
          onImport={user.guest ? null : (verify) => {
            verifyFile.current = verify;
            importRef.current?.click();
          }} />
      </header>
      {!KR_DEMO && <input ref={importRef} type="file" accept=".json" style={{ display: 'none' }} onChange={handleImportFile} />}

      {KR_DEMO && <div role="status" style={{ padding: '8px 18px' }}>Demo vault uses sample data only. Use your own vault for real secrets.</div>}
      {(saveStatus || stale || readOnly) && <div role="status" style={{ padding: '8px 18px' }}>
        {readOnly && legacyRecords.current && 'Legacy data is still plaintext. Password protection starts after a smaller vault is saved.'}{' '}
        {readOnly && 'Vault opened in read-only mode. Export is available.'}
        {recovery?.skipped > 0 && <span> {recovery.skipped} accounts with invalid secrets were skipped.</span>}
        {recovery?.repaired > 0 && <span> {recovery.repaired} invalid recovery-code indexes were ignored.</span>}
        {recovery && vaultLoaded.current && <button onClick={() => downloadVault(JSON.stringify({
          format: 'keyring-local-recovery', version: 1, vault: vaultLoaded.current, salt: recovery.salt,
        }), 'keyring-recovery')}>Download original vault</button>} {saveStatus} {stale && 'Vault changed in another tab.'}{' '}
        {saveStatus.startsWith('Unsaved') && !stale && <button onClick={persist}>Retry save</button>}{' '}
        {saveStatus.startsWith('Unsaved') && <button onClick={exportVault}>Export unsaved vault</button>}{' '}
        {stale && pending.current && !saving.current && <button onClick={mergeStale}>Reload and merge my changes</button>}{' '}
        {stale && <button onClick={handleSignOut}>Lock and reopen vault</button>}
        {stale && pending.current && <div>Merging keeps the other tab's vault and adds your new entries. Deletions and edits to existing entries do not carry over.</div>}
      </div>}

      {!user.guest && <div aria-live="polite" style={{ padding: '8px 18px' }}>
        {storageStatus}{' '}
        {(!lastVerifiedBackup || Date.now() - lastVerifiedBackup >= BACKUP_AGE_MS || pending.current || stale) &&
          <>Download an encrypted backup and use Verify backup in the vault menu. <button onClick={exportVault}>Download backup</button></>}
      </div>}

      {verification && <div role="status" style={{ padding: '8px 18px' }}>
        {verification}{' '}<button onClick={() => setVerification('')}>Dismiss</button>
      </div>}

      {/* toolbar */}
      {full ? (
        <div style={{ padding: '20px 32px 8px', display: 'flex', alignItems: 'center', gap: 14, flexWrap: 'wrap' }}>
          {Tabs}
          {tab === 'auth' && <div style={{ flex: '1 1 220px', minWidth: 160, maxWidth: 360, marginLeft: 'auto' }}>{Search}</div>}
        </div>
      ) : (
        <>
          <div style={{ padding: '14px 18px 6px' }}>{Tabs}</div>
          {tab === 'auth' && <div style={{ padding: '8px 18px 4px' }}>{Search}</div>}
        </>
      )}

      {/* list */}
      <div className="scroll" style={{ flex: 1, padding: full ? `${tab === 'auth' ? 10 : 16}px ${padX}px 36px` : (tab === 'auth' ? '6px 12px 18px' : '10px 18px 18px') }}>
        {tab === 'auth' ? (
          list.length ? <PagedItems items={list} label="Accounts" style={full ? gridStyle : colStyle} render={renderAccount} /> : <Empty query={query} />
        ) : (
          <>
            <PagedItems items={backups} label="Backup codes" style={full
              ? { display: 'grid', gridTemplateColumns: 'repeat(auto-fill, minmax(360px, 1fr))', gap: 16, alignContent: 'start' }
              : { display: 'flex', flexDirection: 'column', gap: 10 }}
              render={(b) => <BackupCard key={b.id} b={b} onCopyError={() => { if (KR_DEMO || active.current) showToast('Clipboard unavailable'); }} onToggleUsed={lockedEdits ? null : toggleUsed} />} />
            <p style={{ fontSize: 12, color: 'var(--text-3)', textAlign: 'center', lineHeight: 1.5, margin: `${full ? 20 : 12}px 0 0` }}>
              Recovery codes are single‑use. {lockedEdits ? 'Tap an unused code to copy it.' : 'Tap one to copy it and mark it used.'}
            </p>
          </>
        )}
      </div>

      {drafts.length > 0 && <div role="status" style={{ padding: '8px 18px' }}>
        {drafts.map((draft, index) => <div key={index}>
          Encrypted unsaved draft {index + 1}{' '}
          <button onClick={() => restoreDraft(draft)}>Restore draft</button>{' '}
          <button onClick={() => downloadVault(JSON.stringify({
            format: 'keyring-local-recovery', version: 1, vault: draft, salt: null,
          }), 'keyring-draft')}>Export draft</button>{' '}
          <button onClick={() => {
            confirm('Discard this encrypted draft?', () => {
              void updateDrafts((items) => items.filter((item) => item !== draft))
                .catch(() => showToast('Could not discard the draft'));
            });
          }}>Discard draft</button>
        </div>)}
      </div>}
      {selection && <form role="dialog" aria-label="Selective recovery" className="scroll" style={{ padding: 18 }} onSubmit={(event) => {
        event.preventDefault();
        const indexesFor = (kind) => [...(selected.get(kind) ?? [])].sort((a, b) => a - b);
        const wholeSets = selected.get('backups');
        const data = {
          accounts: indexesFor('accounts').map((index) => selection.accounts[index]),
          backups: selection.backups.flatMap((entry, index) => {
            if (wholeSets?.has(index)) return [entry];
            const indexes = indexesFor(`codes-${index}`);
            if (!indexes.length) return [];
            const used = new Set(entry.used);
            return [{
              ...entry, codes: indexes.map((i) => entry.codes[i]),
              used: indexes.flatMap((i, position) => used.has(i) ? [position] : []),
            }];
          }),
        };
        if (!data.accounts.length && !data.backups.length) {
          showToast('Select at least one entry to recover');
          return;
        }
        confirm('Replace the current vault with the selected entries?', () => {
          if (changeVault(data, 'Selected entries imported', { replace: true })) setSelection(null);
        });
      }}>
        <p>Select entries to recover within the writable vault limits.</p>
        {selection.skipped > 0 && <p>{selection.skipped} accounts with invalid secrets were skipped. Keep the original backup.</p>}
        {selection.repaired > 0 && <p>{selection.repaired} invalid recovery-code indexes were ignored.</p>}
        <RecoveryChoices selection={selection} selected={selected} />
        <button>Import selected entries</button>{' '}
        <button type="button" onClick={() => setSelection(null)}>Cancel</button>
      </form>}
      {importRetry && <form role="dialog" aria-label={importRetry.draft ? "Unlock draft" : importRetry.verify ? "Verify backup" : "Encrypted import"} style={{ padding: 18 }} onSubmit={(event) => {
        event.preventDefault();
        const input = event.currentTarget.elements.exportPassword;
        const password = input.value;
        input.value = '';
        if (importRetry.draft) void restoreDraft(importRetry.draft, password);
        else void importVault(importRetry.text, importRetry.unlock, password, importRetry.verify);
      }}>
        <label>{importRetry.draft ? 'Password used when the draft was saved' : 'Export password'} <input name="exportPassword" type="password" autoComplete="off" required /></label>{' '}
        <button>Unlock export</button>{' '}
        <button type="button" onClick={() => setImportRetry(null)}>Cancel</button>
        {importRetry.error && <div role="alert">{importRetry.error}</div>}
      </form>}
      {adding && <AddModal onConfirm={confirm} onClose={() => setAdding(false)} onSave={addAcc} onMigration={addMigratedAccounts} />}
      {addingBackup && <AddBackupModal onClose={() => setAddingBackup(false)} onSave={addBk} />}
      {editing && <AddModal onClose={() => setEditing(null)} onSave={saveAcc} initial={editing} />}
      {confirmation && <VaultConfirmation confirmation={confirmation} onClose={() => setConfirmation(null)} />}
      <Toast toast={toast} />
      {update && <button onClick={applyUpdate} style={{ position: 'fixed', left: 12, bottom: 12, zIndex: 50 }}>Update ready — reload</button>}
      {panel}

      <style>{`
        .acc-row:hover{ background: var(--hover) !important; }
        .acc-row:hover .drag-h{ opacity:1; }
      `}</style>
    </div>
  );
}

function VaultConfirmation({ confirmation, onClose }) {
  const dialog = React.useRef(null);
  React.useLayoutEffect(() => {
    const node = dialog.current;
    node.showModal();
    return () => node.close();
  }, []);
  return <dialog ref={dialog} aria-label="Confirm vault action" onClose={onClose}
    style={{ maxWidth: 'min(420px, 90vw)', background: 'var(--surface)', color: 'var(--text)', border: '1px solid var(--border)', padding: 18 }}>
    <p>{confirmation.message}</p>
    <button autoFocus onClick={onClose}>Cancel</button>{' '}
    {confirmation.alt && <><button onClick={() => { onClose(); confirmation.alt.run(); }}>{confirmation.alt.label}</button>{' '}</>}
    <button onClick={() => { onClose(); confirmation.run(); }}>Confirm</button>
  </dialog>;
}

function RecoveryPages({ items, label, render }) {
  return <fieldset aria-label={label}>
    <legend>{label}</legend>
    <PagedItems items={items} label={label} render={render} />
  </fieldset>;
}

function PagedItems({ items, label, render, style }) {
  const [page, setPage] = React.useState(0);
  const size = 25;
  const pages = Math.ceil(items.length / size);
  const current = Math.min(page, Math.max(0, pages - 1));
  const start = current * size;
  return <>
    <div style={style}>{items.slice(start, start + size).map((item, index) => render(item, start + index))}</div>
    {pages > 1 && <div role="group" aria-label={`${label} pages`}>
      <button type="button" disabled={!current} onClick={() => setPage(current - 1)}>Previous page</button>{' '}
      {current + 1} of {pages}{' '}
      <button type="button" disabled={current + 1 === pages} onClick={() => setPage(current + 1)}>Next page</button>
    </div>}
  </>;
}

const RecoveryChoices = React.memo(function RecoveryChoices({ selection, selected }) {
  const [, refresh] = React.useReducer((value) => value + 1, 0);
  const choice = (kind, index, label, disabled = false) => <label>
    <input type="checkbox" disabled={disabled} checked={selected.get(kind)?.has(index) ?? false}
      onChange={(event) => {
        if (!selected.has(kind)) selected.set(kind, new Set());
        const indexes = selected.get(kind);
        if (event.target.checked) indexes.add(index);
        else indexes.delete(index);
        refresh();
      }} />
    {' '}{label}
  </label>;
  return <>
    <RecoveryPages items={selection.accounts} label="Accounts" render={(entry, index) =>
      <div key={entry.id}>{choice('accounts', index, `${entry.issuer} ${entry.account}`)}</div>} />
    <RecoveryPages items={selection.backups} label="Recovery code sets" render={(entry, index) =>
      entry.codes.length > 100 || entry.codes.some((code) => code.length > 256) ?
        <RecoveryCodeChoices key={entry.id} entry={entry} index={index} choice={choice} /> :
        <div key={entry.id}>{choice('backups', index, entry.issuer)}</div>} />
  </>;
});

function RecoveryCodeChoices({ entry, index, choice }) {
  const used = React.useMemo(() => new Set(entry.used), [entry.used]);
  return <details>
    <summary>{entry.issuer} — select individual codes</summary>
    <RecoveryPages items={entry.codes} label={`${entry.issuer} codes`} render={(code, i) =>
      <div key={i}>{choice(`codes-${index}`, i, used.has(i) ? `${code} (used)` : code, code.length > 256)}</div>} />
  </details>;
}

function AccountMenu({ user, size = 38, onSignOut, onExport, onImport }) {
  const [open, setOpen] = React.useState(false);
  const ref = React.useRef(null);
  React.useEffect(() => {
    const h = (e) => { if (ref.current && !ref.current.contains(e.target)) setOpen(false); };
    document.addEventListener('mousedown', h);
    return () => document.removeEventListener('mousedown', h);
  }, []);
  const initial = (user.name || '?')[0].toUpperCase();
  return (
    <div ref={ref} style={{ position: 'relative' }}>
      <button onClick={() => setOpen((o) => !o)} style={{
        width: size, height: size, border: '1px solid var(--border)', borderRadius: 7,
        background: 'var(--surface-2)', color: 'var(--text)', fontWeight: 800, fontSize: 15,
        display: 'grid', placeItems: 'center',
      }}>{initial}</button>
      {open && (
        <div style={{
          position: 'absolute', right: 0, top: 46, width: 210, background: 'var(--surface)',
          border: '1px solid var(--border)', borderRadius: 8, boxShadow: 'var(--shadow)', zIndex: 40,
          backdropFilter: 'blur(16px) saturate(150%)', WebkitBackdropFilter: 'blur(16px) saturate(150%)',
          padding: 7,
        }}>
          <div style={{ padding: '8px 10px 10px', borderBottom: '1px solid var(--border-2)', marginBottom: 5 }}>
            <div style={{ fontSize: 14, fontWeight: 700, display: 'flex', alignItems: 'center', gap: 7 }}>
              {user.name}
              {user.guest && <span style={{ fontSize: 10.5, fontWeight: 700, padding: '2px 7px', borderRadius: 20, background: 'var(--accent-soft)', color: 'var(--accent)' }}>DEMO</span>}
            </div>
            <div style={{ fontSize: 12, color: 'var(--text-2)', marginTop: 2 }}>{user.email}</div>
          </div>
          {onExport && <>
            {[
              [I.download, 'Export vault', () => { onExport(); setOpen(false); }],
              [I.upload, 'Import vault', onImport && (() => { setOpen(false); onImport(false); })],
              [I.upload, 'Verify backup', onImport && (() => { setOpen(false); onImport(true); })],
            ].filter(([, , fn]) => fn).map(([icon, label, fn]) => (
              <button key={label} onClick={fn} style={{
                width: '100%', display: 'flex', alignItems: 'center', gap: 9, padding: '9px 10px',
                border: 'none', background: 'transparent', borderRadius: 7, color: 'var(--text)',
                fontSize: 13.5, fontWeight: 600, fontFamily: 'var(--font-ui)',
              }}
                onMouseEnter={(e) => e.currentTarget.style.background = 'var(--hover)'}
                onMouseLeave={(e) => e.currentTarget.style.background = 'transparent'}>
                <Icon d={icon} size={17} /> {label}
              </button>
            ))}
            <div style={{ height: 1, background: 'var(--border-2)', margin: '4px 2px' }} />
          </>}
          <button onClick={onSignOut} style={{
            width: '100%', display: 'flex', alignItems: 'center', gap: 9, padding: '9px 10px',
            border: 'none', background: 'transparent', borderRadius: 7, color: 'var(--text)',
            fontSize: 13.5, fontWeight: 600, fontFamily: 'var(--font-ui)',
          }}
            onMouseEnter={(e) => e.currentTarget.style.background = 'var(--hover)'}
            onMouseLeave={(e) => e.currentTarget.style.background = 'transparent'}>
            <Icon d={I.logout} size={17} /> {KR_DEMO_ONLY ? 'Restart demo' : user.guest ? 'Exit demo' : 'Sign out'}
          </button>
        </div>
      )}
    </div>
  );
}

function Empty({ query }) {
  return (
    <div style={{ textAlign: 'center', padding: '60px 30px', color: 'var(--text-3)' }}>
      <div style={{ width: 52, height: 52, margin: '0 auto 16px', borderRadius: 8, background: 'var(--surface-2)', display: 'grid', placeItems: 'center', color: 'var(--text-2)' }}>
        <Icon d={query ? I.search : I.key} size={24} />
      </div>
      <div style={{ fontSize: 15, fontWeight: 700, color: 'var(--text-2)' }}>{query ? 'No matches' : 'No accounts yet'}</div>
      <div style={{ fontSize: 13, marginTop: 4 }}>{query ? `Nothing matches “${query}”.` : 'Add your first account to get started.'}</div>
    </div>
  );
}

(function () {
  try { sessionStorage.removeItem('kr_pending_auth'); } catch {}
  const sw = navigator.serviceWorker;
  sw?.register('./service-worker.js').then((registration) => {
    const announce = () => {
      if (registration.waiting && sw.controller) window.krWaiting = registration.waiting;
      if (registration.waiting && sw.controller) window.dispatchEvent(new CustomEvent('kr-update', { detail: registration.waiting }));
    };
    announce();
    registration.addEventListener('updatefound', () => {
      registration.installing?.addEventListener('statechange', announce);
    });
  }).catch((error) => {
    console.warn('Offline app setup failed', error);
  });
  const keyringRoot = ReactDOM.createRoot(document.getElementById('root'));
keyringRoot.render(<App />);
window.addEventListener('pagehide', () => queueMicrotask(() => keyringRoot.unmount()));
window.addEventListener('pageshow', (event) => { if (event.persisted) location.reload(); });
})();
