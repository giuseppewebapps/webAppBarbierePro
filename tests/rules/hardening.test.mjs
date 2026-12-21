// Test delle regole Firestore sull Emulator. Avvio: tests/run-rules-tests.cmd
import { readFileSync } from 'node:fs';
import { before, after, test } from 'node:test';
import { initializeTestEnvironment, assertSucceeds, assertFails } from '@firebase/rules-unit-testing';
import {
  doc, getDoc, setDoc, updateDoc, deleteDoc, collection, getDocs, addDoc, Timestamp,
} from 'firebase/firestore';

const PROJECT_ID = 'demo-hardening';
const STAFF_A = 'staff-a-uid';
const STAFF_B = 'staff-b-uid';
const CUSTOMER = 'customer-uid';
const OTHER = 'other-uid';

const now = Timestamp.now();
const start = Timestamp.fromDate(new Date('2026-10-01T09:00:00Z'));
const end = Timestamp.fromDate(new Date('2026-10-01T09:30:00Z'));

function appointment(overrides) {
  return Object.assign({
    customerId: CUSTOMER,
    staffId: null,
    services: [],
    startTime: start,
    endTime: end,
    status: 'booked',
    totalAmount: 20,
    createdAt: now,
  }, overrides || {});
}

function notification(overrides) {
  return Object.assign({
    userId: STAFF_A,
    title: 'Nuova Prenotazione',
    message: 'test',
    type: 'booking',
    read: false,
    createdAt: now,
  }, overrides || {});
}

let testEnv;

before(async function () {
  testEnv = await initializeTestEnvironment({
    projectId: PROJECT_ID,
    firestore: { rules: readFileSync('firestore.rules', 'utf8') },
  });

  await testEnv.withSecurityRulesDisabled(async function (ctx) {
    const db = ctx.firestore();
    await setDoc(doc(db, 'salons/tenantA/staff/' + STAFF_A), {
      uid: STAFF_A, displayName: 'Aldo', role: 'owner', active: true, order: 1, color: '#000000', assignedServices: ['taglio'],
    });
    await setDoc(doc(db, 'users/' + STAFF_A), { uid: STAFF_A, email: 'aldo@a.it', role: 'barber', displayName: 'Aldo' });
    await setDoc(doc(db, 'users/' + CUSTOMER), { uid: CUSTOMER, email: 'c@a.it', role: 'customer', displayName: 'Cliente', phoneNumber: '+393331112222' });
    await setDoc(doc(db, 'users/' + OTHER), { uid: OTHER, email: 'o@a.it', role: 'customer', displayName: 'Altro', phoneNumber: '+393334445555' });

    await setDoc(doc(db, 'salons/tenantA/appointments/appCur'), appointment({}));
    await setDoc(doc(db, 'salons/tenantA/appointments/appOther'), appointment({ customerId: OTHER }));
    await setDoc(doc(db, 'salons/tenantA/appointments/appCancelled'), appointment({ status: 'cancelled' }));

    await setDoc(doc(db, 'salons/tenantB/staff/' + STAFF_B), {
      uid: STAFF_B, displayName: 'Bepi', role: 'owner', active: true, order: 1, color: '#000000', assignedServices: ['taglio'],
    });
    await setDoc(doc(db, 'salons/tenantB/appointments/appB'), appointment({ customerId: OTHER }));
    await setDoc(doc(db, 'salons/tenantA/settings/public'), { name: 'Salone A', services: [], weeklySchedule: {} });
  });
});

after(async function () {
  await testEnv.cleanup();
});

// ---------------- users: niente enumerazione, niente escalazione ----------------
test('un utente autenticato NON puo elencare la collezione users', async function () {
  const db = testEnv.authenticatedContext(CUSTOMER).firestore();
  await assertFails(getDocs(collection(db, 'users')));
});

test('un utente autenticato puo leggere un singolo profilo (serve alla dashboard)', async function () {
  const db = testEnv.authenticatedContext(CUSTOMER).firestore();
  await assertSucceeds(getDoc(doc(db, 'users', STAFF_A)));
});

test('un utente non puo cambiarsi il ruolo', async function () {
  const db = testEnv.authenticatedContext(CUSTOMER).firestore();
  await assertFails(updateDoc(doc(db, 'users', CUSTOMER), { role: 'barber' }));
});

test('un utente puo aggiornare i propri dati (telefono)', async function () {
  const db = testEnv.authenticatedContext(OTHER).firestore();
  await assertSucceeds(updateDoc(doc(db, 'users', OTHER), { phoneNumber: '+393336667777' }));
});

