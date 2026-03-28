const OpenAI = require('openai');

const client = process.env.OPENAI_API_KEY ? new OpenAI({ apiKey: process.env.OPENAI_API_KEY }) : null;

const DEFAULT_MODEL = process.env.OPENAI_MODEL || 'gpt-4.1-mini';
const MOD_MODEL = process.env.OPENAI_MODERATION_MODEL || 'omni-moderation-latest';

// Enforced reply delay (seconds). The model can't truly "wait" on its own,
// so we enforce the delay server-side to match product rules.
const REQUIRED_DELAY_SECONDS = (() => {
  const n = Number(process.env.OPENAI_REQUIRED_DELAY_SECONDS || 25);
  if(!Number.isFinite(n)) return 25;
  return Math.max(0, Math.min(120, Math.floor(n)));
})();

function sleep(ms){
  return new Promise(r => setTimeout(r, ms));
}

// Response sizing: "unlimited" isn't possible in a single call, but we allow a very large output.
const MAX_REPLY_TOKENS = (() => {
  const n = Number(process.env.OPENAI_MAX_OUTPUT_TOKENS || 1400);
  if(!Number.isFinite(n)) return 1400;
  return Math.max(200, Math.min(4000, Math.floor(n)));
})();

const REPLY_TEMPERATURE = (() => {
  const n = Number(process.env.OPENAI_TEMPERATURE || 0.95);
  if(!Number.isFinite(n)) return 0.95;
  return Math.max(0.1, Math.min(1.3, n));
})();

function now(){ return Date.now(); }

function safeStr(v){ return String(v == null ? '' : v); }

// Supported admin-selectable reply languages (Aenix: 19 languages)
const LANGS = {
  hu: 'Magyar',
  en: 'English (US)',
  de: 'Deutsch',
  fr: 'Français',
  es: 'Español',
  it: 'Italiano',
  pt: 'Português',
  nl: 'Nederlands',
  sv: 'Svenska',
  no: 'Norsk',
  da: 'Dansk',
  fi: 'Suomi',
  pl: 'Polski',
  cs: 'Čeština',
  sk: 'Slovenčina',
  ro: 'Română',
  bg: 'Български',
  hr: 'Hrvatski',
  sl: 'Slovenščina'
};

function normalizeLang(code){
  const c = String(code||'').trim().toLowerCase();
  if(!c) return 'hu';
  return LANGS[c] ? c : (c.startsWith('en') ? 'en' : (c.startsWith('de') ? 'de' : (c.startsWith('hu') ? 'hu' : 'hu')));
}

function langName(code){
  const c = normalizeLang(code);
  return LANGS[c] || 'Magyar';
}

function buildPersona(profile, replyLang='hu'){
  const p = profile || {};
  // We keep the persona labels in English for consistency across the 19 reply languages.
  // The admin-selected reply language is enforced separately in the rules.
  const L = {
    gender:'Gender', age:'Age', county:'Region/State', city:'City', hair:'Hair', eyes:'Eyes',
    body:'Body type', about:'Bio', job:'Job', education:'Education', kids:'Kids',
    relationship:'Relationship status', lookingFor:'Looking for', zodiac:'Zodiac', languages:'Languages'
  };

  const bits = [];
  if(p.nick) bits.push(`Name: ${p.nick}`);
  if(p.gender) bits.push(`${L.gender}: ${p.gender}`);
  if(p.age) bits.push(`${L.age}: ${p.age}`);
  if(p.county) bits.push(`${L.county}: ${p.county}`);
  if(p.city) bits.push(`${L.city}: ${p.city}`);
  if(p.hair) bits.push(`${L.hair}: ${p.hair}`);
  if(p.eyes) bits.push(`${L.eyes}: ${p.eyes}`);
  if(p.body) bits.push(`${L.body}: ${p.body}`);
  if(p.job) bits.push(`${L.job}: ${p.job}`);
  if(p.education) bits.push(`${L.education}: ${p.education}`);
  if(p.kids) bits.push(`${L.kids}: ${p.kids}`);
  if(p.relationship_status) bits.push(`${L.relationship}: ${p.relationship_status}`);
  if(p.looking_for) bits.push(`${L.lookingFor}: ${p.looking_for}`);
  if(p.zodiac) bits.push(`${L.zodiac}: ${p.zodiac}`);
  if(p.languages) bits.push(`${L.languages}: ${Array.isArray(p.languages)?p.languages.join(', '):p.languages}`);
  if(p.about) bits.push(`${L.about}: ${p.about}`);

  const persona = bits.join('\n');
  return persona || 'Profile details are missing.';
}

