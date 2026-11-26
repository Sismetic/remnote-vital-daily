const assert = require('assert/strict');
const path = require('path');
const esbuild = require('esbuild');
const compiled = esbuild.buildSync({ stdin: { contents: `
  export * from '../shared/study_order';
  export * from '../src/daily_plan';
  export * from '../src/vital_v2_plan';
  export * from '../src/reservoir_plan';
  export * from '../src/ordered_intake';
`, resolveDir: __dirname, loader: 'ts' }, bundle: true, write: false, platform: 'node', format: 'cjs' }).outputFiles[0].text;
const mod = { exports: {} }; new Function('module', 'exports', compiled)(mod, mod.exports);
const { publishStudyOrder, readStudyOrder, studyOrderResolver, ORDER_PREFIX,
  selectDay, selectVitalV2Day, selectReservoirCards, allowedIntake } = mod.exports;
const now = new Date(2026, 10, 24, 12).getTime();
let count = 0;
async function test(name, fn) { await fn(); count++; console.log('PASS ' + name); }
function kb() {
  const rems = new Map(), mutations = [];
  function add(id, parent) {
    const r = { _id: id, parent, text: [id], history: ['protected'], nextRepetitionTime: 123,
      async getChildrenRem() { return [...rems.values()].filter((x) => x.parent === id); },
      async setParent(value) { mutations.push([id, 'parent']); r.parent = value; },
      async setText(value) { mutations.push([id, 'text']); r.text = value; },
      async setEnablePractice(value) { mutations.push([id, 'practice']); r.practice = value; },
      async getEnablePractice() { return r.practice ?? false; },
    }; rems.set(id, r); return r;
  }
  add('book'); add('s1', 'book'); add('s2', 'book');
  add('late', 's1'); add('foundation', 's1'); add('laterChapter', 's2');
  let serial = 0;
  return { rems, mutations, add, plugin: { rem: {
    async findOne(id) { return rems.get(id); },
    async createRem() { return add('metadata' + (++serial)); },
  } } };
}
function order(fields = {}) { return { version: 1, bookId: 'book', bookName: 'Fixture book',
  scopeId: 's1', runId: 'run', packageSha256: 'a'.repeat(64), remIds: ['foundation', 'late'], ...fields }; }
function card(id, fields = {}) { return { id, bookId: 'book', bookName: 'Fixture book', remId: id,
  sourceOrder: [99], createdAt: 0, isNew: true, practicedToday: false, ...fields }; }