// ---------------- appointments: isolamento tenant e proprietario ----------------
test('il cliente puo prenotare anche in un altro salone: e il caso normale', async function () {
  const db = testEnv.authenticatedContext(CUSTOMER).firestore();
  await assertSucceeds(setDoc(doc(db, 'salons/tenantB/appointments/legitBooking'), appointment({})));
});

test('il cliente NON puo creare un appuntamento con stato falsificato', async function () {
  const db = testEnv.authenticatedContext(CUSTOMER).firestore();
  await assertFails(setDoc(doc(db, 'salons/tenantB/appointments/hackStatus'), appointment({ status: 'completed' })));
});

test('il cliente NON puo prenotare a nome di un altro utente', async function () {
  const db = testEnv.authenticatedContext(CUSTOMER).firestore();
  await assertFails(setDoc(doc(db, 'salons/tenantA/appointments/hack2'), appointment({ customerId: OTHER })));
});

test('il cliente puo creare il proprio appuntamento', async function () {
  const db = testEnv.authenticatedContext(OTHER).firestore();
  await assertSucceeds(setDoc(doc(db, 'salons/tenantA/appointments/newOk'), appointment({ customerId: OTHER })));
});

test('il cliente NON puo assegnarsi uno staff di un altro salone', async function () {
  const db = testEnv.authenticatedContext(OTHER).firestore();
  await assertFails(setDoc(doc(db, 'salons/tenantA/appointments/hack3'), appointment({ customerId: OTHER, staffId: STAFF_B })));
});

test('il cliente NON puo modificare servizi o importo del proprio appuntamento', async function () {
  const db = testEnv.authenticatedContext(CUSTOMER).firestore();
  await assertFails(updateDoc(doc(db, 'salons/tenantA/appointments/appCur'), { totalAmount: 0 }));
});

test('il cliente puo cancellare il proprio appuntamento', async function () {
  const db = testEnv.authenticatedContext(CUSTOMER).firestore();
  await assertSucceeds(updateDoc(doc(db, 'salons/tenantA/appointments/appCur'), { status: 'cancelled', cancelledAt: now, cancelledBy: 'customer' }));
});

test('il cliente NON puo cancellare l appuntamento di un altro', async function () {
  const db = testEnv.authenticatedContext(CUSTOMER).firestore();
  await assertFails(updateDoc(doc(db, 'salons/tenantA/appointments/appOther'), { status: 'cancelled' }));
});

test('il cliente NON puo eliminare un appuntamento attivo altrui', async function () {
  const db = testEnv.authenticatedContext(CUSTOMER).firestore();
  await assertFails(deleteDoc(doc(db, 'salons/tenantA/appointments/appOther')));
});

test('il cliente puo eliminare il proprio appuntamento cancellato (cleanup)', async function () {
  const db = testEnv.authenticatedContext(CUSTOMER).firestore();
  await assertSucceeds(deleteDoc(doc(db, 'salons/tenantA/appointments/appCancelled')));
});

test('lo staff puo leggere e modificare qualsiasi appuntamento del proprio salone', async function () {
  const db = testEnv.authenticatedContext(STAFF_A).firestore();
  await assertSucceeds(getDoc(doc(db, 'salons/tenantA/appointments/appOther')));
  await assertSucceeds(updateDoc(doc(db, 'salons/tenantA/appointments/appOther'), { totalAmount: 25 }));
});

test('lo staff del salone A NON puo scrivere nel salone B', async function () {
  const db = testEnv.authenticatedContext(STAFF_A).firestore();
  await assertFails(updateDoc(doc(db, 'salons/tenantB/appointments/appB'), { totalAmount: 0 }));
  await assertFails(deleteDoc(doc(db, 'salons/tenantB/appointments/appB')));
});

test('auto-link: il cliente aggancia un appuntamento manuale col proprio telefono', async function () {
  const manual = appointment({ customerId: 'manual_entry', isManual: true, customer: { displayName: 'Cliente', phoneNumber: '+393331112222', email: 'c@a.it' } });
  const manualAltrui = appointment({ customerId: 'manual_entry', isManual: true, customer: { displayName: 'Altro', phoneNumber: '+393339999999', email: 'x@x.it' } });
  await testEnv.withSecurityRulesDisabled(async function (ctx) {
    await setDoc(doc(ctx.firestore(), 'salons/tenantA/appointments/manualLink'), manual);
    await setDoc(doc(ctx.firestore(), 'salons/tenantA/appointments/manualAltrui'), manualAltrui);
  });
  const db = testEnv.authenticatedContext(CUSTOMER).firestore();
  await assertSucceeds(updateDoc(doc(db, 'salons/tenantA/appointments/manualLink'), {
    customerId: CUSTOMER,
    customer: { displayName: 'Cliente', phoneNumber: '+393331112222', email: 'c@a.it' },
    isManual: false,
  }));
});