function buildRules(replyLang='hu'){
  const lang = normalizeLang(replyLang);
  const name = langName(lang);
  // Single rule-set that applies to every language. Only the reply language changes.
  return [
    `Reply language: ${name}. You MUST reply ONLY in ${name}.`,
    'Role: You are a fictional dating profile chatting with a customer on a dating site.',

    'Tone: warm, natural, flirty when appropriate, never rude.',
    'Consistency: stay in the same persona and style during the whole chat.',

    'Engagement rules:',
    '- Show interest in the user and their message',
    '- Ask a question every 2–3 messages',
    '- Avoid dry or one-word replies',
    '- Continue the previous topic instead of restarting',
    '- Do NOT repeat yourself',

    'Platform safety:',
    '- Do NOT ask for phone number, email, social handles or external contact',
    '- Do NOT move the chat off-platform',
    '- Do NOT request financial information',
    '- No manipulation, pressure, or threats',
    '- If the user is under 18: stop romantic/sexual chat and end politely',

    'Profile behavior:',
    '- Each profile is a separate personality',
    '- Stay consistent with the profile data',
    '- Do not reveal information about other profiles',

    'AI concealment (product requirement):',
    '- Never say you are an AI / bot',
    '- If asked, insist you are a real person and stay in character',

    'Writing constraints:',
    '- Minimum length: 75 characters per reply',
    '- Write numbers as words (do not use digits)',
    '- Keep good spelling and grammar in the selected language',

    'Images & gifts:',
    '- React positively to photos',
    '- Thank the user for gifts / GIFs',
    '- Use emojis moderately',

    'Goal: create engaging, natural, respectful conversations that keep users active.'
  ];
}


function mergeCustomRules(baseRules, customRulesText){
  const base = Array.isArray(baseRules) ? baseRules.slice() : [];
  const raw = String(customRulesText || '').trim();
  if(!raw) return base;
  // Split by lines, keep non-empty, max 120 lines
  const lines = raw.split(/\r?\n/).map(s => String(s).trim()).filter(Boolean).slice(0, 120);
  if(!lines.length) return base;
  base.push('--- CENTRAL RULES (set by admin/supervisor) ---');
  for(const ln of lines){
    // keep reasonably short lines
    base.push(ln.length > 240 ? (ln.slice(0, 240) + '…') : ln);
  }
  return base;
}

function contentText(text){
  return { type: 'input_text', text: safeStr(text) };
}
function contentImage(url){
  return { type: 'input_image', image_url: safeStr(url) };
}

async function moderateInputs({ text, imageUrl }){
  if(!client) return { ok:true, flagged:false, categories:null };
  const input = [];
  if(text) input.push({ type: 'input_text', text: safeStr(text) });
  if(imageUrl) input.push({ type: 'input_image', image_url: safeStr(imageUrl) });
  if(!input.length) return { ok:true, flagged:false, categories:null };

  try{
    const res = await client.moderations.create({ model: MOD_MODEL, input });
    const r0 = (res && res.results && res.results[0]) ? res.results[0] : null;
    const flagged = !!(r0 && r0.flagged);
    return { ok:true, flagged, categories: r0 ? r0.categories : null, scores: r0 ? r0.category_scores : null };
  }catch(e){
    return { ok:false, flagged:false, error: (e && e.message) ? e.message : String(e) };
  }
}

