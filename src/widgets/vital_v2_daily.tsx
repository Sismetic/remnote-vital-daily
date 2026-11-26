import { AppEvents, type ReactRNPlugin, useAPIEventListener, usePlugin } from '@remnote/plugin-sdk';
import { OrderedStudyQueue } from './ordered_study_queue';
import React, { useEffect, useRef, useState } from 'react';
import { DAILY_LIMIT, localDay } from '../daily_plan';
import {
  buildVitalV2Catalog, buildVitalV2Plan, getVitalV2BookMap, recordVitalV2Progress, saveVitalV2BookMap,
  type VitalV2Plan,
} from '../vital_v2_data';

type Catalog = Awaited<ReturnType<typeof buildVitalV2Catalog>>;

export async function openVitalV2Study(plugin: ReactRNPlugin): Promise<void> {
  await plugin.widget.openPopup('vital_v2_daily_popup');
}

export function VitalV2PracticeWidget() {
  const plugin = usePlugin() as ReactRNPlugin;
  const [catalog, setCatalog] = useState<Catalog>();
  const [plan, setPlan] = useState<VitalV2Plan>();
  const [error, setError] = useState<string>();
  const [progress, setProgress] = useState(0);
  const [studying, setStudying] = useState(false);
  const [refresh, setRefresh] = useState(0);
  const [showBookMap, setShowBookMap] = useState(false);
  const [bookMapJson, setBookMapJson] = useState('');
  const [bookMapError, setBookMapError] = useState<string>();
  const polling = useRef(false);
  const scrollRoot = useRef<HTMLElement>(null);

  useEffect(() => {
    let active = true;
    setError(undefined);
    buildVitalV2Catalog(plugin).then((result) => {
      if (!active) return;
      setCatalog(result); setProgress(result.practicedCount);
    }).catch((reason) => {
      console.error('[Vital V2] Catalog failed', reason);
      if (active) setError(reason instanceof Error ? reason.message : String(reason));
    });
    return () => { active = false; };
  }, [plugin, refresh]);

  const chooseBook = async (bookId: string | null) => {
    setError(undefined); setPlan(undefined); setStudying(false);
    try {
      const result = await buildVitalV2Plan(plugin, bookId);
      setPlan(result); setProgress(result.practicedCount);
      setStudying(result.cardIds.length > 0);
    } catch (reason) {
      console.error('[Vital V2] Daily plan failed', reason);
      setError(reason instanceof Error ? reason.message : String(reason));
    }
  };

  const observeProgress = async () => {
    if (!plan || polling.current) return;
    if (localDay(Date.now()) !== plan.state.day) {
      setPlan(undefined); setStudying(false);
      setRefresh((value) => value + 1); return;
    }
    polling.current = true;
    try {
      const count = await recordVitalV2Progress(
        plugin, plan.trackedIds, plan.state.day, plan.storageKey,
      );
      if (count !== undefined) setProgress(count);
    } catch (reason) {
      console.error('[Vital V2] Could not refresh progress', reason);
    } finally { polling.current = false; }
  };

  useAPIEventListener(AppEvents.QueueCompleteCard, undefined, () => {
    if (scrollRoot.current) scrollRoot.current.scrollTop = 0;
    void observeProgress();
  });
  useEffect(() => {
    if (!plan) return;
    const timer = setInterval(() => { void observeProgress(); }, 5000);
    return () => clearInterval(timer);
  }, [plan]);

  const close = async () => { await observeProgress(); await plugin.widget.closePopup(); };
  const importBookMap = async () => {
    setBookMapError(undefined);
    try {
      await saveVitalV2BookMap(plugin, bookMapJson);
      setShowBookMap(false); setBookMapJson(''); setPlan(undefined);
      setStudying(false); setCatalog(undefined); setRefresh((value) => value + 1);
    } catch (reason) {
      setBookMapError(reason instanceof Error ? reason.message : String(reason));
    }
  };
  const toggleBookMap = async () => {
    if (showBookMap) { setShowBookMap(false); return; }
    setBookMapError(undefined);
    try {
      setBookMapJson(JSON.stringify(await getVitalV2BookMap(plugin), null, 2));
      setShowBookMap(true);
    } catch (reason) {
      setBookMapError(reason instanceof Error ? reason.message : String(reason));
    }
  };

  return (
    <main className="vital-v2-scroll" ref={scrollRoot} style={styles.root}>
      <style>{`
        html, body { margin: 0; height: 100%; overflow: hidden; }
        body { font-family: system-ui, sans-serif; }
        .vital-v2-scroll { scrollbar-gutter: stable; -webkit-overflow-scrolling: touch; }
        @supports (height: 100dvh) { .vital-v2-scroll { height: 100dvh !important; } }
        .vital-v2-scroll button { min-height: 44px; touch-action: manipulation; }
        .vital-v2-body { padding-bottom: max(160px, env(safe-area-inset-bottom)) !important; }
        @media (max-width: 600px) {
          .vital-v2-header { padding: 12px !important; }
          .vital-v2-header h1 { font-size: 18px !important; }
          .vital-v2-actions { width: 100%; }
          .vital-v2-actions button { flex: 1; }
          .vital-v2-body { padding-left: 10px !important; padding-right: 10px !important; }
          .vital-v2-grid { grid-template-columns: 1fr !important; }
        }
        button:focus-visible { outline: 3px solid #8498ff; outline-offset: 2px; }
      `}</style>
      <header className="vital-v2-header" style={styles.header}>
        <div style={{ minWidth: 0 }}>
          <h1 style={{ margin: 0, fontSize: 21 }}>🔥 Práctica diaria · Vital V2</h1>
          <p style={styles.caption}>{progress}/{DAILY_LIMIT} tarjetas distintas estudiadas hoy</p>
        </div>
        <div className="vital-v2-actions" style={{ display: 'flex', gap: 8 }}>
          {plan && <button style={styles.button} onClick={() => setStudying((value) => !value)}>
            {studying ? 'Ver libros' : 'Continuar'}
          </button>}
          <button style={styles.button} onClick={() => { void close(); }}>Cerrar</button>
        </div>
      </header>
      <div className="vital-v2-body" style={styles.body}>
        {error ? <section style={styles.summary}>
          <h2>No pude preparar Vital V2</h2><p role="alert">{error}</p>
          <button style={styles.primary} onClick={() => setRefresh((value) => value + 1)}>Reintentar</button>
        </section> : !catalog ? <section style={styles.summary}>
          <h2>Cargando libros…</h2><p>Buscando tarjetas VITAL y repasos pendientes.</p>
        </section> : studying && plan?.cardIds.length ? (
          <section>
            <p style={styles.sequence}>{plan.bookName} · {plan.cardIds.length} tarjetas en esta sesión</p>
            <OrderedStudyQueue cardIds={plan.cardIds} newCardIds={plan.newCardIds} />
          </section>
        ) : <section style={styles.summary}>
          {plan && <div style={styles.planBanner}>
            <strong>{plan.bookName}</strong>
            <span>{plan.cardIds.length} en esta sesión · {plan.dueCount} repasos · {plan.newCount} nuevas</span>
          </div>}
          <h2>Elige qué estudiar</h2>
          <p>Los repasos vencidos van primero. Las tarjetas nuevas siguen el orden de cada libro.</p>
          {catalog.remaining === 0 && <p><strong>Cupo de hoy completado.</strong> Las tarjetas olvidadas pueden volver a aparecer.</p>}
          <div className="vital-v2-grid" style={styles.grid}>
            <button style={{ ...styles.book, ...(plan?.bookId === null ? styles.bookActive : {}) }}
              onClick={() => { void chooseBook(null); }}>
              <strong>Todos los libros</strong>
              <span>{catalog.total} VITAL · mezcla equilibrada entre libros</span>
            </button>
            {catalog.books.map((book) => <button key={book.id}
              style={{ ...styles.book, ...(plan?.bookId === book.id ? styles.bookActive : {}) }}
              onClick={() => { void chooseBook(book.id); }}>
              <strong>{book.name}</strong>
              <span>{book.total} VITAL · {book.due} vencidas · {book.fresh} nuevas</span>
            </button>)}
          </div>
          {!catalog.books.length && <p>Aún no hay tarjetas VITAL activas.</p>}
          {plan?.cardIds.length ? <button style={styles.primary} onClick={() => setStudying(true)}>
            Continuar {plan.bookName} · {plan.cardIds.length}
          </button> : null}
          <p style={styles.caption}>Cambiar de libro conserva lo estudiado hoy y libera las tarjetas aún no practicadas.</p>
          <button style={styles.button} onClick={() => { void toggleBookMap(); }}>
            {showBookMap ? 'Cerrar configuración' : 'Configurar libros y orden'}
          </button>
          {showBookMap && <div style={{ marginTop: 12 }}>
            <p>El mapa puede reunir documentos de un libro y fijar el orden de sus tarjetas nuevas mediante <code>newCardOrder</code>. Los repasos vencidos conservan su prioridad. El mapa se sincroniza con RemNote.</p>
            <textarea aria-label="Mapa de libros JSON" value={bookMapJson}
              onChange={(event) => setBookMapJson(event.target.value)} rows={7}
              style={{ boxSizing: 'border-box', width: '100%', fontFamily: 'monospace' }}
              placeholder={'{"version":1,"books":[{"id":"libro","name":"Título","roots":["ID del documento"],"newCardOrder":["ID de tarjeta"]}]}'} />
            {bookMapError && <p role="alert">{bookMapError}</p>}
            <button style={styles.primary} onClick={() => { void importBookMap(); }}>Guardar mapa</button>
          </div>}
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
  book: { display: 'flex', flexDirection: 'column', alignItems: 'flex-start', gap: 5, border: '1px solid rgba(120,120,140,.32)', borderRadius: 10, padding: '13px 15px', background: 'transparent', color: 'inherit', cursor: 'pointer', textAlign: 'left' },
  bookActive: { borderColor: '#6f42c1', boxShadow: '0 0 0 2px rgba(111,66,193,.14)' },
  planBanner: { display: 'flex', justifyContent: 'space-between', flexWrap: 'wrap', gap: 8, borderRadius: 9, padding: '11px 13px', background: 'rgba(111,66,193,.10)' },
  button: { border: '1px solid rgba(120,120,140,.4)', borderRadius: 8, padding: '9px 13px', background: 'transparent', color: 'inherit', cursor: 'pointer', whiteSpace: 'nowrap' },
  primary: { border: 0, borderRadius: 8, padding: '12px 20px', background: '#6f42c1', color: '#fff', cursor: 'pointer', fontSize: 16, fontWeight: 600 },
  sequence: { margin: '0 auto 8px', maxWidth: 900, opacity: 0.7, fontSize: 13 },
};
