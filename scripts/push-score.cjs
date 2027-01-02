'use strict';
// push-score.cjs - deterministic news-push scoring + push-title builder (ST-PUSH-FILTER, Part A).
// Decides ONLY whether an article is sent as a push intent. It never blocks, delays, drops or
// alters any article in news.json or in the in-app feed; it reads article fields and returns
// copies. Headline + existing metadata only: no network, no AI, no paid APIs, no portfolio
// or watchlist reads. Ported from the review pack's v2/push-score.js (reference scorer).
const fs = require('fs');
const path = require('path');

// ---------- input adapter: news.json record -> scorer article (read-only derivation) ----------
function tickersOf(a) {
  const t = [];
  if (Array.isArray(a.symbols)) t.push(...a.symbols);
  if (a['סימול']) t.push(String(a['סימול']));
  if (!t.length && a['חברה'] && /^[A-Z][A-Z0-9.\-]{0,9}$/.test(String(a['חברה']))) t.push(String(a['חברה']));
  return [...new Set(t.map((s) => String(s).trim().toUpperCase()).filter(Boolean))];
}
function sourceLabel(a) {
  const m = a['מקורות'];
  return Array.isArray(m) && m.length && m[0] ? String(m[0].label || '') : '';
}
function isLate(a) {
  return /פורסם באיחור/.test(String(a['כותרת'] || '').slice(0, 120));
}
function toScorerArticle(a) {
  return {
    title: String(a['כותרת'] || ''),
    tickers: tickersOf(a).join(' '),
    orig_category: String(a.category || ''),
    date: String(a['תאריך'] || '').slice(0, 10),
    late: isLate(a) ? 'True' : 'False',
    source: sourceLabel(a),
    dup_of: a.dup_of || null,
    increment_of: a.increment_of || null,
  };
}
// One story, one push: explicit follow-up markers (read-only fields / title prefix).
function isFollowUp(a) {
  return !!(a.dup_of || a.increment_of || /^\s*עדכון ל-n-\d+/.test(String(a['כותרת'] || '')));
}

// ---------- rank context (public mcap-rank.json, read-only) ----------
function loadRank(file) {
  const rank = {};
  try {
    const m = JSON.parse(fs.readFileSync(file || path.join(__dirname, '..', 'mcap-rank.json'), 'utf8'));
    (m.ranked || []).forEach((z, i) => { if (z && z[0] && rank[z[0]] == null) rank[z[0]] = i + 1; });
  } catch (e) { /* rank lookups fall back to 9999 */ }
  return rank;
}