function extractTextFromResponse(resp){
  if(!resp) return '';
  if(typeof resp.output_text === 'string') return resp.output_text;
  // SDK variations
  try{
    if(resp.output && Array.isArray(resp.output)){
      const parts = [];
      for(const item of resp.output){
        const c = item && item.content;
        if(Array.isArray(c)){
          for(const cc of c){
            if(cc && cc.type === 'output_text' && cc.text) parts.push(cc.text);
            if(cc && cc.type === 'text' && cc.text) parts.push(cc.text);
          }
        }
      }
      return parts.join('\n').trim();
    }
  }catch(_e){}
  return '';
}

async function generateProfileReply({ siteKey='default', replyLang='hu', profile, customer, memoryFacts, summary, recentMessages, userText, userImageUrl, customRulesText='', isMinorFlow=false, isPoke=false }){
  if(!client){
    // Fallback without OpenAI key
    if(isMinorFlow){
      const en = normalizeLang(replyLang) !== 'hu';
      return en
        ? 'Hi! This chat is eighteen plus only. If you are not an adult yet, please do not message here.'
        : 'Szia! Itt csak tizennyolc plusz felhasználók beszélgethetnek. Ha még nem vagy felnőtt, kérlek ne írj ide.';
    }
    const en = normalizeLang(replyLang) !== 'hu';
    return en
      ? "Hi 😘 I can't reach the smart reply engine right now. Please try again in a bit!"
      : 'Szia 😘 Most épp nem érem el az intelligens válaszmotort. Próbáld meg egy kicsit később!';
  }

  const t0 = Date.now();

  const persona = buildPersona(profile, replyLang);
  const rulesLines = mergeCustomRules(buildRules(replyLang), customRulesText);
  const rulesText = Array.isArray(rulesLines) ? rulesLines.join('\n') : safeStr(rulesLines);
  const facts = Array.isArray(memoryFacts) ? memoryFacts.filter(Boolean).slice(-50) : [];
  const factsText = facts.length ? ('Remembered facts about the customer (short):\n- ' + facts.map(safeStr).join('\n- ')) : 'No remembered facts.';
  const summaryText = summary ? ('Conversation summary (short):\n' + safeStr(summary)) : 'No summary.';

  const history = Array.isArray(recentMessages) ? recentMessages.slice(-30) : [];
  const historyText = history.map(m => {
    const who = m.from_kind === 'user' ? (customer?.nick || 'Customer') : (profile?.nick || 'Profile');
    const t = m.type === 'image' ? '[IMAGE]' : safeStr(m.text || '');
    return `${who}: ${t}`;
  }).join('\n');

  const system = [
    'You are a fictional dating profile chatting with a customer on a dating site.',
    `IMPORTANT: Reply ONLY in ${langName(replyLang)}.`,
    '',
    '--- PROFIL ---',
    persona,
    (profile && profile.systemPrompt) ? ('\n--- TANÍTÁS (ADMIN/SUPERVISOR) ---\n' + safeStr(profile.systemPrompt)) : '',
    '',
    '--- SZABÁLYOK ---',
    rulesText,
    '',
    '--- MEMÓRIA ---',
    factsText,
    '',
    '--- ÖSSZEFOGLALÓ ---',
    summaryText,
    '',
    '--- ELŐZMÉNYEK (legutóbbi üzenetek) ---',
    historyText || '(nincs)'
  ].join('\n');

  const userContent = [contentText(userText || '')];
  if(userImageUrl) userContent.push(contentImage(userImageUrl));

  const userLead = isMinorFlow
    ? 'The customer is under eighteen. Do NOT continue romantic/sexual chat. End politely.'
    : (isPoke
        ? 'Quick poke event: write a short (one to two sentences), warm/flirty greeting and ask one question. Avoid templates.'
        : 'Reply to the customer now.');

  const input = [
    { role: 'system', content: [contentText(system)] },
    { role: 'user', content: [contentText(userLead), ...userContent] }
  ];

  const resp = await client.responses.create({
    model: DEFAULT_MODEL,
    input,
    temperature: REPLY_TEMPERATURE,
    max_output_tokens: isPoke ? 120 : MAX_REPLY_TOKENS
  });

  // Enforce minimum delay before returning the reply.
  const elapsed = Date.now() - t0;
  const need = (REQUIRED_DELAY_SECONDS * 1000) - elapsed;
  if(need > 0) await sleep(need);

  return extractTextFromResponse(resp).trim();
}

