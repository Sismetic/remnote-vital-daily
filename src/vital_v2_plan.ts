import { DAILY_LIMIT, MIN_NEW_CARDS, balanced, eligible, localDay, type PlanCard } from './daily_plan';

export interface VitalV2Card extends PlanCard {
  sourceOrder: number[];
}

export interface VitalV2SavedDay {
  version: 1;
  day: string;
  bookId: string | null;
  scopeChangedAt: number;
  selectedIds: string[];
  practicedIds: string[];
}

export function compareSourceOrder(a: VitalV2Card, b: VitalV2Card): number {
  for (let i = 0; i < Math.max(a.sourceOrder.length, b.sourceOrder.length); i++) {
    const difference = (a.sourceOrder[i] ?? -1) - (b.sourceOrder[i] ?? -1);
    if (difference) return difference;
  }
  return a.id.localeCompare(b.id);
}

export function mergeVitalV2Days(day: string, ...values: unknown[]): VitalV2SavedDay | undefined {
  const states = values.filter((value): value is VitalV2SavedDay => {
    if (!value || typeof value !== 'object') return false;
    const state = value as VitalV2SavedDay;
    return state.version === 1 && state.day === day &&
      (state.bookId === null || typeof state.bookId === 'string') &&
      Number.isFinite(state.scopeChangedAt) &&
      Array.isArray(state.selectedIds) && Array.isArray(state.practicedIds) &&
      [...state.selectedIds, ...state.practicedIds]
        .every((id) => typeof id === 'string' && id.length > 0);
  });
  if (!states.length) return undefined;
  const latest = [...states].sort((a, b) => b.scopeChangedAt - a.scopeChangedAt)[0];
  const practicedIds = [...new Set(states.flatMap((state) => state.practicedIds))];
  const practiced = new Set(practicedIds);
  const selectedIds = [...new Set(states.filter((state) => state.bookId === latest.bookId)
    .flatMap((state) => state.selectedIds))]
    .filter((id) => !practiced.has(id))
    .slice(0, Math.max(0, DAILY_LIMIT - practiced.size));
  return { version: 1, day, bookId: latest.bookId, scopeChangedAt: latest.scopeChangedAt,
    selectedIds, practicedIds };
}

/** One daily V2 budget across all books and every selected book. */
export function selectVitalV2Day(
  cards: VitalV2Card[], now: number, bookId: string | null, previous?: VitalV2SavedDay,
  practicedOutsideScope: string[] = [],
) {
  const day = localDay(now);
  const saved = previous?.version === 1 && previous.day === day ? previous : undefined;
  const byId = new Map(cards.map((card) => [card.id, card]));
  const practicedIds = [...new Set([
    ...(saved?.practicedIds ?? []),
    ...practicedOutsideScope,
    ...cards.filter((card) => card.practicedToday).map((card) => card.id),
  ])];
  const practiced = new Set(practicedIds);
  const sameScope = saved?.bookId === bookId;
  const retained = sameScope ? saved.selectedIds.filter((id) => {
    const card = byId.get(id);
    return card && (bookId === null || card.bookId === bookId) &&
      !practiced.has(id) && !(card.isNew && card.orderRevision) && eligible(card, now);
  }) : [];
  const places = Math.max(0, DAILY_LIMIT - practiced.size);
  const allFresh = cards.filter((card) => card.isNew &&
    (bookId === null || card.bookId === bookId) && !practiced.has(card.id));
  const reservedNew = Math.min(MIN_NEW_CARDS, places, allFresh.length);
  const retainedUnique = [...new Set(retained)];
  const retainedDue = retainedUnique.filter((id) => !byId.get(id)!.isNew);
  const retainedFresh = retainedUnique.filter((id) => byId.get(id)!.isNew);
  const selected = [
    ...retainedDue.slice(0, Math.max(0, places - Math.max(reservedNew, retainedFresh.length))),
    ...retainedFresh.slice(0, places),
  ].slice(0, places);
  const excluded = new Set([...selected, ...practicedIds]);
  const candidates = cards.filter((card) => (bookId === null || card.bookId === bookId) &&
    !excluded.has(card.id) && eligible(card, now));
  const due = candidates.filter((card) => !card.isNew)
    .sort((a, b) => (a.dueAt ?? 0) - (b.dueAt ?? 0) || compareSourceOrder(a, b));
  const fresh = candidates.filter((card) => card.isNew).sort(compareSourceOrder);
  const choose = (pool: VitalV2Card[], count: number) => bookId === null
    ? balanced(pool, count, day)
    : pool.slice(0, count);
  const selectedFresh = selected.filter((id) => byId.get(id)?.isNew).length;
  const reviews = choose(due, Math.max(0, places - selected.length - Math.max(0, reservedNew - selectedFresh)));
  selected.push(...reviews.map((card) => card.id));
  const newCards = choose(fresh, places - selected.length);
  selected.push(...newCards.map((card) => card.id));
  if (selected.length < places) {
    const chosen = new Set(selected);
    selected.push(...choose(due.filter((card) => !chosen.has(card.id)), places - selected.length)
      .map((card) => card.id));
  }
  selected.sort((a, b) => Number(byId.get(a)?.isNew) - Number(byId.get(b)?.isNew));
  const retries = cards.filter((card) => (bookId === null || card.bookId === bookId) &&
    practiced.has(card.id) && eligible(card, now));
  const state: VitalV2SavedDay = {
    version: 1, day, bookId,
    scopeChangedAt: sameScope ? saved.scopeChangedAt : now,
    selectedIds: selected, practicedIds,
  };
  return { state, cardIds: [...retries.map((card) => card.id), ...selected],
    practicedCount: practiced.size };
}
