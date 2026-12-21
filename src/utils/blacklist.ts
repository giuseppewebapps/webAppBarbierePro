import { collection, doc, getDoc, getDocs, deleteDoc, query, where, writeBatch, Timestamp } from 'firebase/firestore';
import { addDays } from 'date-fns';
import { db } from '../firebase';
import { Appointment } from '../types';
import { logSystemError } from './logger';

/**
 * ============================================================================
 *  BLACKLIST — blocco delle prenotazioni per numero di telefono
 * ============================================================================
 *
 *  salons/{tenantId}/blacklist/{phoneKey}   un documento per numero bloccato
 *  salons/{tenantId}/blockedUids/{uid}      indice per uid: il blocco regge anche
 *                                           se l'utente cambia il numero nel profilo
 *
 *  L'ENFORCEMENT e nelle regole Firestore (firestore.rules → isBlockedBooking):
 *  il client qui gestisce solo l'elenco. Un nuovo account con lo stesso numero
 *  (email diversa) e bloccato perche le regole confrontano il telefono del profilo.
 *
 *  `phoneKey` DEVE restare identica alla funzione omonima delle regole.
 */

/** Chiave del telefono: solo cifre, senza prefisso 39 se > 10 cifre, al massimo le ultime 10. */
export function phoneKey(raw?: string | null): string {
  const digits = String(raw || '').replace(/\D/g, '');
  const national = digits.length > 10 && digits.startsWith('39') ? digits.slice(2) : digits;
  return national.length > 10 ? national.slice(-10) : national;
}

/**
 * La prenotazione e stata respinta dalle regole Firestore (tipicamente: cliente in blacklist)?
 * Il codice Firebase e `permission-denied`; il messaggio copre i casi in cui il codice si perde.
 */
export function isBookingRejectedByRules(error: unknown): boolean {
  const e = error as { code?: string; message?: string } | null;
  if (!e) return false;
  if (e.code === 'permission-denied' || e.code === 'firestore/permission-denied') return true;
  return String(e.message || '').toLowerCase().includes('insufficient permissions');
}

/** Un numero e plausibile se la chiave ha almeno 9 cifre (come nell'inserimento manuale). */
export function isValidPhoneKey(key: string): boolean {
  return key.length >= 9;
}

export interface BlockPreview {
  key: string;
  /** nome ricavato da profilo/appuntamenti (suggerimento, modificabile) */
  suggestedName: string;
  /** account noti di questa persona: finiranno in blockedUids */
  uids: string[];
  /** appuntamenti FUTURI ancora attivi che verranno annullati */
  futureAppointments: Appointment[];
}

/**
 * Raccoglie, SENZA scrivere nulla, cio che il blocco di un numero comporta.
 * Considera gli appuntamenti degli ultimi 90 giorni + futuri: il telefono di chi ha
 * prenotato dal proprio account sta nel profilo utente (letto per uid), quello dei
 * manuali e degli "amici" sta nell'appuntamento.
 */
export async function previewBlock(tenantId: string, rawPhone: string): Promise<BlockPreview> {
  const key = phoneKey(rawPhone);
  const now = new Date();

  const snap = await getDocs(query(
    collection(db, 'salons', tenantId, 'appointments'),
    where('startTime', '>=', Timestamp.fromDate(addDays(now, -90)))
  ));
  const appointments = snap.docs.map((d) => ({ id: d.id, ...d.data() })) as Appointment[];

  // telefono del profilo per ogni account che compare negli appuntamenti
  const accountIds = Array.from(new Set(
    appointments.map((a) => a.customerId).filter((id) => id && id !== 'manual_entry')
  ));
  const profiles = new Map<string, { key: string; name: string }>();
  await Promise.all(accountIds.map(async (uid) => {
    try {
      const p = await getDoc(doc(db, 'users', uid));
      const data = p.exists() ? (p.data() as { phoneNumber?: string; displayName?: string }) : {};
      profiles.set(uid, { key: phoneKey(data.phoneNumber), name: data.displayName || '' });
    } catch {
      profiles.set(uid, { key: '', name: '' });
    }
  }));

  const uids = new Set<string>();
  const future: Appointment[] = [];
  let suggestedName = '';

  appointments.forEach((a) => {
    const profile = profiles.get(a.customerId);
    const byProfile = !!profile && profile.key === key;
    const byCustomer = phoneKey(a.customer?.phoneNumber) === key;
    const byFriend = !!a.isForFriend && phoneKey(a.friendDetails?.phone) === key;
    if (!byProfile && !byCustomer && !byFriend) return;

    if ((byProfile || byCustomer) && a.customerId && a.customerId !== 'manual_entry') uids.add(a.customerId);
    if (!suggestedName) {
      suggestedName = byFriend
        ? `${a.friendDetails?.firstName || ''} ${a.friendDetails?.lastName || ''}`.trim()
        : (a.customer?.displayName || profile?.name || '');
    }

    const isFutureActive = a.status === 'booked' && a.startTime?.toDate && a.startTime.toDate().getTime() >= now.getTime();
    if (isFutureActive) future.push(a);
  });

  future.sort((a, b) => a.startTime.toMillis() - b.startTime.toMillis());
  return { key, suggestedName, uids: Array.from(uids), futureAppointments: future };
}

