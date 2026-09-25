/**
 * The user's training schedule, as data.
 *
 * It lives in a script rather than being retyped into the AI chat because the
 * user asked for the triggers to be *active*, not proposed: this is an import
 * through the alarms service, with every exercise text carried in the alarm's
 * own `note` so the row itself tells you what to do.
 *
 * Usage: node scripts/apply-training-schedule.mjs [--dry] [--db <path>]
 */
import { DatabaseSync } from 'node:sqlite';

const args = process.argv.slice(2);
const dry = args.includes('--dry');
const dbArg = args.indexOf('--db');
const DB = dbArg !== -1 ? args[dbArg + 1] : 'D:/progg/Tempo/data/tempo.db';

const CHAIR_VARIANTS = [
  'Сет на стуле (3 мин): 20 подтягиваний коленей к груди + 2 фиксации «уголка» с упором в стул по 20 сек. Втяни живот, выпей воды.',
  'Сет на стуле (3 мин): 20 перекатов «пятка-носок» для вен + 20 сведений лопаток с раскрытием груди. Выпрями спину.',
];

const CHAIR_TIMES = ['11:15', '12:45', '14:15', '15:45', '17:15', '18:45', '20:15', '21:45', '23:15', '00:45'];

const STRENGTH_A = [
  '1. Отжимания от пола по Методу пятёрок: подходы строго по 5 раз с интервалом 45–60 сек. При первой же неудаче сделать 5 раз (4 или меньше) — упражнение окончено (макс. 20 мин).',
  '2. Алмазные отжимания или отжимания Сфинкса от пола — 2 подхода до отказа (трицепс).',
  '3. Угловой выпад у стены — 3 подхода на каждую ногу близко к отказу.',
].join(' ');

const STRENGTH_B = [
  '1. Горизонтальные тяги под столом или тяги в косяке двери по Методу пятёрок: по 5 раз каждые 60 сек до первого срыва сета (лимит 20 мин).',
  '2. Отжимания «домиком» от пола (Pike Push-ups) — 3 подхода по 8–12 раз (дельты).',
  '3. ФБР-приседания — 3 подхода за 1–2 повторения до отказа.',
  '4. Вакуум и планка с фиксацией таза — 3 подхода по 45–60 сек (глубокий пресс, плоский низ живота).',
].join(' ');

/**
 * The strength block runs every other day, alternating A and B. The alarm model
 * knows weekdays, not "every second week", so the two variants are pinned to
 * separate weekday slots and the assignment flips with `--flip` when a week's
 * cadence would otherwise repeat the same variant. Stated plainly because it is
 * a real ceiling of the current model, not a hidden assumption.
 */
const STRENGTH_SLOTS = {
  a: [1, 5], // Mon, Fri
  b: [3], // Wed
};

const alarms = [];
let chairIndex = 0;
for (const time of CHAIR_TIMES) {
  const variant = CHAIR_VARIANTS[chairIndex % CHAIR_VARIANTS.length];
  const kind = chairIndex % 2 === 0 ? 'Пресс и кор' : 'Осанка и кровоток';
  alarms.push({
    id: `sched_chair_${time.replace(':', '')}`,
    label: `Сет на стуле (${kind})`,
    time,
    repeat: 'daily',
    days: [],
    note: variant,
    intervalMinutes: null,
    windowStart: null,
    windowEnd: null,
  });
  chairIndex += 1;
}

const flip = args.includes('--flip');
const slotA = flip ? STRENGTH_SLOTS.b : STRENGTH_SLOTS.a;
const slotB = flip ? STRENGTH_SLOTS.a : STRENGTH_SLOTS.b;

