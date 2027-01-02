// Military-event statements (Ori, 2.1.2027): a statement or announcement that reports a military action that
// happened or is happening is an event, not a statement of position. It takes the geo_statement class (base 16, day
// floor, night hold until 07:00, same caps) instead of macro_statement / macro_other_item, which never notify.
// Warnings, advisories, threats, claims and force posture stay non-push; naming or deploying forces is background.
// The fixtures are the real headlines of the IDs Ori named, so the test fails if the rule stops recognising them.
// Run: node tests/push-military-event-regressions.mjs
import { createRequire } from 'module';
const require = createRequire(import.meta.url);
const ps = require('../scripts/push-score.cjs');

let failed = 0;
const ok = (name, cond, detail = '') => {
  if (!cond) { failed++; console.log('FAIL', name, detail); } else console.log('PASS', name);
};

const row = (id, title, over = {}) => ({
  'מזהה': id, category: 'macro', symbols: [], 'תאריך': '2027-01-02', 'הועלה': '2027-01-02 08:00',
  'כותרת': title, 'כותרת_en': title, 'summary': title, 'summary_en': title,
  'טקסט': 'x', 'טקסט_en': 'x', 'מקורות': [{ label: 'Reuters' }], ...over,
});
const DAY = new Date('2027-01-02T12:00:00+02:00');    // Saturday noon Israel: day, weekend floor
const NIGHT = new Date('2027-01-02T23:30:00+02:00');  // Saturday 23:30 Israel: night, weekend night bar
const judge = (r, now = DAY) => { const sc = ps.score(ps.toScorerArticle(r), {}); return { sc, push: ps.pushable(sc, r, now) }; };

// --- 1. the five Ori named as events: they become geo_statement, 16, and they clear the day floor
const EVENTS = [
  ['n-17122', 'פיקוד המרכז של ארה"ב: "פעולות לחימה עיקריות" נגד משמרות המהפכה; משמרות המהפכה הודיעו על "הגל הראשון" נגד מטרות אמריקניות וישראליות', 'an operation under way'],
  ['n-17132', 'איראן: מתקן הגרעין בפורדו הותקף; הארגון לאנרגיה אטומית אומר שאין סכנת זיהום רדיואקטיבי', 'a strike that happened'],
  ['n-17139', 'ירדן: ההגנה האווירית השמידה שבעה טילים בליסטיים ששוגרו מאיראן', 'an interception that happened'],
  ['n-17141', 'דובאי: הרוג ושני פצועים משברי יירוט של ההגנה האווירית בנד א-שבא', 'casualties from an interception'],
  ['n-16896', "סעודיה: החות'ים קראו לפנות מגדל בריאד; הקואליציה יירטה טיל בליסטי לעבר ריאד", 'an interception, alongside a call to evacuate'],
  ['n-17123', 'סעודיה: חמישה טילים בליסטיים ששוגרו מאיראן לעבר אל-חרג\' יורטו והושמדו', 'an interception'],
  ['n-17145', 'פיקוד המרכז: נושאות המטוסים רוזוולט ובוש ומשחתות שיגרו מטוסי קרב וטילי טומהוק בחידוש המבצע', 'weapon launches as the operation resumes (Ori, 2.1.2027)'],
  ['n-17164', 'כורדיסטן העיראקית: מפלגת KDPI אומרת שכטב"ם איראני תקף את מפקדתה במחוז ארביל', 'a strike the party reports on its own headquarters'],
];
for (const [id, title, why] of EVENTS) {
  const { sc, push } = judge(row(id, title));
  ok(`${id} (${why}) is an event at geo_statement 16`, sc.type === 'geo_statement' && sc.score === 16, `got ${sc.type} ${sc.score}`);
  ok(`${id} is no longer ineligible`, sc.ineligible === false);
  ok(`${id} pushes by day`, push === true);
}

// --- 2. the five that stay out, for their own reason
const NOT_EVENTS = [
  ['n-17125', 'צה"ל לאנשים במפעלי התעשייה הצבאית ובאתרים הגרעיניים באיראן: צאו מיד מהמקומות האלה', 'evacuation warning'],
  ['n-17127', 'ארה"ב העלתה את אזהרות הנסיעה לרמה 4, "אל תסעו", לשבע מדינות במזרח התיכון', 'travel advisory'],
  ['n-17131', 'איחוד האמירויות: מערכות ההגנה זיהו איום אווירי, והתראות חירום חוזרות נשלחו בדובאי ובאבו דאבי', 'threat and alerts, no action'],
  ['n-17135', 'משמרות המהפכה טוענים: השמדנו את משרד הביטחון של ישראל ופגענו במתקנים בבסיסים אמריקאיים בארבע מדינות במפרץ', 'a claim'],
  ['n-17120', 'ארה"ב: מנהיגי הדמוקרטים הנכנסים אומרים שהבית יצביע בשבוע הבא על חקיקת סמכויות מלחמה לסיום המלחמה באיראן', 'a scheduled future vote, not a decision taken (Ori, 2.1.2027)'],
  ['n-17094', 'לבנון: הצבא מוסר כי 24 אנשי צבא וביטחון נפצעו בהתפרעויות בביירות בליל 31 בדצמבר, בהם שני חיילים במצב קשה', 'wounded in riots, no attack'],
  ['n-17081', 'אוקראינה: שישה אזרחים נהרגו ו-15 נפצעו מאז תחילת הפסקת האש של השנה החדשה, והצבא מנה יותר מ-5,000 הפרות רוסיות', 'a toll since a ceasefire, no strike in the headline'],
];
for (const [id, title, why] of NOT_EVENTS) {
  const { sc, push } = judge(row(id, title));
  ok(`${id} (${why}) stays out of the event class`, sc.type !== 'geo_statement', `got ${sc.type}`);
  ok(`${id} does not push by day`, push === false, `score ${sc.score}`);
}

