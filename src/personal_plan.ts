import { DAILY_LIMIT, MIN_NEW_CARDS, eligible, localDay, type PlanCard } from './daily_plan';

export interface PersonalPlanCard extends PlanCard {
  topicId: string;
  topicName: string;
  sequence: number;
}

export interface PersonalSavedDay {
  version: 1;
  day: string;
  topicId?: string;
  selectedIds: string[];
  practicedIds: string[];
}

export function mergePersonalDays(day: string, ...values: unknown[]): PersonalSavedDay | undefined {
  const states = values.filter((value): value is PersonalSavedDay => {
    if (!value || typeof value !== 'object') return false;
    const state = value as PersonalSavedDay;
    return state.version === 1 && state.day === day &&
      Array.isArray(state.selectedIds) && Array.isArray(state.practicedIds) &&
      [...state.selectedIds, ...state.practicedIds]
        .every((id) => typeof id === 'string' && id.length > 0);
  });
  if (!states.length) return undefined;

  const practicedIds = [...new Set(states.flatMap((state) => state.practicedIds))];
  const practiced = new Set(practicedIds);
  const newestTopic = [...states].reverse().find((state) => state.topicId)?.topicId;
  const selectedIds = [...new Set(states.flatMap((state) => state.selectedIds))]
    .filter((id) => !practiced.has(id))
    .slice(0, Math.max(0, DAILY_LIMIT - practiced.size));
  return { version: 1, day, topicId: newestTopic, selectedIds, practicedIds };
}

/**
 * Personal has one quota across every topic. Switching topics releases only
 * unstudied reservations; real repetitions in any topic continue consuming
 * the shared daily budget.
 */
export function selectPersonalDay(
  cards: PersonalPlanCard[],
  now: number,
  topicId: string,
  previous?: PersonalSavedDay,
) {
  const day = localDay(now);
  const saved = previous?.version === 1 && previous.day === day ? previous : undefined;
  const byId = new Map(cards.map((card) => [card.id, card]));
  const practicedIds = [...new Set([
    ...(saved?.practicedIds ?? []),
    ...cards.filter((card) => card.practicedToday).map((card) => card.id),
  ])];
  const practiced = new Set(practicedIds);
  const retained = saved?.topicId === topicId
    ? (saved.selectedIds ?? []).filter((id) => {
      const card = byId.get(id);
      return card?.topicId === topicId && !practiced.has(id) && eligible(card, now);
    })
    : [];
  const places = Math.max(0, DAILY_LIMIT - practiced.size);
  const allFresh = cards.filter((card) => card.topicId === topicId && card.isNew &&
    !practiced.has(card.id));
  const reservedNew = Math.min(MIN_NEW_CARDS, places, allFresh.length);
  const retainedUnique = [...new Set(retained)];
  const retainedDue = retainedUnique.filter((id) => !byId.get(id)!.isNew);
  const retainedFresh = retainedUnique.filter((id) => byId.get(id)!.isNew);
  const selected = [
    ...retainedDue.slice(0, Math.max(0, places - Math.max(reservedNew, retainedFresh.length))),
    ...retainedFresh.slice(0, places),
  ].slice(0, places);
  const excluded = new Set([...selected, ...practicedIds]);
  const candidates = cards.filter((card) =>
    card.topicId === topicId && !excluded.has(card.id) && eligible(card, now));
  const due = candidates.filter((card) => !card.isNew)
    .sort((a, b) => (a.dueAt ?? 0) - (b.dueAt ?? 0) || a.sequence - b.sequence || a.id.localeCompare(b.id));
  const fresh = candidates.filter((card) => card.isNew)
    .sort((a, b) => a.sequence - b.sequence || a.id.localeCompare(b.id));
  const selectedFresh = selected.filter((id) => byId.get(id)?.isNew).length;
  selected.push(...due.slice(0, Math.max(0, places - selected.length - Math.max(0, reservedNew - selectedFresh)))
    .map((card) => card.id));
  selected.push(...fresh.slice(0, places - selected.length).map((card) => card.id));
  if (selected.length < places) {
    const chosen = new Set(selected);
    selected.push(...due.filter((card) => !chosen.has(card.id))
      .slice(0, places - selected.length).map((card) => card.id));
  }
  selected.sort((a, b) => Number(byId.get(a)?.isNew) - Number(byId.get(b)?.isNew));
  const retries = cards.filter((card) =>
    card.topicId === topicId && practiced.has(card.id) && eligible(card, now));
  const state: PersonalSavedDay = {
    version: 1,
    day,
    topicId,
    selectedIds: selected,
    practicedIds,
  };
  return {
    state,
    cardIds: [...retries.map((card) => card.id), ...selected],
    practicedCount: practiced.size,
  };
}