// ---------- scorer (ported rules) ----------
const MEGA = new Set(['AAPL', 'NVDA', 'MSFT', 'GOOGL', 'GOOG', 'AMZN', 'META', 'TSLA', 'AVGO']);
const IL = new Set(['TEVA', 'CHKP', 'NICE', 'WIX', 'MNDY', 'CYBR', 'ESLT', 'NVMI', 'CAMT', 'ICL', 'GLBE', 'FVRR', 'INMD', 'TSEM', 'LMND', 'ODD', 'SEDG', 'PAYO', 'S', 'CRWD-IL']);
const FAMOUS_RE = /אנבידיה|טסלה|אפל\b|גוגל|מיקרוסופט|אמזון|מטא\b|OpenAI|Anthropic|ביטקוין|Bitcoin|ברקשייר|Berkshire|JPMorgan|ג'יי.?פי.?מורגן|טבע\b|צ'ק פוינט|אלביט|נייס\b|וויקס|מאנדיי/;
const AMT_RE = /(?:\$\s?(\d[\d,.]*)\s?(מיליארד|מיליון|טריליון|B\b|M\b|bn|billion|million)?|(\d[\d,.]*)\s*(מיליארד|מיליון|טריליון)\s*(?:דולר|\$|ליש"ט|אירו|יורו|יואן|וון|ין)?)/g;
const MULT = { 'טריליון': 1000, 'מיליארד': 1, 'מיליון': 0.001, B: 1, bn: 1, billion: 1, M: 0.001, million: 0.001 };
function amounts(t0) { // USD-ish billions (no FX conversion - only for magnitude buckets)
  const t = t0.replace(/שווי (ה)?שוק של [^;,]*?(טריליון|מיליארד|מיליון)[^;,]*/g, ''); const out = []; let m; AMT_RE.lastIndex = 0;
  while ((m = AMT_RE.exec(t))) {
    const num = parseFloat((m[1] || m[3] || '').replace(/,/g, '')); const unit = m[2] || m[4];
    if (!isFinite(num) || !unit) continue;
    if (/(וון|ין|יואן)/.test(t.slice(m.index, m.index + m[0].length + 6))) continue; // skip KRW/JPY/CNY
    out.push(num * (MULT[unit] ?? 0));
  }
  return out;
}
const pcts = (t) => [...t.matchAll(/([+\-−]?\d+(?:\.\d+)?)\s?%/g)].map((m) => parseFloat(m[1].replace('−', '-')));
const RUMOR = /לפי דיווח|דיווחים|שמועות|מדווח|ייתכן|מגלה עניין|במגעים|בוחנת|שוקלת|נשקלת|טרם אומת|לא אומת|ללא אימות|מיוחס/;
// Statement verbs, matched as words rather than substrings: bare אמר also sits inside אמריקאי/אמריקה and מאמר, which
// made every US headline a "statement" (and every "תקיפה אמריקאית" a geo_statement) once the data branch started
// excluding statements (Main, 30.12.2026). מאמר is the noun, במאמר stays a reported claim.
const STATEMENT = /(?<!מ)אמר(?!יק)|אומר|הצהיר|מתאר|טוען|טענה|מזהיר|קורא ל|במאמר|מכתב|מצטט|ללא הוכחה|בריאיון|מעריך|מעריכה/;
// A published data release is not a statement: an inventory, stockpile or rig-count headline uses verbs such as
// מעריך/מעריכה ("estimates") without being a statement of position. It counts as data only when the headline names
// the publisher - API, EIA, DOE, Baker Hughes, an OPEC monthly report, or an official statistics bureau - and carries
// an inventory/data noun plus a number. A generic "the data shows" or "output will grow" headline stays a statement
// (Ori, 30.12.2026). The bare נתון/נתוני/תפוקה/אחסון path is deliberately gone: it let real statements escape.
const DATA_PUBLISHER = /(?:\bAPI\b|\bEIA\b|\bDOE\b|Baker Hughes|OPEC monthly|\bBLS\b|\bBEA\b|Census|הלשכה המרכזית לסטטיסטיקה)/i;
const DATA_NOUN = /מלאי|מלאים|קידוח|stockpile|inventor|rig count/i;
const isDataRelease = (t) => DATA_PUBLISHER.test(t) && DATA_NOUN.test(t) && /\d/.test(t);
const isStatement = (t) => STATEMENT.test(t) && !isDataRelease(t);
const STALE_MON = { 'ינואר': 1, 'פברואר': 2, 'מרץ': 3, 'אפריל': 4, 'מאי': 5, 'יוני': 6, 'יולי': 7, 'אוגוסט': 8, 'ספטמבר': 9, 'אוקטובר': 10, 'נובמבר': 11, 'דצמבר': 12 };
function staleDays(t, pd) { // pd = 'YYYY-MM-DD' (push date)
  const d0 = new Date(pd + 'T12:00:00Z'); let best = 0;
  if (isNaN(d0)) return 0;
  for (const m of t.slice(0, 80).matchAll(/(\d{1,2}) ב(ינואר|פברואר|מרץ|אפריל|מאי|יוני|יולי|אוגוסט|ספטמבר|אוקטובר|נובמבר|דצמבר)/g)) {
    const mo = STALE_MON[m[2]]; let y = d0.getUTCFullYear(); if (mo > d0.getUTCMonth() + 2) y--;
    const dd = (d0 - new Date(Date.UTC(y, mo - 1, +m[1], 12))) / 864e5; if (dd > best) best = dd;
  }
  return best;
}
// ---- contract headlines with no disclosed amount (Ori, 31.12.2026) ----
// ADD-ONLY. A contract headline without a dollar figure becomes contract_major when a signed or awarded contract
// names a major company on one side of it, carries no memorandum / collaboration / partnership / intent / pilot /
// talks language, and states a defined term in years or months. Every headline that does not meet all of those
// falls through to the existing classification untouched, so the rule can only add pushes, never remove one. A
// headline with a disclosed amount never reaches this branch: big_contract and the pr base >= 28 exception for a
// disclosed large amount are exactly as before.
const CONTRACT_VERB = /(?:^|[\s"'(:־-])(?:[והבלמשכ]{0,2})(?:חוזה|הסכם|נבחרה|נבחר|זכתה|זכה)(?![א-ת])|\bawarded\b|\bsigned\b/i;
const CONTRACT_SOFT = /מזכר|שיתוף פעולה|שותפות|כוונות|פיילוט|במגעים|משא ומתן|\bMoU\b|\bLOI\b|collaboration|partnership|\bpilot\b|\bintent\b|in talks/i;
const HE_COUNT = 'אחת|שתיים|שתי|שני|שלוש|שלושה|ארבע|ארבעה|חמש|חמישה|שש|שישה|שבע|שבעה|שמונה|תשע|עשר';
const CONTRACT_TERM = new RegExp(
  `(?:\\d+|${HE_COUNT})\\s*[- ]?\\s*(?:שנים|שנה|חודשים|חודש)(?![א-ת])`   // שלוש שנים / 3 שנים / 18 חודשים
  + `|(?:חד|דו|תלת|ארבע|חמש)[- ]?שנתי[תם]?(?![א-ת])`                          // תלת-שנתית / דו-שנתי
  + `|\\b\\d+[- ]?(?:year|month)s?\\b`                                        // 3-year
  + `|רב[- ]?שנתי(?![א-ת])`                                                   // רב-שנתי / רב שנתי (multi-year)
  + `|\\bmulti[- ]?year\\b`                                                   // multi-year
  + `|עד\\s+(?:סוף\\s+)?(?:20\\d\\d)`                                         // עד 2029
  + `|through\\s+20\\d\\d`, 'i');
// Major companies as the Hebrew corpus writes them. A long alias is read as a name wherever it appears; the
// two-letter של (Shell) is read as a name only when it sits directly before the award verb, because bare של is
// the possessive preposition and would otherwise match a large share of the feed.
const HE_MAJOR_LONG = /(?:^|[^א-ת])(?:אקסון|שברון|מיקרוסופט|גוגל|אמזון|אפל|אנבידיה|מטא|טסלה|אינטל|אורקל|סיילספורס|אדובי|נטפליקס|וולמארט|בוינג|לוקהיד|ג'נרל מוטורס|פורד|פייזר|ג'ונסון אנד ג'ונסון|קוקה.?קולה|פפסי|דיסני|בי.?פי|בריטיש פטרוליאום|טבע|אלביט|צ'ק פוינט|נייס|וויקס)(?![א-ת])/;
const HE_MAJOR_SHELL = /(?:^|[^א-ת])של\s+(?:[והבלמשכ]{0,2})(?:זכתה|זכה|נבחרה|נבחר|חתמה|חתם|הוענק|הוענקה)(?![א-ת])/;
// English names of major counterparties, whole words and case-sensitive so a lowercase "shell company" or "bp"
// (basis points) cannot read as a company. Covers the names Ori listed plus every MEGA constituent.
const EN_MAJOR = /\b(?:Shell|ExxonMobil|Exxon|Chevron|BP|TotalEnergies|Microsoft|Google|Alphabet|Amazon|Apple|Nvidia|NVIDIA|Meta|Tesla|Broadcom|Oracle|Boeing|Lockheed(?: Martin)?|Walmart|Pfizer)\b/;
const CONTRACT_MAJOR_BASE = 15, CONTRACT_MAJOR_MAX = 16;
// ---- whole-word Hebrew keywords (Ori, 31.12.2026) ----
// A bare Hebrew stem matches inside longer words, and that is how the pr prize token silenced regulatory notices
// and power-deal headlines. Every keyword below is anchored the same way the prize fix was: no Hebrew letter
// before or after, with the optional prefixes ה/ב/ו/ל/מ/ש. Inflections that carry meaning are spelled out.
const W = (stem, suffix) => `(?<![א-ת])[הבולמשכ]{0,2}${stem}${suffix || ''}(?![א-ת])`;
// A multi-word name is anchored without the prefix class: ארצות הברית and צפון קוריאה are not prefixed words.
const WB = (phrase) => `(?<![א-ת])${phrase}(?![א-ת])`;
// A research firm publishes market data and price forecasts. That is not an analyst call on a stock and not a
// statement of position, so a headline that names one and carries no instrument is macro commentary (Ori, 31.12.2026).
const RESEARCH_FIRM = /TrendForce|טרנדפורס|DRAMeXchange|Omdia|Counterpoint|\bIDC\b|Gartner|Canalys|Kpler|Wood Mackenzie|Rystad|BloombergNEF|\bBNEF\b|ICIS|Platts|Argus|TechInsights|\bSEMI\b|S&P Global|\bIHS\b|Morningstar|FactSet|LSEG|Refinitiv|Visible Alpha|Zacks|Kalkine|TipRanks|MarketBeat|GuruFocus|StockAnalysis|Seeking Alpha|Bloomberg Intelligence|CEIC|Oxford Institute|\bOIES\b|\bEIA\b|\bOPEC\b|\bIEA\b/;
// A statement by a senior foreign official on a geopolitical subject is a geo statement even when the headline
// carries no geo keyword: the actor and the subject decide, not a vocabulary hit (Ori, 31.12.2026). Every list
// below is anchored with the same whole-word form as the other keywords, because a bare stem inside a longer word
// is how the geo lane picked up headlines it had no business typing: סין inside סינגפור, מצר inside מצרים, and
// ברית inside ארצות הברית, which let any US headline with a president pass the subject test.
const GEO_STATE = new RegExp([
  W('איראן'), WB('ארה"?ב'), WB('ארה״ב'), WB('ארצות הברית'), W('רוסיה'), W('סין'), W('אוקראינה'), W('ישראל'),
  W('לבנון'), W('סוריה'), W('עיראק'), W('תימן'), WB("חות'ים"), WB('חות׳ים'), W('סעודיה'), W('קטאר'), W('טורקיה'),
  W('מצרים'), W('ירדן'), W('פקיסטן'), W('אפגניסטן'), W('ונצואלה'), WB('צפון קוריאה'), W('טייוואן'), W('הורמוז'),
  W('עזה'), W('חיזבאללה'), W('חמאס'), W('קובה'), W('סודאן'), W('סומליה'), W('לוב'), W('מקסיקו'), W('קנדה'), WB('קוריאה הדרומית'), WB('משמרות המהפכה'), WB('נאט"?ו'), WB('נאט״ו'), WB('האיחוד האירופי'),
].join('|'));
// Titles that belong to a state whatever the headline says. A bare נשיא or president does not: a company has a
// president and a press office has a spokesperson, so those count only next to a state name (Ori, 31.12.2026),
// and vice president never counts at all.
const GEO_TITLE_STRONG = /שר החוץ|שרת החוץ|שר הביטחון|ראש הממשלה|מזכיר המדינה|מזכיר ההגנה|הרמטכ|רמטכ|יועץ לביטחון לאומי|שגריר|foreign minister|prime minister|secretary of state|secretary of defense/i;
const GEO_TITLE_WEAK = /(?<![א-ת])נשיא(?![א-ת])|(?<!vice\s)(?<!Vice\s)\bpresident\b/i;
// Known state actors, whole word, no places and no duplicate entries.
const GEO_ACTOR = new RegExp([
  WB('עראג׳צ׳י'), WB("עראג'צ'י"), WB("עראקצ'י"), W('נתניהו'), W('פוטין'), W('זלנסקי'), W('טראמפ'),
  W("ח'אמנאי"), W('חמינאי'), WB('בן סלמאן'), W('ארדואן'), WB('א-סיסי'), W('מקרון'),
].join('|'));
const GEO_SUBJECT_STRONG = new RegExp([
  W('מלחמה'), W('לחימה'), WB('הפסקת אש'), W('תקיפ', '(?:ה|ות|ים)?'), W('סנקציות'), W('צבא'), W('צבאי'),
  W('טילים'), WB('כטב"?ם'), W('גרעין'), WB('משא ומתן'), W('הורמוז'), W('מצר'), W('מיצר', '(?:ים)?'),
  W('פלישה'), W('נסיגה'), W('התחמשות'), W('איום'), W('כוחות'), W('אמברגו'), W('ברית'), W('פצצות'),
].join('|'));
// שיחות alone covers trade talks and earnings calls, so it counts as a geo subject only next to a state name.
const GEO_TALK = new RegExp(W('שיחות'));
// A US statement about tariffs, rates, the Fed or the economy stays a macro statement even when it names a
// country (Ori, 31.12.2026): naming Iran while announcing a tariff is not a geopolitical statement of position.
const GEO_ECON = new RegExp([W('מכס'), W('מכסים'), W('תעריף', '(?:ים)?'), W('ריבית'), W('הפד'), '\\bFed\\b', 'FOMC',
  W('אינפלציה'), W('תמ״ג'), '\\bGDP\\b', W('כלכל', '(?:ה|י|ית)?'), W('מטבע'), W('אג״ח'), W('אבטלה'), WB('שוק העבודה')].join('|'));
const GEO_HARDSUBJ = new RegExp([W('מלחמה'), W('לחימה'), W('תקיפ', '(?:ה|ות|ים)?'), W('טילים'), W('גרעין'), W('הורמוז'), W('פלישה')].join('|'));
const US_ACTOR = /טראמפ|Trump|וושינגטון|הבית הלבן|ארה"?ב|ארה״ב|ארצות הברית/;
const nearBy = (t, a, b, win) => { const x = t.match(a), y = t.match(b); return !!(x && y) && Math.abs(x.index - y.index) <= win; };
function isGeoStatement(t, stmt) {
  if (!stmt || !GEO_STATE.test(t)) return false;
  const actor = GEO_ACTOR.test(t) || GEO_TITLE_STRONG.test(t) || nearBy(t, GEO_STATE, GEO_TITLE_WEAK, 30);
  if (!actor) return false;
  const subject = GEO_SUBJECT_STRONG.test(t) || nearBy(t, GEO_STATE, GEO_TALK, 30);
  if (!subject) return false;
  if (GEO_ECON.test(t) && US_ACTOR.test(t) && !GEO_HARDSUBJ.test(t)) return false;
  return true;
}
// The existing pr keyword test, named so the contract upgrade uses exactly the same test the pr line uses.
const PR_RE = /משיק|משיקה|מציגה|מציג|מכריז|הכריז|הודיעה|נבחרה|(?<![א-ת])(?<!מפרץ )[הבולמש]{0,2}פרס(?:ים|י)?(?![א-ת])|הוכרה|תורמת|תרומה|מענק|Giving|מקצה|השקעה|משקיעה|תוכנית|פוסט|בלוג|גרסה|מוצר|AI\b/;
// rank is the article's best market-cap rank (a number, 9999 when unknown), the same value detect() already holds.
function isContractMajor(t, tk, rank, maxAmt) {
  if (maxAmt > 0) return false;                                             // a disclosed amount stays big_contract / pr
  if (!CONTRACT_VERB.test(t) || CONTRACT_SOFT.test(t)) return false;
  if (!CONTRACT_TERM.test(t)) return false;
  if (tk.some((s) => MEGA.has(s)) || (rank && rank <= 100)) return true;    // major counterparty: top-100 or MEGA
  return HE_MAJOR_LONG.test(t) || HE_MAJOR_SHELL.test(t) || EN_MAJOR.test(t); // a name the ticker list does not carry
}
// ---- military-event statements (Ori, 2.1.2027) ----
// A statement or announcement whose subject is a military ACTION that happened or is happening is an event, not a
// statement of position: a strike or attack, an interception, casualties from an attack, the start or end of an
// operation, or a binding decision on the war. Those take the geo_statement class (base 16, the day floor applies,
// night hold until 07:00, same caps) instead of macro_statement / macro_other_item, which never notify.
// What stays out, by Ori's rule of the same day: warnings and advisories, threats, claims, and force posture.
// Naming, deploying or positioning forces or participating units is background, not an event, while n-17139 reports an
// interception and is one. A launch counts when what is launched is a weapon: n-17145 reports carriers and destroyers
// firing Tomahawks as the operation resumes, which is the action itself (Ori, 2.1.2027), while sorties of aircraft with
// no weapon and no strike are still posture.
// A binding decision on the war counts only once it is taken: a vote that passed or a decision made (Ori, 2.1.2027).
// A scheduled future vote is a plan and stays out, which is why n-17120 is not an event.
const MIL_STRIKE = new RegExp([
  W('תקיפ', '(?:ה|ות|ים)?'),        // תקיפה / תקיפות / תקיפים, with the usual ה/ב/ו/ל/מ/ש prefixes
  W('הותקפ', '(?:ה|ו|ים)?'),        // הותקף / הותקפה / הותקפו
  W('תקפ', '(?:ה|ו|נו)?'), W('תקף'),
  W('הפצצ', '(?:ה|ות)'), W('הפציץ'), W('הפציצו'),
  W('ירי'),                          // ירי טילים / ירי ארטילרי
].join('|'));
const MIL_INTERCEPT = new RegExp([
  W('יירוט', '(?:ים)?'), W('יירט', '(?:ה|ו|ים)?'), W('יורט', '(?:ה|ו|ים)?'), W('מיירט', '(?:ת|ים|ות)?'), W('הפיל', '(?:ה|ו)?'), W('הפילו'),
].join('|'));
// Destroying a missile or a drone is an interception even when the headline never says יירוט (n-17139).
const MIL_DESTROY = new RegExp(
  W('השמיד', '(?:ה|ו|נו)?') + '[^.;]{0,40}' + W('טיל', '(?:ים)?')
  + '|' + W('טיל', '(?:ים)?') + '[^.;]{0,40}' + W('השמיד', '(?:ה|ו|נו)?'));
const MIL_CASUALTY = new RegExp([W('הרוג', '(?:ים)?'), W('נהרג', '(?:ה|ו|ים)?'), W('פצוע', '(?:ים)?'), W('נפצע', '(?:ה|ו|ים)?')].join('|'));
const MIL_OPERATION = new RegExp(
  '(?<![א-ת])(?:החל|החלו|פתח|פתחו|חידש|חידשו|הסתיים|הסתיימה|הסתיימו)(?![א-ת])[^.;]{0,40}'
  + '(?:' + W('מבצע', '(?:ים)?') + '|' + WB('פעולות לחימה') + '|' + W('מתקפה') + '|' + W('תקיפה') + '|' + W('לחימה') + ')'
  + '|' + WB('פעולות לחימה'));
// Past tense only: a vote that passed, a decision that was taken. A scheduled vote (יצביע, תצביע) or a bare
// "הצבעה" is a plan, not an action, and stays out (Ori, 2.1.2027 - n-17120).
const MIL_DECISION = new RegExp(
  '(?<![א-ת])(?:הצביע|הצביעו|העביר|העבירה|העבירו|אישר|אישרה|אישרו|התקבל|התקבלה|התקבלו|החליט|החליטה|החליטו|דחה|דחו)(?![א-ת])[^.;]{0,40}'
  + '(?:' + WB('סמכויות מלחמה') + '|' + W('החלטה') + '|' + W('קונגרס') + '|' + W('סנאט') + '|' + WB('הפסקת אש') + '|' + W('מלחמה') + ')');
const MIL_EN_STRIKE = /\b(?:strikes?|struck|striking|attacks?|attacked|airstrikes?|bombed|bombardment|shelling)\b/i;
const MIL_EN_INTERCEPT = /\b(?:intercepts?|intercepted|interception|shot down|downed)\b/i;
const MIL_EN_CASUALTY = /\b(?:killed|dead|wounded|injured|casualties)\b/i;
const MIL_EN_OPERATION = /\b(?:began|begins|started|starts|launched|resumed|ended|under ?way)\b[^.;]{0,40}\b(?:operations?|offensive|strikes)\b|\boperations?\b[^.;]{0,40}\b(?:began|begins|started|starts|launched|resumed|ended|under ?way)\b/i;
// English past tense too: voted, passed, approved, adopted, decided. Not "vote"/"votes", which cover a scheduled vote.
const MIL_EN_DECISION = /\b(?:voted|passed|passes|approved|approves|adopted|decided|decides|rejected|rejects)\b[^.;]{0,40}\b(?:war powers|ceasefire|war)\b/i;
// A warning, advisory, threat or claim reports what may happen or what someone says happened, not an action.
// The claim gate is what keeps a "we destroyed their defence ministry" announcement out (n-17135).
const MIL_NEGATIVE = new RegExp([
  W('אזהר', '(?:ה|ות|ת)'), W('התרא', '(?:ה|ות)'), W('הנחי', '(?:ות|ים)'), W('התפנות'), W('פינוי'), W('להתפנות'), W('צאו'),
  W('הימנע', '(?:ו|ות)?'), W('מוכנות'), W('היערכות'), W('עלול', '(?:ה|ים|ות)?'), W('עשוי', '(?:ה|ים|ות)?'),
  W('צפוי', '(?:ה|ים|ות)?'), W('אפשרות'), W('חשש', '(?:ות)?'), W('מאיים'), W('מאיימ', '(?:ת|ים|ות)?'),
  W('תאיים'), W('יאיים'), W('תאיימ', '(?:ה|ו)'), W('יאיימ', '(?:ה|ו)'), W('איומים'), W('איום'),
  W('קורא', '(?:ה|ים)?'), W('קריאה'), W('בקשה'), WB('בקשת'), W('דרישה'), W('דורש', '(?:ת|ים)?'),
  W('טוענ', '(?:ת|ים|ות)?'), W('טענ', '(?:ה|ו|תי|נו)?'), W('טענות'), WB('לפי דיווח'),
].join('|'));
const MIL_EN_NEGATIVE = /\b(?:warns?|warned|warning|advisories?|advisory|urges?|evacuat\w*|may|could|might|threatens?|threatened|threat|claims?|claimed)\b/i;
// Posture: launching sorties is not by itself an event when the headline's point is which forces took part.
const MIL_LAUNCH = new RegExp([W('שיגור', '(?:ים)?'), W('שיגרו'), W('שיגרה'), W('המריאו'), W('המראה')].join('|'));
// A launch of weapons is the action, not posture (Ori, 2.1.2027 - n-17145: carriers and destroyers firing Tomahawks as
// the operation resumes). Only the weapon makes it an event; aircraft sorties alone stay posture.
const MIL_WEAPON = '(?<![א-ת])(?:טומהוק|טילי|טילים|טיל|רקטות|רקטה|כטב"ם|כטב"מים|פצצות|פצצה)(?![א-ת])';
const MIL_LAUNCH_VERB = [W('שיגור', '(?:ים)?'), W('שיגרו'), W('שיגרה'), W('שגרו'), W('שגר')].join('|');
const MIL_LAUNCH_WEAPON = new RegExp(
  '(?:' + MIL_LAUNCH_VERB + ')[^.;]{0,40}(?:' + MIL_WEAPON + ')'
  + '|(?:' + MIL_WEAPON + ')[^.;]{0,40}(?:' + MIL_LAUNCH_VERB + ')');
const MIL_EN_LAUNCH_WEAPON = /\b(?:launched|fired|firing|launches)\b[^.;]{0,40}\b(?:tomahawks?|missiles?|rockets?|drones?|munitions)\b|\b(?:tomahawks?|missiles?|rockets?|drones?)\b[^.;]{0,40}\b(?:launched|fired|firing)\b/i;
const MIL_FORCE = new RegExp([W('נושאות המטוסים'), WB('קבוצות התקיפה'), W('משחתות'), W('מפציצים'), W('מטוסי קרב')].join('|'));
function isMilitaryEventStatement(t) {
  if (MIL_NEGATIVE.test(t) || MIL_EN_NEGATIVE.test(t)) return false;
  // Casualties are not the action by themselves: they count when the same headline reports the strike or the
  // interception that caused them. Wounded in a riot, or a toll since a ceasefire, is not a military action (n-17094,
  // n-17081), while a death from interception debris is (n-17141).
  const weaponLaunch = MIL_LAUNCH_WEAPON.test(t) || MIL_EN_LAUNCH_WEAPON.test(t);
  const attack = MIL_STRIKE.test(t) || MIL_INTERCEPT.test(t) || MIL_DESTROY.test(t) || MIL_EN_STRIKE.test(t) || MIL_EN_INTERCEPT.test(t) || weaponLaunch;
  const strong = attack || MIL_OPERATION.test(t) || MIL_DECISION.test(t) || MIL_EN_OPERATION.test(t) || MIL_EN_DECISION.test(t);
  if (!strong) return false;
  if (MIL_LAUNCH.test(t) && MIL_FORCE.test(t) && !weaponLaunch && !(MIL_STRIKE.test(t) || MIL_INTERCEPT.test(t) || MIL_DESTROY.test(t) || MIL_CASUALTY.test(t) || MIL_DECISION.test(t))) return false;
  return true;
}
function detect(t, a, rank) {
  const tk = (a.tickers || '').split(' ').filter(Boolean);
  const mega = tk.some((s) => MEGA.has(s));
  const mp = pcts(t), maxPct = mp.length ? Math.max(...mp.map(Math.abs)) : 0, amt = amounts(t), maxAmt = amt.length ? Math.max(...amt) : 0;
  const rumor = RUMOR.test(t), stmt = isStatement(t);
  const macroItem = !tk.length || /^(macro|מאקרו)$/i.test(a.orig_category);
  // ---- noise first
  if (/בדיקת טענות|Pomerantz|Rosen Law|Levi & Korsinsky|Bragar|Faruqi|Schall|Gross Law|Bronstein|תביעה ייצוגית|משקיעים שהפסידו/.test(t)) return { type: 'law_firm', base: 2 };
  if (/(הגדיל[הו]?|צמצמ[הו]?|הקטינ[הו]?|הפחית[הו]?|הגדלת|רכש[הו]?|מכר[הו]?)[^;]{0,40}(ההחזקה|אחזקה|החזקה|מספר המניות|את החזקתה)|החזקת [A-Z][\w ]+ ירדה|ברבעון (הראשון|השני|השלישי|הרביעי)[^;]{0,25}(החזקה|אחזקה)/.test(t) && /ברבעון|MarketBeat|13F/.test(t)) return { type: 'holdings_13f', base: 4 };
  // ---- hard corporate events
  if (/(הגיש[הה]?|מגיש[הה]?|הגישו|ביקש[הה]?|מבקש[הה]?) (בקשה )?(ל|להגנה לפי )?(פרק 11|פשיטת רגל|הגנה מפני נושים|Chapter 11)|פושט[תה]? רגל|הוכרזה? פשיטת רגל/.test(t) && !rumor && !/זכיין|ספק|לקוח|שותפ|מבקשות|מבקשת מבית|נכסים|דחות|מכירת רישיון|לפי דיווח/.test(t)) return { type: 'bankruptcy', base: 74 };
  if (/עצירת מסחר|הושעה המסחר|הפסקת מסחר במניית|Trading halt/i.test(t)) return { type: 'halt', base: 62 };
  if (/דוח שורט|Short report|Hindenburg|Muddy Waters|Citron/i.test(t) && !/לפי דיווח/.test(t)) return { type: 'short_report', base: 58 };
  if (/מצטרפת למדד S&P 500|תתווסף למדד S&P 500|תצטרף למדד S&P 500|הצטרפה למדד S&P 500|נכנסת ל-?S&P 500/.test(t)) return { type: 'index_add', base: 62 };
  // ---- analyst (never push): base low, tiny bumps
  // An analyst call is about one instrument: a rating, a price target, an upgrade, a downgrade or an EPS estimate
  // for a named stock. A research firm's market data or price forecast is not an analyst call (Ori, 31.12.2026),
  // so the action now needs a ticker to type as analyst, and the bare "הורידה את תחזית" phrase is gone from the
  // branch: inside a TrendForce memory-price headline it was a forecast revision, and it silenced the card.
  const AN_ACTION = new RegExp(
    'מחיר(?:\\s+ה)?יעד|יעד(?:\\s+ה)?מחיר|' + W('יעד', '') + '[^;\\n]{0,18}(?:דולר|אירו|ליש"ט|\\$)|price target|Overweight|Outperform|Underweight|Underperform|Equal.?Weight|Market Perform|Neutral\\b|Buy\\b|Sell\\b|Hold\\b'
    + '|משדרג|מדרג|הוריד[הו]? (?:את )?הדירוג|הורידה דירוג|העל[הת][הה]? (?:את )?הדירוג|העלתה דירוג|מורידה את הדירוג|מעלה את הדירוג'
    + '|הוריד[הו]? (?:את )?ההמלצה|העל[הת][הה]? (?:את )?ההמלצה|שינ[הת][הה]? (?:את )?ההמלצה|Zacks|זאקס|Rank #?\\d'
    + '|פותח?ת? (?:בסיקור|בכיסוי)|החלה לסקר|חידשה סיקור|קריאה שניונית|קריאה משנית'
    + '|תחזית EPS|אומדן EPS|(?:הוריד[הו]?|הפחית[הו]?) (?:את )?(?:תחזית|אומדן) EPS');
  if (AN_ACTION.test(t) && tk.length && !/תוצאות|רבעון/.test(t.slice(0, 50))) {
    let b = 12; const ch = t.match(/מ-?\s?(\d[\d.,]*)\s*ל-?\s?(\d[\d.,]*)/); if (ch) { const p = Math.abs(+ch[2].replace(/,/g, '') / +ch[1].replace(/,/g, '') - 1) * 100; if (p >= 15) b += 10; else if (p >= 8) b += 4; }
    if (/משדרג|מורידה? (את )?הדירוג|הורידה דירוג|downgrade|upgrade/i.test(t)) b += 8;
    if (/שומרת|שמרה|חוזרת על|הותירה|נשאר/.test(t)) b -= 6;
    const rk = rank;
    if (rk <= 30 && /משדרג|מורידה? (את )?הדירוג|הורידה דירוג|העלתה דירוג|מעלה את הדירוג|downgrade|upgrade/i.test(t) && !/שומר|חוזר/.test(t)) b = 38; // engagement lane: big-name rating change, capped
    return { type: 'analyst', base: Math.min(b, 38) };
  }
  // ---- insider / dividends / buybacks
  if (/מכר[וה] מניות|רכש[הו] מניות בהיקף|עסקת פנים|Form 4|קנה מניות ב|מכירת מניות של|בידי דירקטור|רכיש[הת]? [\d,]{2,} מניות/.test(t)) return { type: 'insider', base: maxAmt >= 0.1 ? 40 : maxAmt >= 0.02 ? 28 : 8 };
  if (/דיבידנד/.test(t)) { if (/הושעה|בוטל|ביטול|הופחת|קיצוץ/.test(t)) return { type: 'dividend_cut', base: 62 }; if (/העלאת הדיבידנד|העלתה את הדיבידנד|הגדילה את הדיבידנד/.test(t) && maxPct >= 10) return { type: 'dividend_hike', base: 36 }; return { type: 'dividend', base: 10 }; }
  if (/רכישה חוזרת|רכישה עצמית|הרשאת רכישה/.test(t)) return { type: 'buyback', base: maxAmt >= 10 ? 52 : maxAmt >= 2 ? 38 : 14 };
  // ---- management
  if (/(?<!ס)מנכ"?ל|(?<!ס)מנכ״ל|CEO|CFO|סמנכ"?ל(ית)? הכספים|סמנכ"לית|יו"?ר|יו״ר|נשיא החברה|COO/.test(t) && /מינוי|מינה|מינתה|מונה|מתמנה|תחליף|מתפטר|התפטר|פורש|פרש|הודח|מפטר|פיטר|הוחלף|יחליף|יורש|עוזב|עזב|עזיבת|יתמנה/.test(t) && !/ערכאת|בית המשפט|תביעה|התנצל|מנכ.?ל (Flipkart|בית|חטיבת|פעילות|יחידת|אזור|סניף)|דירקטור|לדירקטוריון/.test(t)) {
    const role = /(?<!ס)מנכ"?ל|(?<!ס)מנכ״ל|CEO/.test(t) ? 'ceo' : /CFO|סמנכ"?ל(ית)? הכספים|סמנכ"לית/.test(t) ? 'cfo' : /יו"?ר|יו״ר/.test(t) ? 'chair' : 'other';
    let b = { ceo: 70, cfo: 50, chair: 54, other: 32 }[role]; if (/התפטר|הודח|פיטר|פורש|פרש|עוזב|עזב/.test(t)) b += 8; if (rumor || /מתכנן|נעזרת/.test(t)) b -= 18;
    return { type: 'mgmt', base: b, role };
  }
  // ---- guidance / earnings
  const raise = /(העלת[הה]?|מעלה|העלאת|מעלות|הועלתה) (את )?(ה)?תחזית|תחזית[^;]{0,25}הועלתה/.test(t), cut = /(קיצו[ץצ]|הפחית[הה]?|הורידה|מורידה|חתכה|חותכת|הפחתת|קיצוץ) (ב|את )?(ה)?תחזית|תחזית[^;]{0,40}מתחת לצפי/.test(t);
  const earn = !/סקירת [A-Z]/.test(t) && !/שיחת תוצאות|נקבעה|תתקיים|מכחיש|הכחיש|ללא קשר/.test(t) && new RegExp('תוצאות|' + W('דוח', '(?:ות)?') + '|הכנסות|מכירות|EPS|' + W('רווח', '(?:ים|י)?') + '|הפסד|Core FFO').test(t) && /תוצאות (ה?רבעון|ה?רבעוניות|כספיות|הדוח|שנתיות|Q\d)|דוח(ות)? (רבעוני|שנתי|כספי)|רבעון (ראשון|שני|שלישי|רביעי)|ברבעון|Q[1-4]\b|FY ?\d{2}|הכנסות|רווח (למניה|נקי|תפעולי)|EPS|מכירות (ברבעון|הרבעון)|הפסד (נקי|למניה)/.test(t) && !/מועד פרסום|תפרסם|צפויה לפרסם|יפרסם|שיחת ועידה|ישתתפ|בכנס/.test(t.slice(0, 80));
  if (/אזהרת רווח|פרסום מוקדם|preannounce/i.test(t)) return { type: 'preannounce', base: 72 };
  const hasRevEps = /הכנסות|מכירות|EPS|רווח (למניה|מתואם|נקי)|Core FFO/.test(t) && /\d/.test(t);
  if ((raise || cut) && !hasRevEps && !/סקירת|Kalkine|צופה|מעריך/.test(t) && tk.length) return { type: 'guidance', base: 64, dir: cut ? -1 : 1 };
  if (earn && /\d/.test(t)) {
    const beat = /מעל (ה)?(צפי|הציפיות|התחזית|קונצנזוס)|הכתה|הפתיעה לטובה|beat/i.test(t), miss = /מתחת ל(צפי|ציפיות|תחזית|קונצנזוס)|פספסה|הפתיעה לרעה|miss/i.test(t);
    let b = 44, dir = 0;
    if (beat || miss) { b += 24; dir = beat ? 1 : -1; }
    const vs = t.match(/([\d.,]+)\s*(מיליארד|מיליון)?[^;\d]{0,30}מול (?:ה)?צפי(?: של| ה?מצוטט)? ([\d.,]+)/);
    let sur = 0; if (vs) { const a1 = +vs[1].replace(/,/g, ''), e1 = +vs[3].replace(/,/g, ''); if (e1) { sur = (a1 / e1 - 1) * 100; if (!beat && !miss) { b += 20; dir = sur >= 0 ? 1 : -1; } } }
    const s = Math.max(Math.abs(sur), 0); if (s >= 10) b += 8; else if (s >= 4) b += 4;
    if (/שיא/.test(t)) b += 3; if (raise) { b += 10; if (!dir) dir = 1; } if (cut) { b += 10; if (!dir) dir = -1; }
    return { type: 'earnings', base: b, dir, sur };
  }
  if (earn) return { type: 'earnings_headline', base: 8 };
  if (/עמוד הסטטוס|דף הסטטוס|עדכון מצב|סומנו כפתורות|מגה.?ואט|גיגה.?ואט|\bPPA\b|הסכם רכישת חשמל|רכישת חשמל|רכישת אנרגיה/.test(t)) return { type: 'status_or_ppa', base: 14 };
  // ---- M&A
  if (new RegExp(W('רוכש', '(?:ת)?') + '|' + W('רכיש', '(?:ה|ת)') + '|' + W('נרכש', '(?:ה|ו)?') + '|' + W('מיזוג', '(?:ים)?') + '|' + W('מתמזג', '(?:ת|ים|ות)?') + '|' + W('השתלטות') + '|' + W('פיצול', '(?:ים)?') + '|(?<![א-ת])ספין(?![א-ת])|הצעת רכש|הצעה לרכישה|acquire|acquisition|merger|buyout|take[- ]?private|תמכור את|מוכרת את|מכירת (פעילות|חטיבת|חברת)').test(t) && !/הנפקה/.test(t.slice(0, 20)) && !/בידי דירקטור|עסקת פנים|Form 4|רכיש[הת]? [\d,]{2,} מניות/.test(t)) {
    let b = rumor ? 38 : 56; if (/ללא הצעת|אין הצעה|לא הוכרז|לא הודיעה|לא הושלמה|טרם נקבע|ללא הכרזה/.test(t)) b -= 24; if (/נכס|בניין|Square|Street|משרדי|מגרש/.test(t)) b -= 22; const done = /השלימה את|הושלמה|השלמת/.test(t); if (done) b = 50;
    if (maxAmt >= 50) b += 34; else if (maxAmt >= 10) b += 28; else if (maxAmt >= 2) b += 20; else if (maxAmt >= 1) b += 14; else if (maxAmt >= 0.3) b += 6; else b -= 18;
    if (/מימון|תמחור|איגרות חוב|אג"ח|GPU|רכישת (שרתים|שבבים)/.test(t)) return { type: 'financing', base: 28 };
    return { type: 'ma', base: b, size: maxAmt, rumor, done };
  }
  // ---- regulatory / legal
  if (/FDA/.test(t)) {
    if (/דחה|דחיית|מכתב תגובה מלא|CRL|סירב|עצר[הה]? את/.test(t)) return { type: 'fda_reject', base: 72 };
    if (/אישר|אישור|אושר|קיבלה אישור/.test(t) && !/שיתוף פעולה|מרחיבות|המאושר|יבוצע/.test(t)) return { type: 'fda_approve', base: /510\(k\)|קטטר|התקן|מכשיר|פלטפורמה|תוספת התוויה/.test(t) ? 40 : 56 };
    if (/שלב (2|3|II|III)|ניסוי/.test(t) && /(עמד|הצליח|לא עמד|כשל|נכשל)/.test(t)) return { type: 'trial', base: /נכשל|כשל|לא עמד/.test(t) ? 70 : 60 };
  }
  if (/(שלב (2|3)|ניסוי קליני)/.test(t) && /(נכשל|כשל|לא עמד ביעד|עמד ביעד|הצליח|תוצאות חיוביות)/.test(t)) return { type: 'trial', base: /נכשל|כשל|לא עמד/.test(t) ? 70 : 58 };
  if (/FTC|DOJ|משרד המשפט|SEC\b|בית המשפט|שופט|הנציבות האירופית|CMA|בית הדין|רגולטור|ITC|FCC/.test(t)) {
    const decided = /אישר[הו]?|דחת[הו]?|החליט|קנס|(?<![א-ת])פסק(?:ה|ו)?(?![א-ת])|הכריע|הטיל|הורה|ביטל|(?:חסמ(?:ה|ו|ים)?|חסם(?![א-ת]))|אושרה|הסדר/.test(t) && !/לא פסק|טרם|מבקש|עתירה|דורש|צפוי|עשוי|טוען|לבדיקה|תעריף/.test(t);
    if (decided) { let b = 38; if (maxAmt >= 1) b = 66; else if (maxAmt >= 0.1) b = 48; if (/חסם|חוסם|מונע|מאשר את (המיזוג|הרכישה)|אישר את (המיזוג|הרכישה)/.test(t)) b = Math.max(b, 66); return { type: 'legal', base: b }; }
    return { type: 'legal_soft', base: 18 };
  }
  // ---- macro
  if (macroItem || /הפד|ECB|בנק ישראל|BoJ|BoE/.test(t)) {
    const cb = /החליט|הותיר|הותירה|העלה את הריבית|הוריד את הריבית|החלטת ריבית|הפחית[הה]? ריבית|העלתה ריבית/.test(t) && /ריבית/.test(t) && !stmt && !/דרישה|דרישתו|דורש|חזר|קורא|אין החלטה|ללא החלטה/.test(t);
    if (cb) return { type: 'cb', base: /הפד|Fed|FOMC/.test(t) ? 84 : /ECB|BoE|BoJ|בנק ישראל|בנק אנגליה|בנק יפן/.test(t) ? 66 : 28 };
    // US scope also covers the אמריקאי forms and the named US data publishers (Ori, 30.12.2026), so an
    // "אמריקאי" GDP line or an EIA/API/DOE/Census/Baker Hughes release is typed as US data, not macro_other.
    const usForms = /ארה"?ב|ארה״ב|ארצות הברית|אמריקא|BEA|BLS|\bAPI\b|\bEIA\b|\bDOE\b|Census|Baker Hughes/;
    // אמריקה also names Latin America: דרום אמריקה, מרכז אמריקה, אמריקה הלטינית and לטינו-אמריקה are not US
    // headlines, so those must not be typed as US data (Ori, 30.12.2026).
    const nonUsAmerica = /(?:דרום|מרכז|לטינו[\s-]?)\s*אמריק[א-ת]*|אמריקה הלטינית/g;
    // Strip those forms out of the text and test what is left, so a headline that names ארה"ב or EIA alongside
    // אמריקה הלטינית stays US: only the America form itself must not count.
    const us = usForms.test(t.replace(nonUsAmerica, ' '));
    const big = /CPI|PCE|מדד המחירים לצרכן|מדד המחירים ליצרן|אינפלציית|תמ"?ג|GDP|NFP|דוח התעסוקה|משרות (שנוספו|חדשות)|שיעור האבטלה|ריבית הפד/.test(t) && !/אמון|ציפיות|תביעות|JOLTS|משרות פנויות|מניות|חוזי|Nikkei|שימוע/.test(t);
    const sur = /מעל (ה)?(צפי|תחזית|הציפיות|קונצנזוס)|מתחת ל(צפי|תחזית|ציפיות|קונצנזוס)|הפתיע|לעומת צפי|מול צפי|לעומת תחזית/.test(t);
    // Inventory/stockpile words type a headline as macro data only alongside a named publisher, so a generic
    // headline with תפוקה or אחסון is not swallowed into the data branch (Ori, 30.12.2026). A statement stays a
    // statement even when it quotes a number: the data branch no longer captures it.
    const dataCore = /אינפלציה|מדד|PMI|CPI|PCE|PPI|תמ"?ג|GDP|אבטלה|תעסוקה|משרות|ייצור תעשייתי|מכירות קמעונאיות|סחר חוץ|מאזן סחר|צמיחה|ISM|הוצאות משקי הבית|הזמנות|יצוא|יבוא/.test(t) && /\d/.test(t);
    const dataExtra = DATA_PUBLISHER.test(t) && /מלאי|מלאים|אחסון|תפוקה|קידוח|stockpile|inventor/i.test(t) && /\d/.test(t);
    const data = (dataCore || dataExtra) && !stmt;
    if (data) {
      if (us && big) return { type: 'macro_us_key', base: sur ? 86 : 66, sur };
      if (us) return { type: 'macro_us', base: sur ? 56 : 28, sur };
      const major = /אירו|גוש|גרמניה|בריטניה|יפן|סין|ישראל/.test(t); return { type: 'macro_other', base: major ? (sur ? 46 : 26) : 14, sur };
    }
    if (/OPEC|אופ"?ק|אופק\+/.test(t) && /החליט|הסכימו על|הגדל|הפחת/.test(t) && !/הדגישו|הוולונטריות|אמר|מדגיש/.test(t)) return { type: 'opec', base: 68 };
    if (/מכס(ים)?|סנקציות|אמברגו/.test(t) && /\d+%|הוטלו|הוטל|אושרו|נכנס|חותם|נחתם|הוכרזו/.test(t) && !stmt) return { type: 'tariff', base: 62 };
    if (new RegExp(W('תקיפ', '(?:ה|ות)') + '|הותקפ|הפצצה|(?<![א-ת])פיצוצ(?:ים)?(?![א-ת])|הפסקת אש|הסכם שלום|הורמוז|מכליות|חסימת מצר|פלישה|הוטבע|הוטבעה|(?<![א-ת])כורה(?![א-ת])|מוקשים').test(t)) {
      // 16 clears the normal day floor (T0 10) and sits one point under the weekday night bar (17), so a geo
      // statement is held overnight and released at 07:00 instead of being dropped by the midnight floor reset.
      if (stmt) return { type: 'geo_statement', base: 16 };
      let b = 46; if (/נפט|גז|הורמוז|מכליות|שבבים|מצר|תעלת|ים האדום|נמל/.test(t)) b += 14; if (/הרוגים|הרוג|\d+ (פצועים|ספינות|מכליות)/.test(t)) b += 4; if (rumor) b -= 10;
      return { type: 'geo_hard', base: b };
    }
    // A research firm's price or market forecast is macro commentary, not a statement of position (Ori,
    // 31.12.2026). Without this line a TrendForce price forecast that says "מעריכה" typed as macro_statement
    // and was muted, while the same story worded without the verb pushed.
    if (RESEARCH_FIRM.test(t)) return { type: 'macro_other_item', base: 14 };
    // A statement by a senior foreign official on a geopolitical subject takes the geo lane even when the headline
    // has no geo keyword (Ori, 31.12.2026). Same 16 as the keyword lane, so it is held overnight, not dropped.
    if (isGeoStatement(t, stmt)) return { type: 'geo_statement', base: 16 };
    // A statement or announcement that reports a military action is an event and takes the same class (Ori, 2.1.2027).
    if (isMilitaryEventStatement(t)) return { type: 'geo_statement', base: 16, milEvent: true };
    if (stmt) return { type: 'macro_statement', base: 10 };
    return { type: 'macro_other_item', base: 14 };
  }
  // ---- corporate events with magnitude
  if (/ריקול|Recall/.test(t)) return { type: 'recall', base: 46 };
  if (/פריצה|מתקפת סייבר|תקלה|הפסקת שירות|השבתה/.test(t) && !stmt && !/נפתרה|נפתרו|קצרה|עמוד הסטטוס|סומנו|מסומנת|מוגבל/.test(t)) return { type: 'incident', base: mega || (rank <= 100) ? 46 : 28 };
  if (/פיטורים|קיצוץ (של )?[\d,]+ משרות|מפטרת|יפוטרו/.test(t)) { const n = (t.match(/([\d,]{3,}) (משרות|עובדים)/) || [])[1]; return { type: 'layoffs', base: n && +n.replace(/,/g, '') >= 1000 ? 48 : 30 }; }
  if (/פיצול מניות|Stock split/i.test(t)) return { type: 'split', base: 44 };
  if (/הנפקה|IPO/.test(t)) return { type: 'ipo', base: maxAmt >= 1 ? 44 : 22 };
  if (/(חתמה|חתם|זכתה|זכה|הוענק|הוענקה|אישר[הו]? (חוזה|הזמנה)|הזמנה של|הסכם (לאספקה|רב.?שנתי|ל-))/.test(t) && !/אג"ח|תעריף|רישוי|אבני דרך/.test(t) && maxAmt >= 1) return { type: 'big_contract', base: maxAmt >= 10 ? 62 : 46 };
  if (/זינק|זינקה|צנח|צנחה|ירדה|עלתה|ירד|עלה|נפל|נפלה/.test(t) && /(המניה|מניית|מניה)/.test(t) && maxPct >= 3 && /(בטרום|בפתיחה|במסחר|ביום|היום|אחרי השעות|בשעות המסחר המורחבות|לאחר הדוח|בעקבות)/.test(t) && !/בחודש|בשבוע|מאז|בשנה|מתחת לשיא|מהשיא/.test(t)) {
    let b = maxPct >= 15 ? 64 : maxPct >= 10 ? 58 : maxPct >= 6 ? 46 : 30; if (/במסחר המוקדם|טרום|Pre-?market|אחרי השעות|בשעות המסחר המורחבות|לאחר הדוח/.test(t)) b += 4; return { type: 'move', base: b, pct: maxPct };
  }
  if (/שפל 52 שבועות|שיא 52 שבועות|ממוצע נע/.test(t)) return { type: 'technical', base: 8 };
  // UPGRADE ONLY (Ori, 31.12.2026): contract_major replaces the pr class and nothing else. A no-amount contract that
  // meets every condition but would already be typed anything other than pr keeps today's exact type and score, so
  // this can only ever lift a pr card into eligibility, never lower or reclassify another class.
  if (PR_RE.test(t) && isContractMajor(t, tk, rank, maxAmt)) return { type: 'contract_major', base: CONTRACT_MAJOR_BASE };
  if (PR_RE.test(t)) return { type: 'pr', base: maxAmt >= 1 ? 30 : 16 };
  return { type: 'other', base: 14 };
}

// Classes that must never notify, whatever the dynamic floor is. The push wiring skips these explicitly
// (push-news.cjs reads the ineligible flag) instead of relying on the capped score being under a floor that can
// fall to 6 on a quiet evening. pr keeps its large-$ exception.
const INELIGIBLE_TYPES = new Set(['analyst', 'law_firm', 'holdings_13f', 'technical', 'earnings_headline', 'macro_statement', 'dividend', 'pr']);
const isIneligible = (d) => !!d && INELIGIBLE_TYPES.has(d.type) && !(d.type === 'pr' && (d.base || 0) >= 28);

// score(article, ctx) -> { score: 0..100, type, why, d, rank, ineligible }. article = toScorerArticle() shape. ctx = { rank }.
function score(a, ctx = {}) {
  const t = a.title; const tk = (a.tickers || '').split(' ').filter(Boolean);
  const ranks = ctx.rank || {};
  const rank = tk.length ? Math.min(...tk.map((s) => ranks[s] || 9999)) : 9999;
  const d = detect(t, a, rank); let s = d.base; const why = [d.type + ':' + d.base];
  // fame / relevance (device-independent)
  let fame = 0; if (tk.some((x) => MEGA.has(x))) fame = 14; else if (rank <= 30) fame = 9; else if (rank <= 100) fame = 5; else if (rank <= 500) fame = 2;
  if (!tk.length && FAMOUS_RE.test(t)) fame = Math.max(fame, 6);
  if (tk.some((x) => IL.has(x)) || /טבע\b|אלביט|צ'ק פוינט|וויקס|בנק ישראל|שקל/.test(t)) fame += 6;
  if (!['analyst', 'law_firm', 'pr', 'earnings_headline', 'dividend', 'technical', 'macro_statement', 'geo_statement', 'contract_major'].includes(d.type)) { s += fame; if (fame) why.push('fame+' + fame); }
  else if (fame >= 9) { s += 3; why.push('fame+3'); }
  // specificity
  if (/[\d]/.test(t) && /(\$|%|מיליארד|מיליון)/.test(t) && !['analyst', 'law_firm', 'pr', 'geo_statement', 'contract_major'].includes(d.type)) { s += 3; why.push('numbers+3'); }
  // freshness / provenance penalties
  const late = a.late === 'True'; const stale = staleDays(t, a.date);
  if (late || stale > 2) { s = Math.min(s * 0.55, 45); why.push('stale×0.55,cap45'); }
  if (/קריאה שניונית|קריאה משנית/.test(t)) { s -= 8; why.push('secondary-8'); }
  if (/טרם אומת|לא אומת|ללא אימות|\(דיווח, לא/.test(t) && !['ma'].includes(d.type)) { s -= 10; why.push('unverified-10'); }
  if (isStatement(t) && !['geo_statement', 'macro_statement', 'analyst'].includes(d.type)) { s -= 8; why.push('statement-8'); }
  // The aggregator discount does not apply to contract_major: the class already requires a major counterparty, a
  // signed or awarded contract and a defined term, and the discount would silently switch the class off whenever an
  // aggregator is the only carrier of an award (n-16889 itself is GuruFocus-only). Every other type is unchanged.
  if (d.type !== 'contract_major' && (/לפי (StockTwits|Kalkine|Longbridge|TIKR|MarketBeat|StockAnalysis|GuruFocus|Gokhshtein|Tickerreport|TokenPost|Quiver)/.test(t) || /^(MarketBeat|StockAnalysis|GuruFocus|TIKR|TipRanks)/.test(a.source || ''))) { s -= 8; why.push('aggregator-8'); }
  if (a.dup_of) { s = Math.min(s, 30); why.push('dup:cap30'); }
  // Hard-out classes never notify, day or night. The cap keeps their score low for display, but eligibility is
  // decided by isIneligible() below rather than by the score happening to sit under a dynamic floor that can drop
  // to its minimum of 6. Exception: a PR / financing item whose base is already >= 28 (large disclosed $ amount)
  // stays eligible. geo_statement is not hard-out any more (Ori, 30.12.2026): a statement of position tied to a
  // hard geopolitical event is held at night and released at 07:00 like any other item.
  const OUT_CAP = { analyst: 6, law_firm: 6, holdings_13f: 6, technical: 6, earnings_headline: 6, macro_statement: 6, dividend: 6, pr: 6 };
  const out = isIneligible(d);
  if (OUT_CAP[d.type] != null) {
    if (s > OUT_CAP[d.type]) { why.push('outcap' + OUT_CAP[d.type]); s = OUT_CAP[d.type]; }
  }
  // A major contract gets a ceiling instead of a hard-out: it must clear the day floor and stay under the weekday
  // night bar (17), so at night it is held for 07:00 rather than sent overnight (Ori, 31.12.2026).
  if (d.type === 'contract_major' && s > CONTRACT_MAJOR_MAX) { why.push('cap' + CONTRACT_MAJOR_MAX); s = CONTRACT_MAJOR_MAX; }
  s = Math.max(0, Math.min(100, Math.round(s)));
  return { score: s, type: d.type, why: why.join(' ') + (out ? ' ineligible' : ''), d, rank, ineligible: out };
}

// ---------- push title builder (deterministic, <= 60 chars, notification only) ----------
const MAXLEN = 60;
function clean(t, hasTk) {
  if (hasTk) { const i = t.indexOf(':'); if (i > 0 && i <= 60 && !/[;\d]/.test(t.slice(0, i)) && !/^(פורסם|הודעת|עדכון)/.test(t)) t = t.slice(i + 1).trim(); }
  return t.replace(/^(פורסם באיחור [-|]\s*)/, '').replace(/^(הודעת [^|]{2,40}\|\s*)/, '').replace(/^\d{1,2} ב\S+ \|\s*/, '').replace(/^(עדכון ל-n-\d+\s*[,|]?\s*|עדכון ותיקון\s*\|\s*|השלמה ל[^|]+\|\s*)/, '')
    .replace(/^[^:()]{2,60}\(([A-Z][A-Z0-9.\-]{0,9})\):\s*/, '').replace(/^[A-Za-z][\w &.,'’\-]{1,40}:\s*/, '').replace(/^לפי [^,:]{2,40},\s*/, '').replace(/\s*\((?:PR Newswire|Business Wire|Reuters[^)]*|GlobeNewswire|קריאה[^)]*)\)\s*$/, '').trim();
}
function trunc(s, n) { if (s.length <= n) return s; const cut = s.slice(0, n - 1); const i = cut.lastIndexOf(' '); return (i > n * 0.55 ? cut.slice(0, i) : cut).replace(/[,;:\-–]\s*$/, '') + '…'; }
const money = (b) => b >= 1 ? '$' + (b >= 100 ? Math.round(b) : (+b.toFixed(1))) + 'B' : '$' + Math.round(b * 1000) + 'M';
function pfx(a, one) { const tk = (a.tickers || '').split(' ').filter(Boolean); if (!tk.length) return ''; return (tk.length === 1 || one) ? tk[0] : tk.slice(0, 2).join('/'); }
const EMOJI = { ma: '🤝', earn_up: '🟢', earn_down: '🔴', guide_up: '📈', guide_down: '📉', fda_approve: '💊', fda_reject: '⛔', trial: '🧪', mgmt: '👤', cb: '🏦', macro: '📊', geo: '🌍', oil: '🛢️', legal: '⚖️', bankruptcy: '🚨', halt: '⏸️', move_up: '🚀', move_down: '🔻', split: '✂️', index: '➕', short: '🕳️', contract: '🧾', recall: '🔧', incident: '⚠️', layoffs: '✂️', buyback: '💰', dividend: '💵', default: '📰' };
function build(a, r) {
  const t = a.title, c = clean(t, !!(a.tickers || '').trim()), P = pfx(a), d = r.d;
  const fit = (emoji, p, b) => { const lead = emoji + ' ' + (p ? p + ': ' : ''); return lead + trunc(b, MAXLEN - lead.length); };
  const first = (s) => s.split(/[;؛]|\s[–-]\s/)[0].trim();
  switch (r.type) {
    case 'ma': {
      const P1 = pfx(a, true); let m = t.match(/תמכור את (.+?) ל-?(.+?) תמורת ([^;,]+)/); if (m) return fit(EMOJI.ma, P1, `מוכרת ${trunc(m[1], 18)} ל-${trunc(m[2], 14)} ב-${money(d.size)}`);
      m = c.match(/(השלימה את )?רכישת (?:חברת )?([^,;:()]+?)(?: בעסקת| ב-?\$| ב\d| בשווי| תמורת| לפי| מ-| מקרנות| בברזיל|,|;|$)/);
      const tgt = m ? trunc(m[2].trim(), 24) : null; const size = d.size > 0 ? ' ב-' + money(d.size) : '';
      if (tgt) return fit(EMOJI.ma, P1, `${d.done ? 'השלימה רכישת' : d.rumor ? 'בוחנת רכישת' : 'רוכשת את'} ${tgt}${size}`);
      return fit(EMOJI.ma, P1, first(c)); }
    case 'earnings': {
      const c2 = c.replace(/\b(Q\d|FY\d*)\b/g, ''); const rev = c2.match(/הכנסות[^\d]{0,25}([\d.,]+) (מיליארד|מיליון)/), est = c.match(/מול (?:ה)?צפי(?: של| ה?מצוטט)? ([\d.,]+)( מיליארד| מיליון)?/), eps = c.match(/(?:EPS|רווח (?:מתואם )?(?:למניה )?(?:של )?)[^\d]{0,12}([\d.]+) דולר/);
      const up = d.dir > 0, em = d.dir === 0 ? EMOJI.default : up ? EMOJI.earn_up : EMOJI.earn_down; const parts = [];
      if (rev) parts.push(`הכנסות $${rev[1]}${rev[2] === 'מיליארד' ? 'B' : 'M'}`);
      else if (eps) parts.push(`EPS $${eps[1]}`);
      if (est && rev) parts.push(`מול צפי ${est[1]}`);
      else if (/מעל (ה)?(צפי|הציפיות|קונצנזוס)/.test(c)) parts.push('מעל הצפי'); else if (/מתחת ל(צפי|ציפיות|קונצנזוס)/.test(c)) parts.push('מתחת לצפי');
      if (/העלאת תחזית|העלתה את התחזית/.test(c)) parts.push('והעלאת תחזית'); if (/קיצוץ תחזית|הורידה את התחזית/.test(c)) parts.push('וקיצוץ תחזית');
      if (!parts.length || (!rev && !eps && parts.length < 2)) return fit(em, P, first(c));
      return fit(em, P, parts.join(' ')); }
    case 'guidance': return fit(d.dir > 0 ? EMOJI.guide_up : EMOJI.guide_down, P, first(c));
    case 'preannounce': return fit(EMOJI.guide_down, P, first(c));
    case 'fda_approve': { const m = c.match(/FDA (?:אישר את|אישרה את) ([^;,]+?)(?: לטיפול| לדימות| בגישה| להפחתת| ל-|;|,|$)/) || c.match(/אישור FDA(?: 510\(k\))? ל-?([^;,]+?)(?: לדימות| להפחתת| לסגירת|;|,|$)/); if (!m) return fit(EMOJI.fda_approve, P, first(c)); const ph = trunc(m[1].trim().replace(/^(מכשור|התקן|מכשיר|פלטפורמת|קטטר|מוצר|תרופה|מערכת) /, '').replace(/^ה-?(?=[A-Z])/, '').replace(/^ה(?=\S)/, ''), 30); return fit(EMOJI.fda_approve, P, `אישור FDA ל${/^[\u0590-\u05FF]/.test(ph) ? '' : '-'}${ph}`); }
    case 'fda_reject': case 'trial': return fit(r.type === 'trial' ? EMOJI.trial : EMOJI.fda_reject, P, first(c));
    case 'mgmt': { const m = t.match(/([A-Z][\w.'’-]+(?: [A-Z][\w.'’-]+){1,2}) (מונה|ימונה|מונתה|מתפטר|מתפטרת|פורש|פורשת)[^;,]*?(?:ל|-)(מנכ"ל|מנכ״ל|CEO|CFO|COO|סמנכ"ל הכספים|יו"ר|יו״ר)/); if (m) return fit(EMOJI.mgmt, P, `${m[1]} ${m[2]} ל${m[3].replace(/^CEO$/, '-CEO').replace(/^CFO$/, '-CFO').replace(/^COO$/, '-COO')}`.replace('ל-', 'ל-')); return fit(EMOJI.mgmt, P, first(c)); }
    case 'cb': return fit(EMOJI.cb, P, first(c));
    case 'macro_us_key': case 'macro_us': case 'macro_other': return fit(EMOJI.macro, P, first(c));
    case 'opec': case 'geo_hard': case 'tariff': return fit(/נפט|גז|הורמוז|מכליות/.test(c) ? EMOJI.oil : EMOJI.geo, P, first(c));
    case 'legal': return fit(EMOJI.legal, P, first(c));
    case 'bankruptcy': return fit(EMOJI.bankruptcy, P, first(c));
    case 'halt': return fit(EMOJI.halt, P, first(c));
    case 'move': return fit(/עלתה|זינק|עלה/.test(c) ? EMOJI.move_up : EMOJI.move_down, P, first(c));
    case 'split': return fit(EMOJI.split, P, first(c)); case 'index_add': return fit(EMOJI.index, P, first(c)); case 'short_report': return fit(EMOJI.short, P, first(c));
    case 'big_contract': case 'contract_major': return fit(EMOJI.contract, P, first(c)); case 'recall': return fit(EMOJI.recall, P, first(c)); case 'incident': return fit(EMOJI.incident, P, first(c));
    case 'layoffs': return fit(EMOJI.layoffs, P, first(c)); case 'buyback': return fit(EMOJI.buyback, P, first(c)); case 'dividend_cut': case 'dividend_hike': return fit(EMOJI.dividend, P, first(c));
    default: return fit(EMOJI.default, P, first(c));
  }
}

// ---------- volume controls (Part A review v1: daily budget, night bar, same-story window) ----------
// Notification-only: the day count, (ticker,type) last-push times and the overnight hold list live
// in a small local state file (push-news.cjs). Never news.json, never the feed, no portfolio data.
const NIGHT_BAR_WEEKDAY = 17, NIGHT_BAR_WEEKEND = 19;         // v2: the night bar stays at the old T0 + 4 (13 + 4, 15 + 4) now that T0 moved
const TMAX_WEEKDAY = 28, TMAX_WEEKEND = 30;                  // dynamic-floor ceilings
const FLOOR_MIN_WEEKDAY = 6, FLOOR_MIN_WEEKEND = 14;        // dynamic-floor bottoms (a thin day still delivers its best)
const TARGET_WEEKDAY = 160, TARGET_WEEKEND = 45;             // daily targets
const CAP_WEEKDAY = 180, CAP_WEEKEND = 55;                   // hard caps: a full stop, no bypass
const PACE_K = 0.4;                                          // floor rise per item ahead of pace (v2 formula)
const DAY_START_MIN = 7 * 60, DAY_END_MIN = 23 * 60;         // publishing day, Israel time (night = 23:00-07:00)
const NIGHT_BUMP = 4;                                        // night bar = max(T, T0 + 4)
const NIGHT_RELEASE_MAX = 12;                                 // held items released from 07:00, one by one
const STORY_WINDOW_MS = 6 * 3600e3;                          // one push per (primary ticker + tight type) per 6h
const TIGHT_TYPES = new Set(['earnings', 'guidance', 'preannounce', 'ma', 'fda_approve', 'fda_reject', 'trial', 'mgmt', 'halt', 'bankruptcy', 'recall', 'incident', 'short_report', 'move', 'cb', 'legal', 'tariff', 'opec', 'geo_hard', 'buyback', 'dividend_cut', 'dividend_hike', 'layoffs', 'big_contract', 'contract_major', 'split', 'index_add', 'ipo']);

function ilParts(now) {
  const d = now || new Date();
  const day = new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Jerusalem' }).format(d);
  const hm = new Intl.DateTimeFormat('en-GB', { timeZone: 'Asia/Jerusalem', hour: '2-digit', minute: '2-digit', hour12: false }).format(d);
  const parts = hm.split(':'); const h = +parts[0] % 24, m = +parts[1] || 0;
  const wd = new Intl.DateTimeFormat('en-US', { timeZone: 'Asia/Jerusalem', weekday: 'short' }).format(d);
  return { day, minutes: h * 60 + m, weekend: wd === 'Sat' || wd === 'Sun' };
}
const isNightIL = (minutes) => minutes >= DAY_END_MIN || minutes < DAY_START_MIN;
function targetsFor(weekend) {
  return weekend
    ? { nbar: NIGHT_BAR_WEEKEND, t0: FLOOR_WEEKEND, tmin: FLOOR_MIN_WEEKEND, tmax: TMAX_WEEKEND, target: TARGET_WEEKEND, cap: CAP_WEEKEND }
    : { nbar: NIGHT_BAR_WEEKDAY, t0: FLOOR_WEEKDAY, tmin: FLOOR_MIN_WEEKDAY, tmax: TMAX_WEEKDAY, target: TARGET_WEEKDAY, cap: CAP_WEEKDAY };
}
// Expected count by this minute of the publishing day (linear 07:00 -> 23:00 Israel).
function expectedByNow(minutes, weekend) {
  const f = Math.min(1, Math.max(0, (minutes - DAY_START_MIN) / (DAY_END_MIN - DAY_START_MIN)));
  return targetsFor(weekend).target * f;
}
// Dynamic floor (v2): T = clamp(T0 + 0.4 x (sent - expectedByNow), floor, ceiling). Ahead of pace the
// bar rises toward Tmax; behind, it sinks so a quiet afternoon still delivers the best remaining items.
function dynamicFloor(sentToday, now) {
  const p = ilParts(now);
  // Use weekday pacing during the day; preserve the existing weekend overnight hold thresholds.
  const weekendPace = p.weekend && isNightIL(p.minutes);
  const t = targetsFor(weekendPace);
  const x = t.t0 + PACE_K * (sentToday - expectedByNow(p.minutes, weekendPace));
  return Math.max(t.tmin, Math.min(t.tmax, x));
}

// ---------- eligibility (Part A: temporary fixed floor until the Worker budget is approved) ----------
const FLOOR_WEEKDAY = 10, FLOOR_WEEKEND = 15, DUP_BYPASS = 80;
function isWeekendIL(now) {
  const wd = new Intl.DateTimeFormat('en-US', { timeZone: 'Asia/Jerusalem', weekday: 'short' }).format(now || new Date());
  return wd === 'Sat' || wd === 'Sun';
}
function floorFor(now) { return isWeekendIL(now) ? FLOOR_WEEKEND : FLOOR_WEEKDAY; }
// scored = score() result; article = ORIGINAL news.json record (for suppress_push / follow-up markers, read-only)
function pushable(scored, article, now) {
  if (!scored) return false;
  if (scored.ineligible) return false;                                  // class hard-out: never notifies
  if (article && article.suppress_push === true) return false;           // read, never write
  if (isFollowUp(article || {}) && scored.score < DUP_BYPASS) return false; // one story, one push
  return scored.score >= floorFor(now);
}

module.exports = {
  score, build, detect, staleDays, amounts, isStatement, isIneligible, INELIGIBLE_TYPES, isMilitaryEventStatement,
  toScorerArticle, tickersOf, isLate, isFollowUp, loadRank,
  pushable, floorFor, isWeekendIL,
  ilParts, isNightIL, targetsFor, expectedByNow, dynamicFloor,
  FLOOR_WEEKDAY, FLOOR_WEEKEND, DUP_BYPASS, MAXLEN,
  isContractMajor, CONTRACT_VERB, CONTRACT_SOFT, CONTRACT_TERM, PR_RE, EN_MAJOR, HE_MAJOR_LONG, CONTRACT_MAJOR_BASE, CONTRACT_MAJOR_MAX,
  NIGHT_BAR_WEEKDAY, NIGHT_BAR_WEEKEND, TMAX_WEEKDAY, TMAX_WEEKEND, FLOOR_MIN_WEEKDAY, FLOOR_MIN_WEEKEND,
  TARGET_WEEKDAY, TARGET_WEEKEND, CAP_WEEKDAY, CAP_WEEKEND,
  PACE_K, DAY_START_MIN, DAY_END_MIN, NIGHT_BUMP, NIGHT_RELEASE_MAX, STORY_WINDOW_MS, TIGHT_TYPES,
};