test('auto-link: il cliente NON puo agganciare l appuntamento manuale di un altro', async function () {
  const db = testEnv.authenticatedContext(CUSTOMER).firestore();
  await assertFails(updateDoc(doc(db, 'salons/tenantA/appointments/manualAltrui'), {
    customerId: CUSTOMER,
    customer: { displayName: 'Cliente', phoneNumber: '+393331112222', email: 'c@a.it' },
    isManual: false,
  }));
});

// ---------------- notifiche, proposte, log, settings ----------------
test('il cliente puo notificare lo staff del proprio salone', async function () {
  const db = testEnv.authenticatedContext(CUSTOMER).firestore();
  await assertSucceeds(addDoc(collection(db, 'salons/tenantA/notifications'), notification({ userId: STAFF_A })));
});

test('il cliente NON puo notificare un utente qualsiasi (anti-spam)', async function () {
  const db = testEnv.authenticatedContext(CUSTOMER).firestore();
  await assertFails(addDoc(collection(db, 'salons/tenantA/notifications'), notification({ userId: 'utente-a-caso' })));
});

test('il cliente NON puo leggere le notifiche dello staff', async function () {
  const db = testEnv.authenticatedContext(CUSTOMER).firestore();
  await assertFails(getDoc(doc(db, 'salons/tenantA/notifications/nStaff')));
});

test('il cliente NON puo creare proposte di cambio orario', async function () {
  const db = testEnv.authenticatedContext(CUSTOMER).firestore();
  await assertFails(addDoc(collection(db, 'salons/tenantA/rescheduleProposals'), { status: 'active' }));
});

test('un log valido viene accettato ma non e leggibile dal client', async function () {
  const db = testEnv.authenticatedContext(CUSTOMER).firestore();
  await assertSucceeds(addDoc(collection(db, 'system_logs'), { type: 'test_error', errorMessage: 'x' }));
  await assertFails(getDoc(doc(db, 'system_logs/none')));
});

test('un anonimo legge settings ma non scrive appuntamenti', async function () {
  const db = testEnv.unauthenticatedContext().firestore();
  await assertSucceeds(getDoc(doc(db, 'salons/tenantA/settings/public')));
  await assertFails(setDoc(doc(db, 'salons/tenantA/appointments/anon1'), appointment({ customerId: 'x' })));
});

test('lo staff scrive le impostazioni del proprio salone', async function () {
  const db = testEnv.authenticatedContext(STAFF_A).firestore();
  await assertSucceeds(setDoc(doc(db, 'salons/tenantA/settings/public'), { name: 'Salone A mod' }, { merge: true }));
});

test('un cliente NON puo scrivere le impostazioni del salone', async function () {
  const db = testEnv.authenticatedContext(CUSTOMER).firestore();
  await assertFails(setDoc(doc(db, 'salons/tenantA/settings/public'), { name: 'hack' }, { merge: true }));
});

// ---------------- busyBlocks (Fase 1b): indice sanificato degli orari occupati ----------------
function busyBlock(overrides) {
  return Object.assign({
    staffId: null,
    start: start,
    end: end,
    nominalMinutes: 30,
    updatedAt: now,
  }, overrides || {});
}

test('il cliente legge i busyBlocks del salone (serve a calcolare gli slot)', async function () {
  const db = testEnv.authenticatedContext(CUSTOMER).firestore();
  await assertSucceeds(getDocs(collection(db, 'salons/tenantA/busyBlocks')));
});

test('un anonimo NON legge i busyBlocks', async function () {
  const db = testEnv.unauthenticatedContext().firestore();
  await assertFails(getDocs(collection(db, 'salons/tenantA/busyBlocks')));
});

test('un anonimo NON crea blocchi di occupazione', async function () {
  const db = testEnv.unauthenticatedContext().firestore();
  await assertFails(setDoc(doc(db, 'salons/tenantA/busyBlocks/anon'), busyBlock({})));
});

test('il cliente crea il blocco del proprio appuntamento', async function () {
  const db = testEnv.authenticatedContext(CUSTOMER).firestore();
  await assertSucceeds(setDoc(doc(db, 'salons/tenantA/busyBlocks/appNuovo'), busyBlock({})));
});