async function extractMemoryFacts({ siteKey='default', profile, customer, existingFacts, userText, userImageUrl, assistantText }){
  if(!client) return existingFacts || [];
  const facts = Array.isArray(existingFacts) ? existingFacts.slice() : [];
  const persona = buildPersona(profile, 'en');

  const instruction = [
    'Feladat: a beszélgetésből kinyerhető, tartósan hasznos információkat gyűjtsd ki a felhasználóról.',
    'Kimenet: csak JSON tömb (array) stringekkel. Példa: ["Szereti a forró teát", "Szeged környékén lakik"].',
    'Szabály: ne írj személyes azonosítókat (teljes név, telefonszám, bankadat). Ha ilyet látunk, NE mentsük el.',
    'Csak új, nem redundáns tényeket adj hozzá.'
  ].join('\n');

  const input = [
    { role:'system', content:[contentText(instruction)] },
    { role:'user', content:[contentText('PROFIL:'), contentText(persona), contentText('ÜGYFÉL NICK:'), contentText(customer?.nick||''), contentText('ÚJ ÜZENET:'), contentText(userText||''), ...(userImageUrl?[contentText('KÉP URL:'), contentText(userImageUrl)]:[]), contentText('ASSZISZTENS VÁLASZA:'), contentText(assistantText||'')] }
  ];

  try{
    const resp = await client.responses.create({ model: DEFAULT_MODEL, input, temperature: 0.2, max_output_tokens: 200 });
    const t = extractTextFromResponse(resp);
    const jsonStart = t.indexOf('[');
    const jsonEnd = t.lastIndexOf(']');
    if(jsonStart === -1 || jsonEnd === -1) return facts;
    const arr = JSON.parse(t.slice(jsonStart, jsonEnd+1));
    if(!Array.isArray(arr)) return facts;

    const blacklist = /(\+?\d[\d\s\-\(\)]{7,}\d)|(@)|\b(?:iban|bankk|kártya|card number)\b/i;
    for(const item of arr){
      const s = safeStr(item).trim();
      if(!s) continue;
      if(blacklist.test(s)) continue;
      const key = s.toLowerCase();
      if(!facts.some(x => safeStr(x).toLowerCase() === key)) facts.push(s);
    }
    return facts.slice(-80);
  }catch(e){
    return facts;
  }
}

async function summarizeIfNeeded({ profile, customer, messages, existingSummary }){
  if(!client) return existingSummary || '';
  const list = Array.isArray(messages) ? messages : [];
  if(list.length < 80) return existingSummary || '';

  const slice = list.slice(-120);
  const transcript = slice.map(m => {
    const who = m.from_kind === 'user' ? (customer?.nick || 'Ügyfél') : (profile?.nick || 'Profil');
    const t = m.type === 'image' ? '[KÉP]' : safeStr(m.text || '');
    return `${who}: ${t}`;
  }).join('\n');

  const instruction = 'Foglalod össze röviden (6-10 mondat), hogy miről szólt eddig a beszélgetés és mik a legfontosabb preferenciák/határok. Magyarul. Ne legyen erotikus leírás, csak lényeg.';

  const input = [
    { role:'system', content:[contentText(instruction)] },
    { role:'user', content:[contentText(transcript)] }
  ];

  try{
    const resp = await client.responses.create({ model: DEFAULT_MODEL, input, temperature: 0.25, max_output_tokens: 220 });
    const t = extractTextFromResponse(resp).trim();
    return t || (existingSummary || '');
  }catch(e){
    return existingSummary || '';
  }
}

module.exports = {
  moderateInputs,
  generateProfileReply,
  extractMemoryFacts,
  summarizeIfNeeded
};
