// Vercel AI Gateway (OpenAI-compatible). On Vercel the project's OIDC token authenticates; no API key needed.
const GATEWAY = 'https://ai-gateway.vercel.sh/v1/chat/completions';
const MODEL = process.env.OTATAM_AI_MODEL || 'anthropic/claude-haiku-5.5';
const PRO_MODEL = process.env.OTATAM_AI_PRO_MODEL || MODEL;
// Tried in order when a model is not available to the team (e.g. AI Gateway free tier). The first that works is remembered.
const CHAIN = [...new Set([MODEL, 'anthropic/claude-haiku-5.5', 'google/gemini-2.5-flash', 'google/gemini-3-flash', 'openai/gpt-5-mini', 'google/gemini-2.5-flash-lite', 'deepseek/deepseek-v4-flash', 'alibaba/qwen3.7-flash'])];
let workingModel = null;
const unavailable = new Set();

function credential(req) {
  return process.env.AI_GATEWAY_API_KEY || (req && req.headers['x-vercel-oidc-token']) || process.env.VERCEL_OIDC_TOKEN || '';
}

function parseJSON(text) {
  if (!text) throw new Error('Empty AI response');
  let t = String(text).trim().replace(/^```(?:json)?/i, '').replace(/```$/, '').trim();
  try { return JSON.parse(t); } catch {}
  const a = t.indexOf('{'), b = t.lastIndexOf('}');
  if (a >= 0 && b > a) { try { return JSON.parse(t.slice(a, b + 1)); } catch {} }
  throw new Error('AI returned invalid JSON');
}

async function chatJSON(req, { system, user, schema, name = 'result', maxTokens = 6000, temperature = 0.4, timeout = 50000, model }) {
  const key = credential(req);
  if (!key) throw Object.assign(new Error('AI is not available in this environment'), { code: 'NO_AI' });
  const payload = {
    model: model || MODEL,
    temperature,
    max_tokens: maxTokens,
    reasoning: { enabled: false },
    messages: [{ role: 'system', content: system }, { role: 'user', content: user }]
  };
  const attempt = async withSchema => {
    const ctl = new AbortController(), timer = setTimeout(() => ctl.abort(), timeout);
    try {
      const body = withSchema && schema ? { ...payload, response_format: { type: 'json_schema', json_schema: { name, schema } } } : payload;
      const r = await fetch(GATEWAY, { method: 'POST', signal: ctl.signal, headers: { authorization: 'Bearer ' + key, 'content-type': 'application/json' }, body: JSON.stringify(body) });
      const txt = await r.text();
      if (!r.ok) throw Object.assign(new Error(`AI gateway ${r.status}: ${txt.slice(0, 240)}`), { status: r.status });
      const d = JSON.parse(txt);
      const ch = d.choices?.[0] || {};
      if (ch.finish_reason === 'length') console.error('[ai] output truncated', payload.model, d.usage ? JSON.stringify(d.usage) : '');
      return parseJSON(ch.message?.content);
    } finally { clearTimeout(timer); }
  };
  const run = async () => {
    try { return await attempt(true); }
    catch (e) {
      if (e.status === 400 || /invalid JSON|Empty AI/.test(e.message)) { delete payload.reasoning; payload.max_tokens = Math.min(32000, payload.max_tokens * 2); return attempt(false); }
      throw e;
    }
  };
  const order = [...new Set([model || workingModel || MODEL, ...(workingModel ? [workingModel] : []), ...CHAIN])].filter(m => !unavailable.has(m));
  let lastErr;
  for (const m of order) {
    payload.model = m;
    payload.reasoning = { enabled: false };
    try { const out = await run(); if (workingModel !== m) console.log('[ai] using model', m); workingModel = m; return out; }
    catch (e) {
      lastErr = e;
      if ((e.status === 403 || e.status === 404) && /free tier|not have access|not found|not supported|does not exist/i.test(e.message)) { unavailable.add(m); continue; }
      throw e;
    }
  }
  throw lastErr || new Error('No AI model available');
}

const KINDS = ['sight', 'museum', 'food', 'cafe', 'park', 'viewpoint', 'nightlife', 'shopping', 'experience', 'beach', 'nature', 'neighbourhood'];
const SLOTS = ['morning', 'lunch', 'afternoon', 'evening'];
const ROLES = ['visit', 'breakfast', 'lunch', 'coffee', 'shopping', 'sunset', 'dinner', 'evening'];

const stopSchema = {
  type: 'object',
  additionalProperties: false,
  required: ['name', 'wiki', 'q', 'lat', 'lon', 'kind', 'role', 'romantic', 'slot', 'minutes', 'why', 'tip', 'book'],
  properties: {
    name: { type: 'string' },
    wiki: { type: ['string', 'null'] },
    q: { type: 'string' },
    lat: { type: 'number' },
    lon: { type: 'number' },
    kind: { type: 'string', enum: KINDS },
    role: { type: 'string', enum: ROLES },
    romantic: { type: 'boolean' },
    slot: { type: 'string', enum: SLOTS },
    minutes: { type: 'integer' },
    why: { type: 'string' },
    tip: { type: 'string' },
    book: { type: 'boolean' }
  }
};

