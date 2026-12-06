import { useEffect, useState } from 'react';
import { useAuth } from '../auth/AuthContext.jsx';
import { api, apiError } from '../api/client.js';
import { useFetch } from '../api/useFetch.js';
import { Alert, Badge, Empty, FormField, Loading, PageHeader, StatusBadge } from '../components/ui.jsx';
import Icon from '../components/Icon.jsx';
import { dateTime, kg } from '../components/format.js';

/**
 * US-023 (ESPTSCMS-21, ESPTSCMS-44) Confirm factory receipt of a leaf batch.
 * FAC confirms IN_TRANSIT batches with the weight received at the factory; a discrepancy outside the active
 * RECEIPT_WEIGHT tolerance flags the receipt for Management review. MGT resolves flagged receipts with a note.
 */
const MAX_KG = 10000;
const cls = (error) => `input ${error ? 'invalid' : ''}`;
const round3 = (n) => Math.round(n * 1000) / 1000;
const pct = (n) => (n == null ? '—' : `${n > 0 ? '+' : ''}${Number(n).toLocaleString('en-LK', { maximumFractionDigits: 3 })} %`);
const signedKg = (n) => (n == null ? '—' : `${n > 0 ? '+' : ''}${kg(n)}`);
const toleranceText = (t) => (t ? `±${t.value}${t.isPercent ? ' %' : ' kg'}` : '—');

/** Same calculation as the API (rules/factoryReceipt.js) – only for instant feedback; the server decides. */
function preview(netKg, receivedKg, tolerance) {
  const discrepancyKg = round3(receivedKg - netKg) || 0;
  let discrepancyPct = netKg > 0 ? round3((discrepancyKg / netKg) * 100) || 0 : null;
  if (discrepancyPct !== null && Math.abs(discrepancyPct) >= 10000) discrepancyPct = null;
  let flagged = null;
  if (tolerance) {
    flagged = tolerance.isPercent
      ? (discrepancyPct === null ? discrepancyKg !== 0 : Math.abs(discrepancyPct) > tolerance.value)
      : Math.abs(discrepancyKg) > tolerance.value;
  }
  return { discrepancyKg, discrepancyPct, flagged };
}

/** Received / Flagged – pending review / Resolved. */
function ReceiptBadge({ receipt }) {
  if (receipt.reviewStatus === 'PENDING') return <Badge tone="warning">Flagged – pending review</Badge>;
  if (receipt.reviewStatus === 'RESOLVED') return <Badge tone="info">Resolved</Badge>;
  return <Badge tone="success">Received</Badge>;
}

