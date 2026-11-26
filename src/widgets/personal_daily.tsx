import { AppEvents, Queue, type ReactRNPlugin, useAPIEventListener, usePlugin } from '@remnote/plugin-sdk';
import React, { useEffect, useRef, useState } from 'react';
import { DAILY_LIMIT, localDay } from '../daily_plan';
import {
  buildPersonalCatalog,
  buildPersonalPlan,
  recordPersonalProgress,
  type PersonalPlan,
} from '../personal_data';

type Catalog = Awaited<ReturnType<typeof buildPersonalCatalog>>;

export async function openPersonalStudy(plugin: ReactRNPlugin): Promise<void> {
  await plugin.widget.openPopup('personal_daily_popup');
}

export function PersonalPracticeWidget() {
  const plugin = usePlugin() as ReactRNPlugin;
  const [catalog, setCatalog] = useState<Catalog>();
  const [plan, setPlan] = useState<PersonalPlan>();
  const [error, setError] = useState<string>();
  const [progress, setProgress] = useState(0);
  const [studying, setStudying] = useState(false);
  const [queueIndex, setQueueIndex] = useState(0);
  const [refresh, setRefresh] = useState(0);
  const polling = useRef(false);
  const scrollRoot = useRef<HTMLElement>(null);

  useEffect(() => {
    let active = true;
    setError(undefined);
    buildPersonalCatalog(plugin).then((result) => {
      if (!active) return;
      setCatalog(result);
      setProgress(result.practicedCount);
    }).catch((reason) => {
      console.error('[Podcasts] Catalog failed', reason);
      if (active) setError(reason instanceof Error ? reason.message : String(reason));
    });
    return () => { active = false; };
  }, [plugin, refresh]);

  const chooseTopic = async (topicId: string) => {
    setError(undefined);
    setPlan(undefined);
    try {
      const result = await buildPersonalPlan(plugin, topicId);
      setPlan(result);
      setProgress(result.practicedCount);
      setQueueIndex(0);
      setStudying(result.cardIds.length > 0);
    } catch (reason) {
      console.error('[Podcasts] Daily plan failed', reason);
      setError(reason instanceof Error ? reason.message : String(reason));
    }
  };

  const observeProgress = async () => {
    if (!plan || polling.current) return;
    if (localDay(Date.now()) !== plan.state.day) {
      setPlan(undefined); setStudying(false); setQueueIndex(0); setRefresh((value) => value + 1); return;
    }
    polling.current = true;
    try {
      const count = await recordPersonalProgress(
        plugin, plan.trackedIds, plan.state.day, plan.storageKey,
      );
      if (count !== undefined) setProgress(count);
    } catch (reason) {
      console.error('[Podcasts] Could not refresh progress', reason);
    } finally { polling.current = false; }
  };

  useAPIEventListener(AppEvents.QueueCompleteCard, undefined, () => {
    if (scrollRoot.current) scrollRoot.current.scrollTop = 0;
    if (studying && plan?.cardIds.length) {
      // RemNote's controlled Queue may internally reorder a multi-card array.
      // Mounting one card at a time preserves our explicit chronology while
      // each answer is still graded by RemNote's native scheduler.
      setQueueIndex((value) => Math.min(value + 1, plan.cardIds.length));
    }
    void observeProgress();
  });
  useEffect(() => {
    if (!plan) return;
    const timer = setInterval(() => { void observeProgress(); }, 5000);
    return () => clearInterval(timer);
  }, [plan]);

  const close = async () => {
    await observeProgress();
    await plugin.widget.closePopup();
  };

  return (
    <main className="personal-scroll" ref={scrollRoot} style={styles.root}>
      <style>{`
        html, body { margin: 0; height: 100%; overflow: hidden; }
        body { font-family: system-ui, sans-serif; }
        .personal-scroll { scrollbar-gutter: stable; -webkit-overflow-scrolling: touch; }
        @supports (height: 100dvh) { .personal-scroll { height: 100dvh !important; } }
        .personal-scroll button { min-height: 44px; touch-action: manipulation; }
        .personal-body { padding-bottom: max(160px, env(safe-area-inset-bottom)) !important; }
        @media (max-width: 600px) {
          .personal-header { padding: 12px !important; }
          .personal-header h1 { font-size: 18px !important; }
          .personal-header-actions { width: 100%; }
          .personal-header-actions button { flex: 1; }
          .personal-body { padding-left: 10px !important; padding-right: 10px !important; }
          .personal-topic-grid { grid-template-columns: 1fr !important; }
        }
        button:focus-visible { outline: 3px solid #8498ff; outline-offset: 2px; }
      `}</style>
      <header className="personal-header" style={styles.header}>
        <div style={{ minWidth: 0 }}>
          <h1 style={{ margin: 0, fontSize: 21 }}>🧭 Podcasts</h1>
          <p style={styles.caption}>
            {progress}/{DAILY_LIMIT} distintas estudiadas hoy · un solo cupo para todos los temas
          </p>
        </div>
        <div className="personal-header-actions" style={{ display: 'flex', gap: 8 }}>
          {plan && <button style={styles.button} onClick={() => setStudying((value) => !value)}>
            {studying ? 'Ver temas' : 'Continuar'}
          </button>}
          <button style={styles.button} onClick={() => { void close(); }}>Cerrar</button>
        </div>
      </header>
      <div className="personal-body" style={styles.body}>
        {error ? <section style={styles.summary}>
          <h2>No pude preparar Podcasts</h2>
          <p role="alert">{error}</p>
          <button style={styles.primary} onClick={() => setRefresh((value) => value + 1)}>Reintentar</button>
        </section> : !catalog ? <section style={styles.summary}>
          <h2>Cargando los temas…</h2>
          <p>Buscando tarjetas de los podcasts y reconstruyendo su orden.</p>
        </section> : studying && plan?.cardIds[queueIndex] ? (
          <section>
            <p style={styles.sequence}>Secuencia {queueIndex + 1} de {plan.cardIds.length}</p>
            <Queue key={plan.cardIds[queueIndex]} cardIds={[plan.cardIds[queueIndex]]} width="100%" height="auto" />
          </section>
        ) : studying && plan?.cardIds.length ? (
          <section style={styles.summary}>
            <h2>Sesión terminada</h2>
            <p>Completaste la secuencia preparada. RemNote conserva tus respuestas en su programador.</p>
            <button style={styles.primary} onClick={() => { setStudying(false); setRefresh((value) => value + 1); }}>
              Volver a los temas
            </button>
          </section>
        ) : <section style={styles.summary}>
          {plan && <div style={styles.planBanner}>
            <strong>{plan.topicName}</strong>
            <span>{plan.cardIds.length} en esta sesión · {plan.dueCount} repasos · {plan.newCount} nuevas</span>
          </div>}
          <h2>Elige un tema</h2>
          <p>Los repasos vencidos aparecen primero. Las tarjetas nuevas siguen su orden de creación dentro del episodio.</p>
          {catalog.remaining === 0 && <p><strong>Cupo de hoy completado.</strong> Las tarjetas olvidadas todavía pueden reaparecer dentro de su cola nativa.</p>}
          <div className="personal-topic-grid" style={styles.grid}>
            {catalog.topics.map((topic) => <button
              key={topic.id}
              style={{ ...styles.topic, ...(plan?.topicId === topic.id ? styles.topicActive : {}) }}
              disabled={catalog.remaining === 0 && topic.due + topic.fresh === 0}
              onClick={() => { void chooseTopic(topic.id); }}
            >
              <strong style={{ fontSize: 16 }}>{topic.name}</strong>
              <span>{topic.total} tarjetas · {topic.due} vencidas · {topic.fresh} nuevas</span>
            </button>)}
          </div>
          {!catalog.topics.length && <p>Aún no hay tarjetas de los documentos de Podcasts disponibles para practicar.</p>}
          {plan?.cardIds.length ? <button style={styles.primary} onClick={() => setStudying(true)}>
            Continuar {plan.topicName} · {plan.cardIds.length}
          </button> : null}
        </section>}
      </div>
    </main>
  );
}

