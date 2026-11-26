import { AppEvents, Queue, useAPIEventListener, usePlugin, type ReactRNPlugin } from '@remnote/plugin-sdk';
import React, { useEffect, useRef, useState } from 'react';
import { allowedIntake } from '../ordered_intake';

/** The native queue still schedules all admitted reviews and repetitions. */
export function OrderedStudyQueue({ cardIds, newCardIds }: { cardIds: string[]; newCardIds: string[] }) {
  const plugin = usePlugin() as ReactRNPlugin;
  const [intake, setIntake] = useState<{ plan: string[]; admitted: string[] }>();
  const [error, setError] = useState(false);
  const busy = useRef(false);
  const refresh = async () => {
    if (busy.current || !cardIds.length) return;
    busy.current = true;
    try {
      const cards = await plugin.card.findMany(cardIds);
      const observed = new Set(cards.map((card) => card._id));
      if (!cardIds.every((id) => observed.has(id))) throw new Error('Incomplete intake history');
      const now = Date.now();
      setIntake((current) => ({
        plan: cardIds,
        admitted: allowedIntake(cardIds, newCardIds, cards, now,
          current?.plan === cardIds ? current.admitted : undefined),
      }));
      setError(false);
    } catch (_) { setError(true); }
    finally { busy.current = false; }
  };
  useAPIEventListener(AppEvents.QueueCompleteCard, undefined, () => { void refresh(); });
  useEffect(() => {
    void refresh();
    const timer = setInterval(() => { void refresh(); }, 5000);
    return () => clearInterval(timer);
  }, [plugin, cardIds, newCardIds]);
  const admitted = intake?.plan === cardIds ? intake.admitted : undefined;
  return <>
    {error && <p role="alert">No pude comprobar el avance. La siguiente tarjeta nueva espera esa comprobación.</p>}
    {admitted?.length
      ? <Queue key={admitted.join(':')} cardIds={admitted} width="100%" height="auto" />
      : !error && <p role="status">{admitted ? 'Por ahora no quedan tarjetas disponibles.' : 'Cargando la cola…'}</p>}
  </>;
}