export default function FactoryReceiving() {
  const { can } = useAuth();
  const canConfirm = can('factoryreceipt:confirm');
  const canReview = can('factoryreceipt:review');
  const tabs = [
    ['incoming', 'Incoming batches'],
    ['PENDING', 'Pending review'],
    ['all', 'All receipts'],
  ];
  const [tab, setTab] = useState(canConfirm ? 'incoming' : canReview ? 'PENDING' : 'all');
  const [q, setQ] = useState('');
  const [query, setQuery] = useState('');
  const [action, setAction] = useState(null); // { mode: 'confirm' | 'resolve', item }
  const [done, setDone] = useState(null);
  useEffect(() => { const t = setTimeout(() => setQuery(q.trim()), 250); return () => clearTimeout(t); }, [q]);

  const options = useFetch('/factory-receipts/options');
  const incoming = useFetch(tab === 'incoming' ? '/factory-receipts/incoming' : null, { q: query || undefined, limit: 50 });
  const receipts = useFetch(tab === 'incoming' ? null : '/factory-receipts', {
    reviewStatus: tab === 'PENDING' ? 'PENDING' : undefined, q: query || undefined, limit: 50,
  });
  const tolerance = options.data?.tolerance ?? null;

  const open = (a) => { setDone(null); setAction(a); };
  const finished = (msg) => {
    setAction(null); setDone(msg);
    incoming.reload(); receipts.reload();
  };

  return (
    <>
      <PageHeader
        title="Factory receiving"
        subtitle="Confirm the weight of each green-leaf batch received at the factory. Receipts outside the weight tolerance are flagged for Management review." />

      {options.data && !tolerance && (
        <div style={{ marginBottom: 16 }}>
          <Alert tone="warning">No active receipt weight tolerance is configured, so batches cannot be received yet. Ask Management to set one.</Alert>
        </div>
      )}
      {tolerance && (
        <p className="muted small" style={{ marginTop: -8 }}>
          Receipt weight tolerance: <strong>{toleranceText(tolerance)}</strong> of the collected net weight (v{tolerance.version}).
        </p>
      )}
      {done && <div style={{ marginBottom: 16 }}><Alert tone="success">{done}</Alert></div>}

      {action?.mode === 'confirm' && (
        <ConfirmForm key={action.item._id} batch={action.item} tolerance={tolerance} factories={options.data?.factories ?? []}
          onCancel={() => setAction(null)}
          onSaved={(r) => finished(r.isFlagged
            ? `${r.batch.batchCode} received (${kg(r.receivedKg)}). The ${signedKg(r.discrepancyKg)} discrepancy is outside the tolerance and is flagged for Management review.`
            : `${r.batch.batchCode} received (${kg(r.receivedKg)}), within the tolerance.`)} />
      )}
      {action?.mode === 'resolve' && (
        <ResolveForm key={action.item._id} receipt={action.item} onCancel={() => setAction(null)}
          onSaved={(r) => finished(`Flagged receipt for ${r.batch.batchCode} resolved.`)} />
      )}

      <div className="card">
        <div className="card-header">
          <div className="search">
            <Icon name="search" size={16} />
            <input className="input" placeholder="Search batch, receipt no. or producer" value={q} onChange={(e) => setQ(e.target.value)} aria-label="Search batches" />
          </div>
          <div className="seg" role="tablist">
            {tabs.map(([v, label]) => (
              <button key={v} type="button" role="tab" aria-selected={tab === v} className={tab === v ? 'on' : ''}
                onClick={() => { setTab(v); setAction(null); }}>{label}</button>
            ))}
          </div>
        </div>

        {tab === 'incoming'
          ? <IncomingTable list={incoming} canConfirm={canConfirm && !!tolerance} selected={action?.item._id}
              onConfirm={(b) => open({ mode: 'confirm', item: b })} />
          : <ReceiptsTable list={receipts} pending={tab === 'PENDING'} canReview={canReview} selected={action?.item._id}
              onResolve={(r) => open({ mode: 'resolve', item: r })} />}
      </div>
    </>
  );
}

