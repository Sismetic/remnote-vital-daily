import type { Card, ReactRNPlugin } from '@remnote/plugin-sdk';
import { DAILY_LIMIT, localDay, milliseconds } from './daily_plan';
import {
  mergePersonalDays,
  selectPersonalDay,
  type PersonalPlanCard,
  type PersonalSavedDay,
} from './personal_plan';
import { richTextToPlainText } from './priority_tags';
import { practicedOnDay } from './vital_data';
import { loadPodcastSources } from './podcast_sources';

interface PersonalPool {
  cards: Card[];
  prepared: PersonalPlanCard[];
  rootId: string;
  storageKey: string;
}

async function readState(plugin: ReactRNPlugin, key: string, day: string) {
  const [synced, cached] = await Promise.all([
    plugin.storage.getSynced<PersonalSavedDay>(key),
    plugin.storage.getLocal<PersonalSavedDay>(key),
  ]);
  return mergePersonalDays(day, synced, cached);
}

async function saveState(plugin: ReactRNPlugin, key: string, state: PersonalSavedDay) {
  const [synced, cached] = await Promise.all([
    plugin.storage.getSynced<PersonalSavedDay>(key),
    plugin.storage.getLocal<PersonalSavedDay>(key),
  ]);
  const serialized = JSON.stringify(state);
  if (JSON.stringify(synced) !== serialized) await plugin.storage.setSynced(key, state);
  if (JSON.stringify(cached) !== serialized) await plugin.storage.setLocal(key, state);
}

async function loadPool(plugin: ReactRNPlugin): Promise<PersonalPool> {
  const { root, linked } = await loadPodcastSources(plugin);
  const records = linked.flatMap(({ source, cards }) =>
    cards.map((card) => ({ card, topic: source.document })))
    .sort((a, b) => (milliseconds(a.card.createdAt) ?? 0) - (milliseconds(b.card.createdAt) ?? 0))
    .map((record, sequence) => ({ ...record, sequence }));
  const cards = [...new Map(records.map((record) => [record.card._id, record.card])).values()];
  const now = Date.now();
  const day = localDay(now);
  const prepared = records.map(({ card, topic, sequence }) => ({
    id: card._id,
    bookId: topic._id,
    bookName: richTextToPlainText(topic.text).trim(),
    topicId: topic._id,
    topicName: richTextToPlainText(topic.text).trim(),
    sequence,
    createdAt: milliseconds(card.createdAt) ?? sequence,
    dueAt: milliseconds(card.nextRepetitionTime),
    isNew: !card.repetitionHistory?.length,
    practicedToday: practicedOnDay(card, day),
  }));
  return {
    cards,
    prepared,
    rootId: root._id,
    storageKey: `priority-tags.podcast-day-v1:${root._id}`,
  };
}

export async function buildPersonalCatalog(plugin: ReactRNPlugin) {
  const pool = await loadPool(plugin);
  const now = Date.now();
  const day = localDay(now);
  const state = await readState(plugin, pool.storageKey, day);
  const practiced = new Set([
    ...(state?.practicedIds ?? []),
    ...pool.prepared.filter((card) => card.practicedToday).map((card) => card.id),
  ]);
  const topicIds = [...new Set(pool.prepared.map((card) => card.topicId))];
  const topics = topicIds.map((id) => {
    const cards = pool.prepared.filter((card) => card.topicId === id);
    return {
      id,
      name: cards[0]?.topicName ?? 'Tema sin título',
      total: cards.length,
      due: cards.filter((card) => !card.isNew && card.dueAt !== undefined && card.dueAt <= now).length,
      fresh: cards.filter((card) => card.isNew).length,
      studied: cards.filter((card) => practiced.has(card.id)).length,
    };
  });
  return {
    topics,
    practicedCount: practiced.size,
    remaining: Math.max(0, DAILY_LIMIT - practiced.size),
    activeTopicId: state?.topicId,
    storageKey: pool.storageKey,
  };
}

export async function buildPersonalPlan(plugin: ReactRNPlugin, topicId: string) {
  const pool = await loadPool(plugin);
  const now = Date.now();
  const day = localDay(now);
  const previous = await readState(plugin, pool.storageKey, day);
  const result = selectPersonalDay(pool.prepared, now, topicId, previous);
  await saveState(plugin, pool.storageKey, result.state);
  const topicCards = pool.prepared.filter((card) => card.topicId === topicId);
  const selected = new Set(result.cardIds);
  const planned = topicCards.filter((card) => selected.has(card.id));
  return {
    ...result,
    topicId,
    topicName: topicCards[0]?.topicName ?? 'Tema sin título',
    storageKey: pool.storageKey,
    totalCards: topicCards.length,
    dueCount: planned.filter((card) => !card.isNew).length,
    newCount: planned.filter((card) => card.isNew).length,
    trackedIds: [...new Set([...result.cardIds, ...result.state.practicedIds])],
  };
}

export type PersonalPlan = Awaited<ReturnType<typeof buildPersonalPlan>>;

export async function recordPersonalProgress(
  plugin: ReactRNPlugin,
  trackedIds: string[],
  day: string,
  storageKey: string,
) {
  const [cards, stored] = await Promise.all([
    plugin.card.findMany(trackedIds),
    readState(plugin, storageKey, day),
  ]);
  if (!stored || stored.day !== day) return undefined;
  const ids = [...new Set([
    ...stored.practicedIds,
    ...cards.filter((card) => practicedOnDay(card, day)).map((card) => card._id),
  ])];
  await saveState(plugin, storageKey, {
    ...stored,
    practicedIds: ids,
    selectedIds: stored.selectedIds.filter((id) => !ids.includes(id)),
  });
  return ids.length;
}