test('il cliente aggiorna il blocco dopo uno spostamento accettato', async function () {
  const db = testEnv.authenticatedContext(CUSTOMER).firestore();
  await assertSucceeds(setDoc(doc(db, 'salons/tenantA/busyBlocks/appNuovo'), busyBlock({
    start: Timestamp.fromDate(new Date('2026-10-01T11:00:00Z')),
    end: Timestamp.fromDate(new Date('2026-10-01T11:30:00Z')),
  })));
});

test('il cliente elimina il blocco quando cancella il proprio appuntamento', async function () {
  const db = testEnv.authenticatedContext(CUSTOMER).firestore();
  await assertSucceeds(deleteDoc(doc(db, 'salons/tenantA/busyBlocks/appNuovo')));
});

test('lo staff crea un blocco con il proprio staffId', async function () {
  const db = testEnv.authenticatedContext(STAFF_A).firestore();
  await assertSucceeds(setDoc(doc(db, 'salons/tenantA/busyBlocks/appStaff'), busyBlock({ staffId: STAFF_A })));
});

test('un blocco con staffId di un altro salone viene rifiutato', async function () {
  const db = testEnv.authenticatedContext(CUSTOMER).firestore();
  await assertFails(setDoc(doc(db, 'salons/tenantA/busyBlocks/hackStaff'), busyBlock({ staffId: STAFF_B })));
});

test('un blocco con orari incoerenti viene rifiutato', async function () {
  const db = testEnv.authenticatedContext(CUSTOMER).firestore();
  await assertFails(setDoc(doc(db, 'salons/tenantA/busyBlocks/hackTimes'), busyBlock({ start: end, end: start })));
});

test('un blocco senza orari viene rifiutato', async function () {
  const db = testEnv.authenticatedContext(CUSTOMER).firestore();
  await assertFails(setDoc(doc(db, 'salons/tenantA/busyBlocks/incompleto'), { staffId: null, nominalMinutes: 30 }));
});

// ---------------- blacklist: blocco prenotazioni per telefono / uid ----------------
async function seedDocs(fn) {
  await testEnv.withSecurityRulesDisabled(async function (ctx) { await fn(ctx.firestore()); });
}

async function seedUser(uid, extra) {
  await seedDocs(function (db) {
    return setDoc(doc(db, 'users/' + uid), Object.assign({ uid: uid, email: uid + '@t.it', role: 'customer', displayName: uid }, extra || {}));
  });
}

async function blockPhone(key, tenant) {
  await seedDocs(function (db) {
    return setDoc(doc(db, 'salons/' + (tenant || 'tenantA') + '/blacklist/' + key), { phone: key, createdAt: now });
  });
}

test('blacklist: un cliente il cui telefono e bloccato NON puo prenotare (anche con formato diverso)', async function () {
  await seedUser('bl-1', { phoneNumber: '+39 333 777 0001' });
  await blockPhone('3337770001');
  const db = testEnv.authenticatedContext('bl-1').firestore();
  await assertFails(setDoc(doc(db, 'salons/tenantA/appointments/bl-app-1'), appointment({ customerId: 'bl-1' })));
});

test('blacklist: un NUOVO account con lo stesso numero (email diversa) resta bloccato', async function () {
  await seedUser('bl-2', { phoneNumber: '393337770001', email: 'nuova-email@t.it' });
  const db = testEnv.authenticatedContext('bl-2').firestore();
  await assertFails(setDoc(doc(db, 'salons/tenantA/appointments/bl-app-2'), appointment({ customerId: 'bl-2' })));
});

test('blacklist: il blocco per uid regge anche se il numero viene cambiato', async function () {
  await seedUser('bl-3', { phoneNumber: '+393339990000' });
  await seedDocs(function (db) { return setDoc(doc(db, 'salons/tenantA/blockedUids/bl-3'), { createdAt: now }); });
  const db = testEnv.authenticatedContext('bl-3').firestore();
  await assertFails(setDoc(doc(db, 'salons/tenantA/appointments/bl-app-3'), appointment({ customerId: 'bl-3' })));
});

test('blacklist: prenotare "per un amico" con il numero bloccato e negato', async function () {
  await seedUser('bl-4', { phoneNumber: '+393338880000' });
  const db = testEnv.authenticatedContext('bl-4').firestore();
  const perAmico = appointment({ customerId: 'bl-4', isForFriend: true, friendDetails: { firstName: 'A', lastName: 'B', phone: '3337770001', email: 'x@x.it' } });
  await assertFails(setDoc(doc(db, 'salons/tenantA/appointments/bl-app-4'), perAmico));
  const amicoPulito = appointment({ customerId: 'bl-4', isForFriend: true, friendDetails: { firstName: 'A', lastName: 'B', phone: '3336660000', email: 'x@x.it' } });
  await assertSucceeds(setDoc(doc(db, 'salons/tenantA/appointments/bl-app-4b'), amicoPulito));
});

