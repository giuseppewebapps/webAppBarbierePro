import React, { useEffect, useState } from 'react';
import { collection, onSnapshot } from 'firebase/firestore';
import { format } from 'date-fns';
import { it } from 'date-fns/locale';
import { XCircle, ShieldBan, Lock, AlertTriangle, Trash2, Phone } from 'lucide-react';
import { db } from '../firebase';
import { useAuth } from '../context/AuthContext';
import { useIsOwner } from '../hooks/useIsOwner';
import { BlacklistEntry } from '../types';
import { logSystemError } from '../utils/logger';
import { BlockPreview, blockPhone, unblockPhone, isValidPhoneKey, phoneKey, previewBlock } from '../utils/blacklist';

interface Props {
  onClose: () => void;
}

const inputClass = 'w-full px-4 py-3 bg-gray-50 border border-gray-100 rounded-2xl focus:border-black outline-none text-sm';

export default function BlacklistModal({ onClose }: Props) {
  const { tenantId, profile } = useAuth();
  const { isOwner, loading: ownerLoading } = useIsOwner();

  const [entries, setEntries] = useState<BlacklistEntry[]>([]);
  const [phone, setPhone] = useState('');
  const [name, setName] = useState('');
  const [reason, setReason] = useState('');
  const [preview, setPreview] = useState<BlockPreview | null>(null);
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState<{ kind: 'ok' | 'error'; text: string } | null>(null);

  useEffect(() => {
    if (!tenantId || !isOwner) return;
    const unsubscribe = onSnapshot(collection(db, 'salons', tenantId, 'blacklist'), (snap) => {
      const list = snap.docs.map((d) => ({ id: d.id, ...d.data() })) as BlacklistEntry[];
      list.sort((a, b) => (b.createdAt?.toMillis?.() || 0) - (a.createdAt?.toMillis?.() || 0));
      setEntries(list);
    }, (error) => console.error('Errore lettura blacklist:', error));
    return () => unsubscribe();
  }, [tenantId, isOwner]);

  // 🚀 GATE RBAC: solo il Titolare gestisce la blacklist
  if (ownerLoading) return null;
  if (!isOwner) {
    return (
      <div className="fixed inset-0 z-[150] flex items-center justify-center p-4 bg-black/60 backdrop-blur-sm animate-in fade-in duration-200">
        <div className="bg-white rounded-[32px] p-8 max-w-sm w-full text-center shadow-2xl relative overflow-hidden">
          <div className="absolute top-0 left-0 right-0 h-2 bg-red-500"></div>
          <div className="w-20 h-20 bg-red-50 text-red-600 rounded-full flex items-center justify-center mx-auto mb-6 shadow-sm border border-red-100">
            <Lock size={36} strokeWidth={2.5} />
          </div>
          <h2 className="text-2xl font-black mb-2 text-gray-900 tracking-tight">Accesso Negato</h2>
          <p className="text-gray-500 text-sm mb-8 leading-relaxed">
            Solo il <strong>Titolare</strong> del salone può gestire la blacklist.
          </p>
          <button onClick={onClose} className="w-full py-4 bg-black text-white rounded-2xl font-bold shadow-md hover:bg-gray-800 transition-all active:scale-95">
            Chiudi
          </button>
        </div>
      </div>
    );
  }

  const phoneOk = isValidPhoneKey(phoneKey(phone));
  const alreadyBlocked = phoneOk && entries.some((e) => e.id === phoneKey(phone));

  const handleReview = async () => {
    if (!tenantId || !phoneOk || alreadyBlocked) return;
    setBusy(true);
    setMessage(null);
    try {
      const result = await previewBlock(tenantId, phone);
      setPreview(result);
      if (!name.trim() && result.suggestedName) setName(result.suggestedName);
    } catch (error) {
      console.error(error);
      setMessage({ kind: 'error', text: 'Impossibile verificare gli appuntamenti. Riprova.' });
    } finally {
      setBusy(false);
    }
  };

  const handleConfirm = async () => {
    if (!tenantId || !profile || !preview) return;
    setBusy(true);
    try {
      const { cancelled } = await blockPhone(tenantId, profile.uid, {
        key: preview.key,
        displayName: name.trim(),
        reason: reason.trim(),
        uids: preview.uids,
        appointmentsToCancel: preview.futureAppointments,
      });
      setMessage({ kind: 'ok', text: `Numero bloccato. Appuntamenti annullati: ${cancelled}.` });
      setPreview(null);
      setPhone('');
      setName('');
      setReason('');
    } catch (error: any) {
      logSystemError({ type: 'blacklist_block_failure', tenantId, userId: profile.uid, error });
      setMessage({ kind: 'error', text: 'Operazione non riuscita. Controlla la connessione e riprova.' });
    } finally {
      setBusy(false);
    }
  };

  const handleUnblock = async (entry: BlacklistEntry) => {
    if (!tenantId) return;
    if (!window.confirm(`Sbloccare ${entry.displayName || entry.phone}? Potrà tornare a prenotare.`)) return;
    try {
      await unblockPhone(tenantId, entry);
      setMessage({ kind: 'ok', text: 'Numero sbloccato.' });
    } catch (error) {
      logSystemError({ type: 'blacklist_unblock_failure', tenantId, userId: profile?.uid, error });
      setMessage({ kind: 'error', text: 'Sblocco non riuscito. Riprova.' });
    }
  };

  return (
    <div className="fixed inset-0 z-[150] flex items-center justify-center p-4 bg-black/60 backdrop-blur-sm animate-in fade-in">
      <div className="bg-white rounded-[32px] w-full max-w-lg max-h-[90vh] overflow-hidden shadow-2xl flex flex-col">
        <div className="p-6 border-b border-gray-100 flex justify-between items-center shrink-0">
          <div className="flex items-center gap-3">
            <div className="w-10 h-10 bg-black text-white rounded-xl flex items-center justify-center"><ShieldBan size={20} /></div>
            <div>
              <h2 className="text-xl font-bold">Blacklist</h2>
              <p className="text-xs text-gray-500">Numeri che non possono più prenotare</p>
            </div>
          </div>
          <button onClick={onClose} className="p-2 hover:bg-gray-100 rounded-full"><XCircle size={24} className="text-gray-400" /></button>
        </div>

        <div className="p-6 space-y-6 overflow-y-auto flex-1">
          {message && (
            <div className={message.kind === 'ok' ? 'p-3 rounded-2xl text-sm font-bold bg-emerald-50 text-emerald-700 border border-emerald-100' : 'p-3 rounded-2xl text-sm font-bold bg-red-50 text-red-700 border border-red-100'}>
              {message.text}
            </div>
          )}

          {!preview ? (
            <section className="space-y-3">
              <h3 className="text-sm font-bold text-gray-400 uppercase tracking-widest">Blocca un numero</h3>
              <div className="space-y-1.5">
                <label className="text-xs font-bold text-gray-700 ml-1">Telefono *</label>
                <input type="tel" value={phone} onChange={(e) => { setPhone(e.target.value.replace(/[^\d+ ]/g, '')); setMessage(null); }} placeholder="Es. 333 1234567" className={inputClass} />
                {alreadyBlocked && <p className="text-xs font-bold text-amber-600 ml-1">Questo numero è già in blacklist.</p>}
              </div>
              <div className="space-y-1.5">
                <label className="text-xs font-bold text-gray-700 ml-1">Nome (facoltativo)</label>
                <input type="text" value={name} onChange={(e) => setName(e.target.value)} placeholder="Per riconoscerlo nell'elenco" className={inputClass} />
              </div>
              <div className="space-y-1.5">
                <label className="text-xs font-bold text-gray-700 ml-1">Motivo (facoltativo, solo per te)</label>
                <input type="text" value={reason} onChange={(e) => setReason(e.target.value)} placeholder="Es. non si presenta agli appuntamenti" className={inputClass} />
              </div>
              <button disabled={busy || !phoneOk || alreadyBlocked} onClick={handleReview} className="w-full py-4 bg-black text-white rounded-2xl font-bold hover:bg-gray-800 disabled:opacity-30 transition-all active:scale-95">
                {busy ? 'Controllo...' : 'Continua'}
              </button>
            </section>
          ) : (
            <section className="space-y-4">
              <div className="p-4 bg-red-50 border border-red-100 rounded-2xl flex gap-3">
                <AlertTriangle size={20} className="text-red-600 shrink-0 mt-0.5" />
                <div className="text-sm text-red-900">
                  <p className="font-bold">Stai per bloccare {name.trim() || preview.key}</p>
                  <p className="mt-1">Non potrà più prenotare, nemmeno con un altro account che usa lo stesso numero. Il cliente non riceverà nessuna comunicazione.</p>
                </div>
              </div>

              {preview.futureAppointments.length > 0 ? (
                <div>
                  <p className="text-sm font-bold mb-2">Verranno annullati {preview.futureAppointments.length} appuntamenti futuri:</p>
                  <ul className="space-y-1.5 max-h-48 overflow-y-auto">
                    {preview.futureAppointments.map((a) => (
                      <li key={a.id} className="px-3 py-2 bg-gray-50 rounded-xl text-xs font-medium flex justify-between gap-2">
                        <span>{format(a.startTime.toDate(), "EEE d MMM 'alle' HH:mm", { locale: it })}</span>
                        <span className="text-gray-500 truncate">{a.services.map((s) => s.name).join(', ')}</span>
                      </li>
                    ))}
                  </ul>
                </div>
              ) : (
                <p className="text-sm text-gray-500">Nessun appuntamento futuro da annullare.</p>
              )}

              <div className="flex gap-3">
                <button disabled={busy} onClick={() => setPreview(null)} className="flex-1 py-4 bg-gray-100 text-gray-700 rounded-2xl font-bold hover:bg-gray-200 disabled:opacity-30">Indietro</button>
                <button disabled={busy} onClick={handleConfirm} className="flex-1 py-4 bg-red-600 text-white rounded-2xl font-bold hover:bg-red-700 disabled:opacity-30 transition-all active:scale-95">
                  {busy ? 'Blocco in corso...' : 'Conferma blocco'}
                </button>
              </div>
            </section>
          )}

          <section className="space-y-3">
            <h3 className="text-sm font-bold text-gray-400 uppercase tracking-widest">Numeri bloccati ({entries.length})</h3>
            {entries.length === 0 ? (
              <p className="text-sm text-gray-500 py-2">Nessun numero in blacklist.</p>
            ) : (
              <ul className="space-y-2">
                {entries.map((e) => (
                  <li key={e.id} className="p-3 bg-gray-50 border border-gray-100 rounded-2xl flex items-center justify-between gap-3">
                    <div className="min-w-0">
                      <div className="font-bold text-sm truncate">{e.displayName || 'Senza nome'}</div>
                      <div className="text-xs text-gray-500 flex items-center gap-1"><Phone size={10} /> {e.phone}</div>
                      {e.reason && <div className="text-xs text-gray-400 truncate">{e.reason}</div>}
                      {e.createdAt?.toDate && <div className="text-[10px] text-gray-400">dal {format(e.createdAt.toDate(), 'dd/MM/yyyy')}</div>}
                    </div>
                    <button onClick={() => handleUnblock(e)} className="p-2 text-gray-400 hover:text-red-600 hover:bg-red-50 rounded-xl transition-colors shrink-0" title="Sblocca">
                      <Trash2 size={18} />
                    </button>
                  </li>
                ))}
              </ul>
            )}
          </section>
        </div>
      </div>
    </div>
  );
}