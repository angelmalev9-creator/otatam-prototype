const db = require('./db');

const ALLOWED = new Set([
  'landing_view', 'pricing_view', 'planner_start', 'trip_generated', 'trip_generate_failed', 'trip_saved', 'trip_shared',
  'shared_view', 'ai_edit', 'signup', 'login', 'checkout_started', 'checkout_success', 'upgrade_prompt', 'export',
  'referral_signup', 'optimize_route', 'place_added', 'language_switch', 'paywall_view', 'pro_interest', 'trial_started', 'photo_swap'
]);

async function track(name, { user = null, anon = null, props = null } = {}) {
  if (!ALLOWED.has(name) || !db.hasDb()) return;
  try {
    await db.q(`insert into events(user_id,anon,name,props) values($1,$2,$3,$4)`, [user ? user.id : null, anon ? String(anon).slice(0, 40) : null, name, props ? JSON.stringify(props).slice(0, 2000) : null]);
  } catch {}
}

module.exports = { track, ALLOWED };