(async () => {
  await test('published metadata is read by a second plugin without changing study cards or SRS', async () => {
    const db = kb(), before = JSON.stringify([...db.rems.values()]);
    const receipt = await publishStudyOrder(db.plugin, order(), null);
    const otherPlugin = { rem: { ...db.plugin.rem } };
    assert.deepEqual((await readStudyOrder(otherPlugin, 's1')).order, order());
    assert.equal(db.rems.get(receipt.noteId).practice, false);
    assert.ok(db.mutations.every(([id]) => id.startsWith('metadata')));
    assert.equal(JSON.stringify([...db.rems.values()].filter((r) => !r._id.startsWith('metadata'))), before);
    const resolve = studyOrderResolver(otherPlugin);
    assert.deepEqual((await resolve('foundation')).sourceOrder, [0, 0]);
    assert.deepEqual((await resolve('late')).sourceOrder, [0, 1]);
  });
  await test('lost response is replayable; changed preflight cannot overwrite another order', async () => {
    const db = kb(); await publishStudyOrder(db.plugin, order(), null);
    const mutations = db.mutations.length;
    await publishStudyOrder(db.plugin, order(), null);
    assert.equal(db.mutations.length, mutations);
    await assert.rejects(publishStudyOrder(db.plugin, order({ runId: 'changed' }), null), /changed since preflight/);
  });
  await test('foreign cards and duplicate IDs fail before any write', async () => {
    const db = kb(); db.add('foreign');
    await assert.rejects(publishStudyOrder(db.plugin, order({ remIds: ['foreign'] }), null), /outside/);
    await assert.rejects(publishStudyOrder(db.plugin, order({ remIds: ['foundation', 'foundation'] }), null), /Invalid/);
    assert.equal(db.mutations.length, 0);
  });
  await test('whole-book order supersedes earlier pilots and prevents shadowing it', async () => {
    const db = kb(); await publishStudyOrder(db.plugin, order(), null);
    await publishStudyOrder(db.plugin, order({ scopeId: 'book', remIds: ['laterChapter', 'foundation', 'late'] }), null);
    assert.deepEqual((await studyOrderResolver(db.plugin)('laterChapter')).sourceOrder, [0]);
    assert.deepEqual((await studyOrderResolver(db.plugin)('foundation')).sourceOrder, [1]);
    await assert.rejects(publishStudyOrder(db.plugin, order({ runId: 'newPilot' }), null), /broader/);
  });
  await test('stale membership and duplicate metadata fail closed', async () => {
    const db = kb(); await publishStudyOrder(db.plugin, order(), null);
    db.add('unreviewed', 's1');
    await assert.rejects(studyOrderResolver(db.plugin)('unreviewed'), /stale/);
    db.add('duplicate', 's1').text = [ORDER_PREFIX + JSON.stringify(order())];
    await assert.rejects(readStudyOrder(db.plugin, 's1'), /Duplicate/);
  });
  await test('one published order drives VITAL, IMPORTANT, V2 and mobile selection', async () => {
    const db = kb(); await publishStudyOrder(db.plugin, order(), null);
    const resolve = studyOrderResolver(db.plugin);
    const cards = [card('late', { ...await resolve('late'), createdAt: 1 }),
      card('foundation', { ...await resolve('foundation'), createdAt: 100 }),
      card('due', { isNew: false, dueAt: now - 1000 }),
      card('future', { isNew: false, dueAt: now + 86400000 })];
    const before = JSON.stringify(cards);
    assert.deepEqual(selectDay(cards, now).cardIds, ['due', 'foundation', 'late']);
    assert.deepEqual(selectVitalV2Day(cards, now, 'book').cardIds, ['due', 'foundation', 'late']);
    assert.deepEqual(selectReservoirCards(cards, now, 1).map((c) => c.id), ['due', 'foundation', 'late']);
    assert.equal(JSON.stringify(cards), before);
  });
  await test('old daily allocation cannot keep a dependent new card ahead of an added prerequisite', async () => {
    const cards = [card('late', { sourceOrder: [1], orderRevision: 'new' }),
      card('foundation', { sourceOrder: [0], orderRevision: 'new', createdAt: 100 })];
    const previous = selectDay([cards[0]], now).state;
    assert.deepEqual(selectDay(cards, now, previous).cardIds, ['foundation', 'late']);
    const previousV2 = selectVitalV2Day([cards[0]], now, 'book').state;
    assert.deepEqual(selectVitalV2Day(cards, now, 'book', previousV2).cardIds, ['foundation', 'late']);
  });
  await test('native queue gets overdue reviews before new intake and never gets future reviews', async () => {
    const all = ['late', 'due', 'future', 'foundation'];
    const fresh = ['foundation', 'late'];
    const cards = [{ _id: 'late' }, { _id: 'foundation' },
      { _id: 'due', repetitionHistory: [{}], nextRepetitionTime: now - 1 },
      { _id: 'future', repetitionHistory: [{}], nextRepetitionTime: now + 86400000 }];
    assert.deepEqual(allowedIntake(all, fresh, cards, now), ['due']);
    cards[2].nextRepetitionTime = now + 86400000;
    assert.deepEqual(allowedIntake(all, fresh, cards, now), ['foundation']);
    cards[1].repetitionHistory = [{}];
    cards[1].nextRepetitionTime = now + 60_000;
    assert.deepEqual(allowedIntake(all, fresh, cards, now), ['late']);
    assert.deepEqual(allowedIntake(all, fresh, cards, now + 60_000), ['foundation']);
    assert.deepEqual(allowedIntake(all, fresh, cards, now + 60_000, ['late']), ['late']);
    cards[0].repetitionHistory = [{}];
    cards[0].nextRepetitionTime = now + 86400000;
    assert.deepEqual(allowedIntake(all, fresh, cards, now + 60_000, ['late']), ['foundation']);
    cards[1].nextRepetitionTime = now + 86400000;
    assert.deepEqual(allowedIntake(all, fresh, cards, now), []);
  });
  console.log(`${count} study-order integration tests passed`);
})().catch((e) => { console.error(e); process.exitCode = 1; });
