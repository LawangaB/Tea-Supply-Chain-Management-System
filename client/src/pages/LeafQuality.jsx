import { useEffect, useState } from 'react';
import { useAuth } from '../auth/AuthContext.jsx';
import { api, apiError } from '../api/client.js';
import { useFetch } from '../api/useFetch.js';
import { Alert, Badge, Empty, FormErrors, FormField, Loading, PageHeader, StatusBadge } from '../components/ui.jsx';
import Icon from '../components/Icon.jsx';
import { dateTime, kg } from '../components/format.js';

const DECISIONS = [
  ['ACCEPTED', 'Accepted', 'success'],
  ['ACCEPTED_WITH_ADJUSTMENT', 'Accepted with adjustment', 'warning'],
  ['REJECTED', 'Rejected', 'danger'],
];
const LABEL = Object.fromEntries(DECISIONS.map(([v, l]) => [v, l]));
const TONE = Object.fromEntries(DECISIONS.map(([v, , t]) => [v, t]));

const range = ({ min, max }, unit) => {
  if (min != null && max != null) return `${min}–${max} ${unit}`;
  if (min != null) return `≥ ${min} ${unit}`;
  if (max != null) return `≤ ${max} ${unit}`;
  return '—';
};

/** US-025 (ESPTSCMS-85) Incoming leaf quality: QO records readings and decides Accepted / Adjusted / Rejected. */
export default function LeafQuality() {
  const { can } = useAuth();
  const [status, setStatus] = useState('PENDING');
  const [q, setQ] = useState('');
  const [open, setOpen] = useState(null); // batch id
  const [done, setDone] = useState(null);
  const list = useFetch('/leaf-quality/batches', { status, q: q || undefined, limit: 50 });
  const params = useFetch('/leaf-quality/parameters');

  const selected = list.data?.items.find((b) => b._id === open);
  const canDecide = can('leafquality:decide');

  return (
    <>
      <PageHeader title="Incoming leaf quality"
        subtitle="Inspect green-leaf batches and decide Accepted, Accepted with adjustment or Rejected. The decision sets the weight available for processing." />
      {done && <div style={{ marginBottom: 16 }}><Alert tone="success">{done}</Alert></div>}

      {selected && (selected.inspection
        ? <InspectionView batch={selected} onClose={() => setOpen(null)} />
        : canDecide && params.data && (
          <DecisionForm key={selected._id} batch={selected} parameters={params.data.items} onCancel={() => setOpen(null)}
            onSaved={(b) => {
              setOpen(null);
              setDone(`${b.batchCode}: ${LABEL[b.inspection.decision]} — ${kg(b.acceptedKg, 3)} available for processing (${b.inspection.inspectionNo}).`);
              list.reload();
            }} />
        ))}
      {params.error && <Alert>{params.error.message}</Alert>}

      <div className="card">
        <div className="card-header">
          <div className="search">
            <Icon name="search" size={16} />
            <input className="input" placeholder="Search batch, receipt or producer" value={q} onChange={(e) => setQ(e.target.value)} aria-label="Search batches" />
          </div>
          <div className="seg" role="tablist">
            {[['PENDING', 'Awaiting decision'], ['DECIDED', 'Decided']].map(([v, label]) => (
              <button key={v} type="button" role="tab" aria-selected={status === v} className={status === v ? 'on' : ''}
                onClick={() => { setStatus(v); setOpen(null); }}>{label}</button>
            ))}
          </div>
        </div>
        {list.loading && <Loading />}
        {list.error && <div className="card-body"><Alert>{list.error.message}</Alert></div>}
        {list.data && list.data.items.length === 0 && (
          <Empty icon="leaf-quality" title={status === 'PENDING' ? 'No batches awaiting a decision' : 'No decided batches'} />
        )}
        {list.data && list.data.items.length > 0 && (
          <div className="table-wrap">
            <table className="table">
              <thead>
                <tr>
                  <th>Batch</th><th>Producer</th><th>Collected</th><th className="num">Net</th>
                  {status === 'DECIDED' && <><th>Decision</th><th className="num">Accepted</th></>}
                  <th>Status</th><th />
                </tr>
              </thead>
              <tbody>
                {list.data.items.map((b) => (
                  <tr key={b._id} className={open === b._id ? 'selected' : ''}>
                    <td className="mono">{b.batchCode}</td>
                    <td>{b.producer?.fullName} <span className="mono small muted">{b.producer?.code}</span></td>
                    <td className="small nowrap">{dateTime(b.collectedAt)}</td>
                    <td className="num">{kg(b.receivedKg ?? b.netKg, 3)}</td>
                    {status === 'DECIDED' && (
                      <>
                        <td>{b.inspection && <Badge tone={TONE[b.inspection.decision]}>{LABEL[b.inspection.decision]}</Badge>}</td>
                        <td className="num">{kg(b.acceptedKg, 3)}</td>
                      </>
                    )}
                    <td><StatusBadge status={b.status} /></td>
                    <td className="nowrap" style={{ textAlign: 'right' }}>
                      {(b.inspection || canDecide) && (
                        <button type="button" className="btn secondary sm" onClick={() => { setOpen(b._id); setDone(null); }}>
                          {b.inspection ? 'View' : 'Inspect'}
                        </button>
                      )}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </div>
    </>
  );
}

function DecisionForm({ batch, parameters, onCancel, onSaved }) {
  const [values, setValues] = useState({});
  const [assessed, setAssessed] = useState(null);
  const [decision, setDecision] = useState(null); // null = follow the suggestion
  const [deductionPct, setDeductionPct] = useState('');
  const [reason, setReason] = useState('');
  const [notes, setNotes] = useState('');
  const [err, setErr] = useState(null);
  const [busy, setBusy] = useState(false);

  const filled = parameters.every((p) => !p.isRequired || (values[p._id] ?? '') !== '');
  const body = () => ({ results: Object.fromEntries(Object.entries(values).filter(([, v]) => v !== '').map(([k, v]) => [k, Number(v)])) });

  // Live suggestion once every required reading is in.
  useEffect(() => {
    if (!filled) return undefined;
    const t = setTimeout(() => {
      api.post('/leaf-quality/assess', body())
        .then((r) => { setAssessed(r.data); setErr(null); })
        .catch((e) => { setAssessed(null); setErr(apiError(e)); });
    }, 300);
    return () => clearTimeout(t);
  }, [values]); // eslint-disable-line react-hooks/exhaustive-deps
  const suggestion = filled ? assessed : null;

  const final = decision ?? suggestion?.decision ?? null;
  const overriding = !!(suggestion && decision && decision !== suggestion.decision);
  const baseKg = batch.receivedKg ?? batch.netKg;
  const pct = final === 'ACCEPTED_WITH_ADJUSTMENT'
    ? (deductionPct === '' ? suggestion?.deductionPct ?? null : Number(deductionPct)) : null;
  const acceptedKg = final === 'REJECTED' ? 0 : final === 'ACCEPTED_WITH_ADJUSTMENT'
    ? (pct == null ? null : Math.round(baseKg * (1 - pct / 100) * 1000) / 1000) : baseKg;

  const submit = async (e) => {
    e.preventDefault(); setBusy(true); setErr(null);
    try {
      const payload = { ...body(), notes, reason };
      if (decision) payload.decision = decision;
      if (final === 'ACCEPTED_WITH_ADJUSTMENT' && deductionPct !== '') payload.deductionPct = Number(deductionPct);
      const { data } = await api.post(`/leaf-quality/batches/${batch._id}/decision`, payload);
      onSaved(data);
    } catch (e2) { setErr(apiError(e2)); } finally { setBusy(false); }
  };
  const fe = (k) => err?.fields[k];

  return (
    <form className="card card-body form" style={{ marginBottom: 16 }} onSubmit={submit} noValidate>
      <h2>Inspect <span className="mono">{batch.batchCode}</span></h2>
      <p className="muted small" style={{ marginTop: -8 }}>
        {batch.producer?.fullName} ({batch.producer?.code}) · field {batch.field?.code} · receipt {batch.receiptNo} ·{' '}
        {batch.receivedKg != null ? `received ${kg(batch.receivedKg, 3)}` : `net ${kg(batch.netKg, 3)}`}
      </p>

      <div className="table-wrap">
        <table className="table">
          <thead><tr><th>Parameter</th><th>Reading</th><th>Standard</th><th>Adjustment range</th><th className="num">Deduction</th></tr></thead>
          <tbody>
            {parameters.map((p) => (
              <tr key={p._id}>
                <td>{p.name}{!p.isRequired && <span className="muted small"> (optional)</span>}</td>
                <td>
                  <input className={`input ${fe(`results.${p.code}`) ? 'invalid' : ''}`} style={{ maxWidth: 130 }} inputMode="decimal"
                    aria-label={p.name} value={values[p._id] ?? ''} placeholder={p.unit}
                    onChange={(e) => setValues({ ...values, [p._id]: e.target.value })} />
                  {fe(`results.${p.code}`) && <div className="field-error">{fe(`results.${p.code}`)}</div>}
                </td>
                <td className="small">{range(p.standard, p.unit)}</td>
                <td className="small">{range(p.adjustment, p.unit)}</td>
                <td className="num small">{p.deductionPct != null ? `${p.deductionPct} %` : '—'}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>

      {suggestion ? (
        <Alert tone={TONE[suggestion.decision] === 'danger' ? 'error' : TONE[suggestion.decision]}>
          Suggested: <strong>{LABEL[suggestion.decision]}</strong>
          {suggestion.deductionPct != null && ` (−${suggestion.deductionPct} %)`}
          {suggestion.findings.length > 0 && <div className="small">{suggestion.findings.join(' · ')}</div>}
        </Alert>
      ) : <div className="muted small">Enter all readings to see the suggested decision.</div>}

      <FormField label="Decision" error={fe('decision')}>
        <div className="seg" role="radiogroup">
          {DECISIONS.map(([v, label]) => (
            <button key={v} type="button" role="radio" aria-checked={final === v} className={final === v ? 'on' : ''}
              disabled={!suggestion} onClick={() => setDecision(v === suggestion?.decision ? null : v)}>{label}</button>
          ))}
        </div>
      </FormField>

      <div className="form-grid">
        {final === 'ACCEPTED_WITH_ADJUSTMENT' && (
          <FormField label="Deduction (%)" htmlFor="lq-pct" error={fe('deductionPct')}
            hint={suggestion?.deductionPct != null ? `Suggested ${suggestion.deductionPct} %` : 'Enter the weight deduction'}>
            <input id="lq-pct" className={`input ${fe('deductionPct') ? 'invalid' : ''}`} inputMode="decimal" value={deductionPct}
              placeholder={suggestion?.deductionPct != null ? String(suggestion.deductionPct) : ''} onChange={(e) => setDeductionPct(e.target.value)} />
          </FormField>
        )}
        <FormField label={overriding ? 'Reason for overriding the suggestion' : 'Reason (optional – defaults to the readings)'} htmlFor="lq-reason" error={fe('reason')}>
          <input id="lq-reason" className={`input ${fe('reason') ? 'invalid' : ''}`} value={reason} maxLength={500} onChange={(e) => setReason(e.target.value)} />
        </FormField>
        <FormField label="Notes" htmlFor="lq-notes" error={fe('notes')}>
          <input id="lq-notes" className="input" value={notes} maxLength={500} onChange={(e) => setNotes(e.target.value)} placeholder="Optional" />
        </FormField>
      </div>

      {final && (
        <div className="small">
          Available for processing after this decision: <strong>{acceptedKg == null ? '—' : kg(acceptedKg, 3)}</strong> of {kg(baseKg, 3)}
        </div>
      )}
      <FormErrors error={err} inline={['results.', 'decision', 'deductionPct', 'reason', 'notes']} />
      <div className="row">
        <button type="button" className="btn secondary" onClick={onCancel}>Cancel</button>
        <button className="btn" disabled={busy || !final || (overriding && !reason.trim())}>
          {busy ? 'Saving…' : final ? `Save: ${LABEL[final]}` : 'Save decision'}
        </button>
      </div>
    </form>
  );
}

function InspectionView({ batch, onClose }) {
  const i = batch.inspection;
  return (
    <div className="card" style={{ marginBottom: 16 }}>
      <div className="card-header">
        <h2><span className="mono">{batch.batchCode}</span> · <Badge tone={TONE[i.decision]}>{LABEL[i.decision]}</Badge></h2>
        <button type="button" className="btn secondary sm" onClick={onClose}>Close</button>
      </div>
      <div className="card-body">
        <p className="small">
          {i.inspectionNo} · decided {dateTime(i.decidedAt)} by {i.decidedBy?.fullName} ·
          accepted <strong>{kg(batch.acceptedKg, 3)}</strong> of {kg(batch.receivedKg ?? batch.netKg, 3)}
          {i.deductionPct != null && ` (−${i.deductionPct} %)`}
        </p>
        {i.reason && <p className="small"><strong>Reason:</strong> {i.reason}</p>}
        {i.notes && <p className="small"><strong>Notes:</strong> {i.notes}</p>}
      </div>
      <div className="table-wrap">
        <table className="table">
          <thead><tr><th>Parameter</th><th className="num">Reading</th><th>Result</th></tr></thead>
          <tbody>
            {i.results.map((r) => (
              <tr key={r.parameter._id}>
                <td>{r.parameter.name} <span className="muted small">v{r.parameter.version}</span></td>
                <td className="num">{r.value} {r.parameter.unit}</td>
                <td>{r.withinStandard ? <Badge tone="success">Standard</Badge> : r.withinAdjustment ? <Badge tone="warning">Adjustment</Badge> : <Badge tone="danger">Out of range</Badge>}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </div>
  );
}
