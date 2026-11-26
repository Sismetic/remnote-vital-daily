const assert = require('assert/strict');
const fs = require('fs');
const path = require('path');
const esbuild = require('esbuild');

function loadTs(file, fakeRequire = () => { throw new Error('Unexpected import'); }) {
  const code = esbuild.transformSync(fs.readFileSync(path.join(__dirname, '../src', file), 'utf8'),
    { loader: 'ts', format: 'cjs' }).code;
  const module = { exports: {} };
  new Function('module', 'exports', 'require', code)(module, module.exports, fakeRequire);
  return module.exports;
}
const daily = loadTs('daily_plan.ts');
const v2 = loadTs('vital_v2_plan.ts', (request) => {
  assert.equal(request, './daily_plan'); return daily;
});
const { DAILY_LIMIT, localDay } = daily;
const { selectVitalV2Day, mergeVitalV2Days } = v2;
const now = new Date(2026, 9, 30, 11).getTime();
const day = localDay(now);
const card = (id, bookId, position, fields = {}) => ({
  id, bookId, bookName: bookId, sourceOrder: [position], createdAt: 1000 - position,
  isNew: true, practicedToday: false, ...fields,
});
const a = Array.from({ length: 50 }, (_, i) => card(`a${i}`, 'A', i));
const b = Array.from({ length: 50 }, (_, i) => card(`b${i}`, 'B', i));
let checks = 0;
function test(name, work) { work(); checks++; console.log(`PASS ${name}`); }

test('one book offers new cards in source order, not creation order', () => {
  const result = selectVitalV2Day([...a].reverse().concat(b), now, 'A');
  assert.deepEqual(result.cardIds, a.slice(0, DAILY_LIMIT).map((item) => item.id));
});
test('all-books mode balances books and keeps source order within each', () => {
  const result = selectVitalV2Day([...a].reverse().concat([...b].reverse()), now, null);
  assert.equal(result.cardIds.length, DAILY_LIMIT);
  for (const prefix of ['a', 'b']) {
    const positions = result.cardIds.filter((id) => id.startsWith(prefix))
      .map((id) => Number(id.slice(1)));
    assert.deepEqual(positions, [...positions].sort((x, y) => x - y));
  }
  assert.ok(result.cardIds.some((id) => id.startsWith('a')));
  assert.ok(result.cardIds.some((id) => id.startsWith('b')));
});
test('due cards precede new intake; future reviews remain scheduled', () => {
  const due = card('due', 'A', 49, { isNew: false, dueAt: now - 1000 });
  const future = card('future', 'A', 0, { isNew: false, dueAt: now + 86400000 });
  const result = selectVitalV2Day([...a, due, future], now, 'A');
  assert.equal(result.cardIds[0], 'due');
  assert.ok(!result.cardIds.includes('future'));
});
test('a saturated VITAL V2 review queue still introduces five new cards', () => {
  const due = Array.from({ length: 50 }, (_, i) =>
    card(`due${i}`, 'A', i, { isNew: false, dueAt: now - i }));
  const result = selectVitalV2Day([...due, ...a], now, 'A');
  assert.equal(result.cardIds.filter((id) => id.startsWith('due')).length, 30);
  assert.deepEqual(result.cardIds.slice(30), a.slice(0, 5).map((item) => item.id));
  const oldDay = { version: 1, day, bookId: 'A', scopeChangedAt: now,
    selectedIds: due.slice(0, DAILY_LIMIT).map((item) => item.id), practicedIds: [] };
  assert.equal(selectVitalV2Day([...due, ...a], now, 'A', oldDay)
    .cardIds.filter((id) => id.startsWith('a')).length, 5);
});
test('switching books releases reservations but keeps one 35-card budget', () => {
  const first = selectVitalV2Day([...a, ...b], now, 'A');
  const practiced = first.cardIds.slice(0, 12);
  const cards = [...a, ...b].map((item) => practiced.includes(item.id)
    ? { ...item, isNew: false, practicedToday: true, dueAt: now + 86400000 } : item);
  const second = selectVitalV2Day(cards, now + 1, 'B', first.state);
  assert.equal(second.practicedCount, 12);
  assert.equal(second.cardIds.length, DAILY_LIMIT - 12);
  assert.ok(second.cardIds.every((id) => id.startsWith('b')));
  const mixed = selectVitalV2Day(cards, now + 2, null, second.state);
  assert.equal(mixed.practicedCount, 12);
  assert.equal(mixed.cardIds.length, DAILY_LIMIT - 12);
});
test('reopening one scope retains its allocation', () => {
  const first = selectVitalV2Day([...a, ...b], now, 'A');
  const second = selectVitalV2Day([...a, ...b], now + 1, 'A', first.state);
  assert.deepEqual(second.cardIds, first.cardIds);
});
test('practice through the original VITAL button counts through native history', () => {
  const cards = [...a, ...b].map((item, i) => i < 10
    ? { ...item, isNew: false, practicedToday: true, dueAt: now + 86400000 } : item);
  const result = selectVitalV2Day(cards, now, 'B');
  assert.equal(result.practicedCount, 10);
  assert.equal(result.cardIds.length, DAILY_LIMIT - 10);
});
test('a due-again card may retry without a second daily place', () => {
  const first = selectVitalV2Day([...a, ...b], now, 'A');
  const retry = first.cardIds[0];
  const changed = [...a, ...b].map((item) => item.id === retry
    ? { ...item, isNew: false, practicedToday: true, dueAt: now - 1 } : item);
  const next = selectVitalV2Day(changed, now + 1, 'A', first.state);
  assert.equal(next.practicedCount, 1);
  assert.equal(next.cardIds.length, DAILY_LIMIT);
  assert.equal(next.cardIds[0], retry);
});
test('synced states merge practice and discard old-scope reservations', () => {
  const merged = mergeVitalV2Days(day,
    { version: 1, day, bookId: 'A', scopeChangedAt: now, selectedIds: ['a1', 'a2'], practicedIds: ['a0'] },
    { version: 1, day, bookId: 'B', scopeChangedAt: now + 1, selectedIds: ['b1'], practicedIds: ['b0'] });
  assert.deepEqual(merged.practicedIds, ['a0', 'b0']);
  assert.deepEqual(merged.selectedIds, ['b1']);
  assert.equal(merged.bookId, 'B');
});
test('the next day starts a fresh quota', () => {
  const first = selectVitalV2Day([...a, ...b], now, 'A');
  first.state.practicedIds = [...first.cardIds];
  const next = selectVitalV2Day([...a, ...b], now + 86400000, 'B', first.state);
  assert.equal(next.cardIds.length, DAILY_LIMIT);
});
console.log(`${checks} Vital V2 selection checks passed.`);