// --- 3. the night rule is unchanged: an event is held for 07:00, not dropped and not sent overnight
{
  const { sc } = judge(row('n-17139', EVENTS[3][1]), NIGHT);
  ok('an event still scores 16 at night', sc.score === 16);
  ok('the night bar still sits above the event class', ps.targetsFor(false).nbar > 16 && ps.targetsFor(true).nbar > 16,
    `weekday ${ps.targetsFor(false).nbar} weekend ${ps.targetsFor(true).nbar}`);
  // pushable() reads the fixed floor; the night hold is the wiring's job, so check it there.
  const pn = require('../scripts/push-news.cjs');
  const held = pn.scoreNewsForPush([row('n-17139', EVENTS[3][1])], { now: NIGHT, state: { day: '2027-01-02', count: 0, ids: [], story: {}, holds: [] }, rank: {}, warn: () => {} });
  ok('at night the wiring holds it for release at 07:00', held.news.length === 0 && held.held === 1, JSON.stringify({ news: held.news.length, held: held.held }));
  const day = pn.scoreNewsForPush([row('n-17139', EVENTS[3][1])], { now: DAY, state: { day: '2027-01-02', count: 0, ids: [], story: {}, holds: [] }, rank: {}, warn: () => {} });
  ok('by day the wiring sends it', day.news.length === 1 && day.held === 0, JSON.stringify({ news: day.news.length, held: day.held }));
}

// --- 4. caps, floors and the night bar are untouched by this change
ok('weekday/weekend floors unchanged', ps.FLOOR_WEEKDAY === 10 && ps.FLOOR_WEEKEND === 15);
ok('dup bypass unchanged', ps.DUP_BYPASS === 80);
ok('weekday targets unchanged', JSON.stringify(ps.targetsFor(false)) === JSON.stringify({ nbar: 17, t0: 10, tmin: 6, tmax: 28, target: 160, cap: 180 }),
  JSON.stringify(ps.targetsFor(false)));
ok('weekend targets unchanged', JSON.stringify(ps.targetsFor(true)) === JSON.stringify({ nbar: 19, t0: 15, tmin: 14, tmax: 30, target: 45, cap: 55 }),
  JSON.stringify(ps.targetsFor(true)));
ok('the hard-out class list is unchanged', ps.isIneligible({ type: 'macro_statement', base: 10 }) === true && ps.isIneligible({ type: 'geo_statement', base: 16 }) === false);

// --- 5. the rule reads Hebrew and English, and it stays narrow. These call the classifier directly, because the
// older keyword lane in front of it types some of these headlines geo_hard, which is an event class too.
const SYNTH = [
  ['הותקף אתר צבאי במזרח המדינה לפנות בוקר', true, 'Hebrew strike'],
  ['The Pentagon says two bases were struck overnight in the Gulf', true, 'English strike'],
  ['שבעה טילים בליסטיים יורטו מעל המפרץ', true, 'Hebrew interception'],
  ['כל התושבים באזור מתבקשים להתפנות מיד, מחשש לתקיפה', false, 'evacuation warning with a strike word'],
  ['המורדים טוענים שתקפו את שדה התעופה', false, 'a claim with an action verb'],
  ['ישראל מאיימת בתקיפה אם יימשך הירי', false, 'a threat'],
  ['נושאות המטוסים של הצי האמריקאי שיגרו מטוסי קרב מהמפרץ', false, 'force posture with a launch'],
  ['המשחתות שיגרו טילי טומהוק לעבר המטרות', true, 'a weapon launch is the action'],
  ['The destroyers launched Tomahawks at the sites overnight', true, 'an English weapon launch'],
  ['הקונגרס הצביע בעד סמכויות מלחמה וההחלטה התקבלה', true, 'a vote that passed'],
  ['הסנאט יצביע בשבוע הבא על סמכויות מלחמה', false, 'a scheduled future vote'],
  ['הממשלה אישרה את תקציב 2027', false, 'a decision, but not on the war'],
];
for (const [title, want, why] of SYNTH) {
  const got = ps.isMilitaryEventStatement(title);
  ok(`synthetic: ${why} -> ${want ? 'event' : 'not an event'}`, got === want, `got ${got}`);
}

console.log(failed ? `\n${failed} failed` : '\nall passed');
process.exitCode = failed ? 1 : 0;