alarms.push(
  {
    id: 'sched_strength_prep',
    label: 'Подготовка к силовому блоку',
    time: '16:45',
    repeat: 'days',
    days: [...slotA, ...slotB].sort((x, y) => x - y),
    note: 'Через 15 мин силовой блок. Проветри комнату, подготовь пол и стену.',
  },
  {
    id: 'sched_strength_start_a',
    label: 'Силовой блок — День А: грудь, плечи, трицепс, ноги',
    time: '17:00',
    repeat: 'days',
    days: slotA,
    note: STRENGTH_A,
  },
  {
    id: 'sched_strength_start_b',
    label: 'Силовой блок — День Б: спина, дельта, низ живота',
    time: '17:00',
    repeat: 'days',
    days: slotB,
    note: STRENGTH_B,
  },
  {
    id: 'sched_strength_done',
    label: 'Силовая сессия окончена',
    time: '17:25',
    repeat: 'days',
    days: [...slotA, ...slotB].sort((x, y) => x - y),
    note: 'Запиши формулу пятёрок в дневник (например: 10х5 + 3 по 60).',
  },
  {
    id: 'sched_walk',
    label: 'День похудения — прогулка',
    time: '19:00',
    repeat: 'days',
    days: [0, 2, 4, 5].filter((d) => !slotA.includes(d) && !slotB.includes(d)).sort((x, y) => x - y),
    note: 'Выход на непрерывную пешую прогулку 1,5–2 часа в быстром темпе под аудио/подкасты. Сжигаем жир без перегрузки мышц и без подъёма аппетита.',
  },
  {
    id: 'sched_nutrition',
    label: 'Контроль питания',
    time: '23:30',
    repeat: 'daily',
    days: [],
    note: 'Исключи жидкий сахар (газировки, соки, чай с сахаром). Убедись, что съел норму белка (мясо/рыба/яйца/творог от 1.5 г/кг). Без этого живот не уйдёт.',
  },
);

if (dry) {
  for (const a of alarms) console.log(`${a.time}  ${a.label}\n      ${a.note.slice(0, 70)}…`);
  console.log(`\n${alarms.length} alarms — dry run, nothing written`);
  process.exit(0);
}

const db = new DatabaseSync(DB);
const existing = new Set(db.prepare('SELECT id FROM alarms WHERE deleted_at IS NULL').all().map((r) => r.id));

// Alarms from the earlier AI proposals cover the same slots this schedule now
// owns. Matching is done in JS, lowercased: SQLite's LIKE is only case-insensitive
// for ASCII, so «Силовой блок (Метод пятёрок)» vs «Силовой блок (метод пятёрок)»
// slipped through and both stayed active. Hiding is reversible (soft delete) and
// the exact list is printed so nothing disappears silently.
const SUPERSEDED_LABEL_PATTERNS = [
  'сет на стуле',
  'разминка:',
  'силовой блок',
  'силовая окончена',
  'силовая сессия',
  'подготовка к силовой',
  'вечерняя прогулка',
  'день похудения',
  'контроль дня',
  'контроль баланса',
  'контроль питания',
].map((p) => p.toLowerCase());
const hidden = [];
for (const row of db.prepare('SELECT id, label FROM alarms WHERE deleted_at IS NULL').all()) {
  if (row.id.startsWith('sched_')) continue;
  const label = String(row.label ?? '').toLowerCase();
  if (!SUPERSEDED_LABEL_PATTERNS.some((pattern) => label.includes(pattern))) continue;
  db.prepare('UPDATE alarms SET deleted_at = ?, enabled = 0 WHERE id = ?').run(
    new Date().toISOString(),
    row.id,
  );
  hidden.push(row.label);
}

const insert = db.prepare(
  `INSERT INTO alarms (id, label, time, days, repeat, enabled, sound, voice_prompt, note, date, interval_minutes, window_start, window_end, updated_at, deleted_at)
   VALUES (?, ?, ?, ?, ?, 1, 'default', NULL, ?, NULL, ?, ?, ?, ?, NULL)`,
);
const update = db.prepare(
  `UPDATE alarms SET label = ?, time = ?, days = ?, repeat = ?, note = ?, interval_minutes = ?, window_start = ?, window_end = ?, updated_at = ?, deleted_at = NULL WHERE id = ?`,
);

let created = 0;
let updated = 0;
for (const a of alarms) {
  const days = JSON.stringify(a.days ?? []);
  const now = new Date().toISOString();
  const interval = a.intervalMinutes ?? null;
  const windowStart = a.windowStart ?? null;
  const windowEnd = a.windowEnd ?? null;
  if (existing.has(a.id)) {
    update.run(a.label, a.time, days, a.repeat, a.note, interval, windowStart, windowEnd, now, a.id);
    updated += 1;
  } else {
    insert.run(a.id, a.label, a.time, days, a.repeat, a.note, interval, windowStart, windowEnd, now);
    created += 1;
  }
}

const total = db.prepare('SELECT COUNT(*) AS n FROM alarms WHERE deleted_at IS NULL').get().n;
console.log(`schedule applied: ${created} created, ${updated} updated, ${total} alarms enabled`);
if (hidden.length > 0) {
  console.log(`superseded ${hidden.length} earlier alarms (soft-deleted, recoverable):`);
  for (const label of hidden) console.log(`  - ${label}`);
}
db.close();
