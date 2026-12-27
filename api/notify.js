// api/notify.js - إرسال الإشعارات
//   new_order -> إشعار لكل المندوبين
//   status    -> إشعار للعميل صاحب الطلب
const webpush = require('web-push');

const FB = (process.env.FIREBASE_URL || 'https://alam-taha-default-rtdb.firebaseio.com').replace(/\/$/, '');
const AUTH = process.env.FIREBASE_SECRET ? `?auth=${process.env.FIREBASE_SECRET}` : '';

function cors(res) {
  res.setHeader('Access-Control-Allow-Origin', '*');
  res.setHeader('Access-Control-Allow-Methods', 'POST, OPTIONS');
  res.setHeader('Access-Control-Allow-Headers', 'Content-Type');
}

async function fb(path, options) {
  const r = await fetch(`${FB}/${path}.json${AUTH}`, options);
  if (!r.ok) throw new Error(`firebase ${r.status} on ${path.split('/')[0]}`);
  return r.json();
}
const fbGet = (path) => fb(path);
const fbPatch = (path, data) => fb(path, { method: 'PATCH', body: JSON.stringify(data) });
const fbDelete = (path) => fb(path, { method: 'DELETE' });

async function sendAll(targets, payload) {
  const text = JSON.stringify(payload);
  let sent = 0;
  await Promise.allSettled(
    targets.map(async (t) => {
      try {
        await webpush.sendNotification(t.sub, text, { TTL: 3600, urgency: 'high' });
        sent++;
      } catch (e) {
        console.error('push failed:', e.statusCode, e.body || e.message);
        if (e.statusCode === 404 || e.statusCode === 410) await fbDelete(t.path);
      }
    })
  );
  console.log(`push result: targets=${targets.length} sent=${sent}`);
  return sent;
}

const STATUS_MESSAGES = {
  preparing: (o) => ({ title: '👨‍🍳 طلبك قيد التحضير', body: `وصال يجهّز طلبك رقم #${o.id} الآن` }),
  on_the_way: (o) => ({ title: '🛵 طلبك في الطريق', body: o.driverName ? `المندوب ${o.driverName} في طريقه إليك` : 'المندوب في طريقه إليك' }),
  arrived: () => ({ title: '📍 المندوب وصل', body: 'المندوب وصل إلى موقعك، تفضّل باستلام طلبك' }),
  delivered: () => ({ title: '✅ تم التوصيل', body: 'شكراً لتسوقك من وصال' })
};

module.exports = async (req, res) => {
  cors(res);
  if (req.method === 'OPTIONS') return res.status(204).end();
  if (req.method !== 'POST') return res.status(405).json({ error: 'Method not allowed' });

  try {
    webpush.setVapidDetails(
      process.env.VAPID_SUBJECT || 'mailto:admin@example.com',
      process.env.VAPID_PUBLIC_KEY || '',
      process.env.VAPID_PRIVATE_KEY || ''
    );

    let body = req.body;
    if (typeof body === 'string') body = JSON.parse(body);
    body = body || {};

    const type = body.type;
    const orderId = String(body.orderId || '');
    if (!/^\d{5,20}$/.test(orderId)) return res.status(400).json({ error: 'bad orderId' });
    if (!['new_order', 'status'].includes(type)) return res.status(400).json({ error: 'bad type' });
    console.log('notify:', type, orderId);

    const order = await fbGet(`orders/${orderId}`);
    if (!order) {
      console.error('order not found', orderId);
      return res.status(404).json({ error: 'order not found' });
    }

    const state = (await fbGet(`push_state/${orderId}`)) || {};

    // ----- طلب جديد -> المندوبين -----
    if (type === 'new_order') {
      if (order.status !== 'pending' || state.newSent) {
        console.log('skipped: status', order.status, 'newSent', state.newSent);
        return res.status(200).json({ ok: true, skipped: true });
      }

      const agents = (await fbGet('agents')) || {};
      const tree = (await fbGet('push_subs/driver')) || {};
      const drivers = [];
      for (const phone of Object.keys(tree)) {
        if (agents[phone.replace(/^agent-/, '')] !== true) continue;
        for (const hash of Object.keys(tree[phone])) {
          drivers.push({ path: `push_subs/driver/${phone}/${hash}`, sub: tree[phone][hash] });
        }
      }
      console.log('driver subscriptions:', Object.keys(tree).length, 'allowed:', drivers.length);

      const sent = await sendAll(drivers, {
        title: `🔔 طلب جديد #${order.id}`,
        body: `${order.customerName || 'عميل'} • ${order.total || 0} ريال`,
        orderId: order.id,
        tag: `new-${order.id}`,
        url: './'
      });
      if (sent) await fbPatch(`push_state/${orderId}`, { newSent: true });
      return res.status(200).json({ ok: true, sent });
    }

    // ----- تغيّر الحالة -> العميل -----
    const status = order.status;
    const build = STATUS_MESSAGES[status];
    const phone = String(order.customerPhone || '').replace(/\D/g, '');
    if (!build || state.lastStatus === status || !phone) {
      console.log('skipped: status', status, 'last', state.lastStatus, 'hasPhone', !!phone);
      return res.status(200).json({ ok: true, skipped: true });
    }

    const tree = (await fbGet(`push_subs/customer/${phone}`)) || {};
    const targets = Object.keys(tree).map((hash) => ({ path: `push_subs/customer/${phone}/${hash}`, sub: tree[hash] }));

    const msg = build(order);
    const sent = await sendAll(targets, {
      title: msg.title,
      body: msg.body,
      orderId: order.id,
      tag: `order-${order.id}`,
      url: './'
    });
    if (sent) await fbPatch(`push_state/${orderId}`, { lastStatus: status });
    return res.status(200).json({ ok: true, sent });
  } catch (e) {
    console.error('notify error:', e.message);
    return res.status(500).json({ error: e.message });
  }
};