const planSchema = {
  type: 'object',
  additionalProperties: false,
  required: ['title', 'summary', 'tips', 'days'],
  properties: {
    title: { type: 'string' },
    summary: { type: 'string' },
    tips: { type: 'array', items: { type: 'string' } },
    days: {
      type: 'array',
      items: {
        type: 'object', additionalProperties: false,
        required: ['title', 'area', 'stops'],
        properties: { title: { type: 'string' }, area: { type: 'string' }, stops: { type: 'array', items: stopSchema } }
      }
    }
  }
};

const editStop = {
  type: 'object',
  additionalProperties: false,
  required: ['keep', 'name', 'wiki', 'q', 'lat', 'lon', 'kind', 'role', 'romantic', 'slot', 'minutes', 'why', 'tip', 'book'],
  properties: { keep: { type: ['string', 'null'] }, ...stopSchema.properties }
};

const editSchema = {
  type: 'object',
  additionalProperties: false,
  required: ['reply', 'changed', 'days'],
  properties: {
    reply: { type: 'string' },
    changed: { type: 'boolean' },
    days: {
      type: 'array',
      items: {
        type: 'object', additionalProperties: false,
        required: ['title', 'area', 'stops'],
        properties: { title: { type: 'string' }, area: { type: 'string' }, stops: { type: 'array', items: editStop } }
      }
    }
  }
};

const LANG_NAME = { en: 'English', bg: 'Bulgarian' };

const RULES = `Hard rules:
- Use ONLY real places that exist today and that you are highly confident about. Never invent places. Prefer places that have an English Wikipedia article and put its exact title in "wiki" (otherwise null). For restaurants, cafés, markets and bars choose long-established, well-known venues.
- "q" is a geocoding query in Latin script: the place name plus the city in English, e.g. "Time Out Market Lisboa, Lisbon" — never in Cyrillic.
- "wiki" must be the exact title of the ENGLISH Wikipedia article (in English), even when writing in another language.
- Give an accurate latitude/longitude for every stop.
- Group each day geographically so stops are walkable or one short ride apart, ordered as a sensible walking route; name the area in "area".
- Reflect the traveller's interests strongly. No generic filler: no universities, government buildings, sports federations, hotels, or whole districts as stops unless the traveller asked.
- Never state prices, ticket costs or opening hours. "book" = true only when the place usually needs advance tickets or reservations.
- "why" (max 22 words) says why this stop suits THIS traveller. "tip" (max 22 words) is one concrete, practical insider tip (best time, what to see, the dish to order, what to buy, how to avoid queues) — never a price or opening hour.
- "role" says what the stop is in the day: visit (sightseeing), breakfast, lunch, coffee (coffee, pastry or dessert break), shopping (market, souvenir, craft or local food shop), sunset (a place to watch the sunset or the evening light), dinner, evening (live music, a bar, a show or a night walk). "romantic" = true for places that are especially lovely for a couple.
- Respect the calendar given with the request. Never put a museum, market, shop or attraction on a day it is shut: its weekly closing day (many museums close on Mondays) or a public holiday. Never use the same restaurant, café or bar twice. Time the sunset stop for that day's sunset: in winter that is mid-afternoon, so plan fewer stops before it rather than arrive after dark. Attractions that only run in the evening (fountain or light shows, night views) go in the evening.
- Day trips outside the city are fine for longer stays if they are classic and reachable.
- All human-readable text (title, summary, tips, day titles, area, why, tip, reply) must be in the requested language. Keep "name" in its common English or official local form in Latin script (e.g. "Charles Bridge", not a translation).`;

const PARTY_NOTE = {
  couple: 'A couple: every day include at least one romantic moment (a sunset viewpoint, a garden or riverside walk, a wine bar or a special dinner) with romantic=true, and pick atmospheric restaurants.',
  family: 'A family with children: kid-friendly sights, short walks, playgrounds or parks, restaurants that welcome children, no late nights; skip "evening" stops.',
  friends: 'Friends: lively food spots, markets, rooftop or local bars and one "evening" stop most days.',
  solo: 'A solo traveller: easy-to-join experiences, food markets and counters, safe and lively areas in the evening.'
};