const styles: Record<string, React.CSSProperties> = {
  root: { height: '100vh', overflowY: 'auto', overflowX: 'hidden', boxSizing: 'border-box', background: 'var(--rn-clr-background-primary, #fff)', color: 'var(--rn-clr-content-primary, #242536)' },
  header: { display: 'flex', alignItems: 'center', justifyContent: 'space-between', flexWrap: 'wrap', gap: 12, padding: '16px 20px', borderBottom: '1px solid rgba(120,120,140,.22)' },
  caption: { margin: '6px 0 0', opacity: 0.72, fontSize: 13 },
  body: { padding: '12px 20px 160px', boxSizing: 'border-box' },
  summary: { maxWidth: 900, margin: '20px auto', lineHeight: 1.55 },
  grid: { display: 'grid', gridTemplateColumns: 'repeat(2, minmax(0, 1fr))', gap: 10, margin: '16px 0 24px' },
  topic: { display: 'flex', flexDirection: 'column', alignItems: 'flex-start', gap: 5, border: '1px solid rgba(120,120,140,.32)', borderRadius: 10, padding: '13px 15px', background: 'transparent', color: 'inherit', cursor: 'pointer', textAlign: 'left' },
  topicActive: { borderColor: '#7051b5', boxShadow: '0 0 0 2px rgba(112,81,181,.14)' },
  planBanner: { display: 'flex', justifyContent: 'space-between', flexWrap: 'wrap', gap: 8, borderRadius: 9, padding: '11px 13px', background: 'rgba(112,81,181,.10)' },
  button: { border: '1px solid rgba(120,120,140,.4)', borderRadius: 8, padding: '9px 13px', background: 'transparent', color: 'inherit', cursor: 'pointer', whiteSpace: 'nowrap' },
  primary: { border: 0, borderRadius: 8, padding: '12px 20px', background: '#7051b5', color: '#fff', cursor: 'pointer', fontSize: 16, fontWeight: 600 },
  sequence: { margin: '0 auto 8px', maxWidth: 900, opacity: 0.7, fontSize: 13 },
};