async function integration() {
  const output = esbuild.buildSync({
    entryPoints: [path.join(__dirname, '../src/vital_v2_data.ts')],
    bundle: true, platform: 'node', format: 'cjs', write: false,
  });
  const module = { exports: {} };
  new Function('module', 'exports', 'require', output.outputFiles[0].text)(module, module.exports, require);
  const { buildVitalV2Catalog, buildVitalV2Plan, recordVitalV2Progress, saveVitalV2BookMap } = module.exports;
  const rems = new Map();
  function rem(id, parent, text, folder = false, document = false) {
    const value = { _id: id, parent, text: [text], children: [],
      isFolder: async () => folder, isDocument: async () => document,
      getChildrenRem: async () => value.children.map((child) => rems.get(child)),
      getDescendants: async () => {
        const result = [];
        const visit = (item) => { for (const child of item.children) {
          const found = rems.get(child); result.push(found); visit(found);
        } };
        visit(value);
        return result;
      } };
    rems.set(id, value);
    if (parent) rems.get(parent).children.push(id);
    return value;
  }
  rem('root', null, 'Historia', true);
  rem('bookA', 'root', 'The Greeks', false, true);
  rem('chapterA', 'bookA', 'Homero', false, true);
  rem('bookB', 'root', 'Faust', false, true);
  rem('chapterB', 'bookB', 'Drama', false, true);
  rem('podcasts', 'root', 'Podcasts', true, true);
  rem('topic', 'podcasts', 'Persia: An Empire in Ashes', false, true);
  rem('concept', null, 'Alma Bella Y Perdón', false, true);
  const entries = [
    ['a1', 'chapterA', 0], ['a2', 'chapterA', 1],
    ['b1', 'chapterB', 2], ['b2', 'chapterB', 3],
    ['p1', 'topic', 4], ['c1', 'concept', 5], ['p2', 'concept', 6],
  ];
  const cards = entries.map(([id], index) => ({ _id: `card-${id}`, remId: id,
    createdAt: now - index, repetitionHistory: [] }));
  const cardRems = entries.map(([id, parent], index) => {
    const value = rem(id, parent, `[VITAL] ${id}`);
    value.getEnablePractice = async () => index !== 3;
    value.getCards = async () => [cards[index]];
    value.getSources = async () => id === 'p2' ? [rems.get('topic')] : [];
    return value;
  });
  const tag = { _id: 'vital-tag', text: ['vital'], taggedRem: async () => cardRems };
  const podcastTag = { _id: 'podcast-tag', text: ['podcast'],
    taggedRem: async () => [rems.get('p2')] };
  const synced = new Map(), local = new Map();
  const plugin = {
    rem: { findByName: async ([name]) => name === 'podcast' ? podcastTag
      : name === 'Podcasts' ? rems.get('podcasts') : tag,
      findOne: async (id) => rems.get(id) },
    search: { search: async ([name]) => name === 'podcast' ? [podcastTag]
      : name === 'Podcasts' ? [rems.get('podcasts')] : [tag] },
    card: { findMany: async (ids) => cards.filter((card) => ids.includes(card._id)) },
    storage: { getSynced: async (key) => synced.get(key), setSynced: async (key, value) => synced.set(key, value),
      getLocal: async (key) => local.get(key), setLocal: async (key, value) => local.set(key, value) },
  };
  const catalog = await buildVitalV2Catalog(plugin);
  assert.equal(catalog.books.length, 3);
  assert.deepEqual(catalog.books.map((book) => [book.name, book.total]),
    [['Faust', 1], ['Otros documentos VITAL', 1], ['The Greeks', 2]]);
  const personalOutput = esbuild.buildSync({
    entryPoints: [path.join(__dirname, '../src/personal_data.ts')],
    bundle: true, platform: 'node', format: 'cjs', write: false,
  });
  const personalModule = { exports: {} };
  new Function('module', 'exports', 'require', personalOutput.outputFiles[0].text)(
    personalModule, personalModule.exports, require);
  const podcastCatalog = await personalModule.exports.buildPersonalCatalog(plugin);
  assert.deepEqual(podcastCatalog.topics.map((topic) => [topic.name, topic.total]),
    [['Persia: An Empire in Ashes', 1]]);
  await saveVitalV2BookMap(plugin, JSON.stringify({ version: 1,
    books: [
      { id: 'bookA', name: 'The Greeks', roots: ['bookA'], newCardOrder: ['a2', 'a1'] },
      { id: 'bookB', name: 'Faust', roots: ['bookB', 'concept'] },
    ] }));
  const mapped = await buildVitalV2Catalog(plugin);
  assert.deepEqual(mapped.books.map((book) => [book.name, book.total]), [['Faust', 2], ['The Greeks', 2]]);
  const greek = await buildVitalV2Plan(plugin, 'bookA');
  assert.deepEqual(greek.cardIds, ['card-a2', 'card-a1']);
  assert.equal(greek.storageKey, 'priority-tags.vital-day-v3:vital-tag');
  cards[0].repetitionHistory = [{ date: Date.now(), score: 1 }];
  cards[0].nextRepetitionTime = Date.now() + 86400000;
  assert.equal(await recordVitalV2Progress(plugin, greek.trackedIds, greek.state.day, greek.storageKey), 1);
  const faust = await buildVitalV2Plan(plugin, 'bookB');
  assert.equal(faust.practicedCount, 1);
  assert.deepEqual(faust.cardIds, ['card-b1', 'card-c1']);
  console.log('PASS Vital V2 integration: book roots, synced manual grouping, ungrouped visibility, podcast exclusion, disabled cards, shared progress, scoped storage.');
}
integration().catch((error) => { console.error(error); process.exitCode = 1; });
