// screens.jsx — Vault, Add-account modal
const { useState: uS, useEffect: uE, useRef: uR, useMemo: uM } = React;

/* ═══════════════════════════ ACCOUNT ROW ═══════════════════════════ */
function ClockedAccountRow(props) {
  const { stepFor, leftFor } = useClock();
  return <AccountRow {...props} stepFor={stepFor} leftFor={leftFor} />;
}

function AccountRow({ acc, compact, onCopy, onFav, onEdit, onDelete,
  dragHandlers, dragging, dropTarget, stepFor, leftFor, onCopyError, lockedEdits }) {
  const period = acc.period || 30;
  const step = stepFor(period);
  const left = leftFor(period);

  const { seed, algorithm, digits } = acc;
  const valid = uM(() => isBase32(seed), [seed]);
  const demoCode = KR_DEMO && !valid ? hashCode(seed, step) : null;
  const [result, setResult] = uS(null);
  uE(() => {
    if (!valid) return;
    let current = true;
    const complete = (code) => {
      if (current) setResult({ seed, period, step, algorithm, digits, code });
    };
    realTotp(seed, step, { algorithm, digits }).then(complete, () => complete(null));
    return () => { current = false; };
  }, [seed, period, step, algorithm, digits, valid]);

  const current = result && result.seed === seed && result.period === period && result.step === step &&
    result.algorithm === algorithm && result.digits === digits ? result : null;
  const code = demoCode ?? current?.code;
  const label = code ? fmtCode(code) : !valid ? 'Invalid secret' : current ? 'Code unavailable' : '••••••';
  const warn = left <= 5;
  const [flash, setFlash] = uS(false);

  const tap = async () => {
    if (!code || stepFor(period) !== step) return;
    try { await copySecret(code); }
    catch { onCopyError(); return; }
    setFlash(true); setTimeout(() => setFlash(false), 320);
    onCopy(acc.issuer, code);
  };

  return (
    <div
      draggable={!lockedEdits}
      onDragStart={(e) => dragHandlers.start(e, acc.id)}
      onDragOver={(e) => dragHandlers.over(e, acc.id)}
      onDrop={(e) => dragHandlers.drop(e, acc.id)}
      onDragEnd={dragHandlers.end}
      style={{
        width: '100%', minWidth: 0,
        display: 'flex', alignItems: 'center', gap: compact ? 7 : 10,
        padding: compact ? '9px 8px 9px 6px' : 'var(--row-pad)',
        paddingLeft: 10,
        borderRadius: 8, background: dropTarget ? 'var(--accent-soft)' : 'transparent',
        opacity: dragging ? 0.35 : 1, position: 'relative', cursor: 'grab',
        zIndex: dropTarget ? 2 : 'auto',
        transition: 'background .12s',
      }}
      className="acc-row">
      <Tile label={acc.issuer} tone={acc.tone} size={compact ? 32 : 38} />

      <div style={{ flex: 1, minWidth: 0 }}>
        <div style={{ display: 'flex', alignItems: 'center', gap: 7 }}>
          <span style={{ fontSize: compact ? 14 : 15, fontWeight: 700, letterSpacing: 0, whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis' }}>{acc.issuer}</span>
          {acc.fav && <Icon d={I.star} size={12} fill="var(--accent)" style={{ flex: '0 0 auto' }} />}
        </div>
        <div style={{ fontSize: 12.5, color: 'var(--text-2)', whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis', marginTop: 1 }}>{acc.account}</div>
      </div>

      {/* code (tap to copy) */}
      <button onClick={tap} disabled={!code} title={code ? "Tap to copy" : label} style={{
        display: 'flex', flexDirection: 'column', alignItems: 'stretch', gap: compact ? 4 : 5,
        border: 'none', flex: '0 0 auto',
        background: flash ? 'var(--accent-soft)' : 'var(--code-bg)',
        padding: compact ? '2px 7px' : '3px 10px', borderRadius: 7, transition: 'background .15s',
      }}>
        <span className="mono" style={{
          fontSize: compact ? 14.5 : 19, fontWeight: 600, letterSpacing: '.08em', whiteSpace: 'nowrap',
          color: warn ? 'var(--warn)' : 'var(--text)', transition: 'color .3s',
        }}>{label}</span>
        <Countdown left={left} period={period} style="bar" full />
      </button>

      {/* row menu */}
      <RowMenu lockedEdits={lockedEdits} acc={acc} compact={compact} onFav={onFav} onCopy={tap} onEdit={onEdit} onDelete={onDelete} />
    </div>
  );
}
function RowMenu({ lockedEdits, acc, compact, onFav, onCopy, onEdit, onDelete }) {
  const [open, setOpen] = uS(false);
  const ref = uR(null);
  uE(() => {
    if (!open) return;
    const h = (e) => { if (ref.current && !ref.current.contains(e.target)) setOpen(false); };
    document.addEventListener('mousedown', h);
    return () => document.removeEventListener('mousedown', h);
  }, [open]);
  const item = (icon, label, onClick, danger, fill) => (
    <button onClick={() => { onClick(); setOpen(false); }} style={{
      width: '100%', display: 'flex', alignItems: 'center', gap: 9, padding: '8px 10px',
      border: 'none', background: 'transparent', borderRadius: 8, fontFamily: 'var(--font-ui)',
      fontSize: 13, fontWeight: 600, color: danger ? 'var(--warn)' : 'var(--text)', whiteSpace: 'nowrap',
    }}
      onMouseEnter={(e) => e.currentTarget.style.background = 'var(--hover)'}
      onMouseLeave={(e) => e.currentTarget.style.background = 'transparent'}>
      <Icon d={icon} size={15} fill={fill ? (danger ? 'var(--warn)' : 'var(--accent)') : 'none'} /> {label}
    </button>
  );
  return (
    <div ref={ref} style={{ position: 'relative', flex: '0 0 auto', zIndex: open ? 120 : 1 }}>
      <button onClick={() => setOpen((o) => !o)} title="More" style={{
        width: compact ? 26 : 30, height: compact ? 26 : 30, border: 'none', borderRadius: 7, display: 'grid', placeItems: 'center',
        background: open ? 'var(--press)' : 'transparent', color: 'var(--text-3)',
      }}
        onMouseEnter={(e) => { if (!open) e.currentTarget.style.background = 'var(--hover)'; }}
        onMouseLeave={(e) => { if (!open) e.currentTarget.style.background = 'transparent'; }}>
        <Icon d={I.kebab} size={18} sw={2.4} />
      </button>
      {open && (
        <div style={{
          position: 'absolute', right: 0, top: 34, width: 168, background: 'var(--surface)',
          border: '1px solid var(--border)', borderRadius: 8, boxShadow: 'var(--shadow)',
          backdropFilter: 'blur(16px) saturate(150%)', WebkitBackdropFilter: 'blur(16px) saturate(150%)',
          zIndex: 130, padding: 6,
        }}>
          {item(I.copy, 'Copy code', onCopy)}
          {!lockedEdits && <>
            {item(I.key, 'Edit secret', () => onEdit(acc))}
            {item(I.star, acc.fav ? 'Unfavorite' : 'Favorite', () => onFav(acc.id), false, acc.fav)}
            {item(I.trash, 'Remove account', () => onDelete(acc.id), true)}
          </>}
        </div>
      )}
    </div>
  );
}

/* ═══════════════════════════ BACKUP CARD ═══════════════════════════ */
function BackupCard({ b, onToggleUsed, onCopyError }) {
  const [open, setOpen] = uS(true);
  const usedIndexes = uM(() => new Set(b.used), [b.used]);
  const remaining = b.codes.length - usedIndexes.size;
  return (
    <div style={{ border: '1px solid var(--border)', borderRadius: 8, overflow: 'hidden', background: 'var(--surface)' }}>
      <button onClick={() => setOpen((o) => !o)} style={{
        width: '100%', display: 'flex', alignItems: 'center', gap: 12, padding: 13,
        border: 'none', background: 'transparent', textAlign: 'left',
      }}>
        <Tile label={b.issuer} tone={b.tone} size={36} />
        <div style={{ flex: 1 }}>
          <div style={{ fontSize: 15, fontWeight: 700, letterSpacing: 0 }}>{b.issuer}</div>
          <div style={{ fontSize: 12.5, color: 'var(--text-2)', marginTop: 1 }}>{remaining} of {b.codes.length} recovery codes left</div>
        </div>
        <Icon d={I.arrow} size={17} style={{ color: 'var(--text-3)', transform: open ? 'rotate(90deg)' : 'rotate(0)', transition: 'transform .2s' }} />
      </button>
      {open && (
        <div style={{ padding: '2px 13px 13px' }}>
          <PagedItems items={b.codes} label={`${b.issuer} recovery codes`}
            style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 7 }} render={(c, i) => {
            const used = usedIndexes.has(i);
            return (
              <button key={i} disabled={used && !onToggleUsed} onClick={async () => {
                if (!used) {
                  try { await copySecret(c); }
                  catch { onCopyError(); return; }
                }
                onToggleUsed?.(b.id, i, c, !used);
              }}
                title={used ? 'Mark unused' : onToggleUsed ? 'Copy & mark used' : 'Copy code'}
                className="mono" style={{
                  display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 8,
                  padding: '9px 11px', borderRadius: 7, border: '1px solid var(--border-2)',
                  background: used ? 'transparent' : 'var(--code-bg)', fontSize: 13.5, fontWeight: 600,
                  color: used ? 'var(--text-3)' : 'var(--text)',
                  textDecoration: used ? 'line-through' : 'none',
                }}>
                {c}
                {!used && <Icon d={I.copy} size={13} style={{ color: 'var(--text-3)' }} />}
              </button>
            );
          }} />
        </div>
      )}
    </div>
  );
}

/* ═══════════════════════════ ADD / EDIT SHEET ═══════════════════════════ */
function AddModal({ onClose, onSave, onMigration, onConfirm, initial }) {
  const editing = !!initial;
  const [issuer, setIssuer] = uS(initial?.issuer || '');
  const [account, setAccount] = uS(initial && initial.account !== '—' ? initial.account : '');
  const [secret, setSecret] = uS(initial?.seed || '');
  const [reveal, setReveal] = uS(!editing);
  const [err, setErr] = uS('');
  const [params, setParams] = uS(initial ? {
    algorithm: initial.algorithm ?? 'SHA1', digits: initial.digits ?? 6, period: initial.period ?? 30,
  } : {});
  const [camera, setCamera] = uS(false);
  const video = uR(null);
  const active = uR(true);
  uE(() => () => { active.current = false; }, []);

  const provision = (text) => {
    try {
      if (/^otpauth-migration:/i.test(text.trim())) {
        if (!onMigration) throw new Error('Open Add account to import migration QR codes.');
        const batch = parseGoogleMigration(text);
        const part = batch.batchSize > 1 ? ` from QR ${batch.batchIndex + 1} of ${batch.batchSize}` : '';
        const skipped = batch.unsupported ? ` ${batch.unsupported} unsupported entries will be skipped.` : '';
        onConfirm(`Import ${batch.accounts.length} TOTP accounts${part}?${skipped}`, () => onMigration(batch.accounts));
        return;
      }
      const { issuer, account, seed, ...settings } = parseOtpAuth(text);
      setIssuer(issuer);
      setAccount(account);
      setSecret(seed);
      setParams(settings);
      setErr('');
    } catch (error) { setErr(error.message); }
  };

  const readQr = async (event) => {
    const file = event.target.files?.[0];
    event.target.value = '';
    if (!file) return;
    if (file.size > 10 * 1024 * 1024) { setErr('QR image must be under 10 MiB.'); return; }
    let bitmap;
    try {
      bitmap = await createImageBitmap(file);
      const scale = Math.min(1, 2000 / Math.max(bitmap.width, bitmap.height));
      const canvas = document.createElement('canvas');
      canvas.width = Math.max(1, Math.round(bitmap.width * scale));
      canvas.height = Math.max(1, Math.round(bitmap.height * scale));
      const context = canvas.getContext('2d');
      context.drawImage(bitmap, 0, 0, canvas.width, canvas.height);
      const pixels = context.getImageData(0, 0, canvas.width, canvas.height);
      const qr = jsQR(pixels.data, pixels.width, pixels.height);
      if (active.current) {
        if (qr) provision(qr.data);
        else setErr('No QR code found.');
      }
    } catch { if (active.current) setErr('Could not read this QR image.'); }
    finally { bitmap?.close(); }
  };

  uE(() => {
    if (!camera) return;
    let stopped = false;
    let stream, timer;
    const preview = video.current;
    const scan = async () => {
      try {
        stream = await navigator.mediaDevices.getUserMedia({ video: { facingMode: 'environment' } });
        if (stopped) { stream.getTracks().forEach((track) => track.stop()); return; }
        preview.srcObject = stream;
        await preview.play();
        // Safari/iOS and Firefox lack BarcodeDetector; fall back to jsQR on a downscaled frame.
        // Some Chromium builds expose BarcodeDetector without QR support.
        let detector = null;
        try {
          if ('BarcodeDetector' in window && (await BarcodeDetector.getSupportedFormats()).includes('qr_code')) {
            detector = new BarcodeDetector({ formats: ['qr_code'] });
          }
        } catch {}
        const canvas = document.createElement('canvas');
        const decode = async () => {
          if (detector) {
            try { return (await detector.detect(preview))[0]?.rawValue; } catch { detector = null; }
          }
          const { videoWidth: w, videoHeight: h } = preview;
          if (!w || !h) return;
          const scale = Math.min(1, 1000 / Math.max(w, h));
          canvas.width = Math.round(w * scale);
          canvas.height = Math.round(h * scale);
          const context = canvas.getContext('2d', { willReadFrequently: true });
          context.drawImage(preview, 0, 0, canvas.width, canvas.height);
          const pixels = context.getImageData(0, 0, canvas.width, canvas.height);
          return jsQR(pixels.data, pixels.width, pixels.height)?.data;
        };
        const tick = async () => {
          try {
            const value = await decode();
            if (stopped) return;
            if (value) { provision(value); setCamera(false); }
            else timer = setTimeout(tick, 250);
          } catch { if (!stopped) { setErr('Could not scan the QR code.'); setCamera(false); } }
        };
        if (!stopped) await tick();
      } catch { if (!stopped) { setErr('Could not open the camera.'); setCamera(false); } }
    };
    void scan();
    return () => { stopped = true; clearTimeout(timer); stream?.getTracks().forEach((track) => track.stop()); };
  }, [camera]);

  const save = () => {
    if (/^otpauth-migration:/i.test(secret.trim())) {
      provision(secret);
      return;
    }
    if (/^otpauth:/i.test(secret.trim())) {
      try {
        const entry = parseOtpAuth(secret);
        entry.issuer = issuer.trim() || entry.issuer;
        entry.account = account.trim() || entry.account;
        onSave({ id: initial?.id || crypto.randomUUID(), ...entry, tone: initial?.tone || autoTone(entry.issuer), fav: initial?.fav || false });
      } catch (error) { setErr(error.message); }
      return;
    }
    if (!issuer.trim()) { setErr('Service name is required.'); return; }
    if (KR_DEMO ? secret.replace(/\s/g, '').length < 6 : !isBase32(secret)) {
      setErr('Not a valid base32 secret.'); return;
    }
    onSave({
      id: initial?.id || crypto.randomUUID(),
      issuer: issuer.trim(),
      account: account.trim() || '—',
      seed: secret.replace(/\s/g, ''),
      tone: initial?.tone || autoTone((initial?.issuer || issuer).trim()),
      fav: initial?.fav || false,
      ...params,
    });
  };
  const field = {
    width: '100%', height: 46, padding: '0 13px', fontSize: 14.5, fontFamily: 'var(--font-ui)',
    color: 'var(--text)', background: 'var(--surface-2)', border: '1px solid var(--border)',
    borderRadius: 7, outline: 'none',
  };
  const focus = (e) => { e.target.style.borderColor = 'var(--accent)'; e.target.style.boxShadow = '0 0 0 3px var(--accent-soft)'; };
  const blur = (e) => { e.target.style.borderColor = 'var(--border)'; e.target.style.boxShadow = 'none'; };

  return (
    <div onClick={onClose} style={{
      position: 'absolute', inset: 0, background: 'rgba(10,10,12,.45)', backdropFilter: 'blur(3px)',
      display: 'flex', alignItems: 'flex-end', justifyContent: 'center', zIndex: 200,
    }}>
      <div onClick={(e) => e.stopPropagation()} style={{
        width: '100%', background: 'var(--surface)', borderRadius: '12px 12px 0 0',
        padding: '8px 22px 24px',
        borderTop: '1px solid var(--border)',
      }}>
        <div style={{ width: 38, height: 4, background: 'var(--border)', borderRadius: 4, margin: '6px auto 16px' }} />
        <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', marginBottom: 18 }}>
          <h2 style={{ fontSize: 19, fontWeight: 800, letterSpacing: 0, margin: 0, whiteSpace: 'nowrap' }}>{editing ? 'Edit account' : 'Add account'}</h2>
          <button onClick={onClose} style={{ width: 32, height: 32, border: 'none', background: 'var(--surface-2)', borderRadius: 7, display: 'grid', placeItems: 'center', color: 'var(--text-2)' }}>
            <Icon d={I.x} size={17} />
          </button>
        </div>

        <div style={{ display: 'flex', flexDirection: 'column', gap: 13 }}>
          <Field label="Service" hint="e.g. GitHub, Notion">
            <input style={field} value={issuer} placeholder="Service name" onFocus={focus} onBlur={blur}
              onChange={(e) => { setIssuer(e.target.value); setErr(''); }} />
          </Field>
          <Field label="Account" hint="optional">
            <input style={field} value={account} placeholder="you@email.com" onFocus={focus} onBlur={blur}
              onChange={(e) => setAccount(e.target.value)} />
          </Field>
          <Field label="Secret key" hint="Base32 or paste an otpauth URI">
            <div style={{ position: 'relative' }}>
              <input style={{ ...field, paddingRight: 44, fontFamily: 'var(--font-mono)', letterSpacing: '.05em',
                WebkitTextSecurity: reveal ? 'none' : 'disc' }} value={secret} type="text"
                placeholder="JBSW Y3DP EHPK 3PXP" onFocus={focus} onBlur={blur}
                maxLength={4096} autoComplete="off" spellCheck={false}
                onPaste={(e) => {
                  const text = e.clipboardData.getData('text').trim();
                  if (/^otpauth(?:-migration)?:/i.test(text)) { e.preventDefault(); provision(text); }
                }}
                onChange={(e) => {
                  const value = e.target.value;
                  setSecret(value);
                  if (!/^otpauth(?:-migration)?:/i.test(value.trim())) setParams(initial ? {
                    algorithm: initial.algorithm ?? 'SHA1', digits: initial.digits ?? 6, period: initial.period ?? 30,
                  } : {});
                  setErr('');
                }} />
              <button type="button" onClick={() => setReveal((s) => !s)} aria-label="Toggle secret"
                style={{ position: 'absolute', right: 5, top: 5, width: 36, height: 36, border: 'none', background: 'transparent', color: 'var(--text-3)', borderRadius: 7, display: 'grid', placeItems: 'center' }}>
                <Icon d={reveal ? I.eyeOff : I.eye} size={18} />
              </button>
            </div>
          </Field>

          <div style={{ display: 'flex', flexWrap: 'wrap', gap: 8 }}>
            <label>Import QR image <input type="file" accept="image/*" onChange={readQr} /></label>
            {navigator.mediaDevices?.getUserMedia && <button type="button" onClick={() => setCamera(!camera)}>{camera ? 'Close camera' : 'Scan QR with camera'}</button>}
          </div>
          {camera && <video ref={video} muted playsInline style={{ width: '100%', maxHeight: '22vh' }} />}
          {Object.keys(params).length > 0 && <span>{params.algorithm} · {params.digits} digits · {params.period}s</span>}
          {err && <div style={{ fontSize: 13, color: 'var(--warn)', fontWeight: 600 }}>{err}</div>}

          <button onClick={save} style={{
            height: 48, marginTop: 4, border: 'none', borderRadius: 7, background: 'var(--accent)',
            color: 'var(--bg)', fontSize: 15.5, fontWeight: 700, display: 'flex', alignItems: 'center', justifyContent: 'center', gap: 8, whiteSpace: 'nowrap',
          }}>
            <Icon d={editing ? I.check : I.plus} size={18} sw={2.2} /> {editing ? 'Save changes' : 'Add to vault'}
          </button>
        </div>
      </div>
    </div>
  );
}
function Field({ label, hint, children }) {
  return (
    <label style={{ display: 'flex', flexDirection: 'column', gap: 7 }}>
      <span style={{ fontSize: 12.5, fontWeight: 600, color: 'var(--text-2)' }}>
        {label}{hint && <span style={{ color: 'var(--text-3)', fontWeight: 500 }}> · {hint}</span>}
      </span>
      {children}
    </label>
  );
}

/* ═══════════════════════════ ADD BACKUP SHEET ═══════════════════════════ */
function AddBackupModal({ onClose, onSave }) {
  const [issuer, setIssuer] = uS('');
  const [raw, setRaw] = uS('');
  const [err, setErr] = uS('');

  const save = () => {
    if (!issuer.trim()) { setErr('Service name is required.'); return; }
    const codes = raw.split('\n').map((c) => c.trim()).filter(Boolean);
    if (codes.length < 1) { setErr('Enter at least one recovery code.'); return; }
    onSave({ id: crypto.randomUUID(), issuer: issuer.trim(), tone: autoTone(issuer.trim()), codes, used: [] });
  };
  const field = {
    width: '100%', padding: '10px 13px', fontSize: 14.5, fontFamily: 'var(--font-ui)',
    color: 'var(--text)', background: 'var(--surface-2)', border: '1px solid var(--border)',
    borderRadius: 7, outline: 'none',
  };
  const focus = (e) => { e.target.style.borderColor = 'var(--accent)'; e.target.style.boxShadow = '0 0 0 3px var(--accent-soft)'; };
  const blur = (e) => { e.target.style.borderColor = 'var(--border)'; e.target.style.boxShadow = 'none'; };

  return (
    <div onClick={onClose} style={{
      position: 'absolute', inset: 0, background: 'rgba(10,10,12,.45)', backdropFilter: 'blur(3px)',
      display: 'flex', alignItems: 'flex-end', justifyContent: 'center', zIndex: 200,
    }}>
      <div onClick={(e) => e.stopPropagation()} style={{
        width: '100%', background: 'var(--surface)', borderRadius: '12px 12px 0 0',
        padding: '8px 22px 24px', borderTop: '1px solid var(--border)',
      }}>
        <div style={{ width: 38, height: 4, background: 'var(--border)', borderRadius: 4, margin: '6px auto 16px' }} />
        <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', marginBottom: 18 }}>
          <h2 style={{ fontSize: 19, fontWeight: 800, letterSpacing: 0, margin: 0 }}>Add backup codes</h2>
          <button onClick={onClose} style={{ width: 32, height: 32, border: 'none', background: 'var(--surface-2)', borderRadius: 7, display: 'grid', placeItems: 'center', color: 'var(--text-2)' }}>
            <Icon d={I.x} size={17} />
          </button>
        </div>
        <div style={{ display: 'flex', flexDirection: 'column', gap: 13 }}>
          <Field label="Service" hint="e.g. GitHub, Google">
            <input style={{ ...field, height: 46 }} value={issuer} placeholder="Service name" onFocus={focus} onBlur={blur}
              onChange={(e) => { setIssuer(e.target.value); setErr(''); }} />
          </Field>
          <Field label="Recovery codes" hint="one per line">
            <textarea spellCheck={false} autoCorrect="off" autoCapitalize="off" style={{ ...field, height: 140, resize: 'vertical', fontFamily: 'var(--font-mono)', fontSize: 13, letterSpacing: '.04em', lineHeight: 1.7 }}
              value={raw} placeholder={'8f2k-91xa\nq7w3-44mn\n0ab1-77cd'} onFocus={focus} onBlur={blur}
              onChange={(e) => { setRaw(e.target.value); setErr(''); }} />
          </Field>
          {err && <div style={{ fontSize: 13, color: 'var(--warn)', fontWeight: 600 }}>{err}</div>}
          <button onClick={save} style={{
            height: 48, marginTop: 4, border: 'none', borderRadius: 7, background: 'var(--accent)',
            color: 'var(--bg)', fontSize: 15.5, fontWeight: 700, display: 'flex', alignItems: 'center', justifyContent: 'center', gap: 8,
          }}>
            <Icon d={I.plus} size={18} sw={2.2} /> Add to vault
          </button>
        </div>
      </div>
    </div>
  );
}

Object.assign(window, { AccountRow, BackupCard, AddModal, AddBackupModal });

function UnlockForm({ onUnlock, onDemo, notice, creating, onDownloadUnreadable }) {
  const [busy, setBusy] = uS(false);
  const [error, setError] = uS('');
  const [recovery, setRecovery] = uS(false);
  const [unreadable, setUnreadable] = uS(null);
  const secure = window.isSecureContext && !!window.crypto?.subtle;
  const request = uR(null);
  uE(() => () => request.current?.abort(), []);

  const submit = async (event) => {
    event.preventDefault();
    if (!secure || request.current) return;
    const fields = new FormData(event.currentTarget);
    const id = fields.get('id').trim();
    const password = fields.get('password');
    const oldPassword = fields.get('oldPassword');
    const confirmPassword = fields.get('confirmPassword');
    const reset = event.nativeEvent.submitter?.value === 'reset';
    const recoveryFile = fields.get('recoveryFile');
    if (event.currentTarget.elements.oldPassword) event.currentTarget.elements.oldPassword.value = '';
    event.currentTarget.elements.password.value = '';
    if (event.currentTarget.elements.confirmPassword) event.currentTarget.elements.confirmPassword.value = '';
    const controller = new AbortController();
    request.current = controller;
    setBusy(true);
    setError('');
    try {
      await onUnlock(id, password, oldPassword, confirmPassword, reset, recoveryFile);
    } catch (error) {
      if (!controller.signal.aborted) {
        setError(error.message);
        setUnreadable(error.unreadable === undefined ? null : {
          format: 'keyring-local-recovery', version: 1, vault: error.unreadable, salt: error.salt,
        });
        if (error.unreadable !== undefined || error.recovery) setRecovery(true);
      }
    } finally {
      request.current = null;
      if (!controller.signal.aborted) setBusy(false);
    }
  };

  return (
    <main className="app" style={{ width: 'min(420px, 100%)', height: 'auto', padding: 24 }}>
      <form onSubmit={submit} style={{ display: 'grid', gap: 12 }}>
        <Logo size={30} />
        <h1 style={{ margin: 0 }}>Unlock Keyring</h1>
        <label>Username <input name="id" required autoComplete="username" /></label>
        <label>Password <input name="password" type="password" required autoComplete={creating ? "new-password" : "current-password"} /></label>
        {recovery && <label>Old vault password <input name="oldPassword" type="password" autoComplete="off" /></label>}
        {recovery && <small>To change your password, enter the new password above, then enter the old password and confirm the new one.</small>}
        {(creating || recovery) && <label>Confirm new password
          <input name="confirmPassword" type="password" autoComplete="new-password" required={creating} />
        </label>}
        {unreadable !== null && <button type="button" onClick={() => onDownloadUnreadable(unreadable)}>Download unreadable vault</button>}
        {notice && <div role="status">{notice}</div>}
        {!secure && <div role="alert">Unlock requires HTTPS or localhost.</div>}
        {error && <div role="alert" style={{ color: 'var(--warn)' }}>{error}</div>}
        <button disabled={busy || !secure} style={{ padding: 8 }}>{busy ? 'Unlocking…' : 'Unlock vault'}</button>
        {recovery && <>
          <label>Downloaded recovery file <input name="recoveryFile" type="file" accept=".json" /></label>
          <button disabled={busy || !secure} value="reset">Download recovery or verify and reset</button>
        </>}
        <button type="button" onClick={onDemo} style={{ padding: 8 }}>Open demo vault</button>
      </form>
    </main>
  );
}
