import { useEffect, useState } from 'react';
import { useAuth } from '../auth/AuthContext.jsx';
import { api, apiError } from '../api/client.js';
import { useFetch } from '../api/useFetch.js';
import { Alert, Empty, FormErrors, FormField, Loading, PageHeader, StatusBadge } from '../components/ui.jsx';
import Icon from '../components/Icon.jsx';
import { date, dateTime, kg } from '../components/format.js';

/**
 * US-019 (ESPTSCMS-19, ESPTSCMS-40) Request and schedule a green-leaf collection.
 * FRM requests for their own producer; COL requests on a farmer's behalf, schedules (date, route, officer,
 * transporter) and cancels; TRN sees only the collection jobs assigned to them; MGT views.
 */
const TABS = [['REQUESTED', 'Open'], ['SCHEDULED', 'Scheduled'], ['COLLECTED', 'Collected'], ['CANCELLED', 'Cancelled']];
const DAYS_AHEAD = 30;
const TZ = 'Asia/Colombo';

/** YYYY-MM-DD in Sri Lanka time, n days from today. */
function lkDay(n = 0) {
  const today = new Date().toLocaleDateString('en-CA', { timeZone: TZ });
  const d = new Date(`${today}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() + n);
  return d.toISOString().slice(0, 10);
}
/** <input type="datetime-local"> value (Sri Lanka time) <-> ISO timestamp. */
const fromLocalInput = (v) => (v ? new Date(`${v}:00+05:30`) : null);
const toLocalInput = (iso) => {
  if (!iso) return '';
  const p = Object.fromEntries(new Intl.DateTimeFormat('en-CA', {
    timeZone: TZ, year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', hourCycle: 'h23',
  }).formatToParts(new Date(iso)).map((x) => [x.type, x.value]));
  return `${p.year}-${p.month}-${p.day}T${p.hour}:${p.minute}`;
};
const cls = (error) => `input ${error ? 'invalid' : ''}`;

export default function CollectionRequests() {
  const { can, hasRole, session } = useAuth();
  const canCreate = can('collectionrequest:create');
  const canSchedule = can('collectionrequest:schedule');
  const jobsView = hasRole('TRN') && !hasRole('MGT', 'COL', 'FRM'); // transporter only: their assigned jobs
  const [status, setStatus] = useState(jobsView ? 'SCHEDULED' : 'REQUESTED');
  const [q, setQ] = useState('');
  const [query, setQuery] = useState('');
  const [creating, setCreating] = useState(false);
  const [action, setAction] = useState(null); // { mode: 'schedule' | 'cancel', item }
  const [done, setDone] = useState(null);
  useEffect(() => { const t = setTimeout(() => setQuery(q.trim()), 250); return () => clearTimeout(t); }, [q]);
  const list = useFetch('/collection-requests', { status, q: query || undefined, limit: 50 });

  const finished = (msg, nextStatus) => {
    setCreating(false); setAction(null); setDone(msg);
    if (nextStatus && nextStatus !== status) setStatus(nextStatus); else list.reload();
  };
  const open = (a) => { setDone(null); setCreating(false); setAction(a); };
  const mayCancel = (r) => canCreate && (r.status === 'REQUESTED' || (canSchedule && r.status === 'SCHEDULED'));

  return (
    <>
      <PageHeader
        title={jobsView ? 'My collection jobs' : 'Collection requests'}
        subtitle={jobsView
          ? 'Green-leaf collections assigned to your transport service.'
          : 'Farmers request a collection; collection officers schedule the date, route, officer and transporter.'}
        actions={canCreate && !jobsView && (
          <button type="button" className="btn" onClick={() => { setDone(null); setAction(null); setCreating(true); }}>
            <Icon name="plus" size={16} /> Request collection
          </button>
        )} />

      {done && <div style={{ marginBottom: 16 }}><Alert tone="success">{done}</Alert></div>}
      {creating && (
        <RequestForm ownProducer={canSchedule ? null : session?.producer} onCancel={() => setCreating(false)}
          onSaved={(r) => finished(`${r.requestNo} requested for ${date(r.preferredDate)}. Collection officers can now see it.`, 'REQUESTED')} />
      )}
      {action?.mode === 'schedule' && (
        <ScheduleForm key={action.item._id} item={action.item} onCancel={() => setAction(null)}
          onSaved={(r) => finished(`${r.requestNo} scheduled for ${dateTime(r.scheduledAt)}${r.transportJob ? ` (job ${r.transportJob.jobNo})` : ''}.`, 'SCHEDULED')} />
      )}
      {action?.mode === 'cancel' && (
        <CancelForm key={action.item._id} item={action.item} onCancel={() => setAction(null)}
          onSaved={(r) => finished(`${r.requestNo} cancelled.`, 'CANCELLED')} />
      )}

      <div className="card">
        <div className="card-header">
          <div className="search">
            <Icon name="search" size={16} />
            <input className="input" placeholder="Search request no. or producer" value={q} onChange={(e) => setQ(e.target.value)} aria-label="Search requests" />
          </div>
          <div className="seg" role="tablist">
            {TABS.map(([v, label]) => (
              <button key={v} type="button" role="tab" aria-selected={status === v} className={status === v ? 'on' : ''}
                onClick={() => { setStatus(v); setAction(null); }}>{label}</button>
            ))}
          </div>
        </div>
        {list.loading && <Loading />}
        {list.error && <div className="card-body"><Alert>{list.error.message}</Alert></div>}
        {list.data && list.data.items.length === 0 && (
          <Empty icon="collection-requests" title={jobsView ? 'No collection jobs here' : 'No collection requests here'}>
            {jobsView && status === 'SCHEDULED' && 'Jobs appear when a collection officer assigns a collection to you.'}
          </Empty>
        )}
        {list.data && list.data.items.length > 0 && (
          <div className="table-wrap">
            <table className="table">
              <thead>
                <tr>
                  <th>Request</th><th>Producer</th><th>Field</th><th>Preferred</th><th className="num">Est.</th>
                  <th>Schedule</th><th>Transport</th><th>Status</th><th />
                </tr>
              </thead>
              <tbody>
                {list.data.items.map((r) => (
                  <tr key={r._id} className={action?.item._id === r._id ? 'selected' : ''}>
                    <td>
                      <span className="mono">{r.requestNo}</span>
                      {r.notes && <div className="small muted">{r.notes}</div>}
                      {r.cancelReason && <div className="small muted">Cancelled: {r.cancelReason}</div>}
                    </td>
                    <td>{r.producer?.fullName} <span className="mono small muted">{r.producer?.code}</span></td>
                    <td>{r.field ? <span className="mono">{r.field.code}</span> : '—'}{r.field?.division && <div className="small muted">{r.field.division}</div>}</td>
                    <td className="nowrap">{date(r.preferredDate)}</td>
                    <td className="num">{r.estimatedKg != null ? kg(r.estimatedKg) : '—'}</td>
                    <td className="small">
                      {r.scheduledAt ? <div className="nowrap">{dateTime(r.scheduledAt)}</div> : '—'}
                      {r.route && <div>{r.route.code} · {r.route.name}</div>}
                      {r.officer && <div className="muted">{r.officer.fullName}</div>}
                    </td>
                    <td className="small">
                      {r.transportJob ? (
                        <>
                          <span className="mono">{r.transportJob.jobNo}</span> <StatusBadge status={r.transportJob.status} />
                          <div className="muted">{r.transportJob.transporter?.name}</div>
                        </>
                      ) : '—'}
                    </td>
                    <td>
                      <StatusBadge status={r.status} />
                      {r.collection && <div className="small mono">{r.collection.receiptNo}</div>}
                    </td>
                    <td className="nowrap" style={{ textAlign: 'right' }}>
                      {canSchedule && (r.status === 'REQUESTED' || r.status === 'SCHEDULED') && (
                        <button type="button" className="btn secondary sm" onClick={() => open({ mode: 'schedule', item: r })}>
                          {r.status === 'SCHEDULED' ? 'Reschedule' : 'Schedule'}
                        </button>
                      )}{' '}
                      {mayCancel(r) && (
                        <button type="button" className="btn danger sm" onClick={() => open({ mode: 'cancel', item: r })}>Cancel</button>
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

/** Same rules as the API (only for instant feedback; the server decides). */
function checkRequest(f, needsProducer) {
  const e = {};
  if (needsProducer && !f.producerId) e.producerId = 'Select the producer';
  if (!f.preferredDate) e.preferredDate = 'Preferred date is required';
  else if (f.preferredDate < lkDay(0)) e.preferredDate = 'Preferred date cannot be in the past';
  else if (f.preferredDate > lkDay(DAYS_AHEAD)) e.preferredDate = `Preferred date can be at most ${DAYS_AHEAD} days ahead`;
  if (f.estimatedKg !== '') {
    const n = Number(f.estimatedKg);
    if (!Number.isFinite(n)) e.estimatedKg = 'Estimated quantity (kg) must be a number';
    else if (n <= 0) e.estimatedKg = 'Estimated quantity must be greater than 0';
    else if (n > 100000) e.estimatedKg = 'Estimated quantity must be at most 100000 kg';
  }
  return e;
}

/** FRM: for their own producer. COL: picks the producer (on the farmer's behalf). */
function RequestForm({ ownProducer, onCancel, onSaved }) {
  const [producer, setProducer] = useState(ownProducer ?? null);
  const [f, setF] = useState({ fieldId: '', harvestId: '', preferredDate: lkDay(1), estimatedKg: '', notes: '' });
  const [local, setLocal] = useState({});
  const [err, setErr] = useState(null);
  const [busy, setBusy] = useState(false);
  const fields = useFetch(producer ? `/producers/${producer._id}/fields` : null);
  const harvests = useFetch(producer ? '/harvests' : null, producer ? { producerId: producer._id, from: lkDay(-30), limit: 50 } : undefined);
  const activeFields = (fields.data?.items ?? []).filter((x) => x.status === 'ACTIVE');
  const fe = (k) => local[k] ?? err?.fields[k];
  const set = (k) => (e) => setF({ ...f, [k]: e.target.value });

  const pickHarvest = (e) => {
    const h = (harvests.data?.items ?? []).find((x) => x._id === e.target.value);
    setF({ ...f, harvestId: e.target.value, fieldId: h ? h.field._id : f.fieldId, estimatedKg: h ? String(h.estimatedKg) : f.estimatedKg });
  };

  const submit = async (e) => {
    e.preventDefault();
    const errors = checkRequest({ ...f, producerId: producer?._id }, !ownProducer);
    setLocal(errors); setErr(null);
    if (Object.keys(errors).length) return;
    setBusy(true);
    try {
      const { data } = await api.post('/collection-requests', {
        producerId: ownProducer ? undefined : producer._id,
        fieldId: f.fieldId || undefined, harvestId: f.harvestId || undefined, preferredDate: f.preferredDate,
        estimatedKg: f.estimatedKg === '' ? undefined : Number(f.estimatedKg), notes: f.notes.trim() || undefined,
      });
      onSaved(data);
    } catch (e2) { setErr(apiError(e2)); } finally { setBusy(false); }
  };

  return (
    <form className="card card-body form" style={{ marginBottom: 16 }} onSubmit={submit} noValidate>
      <h2>Request a collection</h2>
      {ownProducer
        ? <p className="muted small" style={{ marginTop: -8 }}>For {ownProducer.fullName} ({ownProducer.code})</p>
        : (
          <FormField label="Producer" error={fe('producerId')}>
            {producer ? (
              <div className="selected-producer">
                <div><strong>{producer.fullName}</strong> <span className="small muted mono">{producer.code}</span></div>
                <button type="button" className="btn secondary sm" onClick={() => { setProducer(null); setF({ ...f, fieldId: '', harvestId: '' }); }}>Change</button>
              </div>
            ) : <ProducerPicker onPick={(p) => { setProducer(p); setLocal({}); }} />}
          </FormField>
        )}
      {err?.code === 'PRODUCER_NOT_VERIFIED' && <Alert>{err.message}</Alert>}

      <div className="form-grid">
        <FormField label="Harvest (optional)" htmlFor="cr-harvest" error={fe('harvestId')} hint="Field and quantity are taken from the harvest">
          <select id="cr-harvest" className={cls(fe('harvestId'))} value={f.harvestId} onChange={pickHarvest} disabled={!producer}>
            <option value="">— None —</option>
            {(harvests.data?.items ?? []).map((h) => (
              <option key={h._id} value={h._id}>{date(h.harvestDate)} · {h.field.code} · {kg(h.estimatedKg)}</option>
            ))}
          </select>
        </FormField>
        <FormField label="Field" htmlFor="cr-field" error={fe('fieldId')}>
          <select id="cr-field" className={cls(fe('fieldId'))} value={f.fieldId} onChange={set('fieldId')} disabled={!producer || !!f.harvestId}>
            <option value="">{producer && fields.data && !activeFields.length ? 'No active fields' : '— Any / not specified —'}</option>
            {activeFields.map((x) => <option key={x._id} value={x._id}>{x.code}{x.division ? ` · ${x.division}` : ''}</option>)}
          </select>
        </FormField>
        <FormField label="Preferred date" htmlFor="cr-date" error={fe('preferredDate')} hint={`Today up to ${DAYS_AHEAD} days ahead`}>
          <input id="cr-date" type="date" className={cls(fe('preferredDate'))} min={lkDay(0)} max={lkDay(DAYS_AHEAD)}
            value={f.preferredDate} onChange={set('preferredDate')} />
        </FormField>
        <FormField label="Estimated quantity (kg)" htmlFor="cr-kg" error={fe('estimatedKg')} hint="Optional">
          <input id="cr-kg" className={cls(fe('estimatedKg'))} inputMode="decimal" value={f.estimatedKg} onChange={set('estimatedKg')} />
        </FormField>
      </div>
      <FormField label="Notes" htmlFor="cr-notes" error={fe('notes')}>
        <input id="cr-notes" className={cls(fe('notes'))} maxLength={300} value={f.notes} onChange={set('notes')} placeholder="e.g. leaf ready at the roadside by 7 am" />
      </FormField>
      {err?.code !== 'PRODUCER_NOT_VERIFIED' && <FormErrors error={err} inline={['producerId', 'harvestId', 'fieldId', 'preferredDate', 'estimatedKg', 'notes']} />}
      <div className="row">
        <button type="button" className="btn secondary" onClick={onCancel}>Cancel</button>
        <button className="btn" disabled={busy || (!ownProducer && !producer)}>{busy ? 'Saving…' : 'Request collection'}</button>
      </div>
    </form>
  );
}

function ProducerPicker({ onPick }) {
  const [q, setQ] = useState('');
  const [query, setQuery] = useState('');
  useEffect(() => { const t = setTimeout(() => setQuery(q.trim()), 250); return () => clearTimeout(t); }, [q]);
  const { data, loading } = useFetch('/producers', { q: query || undefined, limit: 8 });
  return (
    <div className="stack" style={{ gap: 8 }}>
      <div className="search" style={{ maxWidth: 'none' }}>
        <Icon name="search" size={16} />
        <input className="input" placeholder="Search name, PRD code or NIC" value={q} onChange={(e) => setQ(e.target.value)} aria-label="Search producer" />
      </div>
      <div className="pick-list">
        {loading && !data && <div className="muted small" style={{ padding: 12 }}>Searching…</div>}
        {data?.items.length === 0 && <div className="muted small" style={{ padding: 12 }}>No producers match “{query}”.</div>}
        {data?.items.map((p) => {
          const ok = p.verificationStatus === 'VERIFIED';
          return (
            <button key={p._id} type="button" disabled={!ok} onClick={() => onPick(p)} title={ok ? undefined : 'Only verified producers can supply leaf'}>
              <span>
                <span style={{ fontWeight: 500 }}>{p.fullName}</span>
                <span className="small muted" style={{ display: 'block' }}>{p.code} · {p.centre?.name}</span>
              </span>
              {!ok && <StatusBadge status={p.verificationStatus} />}
            </button>
          );
        })}
      </div>
    </div>
  );
}

/** COL: date + time, route and/or officer, optional transporter. */
function ScheduleForm({ item, onCancel, onSaved }) {
  const options = useFetch('/collection-requests/options');
  const [f, setF] = useState({
    scheduledAt: item.scheduledAt ? toLocalInput(item.scheduledAt) : `${item.preferredDate}T08:00`,
    routeId: item.route?._id ?? '', assignedOfficerId: item.officer?._id ?? '',
    transporterId: item.transportJob?.status === 'ASSIGNED' ? item.transportJob.transporter?._id ?? '' : '', notes: '',
  });
  const [local, setLocal] = useState({});
  const [err, setErr] = useState(null);
  const [busy, setBusy] = useState(false);
  const fe = (k) => local[k] ?? err?.fields[k];
  const set = (k) => (e) => setF({ ...f, [k]: e.target.value });
  const rescheduling = item.status === 'SCHEDULED';

  const submit = async (e) => {
    e.preventDefault();
    const errors = {};
    const when = fromLocalInput(f.scheduledAt);
    if (!when || Number.isNaN(when.getTime())) errors.scheduledAt = 'Enter the collection date and time';
    else if (when.getTime() < Date.now() - 5 * 60 * 1000) errors.scheduledAt = 'Collection date and time cannot be in the past';
    if (!f.routeId && !f.assignedOfficerId) errors.routeId = 'Select a route or a collection officer';
    setLocal(errors); setErr(null);
    if (Object.keys(errors).length) return;
    setBusy(true);
    try {
      const { data } = await api.post(`/collection-requests/${item._id}/schedule`, {
        scheduledAt: when.toISOString(), routeId: f.routeId || undefined, assignedOfficerId: f.assignedOfficerId || undefined,
        transporterId: f.transporterId || undefined, notes: f.notes.trim() || undefined,
      });
      onSaved(data);
    } catch (e2) { setErr(apiError(e2)); } finally { setBusy(false); }
  };

  const o = options.data;
  return (
    <form className="card card-body form" style={{ marginBottom: 16 }} onSubmit={submit} noValidate>
      <h2>{rescheduling ? 'Reschedule' : 'Schedule'} <span className="mono">{item.requestNo}</span></h2>
      <p className="muted small" style={{ marginTop: -8 }}>
        {item.producer?.fullName} ({item.producer?.code}) · {item.field ? `field ${item.field.code} · ` : ''}preferred {date(item.preferredDate)}
        {item.estimatedKg != null && ` · about ${kg(item.estimatedKg)}`}
      </p>
      {options.error && <Alert>{options.error.message}</Alert>}
      <div className="form-grid">
        <FormField label="Collection date and time" htmlFor="sc-at" error={fe('scheduledAt')}>
          <input id="sc-at" type="datetime-local" className={cls(fe('scheduledAt'))} value={f.scheduledAt} onChange={set('scheduledAt')} />
        </FormField>
        <FormField label="Route" htmlFor="sc-route" error={fe('routeId')} hint="A route, an officer, or both">
          <select id="sc-route" className={cls(fe('routeId'))} value={f.routeId} onChange={set('routeId')}>
            <option value="">— No route —</option>
            {o?.routes.map((r) => <option key={r._id} value={r._id}>{r.code} · {r.name} ({r.centre.name})</option>)}
          </select>
        </FormField>
        <FormField label="Collection officer" htmlFor="sc-officer" error={fe('assignedOfficerId')}>
          <select id="sc-officer" className={cls(fe('assignedOfficerId'))} value={f.assignedOfficerId} onChange={set('assignedOfficerId')}>
            <option value="">— Not assigned —</option>
            {o?.officers.map((u) => <option key={u._id} value={u._id}>{u.fullName}</option>)}
          </select>
        </FormField>
        <FormField label="Transporter (optional)" htmlFor="sc-trn" error={fe('transporterId')}
          hint={rescheduling && item.transportJob?.status === 'ASSIGNED' ? `Job ${item.transportJob.jobNo}: changing or removing the transporter cancels it` : 'Creates a collection job for the transporter'}>
          <select id="sc-trn" className={cls(fe('transporterId'))} value={f.transporterId} onChange={set('transporterId')}>
            <option value="">— None —</option>
            {o?.transporters.map((t) => <option key={t._id} value={t._id}>{t.code} · {t.name}</option>)}
          </select>
        </FormField>
      </div>
      <FormField label="Notes (optional)" htmlFor="sc-notes" error={fe('notes')}>
        <input id="sc-notes" className={cls(fe('notes'))} maxLength={300} value={f.notes} onChange={set('notes')} />
      </FormField>
      <FormErrors error={err} inline={['scheduledAt', 'routeId', 'assignedOfficerId', 'transporterId', 'notes']} />
      <div className="row">
        <button type="button" className="btn secondary" onClick={onCancel}>Close</button>
        <button className="btn" disabled={busy || options.loading}>{busy ? 'Saving…' : rescheduling ? 'Reschedule' : 'Schedule'}</button>
      </div>
    </form>
  );
}

function CancelForm({ item, onCancel, onSaved }) {
  const [reason, setReason] = useState('');
  const [err, setErr] = useState(null);
  const [busy, setBusy] = useState(false);
  const submit = async (e) => {
    e.preventDefault();
    if (reason.trim().length < 3) { setErr({ message: '', fields: { reason: 'A reason is required (at least 3 characters)' } }); return; }
    setBusy(true); setErr(null);
    try {
      const { data } = await api.post(`/collection-requests/${item._id}/cancel`, { reason: reason.trim() });
      onSaved(data);
    } catch (e2) { setErr(apiError(e2)); } finally { setBusy(false); }
  };
  return (
    <form className="card card-body form" style={{ marginBottom: 16 }} onSubmit={submit} noValidate>
      <h2>Cancel <span className="mono">{item.requestNo}</span></h2>
      {item.transportJob?.status === 'ASSIGNED' && (
        <Alert tone="warning">Transport job {item.transportJob.jobNo} ({item.transportJob.transporter?.name}) will be cancelled too.</Alert>
      )}
      <FormField label="Reason" htmlFor="cc-reason" error={err?.fields.reason}>
        <textarea id="cc-reason" className={cls(err?.fields.reason)} maxLength={300} value={reason} onChange={(e) => setReason(e.target.value)} />
      </FormField>
      <FormErrors error={err} inline={['reason']} />
      <div className="row">
        <button type="button" className="btn secondary" onClick={onCancel}>Keep request</button>
        <button className="btn danger" disabled={busy}>{busy ? 'Saving…' : 'Cancel request'}</button>
      </div>
    </form>
  );
}