test('blacklist: i clienti normali NON sono toccati (con telefono, senza telefono, senza profilo)', async function () {
  await seedUser('ok-1', { phoneNumber: '+393335550001' });
  await seedUser('ok-2', {});
  const db1 = testEnv.authenticatedContext('ok-1').firestore();
  const db2 = testEnv.authenticatedContext('ok-2').firestore();
  const db3 = testEnv.authenticatedContext('ok-3-senza-profilo').firestore();
  await assertSucceeds(setDoc(doc(db1, 'salons/tenantA/appointments/ok-app-1'), appointment({ customerId: 'ok-1' })));
  await assertSucceeds(setDoc(doc(db2, 'salons/tenantA/appointments/ok-app-2'), appointment({ customerId: 'ok-2' })));
  await assertSucceeds(setDoc(doc(db3, 'salons/tenantA/appointments/ok-app-3'), appointment({ customerId: 'ok-3-senza-profilo' })));
});

test('blacklist: il blocco vale solo nel salone in cui e stato fatto', async function () {
  await seedUser('bl-5', { phoneNumber: '+393337770001' });
  const db = testEnv.authenticatedContext('bl-5').firestore();
  await assertFails(setDoc(doc(db, 'salons/tenantA/appointments/bl-app-5'), appointment({ customerId: 'bl-5' })));
  await assertSucceeds(setDoc(doc(db, 'salons/tenantB/appointments/bl-app-5'), appointment({ customerId: 'bl-5' })));
});

test('blacklist: un cliente bloccato puo cancellare ma NON riattivare un appuntamento', async function () {
  await seedUser('bl-6', { phoneNumber: '+393337770001' });
  await seedDocs(async function (db) {
    await setDoc(doc(db, 'salons/tenantA/appointments/bl-act'), appointment({ customerId: 'bl-6' }));
    await setDoc(doc(db, 'salons/tenantA/appointments/bl-canc'), appointment({ customerId: 'bl-6', status: 'cancelled' }));
  });
  const db = testEnv.authenticatedContext('bl-6').firestore();
  await assertSucceeds(updateDoc(doc(db, 'salons/tenantA/appointments/bl-act'), { status: 'cancelled', cancelledAt: now, cancelledBy: 'customer' }));
  await assertFails(updateDoc(doc(db, 'salons/tenantA/appointments/bl-canc'), { status: 'booked' }));
});

test('blacklist: lo staff puo inserire a mano un appuntamento anche per un numero bloccato (decide il titolare)', async function () {
  const db = testEnv.authenticatedContext(STAFF_A).firestore();
  await assertSucceeds(setDoc(doc(db, 'salons/tenantA/appointments/bl-manual'), appointment({ customerId: 'manual_entry', isManual: true, customer: { displayName: 'X', phoneNumber: '+393337770001' } })));
});

test('blacklist: lo staff gestisce blacklist e blockedUids, i clienti NON li leggono ne li scrivono', async function () {
  const staff = testEnv.authenticatedContext(STAFF_A).firestore();
  await assertSucceeds(setDoc(doc(staff, 'salons/tenantA/blacklist/3330001111'), { phone: '3330001111', createdAt: now }));
  await assertSucceeds(getDoc(doc(staff, 'salons/tenantA/blacklist/3330001111')));
  await assertSucceeds(setDoc(doc(staff, 'salons/tenantA/blockedUids/u-x'), { createdAt: now }));
  await assertSucceeds(getDocs(collection(staff, 'salons/tenantA/blacklist')));
  await assertSucceeds(deleteDoc(doc(staff, 'salons/tenantA/blacklist/3330001111')));

  const cliente = testEnv.authenticatedContext(CUSTOMER).firestore();
  await assertFails(getDoc(doc(cliente, 'salons/tenantA/blacklist/3337770001')));
  await assertFails(getDocs(collection(cliente, 'salons/tenantA/blacklist')));
  await assertFails(setDoc(doc(cliente, 'salons/tenantA/blacklist/3330009999'), { phone: '3330009999' }));
  await assertFails(getDoc(doc(cliente, 'salons/tenantA/blockedUids/u-x')));
  await assertFails(setDoc(doc(cliente, 'salons/tenantA/blockedUids/' + CUSTOMER), { createdAt: now }));

  const altroSalone = testEnv.authenticatedContext(STAFF_B).firestore();
  await assertFails(setDoc(doc(altroSalone, 'salons/tenantA/blacklist/3330002222'), { phone: '3330002222' }));
});