function planPrompt(p) {
  const per = { relaxed: 3, balanced: 4, fast: 5 }[p.pace] || 4;
  const shops = Math.max(1, Math.ceil(p.days / 2));
  const party = PARTY_NOTE[p.party] || '';
  const system = `You are OTATAM's senior local trip planner and tour operator. You build complete days, the way a great local guide plans a trip for a client: what to see, where to eat, where to have coffee, where to watch the sunset, where to shop and what to do in the evening.\n${RULES}
Day structure (stops in time order):
- ${per} sightseeing stops (role "visit") per day, grouped by area as a walking route (${p.pace} pace).
- Lunch (role "lunch", slot "lunch") and dinner (role "dinner", slot "evening") EVERY day, at named, real, well-reviewed local restaurants close to that part of the route. No chains or tourist traps. The "tip" names the dish to order.
- One coffee, pastry or dessert break (role "coffee") most days at a known local café, bakery or pastry shop on the route.
- A sunset or evening-light spot (role "sunset", slot "evening") on most days, placed before dinner.
- ${p.party === 'family' ? 'No late evening stops.' : 'An evening stop (role "evening") on some days if it suits the travellers.'}
- At least ${shops} shopping stop(s) across the trip (role "shopping"): a local market, a souvenir or craft shop, or a shop for local food and drink. The "tip" says what to buy there.
- Restaurants, cafés and shops must be long-established, well-known places you are confident still exist; prefer ones with an English Wikipedia article or a strong reputation.
${party ? '- ' + party + '\n' : ''}Return only JSON that matches the schema.`;
  const user = [
    `Destination: ${p.dest.searchName && p.dest.searchName !== p.dest.name ? `${p.dest.searchName} (${p.dest.name})` : p.dest.name}${p.dest.admin ? ', ' + p.dest.admin : ''}${p.dest.country ? ', ' + p.dest.country : ''} (${p.dest.lat.toFixed(4)}, ${p.dest.lon.toFixed(4)}). Plan only around these coordinates, even if the name is also the name of a country or a better-known city elsewhere.`,
    `Days: ${p.days}${p.startDate ? `, starting ${p.startDate}` : ''}`,
    p.calendar && p.calendar.length ? `Calendar:\n${p.calendar.map(l => '- ' + l).join('\n')}` : '',
    `Who: ${p.travellers} traveller(s)${p.party ? ` — ${p.party}` : ''}`,
    `Pace: ${p.pace}`,
    `Budget style: ${{ save: 'save money — favour free sights and casual food', value: 'best value', comfort: 'comfort — happy to spend on great experiences' }[p.style] || 'best value'}`,
    `Interests: ${(p.interests || []).join(', ') || 'a balanced mix'}`,
    p.weatherNote ? `Weather: ${p.weatherNote}` : '',
    p.notes ? `Traveller's own words: """${String(p.notes).slice(0, 600)}"""` : '',
    `Language for all text: ${LANG_NAME[p.lang] || 'English'}`,
    `Also write a short evocative trip "title" (max 6 words), a 2-sentence "summary", and 3 practical "tips" for this destination.`
  ].filter(Boolean).join('\n');
  return { system, user };
}

function editPrompt({ trip, instruction, lang, calendar = [], stopInfo = () => '' }) {
  const lines = (trip.days || []).map((d, i) => `Day ${i + 1}: title="${d.title}" area="${d.area || ''}"\n` + (d.stops || []).map(s => { const x = stopInfo(s, i); return `  [${s.id}] ${s.name} · ${s.kind} · ${s.role || 'visit'} · ${s.slot || ''} · ${s.minutes || 60}min${x ? ' · ' + x : ''}`; }).join('\n')).join('\n');
  const system = `You are OTATAM's trip-planning assistant editing an existing itinerary at the traveller's request.\n${RULES}\nEditing rules:
- Return the COMPLETE updated itinerary in "days", with the same number of days unless the traveller asks otherwise.
- To keep an existing stop, set "keep" to its id in brackets (e.g. "s_ab12") and copy its name; the other fields of kept stops may be rough.
- For a NEW stop set "keep" to null and fill every field accurately.
- Change only what the request needs; keep everything else as it is.
- "reply" briefly tells the traveller what you changed (max 45 words), in the requested language. If the request is unrelated to the trip, set "changed" to false, explain briefly, and return the days unchanged.
Return only JSON that matches the schema.`;
  const user = `Destination: ${trip.destination?.name}${trip.destination?.country ? ', ' + trip.destination.country : ''} (${Number(trip.destination?.lat).toFixed(4)}, ${Number(trip.destination?.lon).toFixed(4)})
Travellers: ${trip.travellers || 2}${trip.party ? ' (' + trip.party + ')' : ''}; pace: ${trip.pace || 'balanced'}; interests: ${(trip.interests || []).join(', ')}
${calendar.length ? `Calendar:\n${calendar.map(l => '- ' + l).join('\n')}\n` : ''}Current itinerary (with each stop's opening hours on its day and its planned time, where known):
${lines}

Traveller's request: """${String(instruction).slice(0, 800)}"""
Language for all text: ${LANG_NAME[lang] || 'English'}`;
  return { system, user };
}

module.exports = { chatJSON, planPrompt, editPrompt, planSchema, editSchema, MODEL, PRO_MODEL, KINDS, SLOTS, ROLES, credential };
