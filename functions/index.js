const { onCall, HttpsError } = require('firebase-functions/v2/https');
const { defineSecret, defineString } = require('firebase-functions/params');
const { initializeApp } = require('firebase-admin/app');
const { getFirestore } = require('firebase-admin/firestore');
const { Configuration, PlaidApi, PlaidEnvironments, Products, CountryCode } = require('plaid/legacy');

initializeApp();
const db = getFirestore();

const PLAID_CLIENT_ID = defineSecret('PLAID_CLIENT_ID');
const PLAID_SECRET = defineSecret('PLAID_SECRET');
const PLAID_ENV = defineString('PLAID_ENV', { default: 'sandbox' });
const PLAID_REDIRECT_URI = defineString('PLAID_REDIRECT_URI', { default: '' });

const opts = { secrets: [PLAID_CLIENT_ID, PLAID_SECRET], cors: true };

let client;
function plaid() {
  if (!client) {
    client = new PlaidApi(new Configuration({
      basePath: PlaidEnvironments[PLAID_ENV.value()] || PlaidEnvironments.sandbox,
      baseOptions: { headers: { 'PLAID-CLIENT-ID': PLAID_CLIENT_ID.value(), 'PLAID-SECRET': PLAID_SECRET.value() } },
    }));
  }
  return client;
}

async function requireMember(req) {
  if (!req.auth) throw new HttpsError('unauthenticated', 'Sign in first.');
  const spaceId = String((req.data && req.data.spaceId) || '');
  if (!/^[\w-]{1,80}$/.test(spaceId)) throw new HttpsError('invalid-argument', 'Missing budget.');
  const snap = await db.doc(`spaces/${spaceId}`).get();
  if (!snap.exists || !(snap.data().memberUids || []).includes(req.auth.uid)) {
    throw new HttpsError('permission-denied', 'You are not a member of this budget.');
  }
  return { spaceId, uid: req.auth.uid };
}

function plaidError(e) {
  const d = e.response && e.response.data;
  console.error(d || e);
  if (e instanceof HttpsError) return e;
  return new HttpsError('internal', (d && (d.display_message || d.error_message)) || 'The bank connection failed. Please try again.');
}

const txId = plaidId => 'plaid_' + String(plaidId).replace(/[^\w-]/g, '');
const INCOME_CATS = ['salary', 'freelance', 'investment', 'gift', 'bonus', 'other_i'];
const SKIP = ['TRANSFER_IN', 'TRANSFER_OUT', 'LOAN_PAYMENTS'];

function category(t, income) {
  const pfc = t.personal_finance_category || {};
  const p = pfc.primary || '', d = pfc.detailed || '';
  let c;
  if (p === 'INCOME') c = d.includes('WAGES') ? 'salary' : (d.includes('DIVIDENDS') || d.includes('INTEREST')) ? 'investment' : 'other_i';
  else if (d === 'FOOD_AND_DRINK_GROCERIES') c = 'groceries';
  else if (d === 'RENT_AND_UTILITIES_RENT') c = 'housing';
  else c = {
    FOOD_AND_DRINK: 'food', TRANSPORTATION: 'transport', RENT_AND_UTILITIES: 'utilities',
    GENERAL_MERCHANDISE: 'shopping', HOME_IMPROVEMENT: 'housing', ENTERTAINMENT: 'entertainment',
    MEDICAL: 'health', PERSONAL_CARE: 'health', TRAVEL: 'travel', GENERAL_SERVICES: 'other_e',
    GOVERNMENT_AND_NON_PROFIT: 'gifts',
  }[p] || 'other_e';
  if (income && !INCOME_CATS.includes(c)) return 'other_i';
  if (!income && INCOME_CATS.includes(c)) return 'other_e';
  return c;
}

function toTx(t, memberId, accounts) {
  const income = t.amount < 0; // Plaid: positive = money out
  const acct = accounts.find(a => a.id === t.account_id);
  return {
    id: txId(t.transaction_id),
    desc: String(t.merchant_name || t.name || 'Transaction').slice(0, 80),
    amount: Math.round(Math.abs(t.amount) * 100) / 100,
    date: t.date,
    type: income ? 'income' : 'expense',
    cat: category(t, income),
    note: acct ? `${acct.name}${acct.mask ? ' ··' + acct.mask : ''}`.slice(0, 100) : '',
    memberId,
    createdAt: Date.now(),
    source: 'plaid',
    pending: !!t.pending,
  };
}

