// api/subscribe.js — يعطي المفتاح العام ويحفظ اشتراك الإشعارات
const crypto = require('crypto');
const FB = (process.env.FIREBASE_URL || 'https://alam-taha-default-rtdb.firebaseio.com').replace(/\/$/, '');
const AUTH = process.env.FIREBASE_SECRET ? `?auth=${process.env.FIREBASE_SECRET}` : '';

module.exports = async (req, res) => {
  if (req.method === 'GET') {
    const publicKey = process.env.VAPID_PUBLIC_KEY;
    if (!publicKey) return res.status(500).json({ error: 'VAPID_PUBLIC_KEY is not set' });
    return res.status(200).json({ publicKey });
  }
  if (req.method !== 'POST') return res.status(405).json({ error: 'Method not allowed' });

  try {
    const { role, phone, subscription } = req.body || {};
    if (!['driver', 'customer'].includes(role) || !/^[\w-]{5,60}$/.test(String(phone)) || !subscription || !subscription.endpoint) {
      return res.status(400).json({ error: 'Missing or bad fields' });
    }
    const hash = crypto.createHash('sha256').update(subscription.endpoint).digest('hex').slice(0, 32);
    const r = await fetch(`${FB}/push_subs/${role}/${phone}/${hash}.json${AUTH}`, { method: 'PUT', body: JSON.stringify(subscription) });
    if (!r.ok) throw new Error('save failed ' + r.status);
    return res.status(200).json({ success: true });
  } catch (e) {
    console.error('subscribe error:', e);
    return res.status(500).json({ error: 'Internal server error' });
  }
};
