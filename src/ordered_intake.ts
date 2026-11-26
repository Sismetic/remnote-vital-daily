import { milliseconds } from './daily_plan';

type IntakeCard = {
  _id: string;
  repetitionHistory?: readonly unknown[];
  nextRepetitionTime?: number | Date;
};

/** The native queue can choose its own presentation order among admitted cards. */
export function allowedIntake(
  cardIds: string[], newIds: string[], cards: IntakeCard[], now: number, admitted: string[] = [],
): string[] {
  const planned = new Set(cardIds);
  const byId = new Map(cards.filter((card) => planned.has(card._id)).map((card) => [card._id, card]));
  const next = newIds.find((id) => byId.has(id) && !byId.get(id)?.repetitionHistory?.length);
  // A retry becoming due must not replace a new question already on screen.
  if (next && admitted.length === 1 && admitted[0] === next) return admitted;
  const due = new Set([...byId.values()].filter((card) =>
    card.repetitionHistory?.length && (milliseconds(card.nextRepetitionTime) ?? Infinity) <= now,
  ).map((card) => card._id));
  if (due.size) return cardIds.filter((id) => due.has(id));
  return next ? [next] : [];
}