exports.plaidCreateLinkToken = onCall(opts, async req => {
  const { uid } = await requireMember(req);
  const redirect = PLAID_REDIRECT_URI.value();
  try {
    const res = await plaid().linkTokenCreate({
      user: { client_user_id: uid },
      client_name: 'FinanceFlow',
      products: [Products.Transactions],
      country_codes: [CountryCode.Us],
      language: 'en',
      transactions: { days_requested: 730 },
      ...(redirect ? { redirect_uri: redirect } : {}),
    });
    return { linkToken: res.data.link_token };
  } catch (e) { throw plaidError(e); }
});

exports.plaidExchange = onCall(opts, async req => {
  const { spaceId, uid } = await requireMember(req);
  const publicToken = String(req.data.publicToken || '');
  if (!publicToken) throw new HttpsError('invalid-argument', 'Missing token.');
  try {
    const { access_token, item_id } = (await plaid().itemPublicTokenExchange({ public_token: publicToken })).data;
    const accounts = (await plaid().accountsGet({ access_token })).data.accounts
      .map(a => ({ id: a.account_id, name: a.name, mask: a.mask || '', type: a.subtype || a.type || '' }));
    // Access tokens live in a top-level collection that the website can never read (see firestore.rules).
    await db.doc(`plaidItems/${item_id}`).set({ accessToken: access_token, spaceId, uid, cursor: null, createdAt: Date.now() });
    await db.doc(`spaces/${spaceId}/connections/${item_id}`).set({
      institution: String(req.data.institution || 'Bank').slice(0, 60),
      accounts, addedBy: uid, createdAt: Date.now(), lastSync: 0,
    });
    return { itemId: item_id };
  } catch (e) { throw plaidError(e); }
});

exports.plaidSync = onCall({ ...opts, timeoutSeconds: 300 }, async req => {
  const { spaceId } = await requireMember(req);
  const items = await db.collection('plaidItems').where('spaceId', '==', spaceId).get();
  const col = db.collection(`spaces/${spaceId}/transactions`);
  let added = 0, modified = 0, removed = 0;

  for (const item of items.docs) {
    const { accessToken, uid } = item.data();
    let cursor = item.data().cursor || undefined;
    const connRef = db.doc(`spaces/${spaceId}/connections/${item.id}`);
    const conn = await connRef.get();
    const accounts = conn.exists ? conn.data().accounts || [] : [];
    const add = [], mod = [], rem = [];
    try {
      let more = true;
      while (more) {
        const r = (await plaid().transactionsSync({ access_token: accessToken, cursor, count: 500 })).data;
        add.push(...r.added); mod.push(...r.modified); rem.push(...r.removed);
        more = r.has_more; cursor = r.next_cursor;
      }
    } catch (e) { throw plaidError(e); }

    const ups = [...add, ...mod]
      .filter(t => !SKIP.includes((t.personal_finance_category || {}).primary))
      .map(t => toTx(t, uid, accounts));
    for (let i = 0; i < ups.length; i += 400) {
      const chunk = ups.slice(i, i + 400);
      const refs = chunk.map(t => col.doc(t.id));
      const snaps = await db.getAll(...refs);
      const batch = db.batch();
      chunk.forEach((t, j) => {
        // Keep any category, description or person the family changed by hand.
        if (snaps[j].exists) { batch.set(refs[j], { amount: t.amount, date: t.date, pending: t.pending }, { merge: true }); modified++; }
        else { batch.set(refs[j], t); added++; }
      });
      await batch.commit();
    }
    for (let i = 0; i < rem.length; i += 400) {
      const batch = db.batch();
      const chunk = rem.slice(i, i + 400);
      chunk.forEach(t => batch.delete(col.doc(txId(t.transaction_id))));
      removed += chunk.length;
      await batch.commit();
    }
    await item.ref.update({ cursor: cursor || null });
    if (conn.exists) await connRef.set({ lastSync: Date.now() }, { merge: true });
  }
  return { added, modified, removed };
});

exports.plaidRemove = onCall(opts, async req => {
  const { spaceId } = await requireMember(req);
  const itemId = String(req.data.itemId || '');
  if (!/^[\w-]{1,100}$/.test(itemId)) throw new HttpsError('invalid-argument', 'Missing connection.');
  const item = await db.doc(`plaidItems/${itemId}`).get();
  if (!item.exists || item.data().spaceId !== spaceId) throw new HttpsError('not-found', 'Connection not found.');
  try { await plaid().itemRemove({ access_token: item.data().accessToken }); }
  catch (e) { console.warn((e.response && e.response.data) || e); }
  await item.ref.delete();
  await db.doc(`spaces/${spaceId}/connections/${itemId}`).delete();
  return { ok: true };
});