export interface BlockInput {
  key: string;
  displayName: string;
  reason: string;
  uids: string[];
  /** appuntamenti futuri da annullare (gia mostrati e confermati dal titolare) */
  appointmentsToCancel: Appointment[];
}

/**
 * Blocca il numero. Ordine voluto: PRIMA il blocco (cosi nessuno puo prenotare nel
 * frattempo), poi l'annullamento degli appuntamenti futuri. Nessuna notifica al cliente.
 */
export async function blockPhone(tenantId: string, createdBy: string, input: BlockInput): Promise<{ cancelled: number }> {
  const createdAt = Timestamp.now();

  const first = writeBatch(db);
  first.set(doc(db, 'salons', tenantId, 'blacklist', input.key), {
    phone: input.key,
    displayName: input.displayName || '',
    reason: input.reason || '',
    uids: input.uids,
    createdAt,
    createdBy,
  });
  input.uids.forEach((uid) => {
    first.set(doc(db, 'salons', tenantId, 'blockedUids', uid), { phoneKey: input.key, createdAt, createdBy });
  });
  await first.commit();

  const CHUNK = 400;
  for (let i = 0; i < input.appointmentsToCancel.length; i += CHUNK) {
    const batch = writeBatch(db);
    input.appointmentsToCancel.slice(i, i + CHUNK).forEach((a) => {
      batch.update(doc(db, 'salons', tenantId, 'appointments', a.id!), {
        status: 'cancelled',
        cancelledAt: Timestamp.now(),
        cancelledBy: 'barber',
      });
    });
    await batch.commit();
  }

  // Indice orari occupati (Fase 1b), se presente: l'appuntamento annullato non deve occupare
  // l'agenda. Best effort: un blocco inesistente non deve far fallire l'operazione.
  for (const a of input.appointmentsToCancel) {
    try {
      await deleteDoc(doc(db, 'salons', tenantId, 'busyBlocks', a.id!));
    } catch (error) {
      await logSystemError({ type: 'busy_block_sync_failure', tenantId, error });
    }
  }

  return { cancelled: input.appointmentsToCancel.length };
}

/** Sblocca il numero e gli account collegati. */
export async function unblockPhone(tenantId: string, entry: { id: string; uids?: string[] }): Promise<void> {
  const batch = writeBatch(db);
  batch.delete(doc(db, 'salons', tenantId, 'blacklist', entry.id));
  (entry.uids || []).forEach((uid) => batch.delete(doc(db, 'salons', tenantId, 'blockedUids', uid)));
  await batch.commit();
}

/** Il numero e in blacklist? (usato dall'inserimento manuale per avvisare il titolare) */
export async function isPhoneBlacklisted(tenantId: string, rawPhone: string): Promise<boolean> {
  const key = phoneKey(rawPhone);
  if (!isValidPhoneKey(key)) return false;
  try {
    const snap = await getDoc(doc(db, 'salons', tenantId, 'blacklist', key));
    return snap.exists();
  } catch {
    return false;
  }
}