function IncomingTable({ list, canConfirm, selected, onConfirm }) {
  if (list.loading) return <Loading />;
  if (list.error) return <div className="card-body"><Alert>{list.error.message}</Alert></div>;
  if (!list.data) return null;
  if (list.data.items.length === 0) {
    return <Empty icon="factory-receiving" title="No batches in transit">Batches appear here when a collection is recorded.</Empty>;
  }
  return (
    <div className="table-wrap">
      <table className="table">
        <thead>
          <tr><th>Batch</th><th>Collection</th><th>Producer</th><th>Centre</th><th className="num">Net weight</th><th>Status</th><th /></tr>
        </thead>
        <tbody>
          {list.data.items.map((b) => (
            <tr key={b._id} className={selected === b._id ? 'selected' : ''}>
              <td className="mono">{b.batchCode}</td>
              <td><span className="mono">{b.receiptNo}</span><div className="small muted nowrap">{dateTime(b.collectedAt)}</div></td>
              <td>{b.producer?.fullName} <span className="mono small muted">{b.producer?.code}</span></td>
              <td className="small">{b.centre?.name ?? '—'}</td>
              <td className="num">{kg(b.netKg)}</td>
              <td><StatusBadge status={b.status} /></td>
              <td className="nowrap" style={{ textAlign: 'right' }}>
                {canConfirm && <button type="button" className="btn sm" onClick={() => onConfirm(b)}>Confirm receipt</button>}
              </td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

function ReceiptsTable({ list, pending, canReview, selected, onResolve }) {
  if (list.loading) return <Loading />;
  if (list.error) return <div className="card-body"><Alert>{list.error.message}</Alert></div>;
  if (!list.data) return null;
  if (list.data.items.length === 0) {
    return <Empty icon="factory-receiving" title={pending ? 'No receipts waiting for review' : 'No receipts yet'} />;
  }
  return (
    <div className="table-wrap">
      <table className="table">
        <thead>
          <tr>
            <th>Batch</th><th>Producer</th><th className="num">Net</th><th className="num">Received</th>
            <th className="num">Discrepancy</th><th>Received</th><th>Review</th><th />
          </tr>
        </thead>
        <tbody>
          {list.data.items.map((r) => (
            <tr key={r._id} className={selected === r._id ? 'selected' : ''}>
              <td><span className="mono">{r.batch?.batchCode}</span><div className="small muted">{r.factory?.name}</div></td>
              <td>{r.batch?.producer?.fullName} <span className="mono small muted">{r.batch?.producer?.code}</span></td>
              <td className="num">{kg(r.batch?.netKg)}</td>
              <td className="num">{kg(r.receivedKg)}</td>
              <td className="num nowrap">
                {signedKg(r.discrepancyKg)}
                <div className="small muted">{pct(r.discrepancyPct)} · tol. {toleranceText(r.tolerance)}</div>
              </td>
              <td className="small"><div className="nowrap">{dateTime(r.receivedAt)}</div><div className="muted">{r.receivedBy?.fullName}</div></td>
              <td>
                <ReceiptBadge receipt={r} />
                {r.reviewNote && <div className="small muted" style={{ maxWidth: 260 }}>{r.reviewNote}</div>}
                {r.reviewedBy && <div className="small muted">{r.reviewedBy.fullName} · {dateTime(r.reviewedAt)}</div>}
              </td>
              <td className="nowrap" style={{ textAlign: 'right' }}>
                {canReview && r.reviewStatus === 'PENDING' && (
                  <button type="button" className="btn sm" onClick={() => onResolve(r)}>Resolve</button>
                )}
              </td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

/** FAC: received weight (live discrepancy against the tolerance), factory when there are several, note. */
function ConfirmForm({ batch, tolerance, factories, onCancel, onSaved }) {
  const [f, setF] = useState({ receivedKg: '', factoryId: factories.length === 1 ? factories[0]._id : '', note: '' });
  const [local, setLocal] = useState({});
  const [err, setErr] = useState(null);
  const [busy, setBusy] = useState(false);
  const fe = (k) => local[k] ?? err?.fields[k];
  const set = (k) => (e) => setF({ ...f, [k]: e.target.value });

  const n = Number(f.receivedKg);
  const valid = f.receivedKg.trim() !== '' && Number.isFinite(n) && n > 0 && n <= MAX_KG;
  const live = valid ? preview(batch.netKg, round3(n), tolerance) : null;

  const submit = async (e) => {
    e.preventDefault();
    const errors = {};
    if (f.receivedKg.trim() === '') errors.receivedKg = 'Received weight is required';
    else if (!Number.isFinite(n)) errors.receivedKg = 'Received weight (kg) must be a number';
    else if (n <= 0) errors.receivedKg = 'Received weight must be greater than 0';
    else if (n > MAX_KG) errors.receivedKg = `Received weight cannot exceed ${MAX_KG} kg`;
    if (factories.length > 1 && !f.factoryId) errors.factoryId = 'Select the factory';
    setLocal(errors); setErr(null);
    if (Object.keys(errors).length) return;
    setBusy(true);
    try {
      const { data } = await api.post(`/factory-receipts/incoming/${batch._id}`, {
        receivedKg: round3(n), factoryId: f.factoryId || undefined, note: f.note.trim() || undefined,
      });
      onSaved(data);
    } catch (e2) { setErr(apiError(e2)); } finally { setBusy(false); }
  };

  return (
    <form className="card card-body form" style={{ marginBottom: 16 }} onSubmit={submit} noValidate>
      <h2>Confirm receipt of <span className="mono">{batch.batchCode}</span></h2>
      <p className="muted small" style={{ marginTop: -8 }}>
        {batch.producer?.fullName} ({batch.producer?.code}) · collection {batch.receiptNo} · {dateTime(batch.collectedAt)} ·
        net weight <strong>{kg(batch.netKg)}</strong>
      </p>
      <div className="form-grid">
        <FormField label="Received weight (kg)" htmlFor="fr-kg" error={fe('receivedKg')} hint="Weighed at the factory, up to 3 decimals">
          <input id="fr-kg" className={cls(fe('receivedKg'))} inputMode="decimal" autoFocus value={f.receivedKg} onChange={set('receivedKg')} />
        </FormField>
        {factories.length > 1 && (
          <FormField label="Factory" htmlFor="fr-factory" error={fe('factoryId')}>
            <select id="fr-factory" className={cls(fe('factoryId'))} value={f.factoryId} onChange={set('factoryId')}>
              <option value="">— Select —</option>
              {factories.map((x) => <option key={x._id} value={x._id}>{x.code} · {x.name}</option>)}
            </select>
          </FormField>
        )}
      </div>
      {live && (
        <Alert tone={live.flagged ? 'warning' : 'info'}>
          Discrepancy {signedKg(live.discrepancyKg)} ({pct(live.discrepancyPct)}).{' '}
          {live.flagged
            ? `Outside the ${toleranceText(tolerance)} tolerance: the receipt will be flagged for Management review.`
            : `Within the ${toleranceText(tolerance)} tolerance.`}
        </Alert>
      )}
      {factories.length === 1 && <FormField error={fe('factoryId')}><span className="small muted">Factory: {factories[0].name}</span></FormField>}
      <FormField label="Note (optional)" htmlFor="fr-note" error={fe('note')}>
        <input id="fr-note" className={cls(fe('note'))} maxLength={300} value={f.note} onChange={set('note')} placeholder="e.g. wet leaf, weighed at intake bay 2" />
      </FormField>
      {err && !Object.keys(err.fields).length && <Alert>{err.message}</Alert>}
      <div className="row">
        <button type="button" className="btn secondary" onClick={onCancel}>Cancel</button>
        <button className="btn" disabled={busy}>{busy ? 'Saving…' : 'Confirm receipt'}</button>
      </div>
    </form>
  );
}

/** MGT: resolve a flagged receipt with a required note. */
function ResolveForm({ receipt, onCancel, onSaved }) {
  const [note, setNote] = useState('');
  const [err, setErr] = useState(null);
  const [busy, setBusy] = useState(false);
  const submit = async (e) => {
    e.preventDefault();
    if (!note.trim()) { setErr({ message: '', fields: { note: 'A note is required' } }); return; }
    setBusy(true); setErr(null);
    try {
      const { data } = await api.post(`/factory-receipts/${receipt._id}/resolve`, { note: note.trim() });
      onSaved(data);
    } catch (e2) { setErr(apiError(e2)); } finally { setBusy(false); }
  };
  return (
    <form className="card card-body form" style={{ marginBottom: 16 }} onSubmit={submit} noValidate>
      <h2>Resolve flagged receipt <span className="mono">{receipt.batch?.batchCode}</span></h2>
      <p className="muted small" style={{ marginTop: -8 }}>
        Net {kg(receipt.batch?.netKg)} · received {kg(receipt.receivedKg)} · discrepancy {signedKg(receipt.discrepancyKg)} ({pct(receipt.discrepancyPct)}),
        tolerance {toleranceText(receipt.tolerance)} · received by {receipt.receivedBy?.fullName} on {dateTime(receipt.receivedAt)}
      </p>
      <FormField label="Resolution note" htmlFor="fr-resolve" error={err?.fields.note}>
        <textarea id="fr-resolve" className={cls(err?.fields.note)} maxLength={500} value={note} onChange={(e) => setNote(e.target.value)}
          placeholder="What was checked and why the weight is accepted" />
      </FormField>
      {err && !Object.keys(err.fields).length && <Alert>{err.message}</Alert>}
      <div className="row">
        <button type="button" className="btn secondary" onClick={onCancel}>Close</button>
        <button className="btn" disabled={busy}>{busy ? 'Saving…' : 'Resolve'}</button>
      </div>
    </form>
  );
}
