import { Fragment, useMemo, useState } from 'react';
import { useAuth } from '../auth/AuthContext.jsx';
import { api, apiError } from '../api/client.js';
import { useFetch } from '../api/useFetch.js';
import { Link } from 'react-router-dom';
import { Alert, Badge, Empty, FormErrors, FormField, Loading, Modal, PageHeader, StatusBadge } from '../components/ui.jsx';
import Icon from '../components/Icon.jsx';
import { dateTime } from '../components/format.js';

/**
 * Master data with draft -> Management approval – US-007 (ESPTSCMS-73).
 * Green-leaf grading rules are not here: they have their own screen (Leaf Quality Rules, US-027 / ESPTSCMS-87).
 * QO / MGT propose changes (saved as drafts), MGT approves with an effective date or rejects with a reason,
 * FAC / WH / ADM view only. Every change is a new version; the version history is shown per item.
 */
const TOLERANCE_TYPES = ['RECEIPT_WEIGHT', 'PROCESSING_VARIANCE', 'STOCK_COUNT'];
const RANGE_FIELDS = [
  ['allowedMin', 'Allowed min'], ['allowedMax', 'Allowed max'],
  ['standardMin', 'Standard min (Accepted)'], ['standardMax', 'Standard max (Accepted)'],
  ['adjustmentMin', 'Adjustment min'], ['adjustmentMax', 'Adjustment max'],
  ['deductionPct', 'Deduction % (adjustment)'],
];

const TYPES = [
  { key: 'grades', label: 'Tea grades', one: 'grade', hint: 'Finished-tea grades used for batches, products and prices.' },
  { key: 'tea-parameters', label: 'Finished-tea rules', one: 'finished-tea parameter', hint: 'Quality parameters checked on finished tea batches.' },
  { key: 'tolerances', label: 'Tolerances', one: 'tolerance', hint: 'Allowed differences for factory receipt weight, processing variance and stock counts.' },
  { key: 'units', label: 'Units', one: 'unit', hint: 'Units of measure for inspection parameters. Management adds units directly.' },
];
const typeOf = (key) => TYPES.find((t) => t.key === key);
const isParam = (type) => type === 'tea-parameters';
const pretty = (s) => s.charAt(0) + s.slice(1).toLowerCase().replace(/_/g, ' ');
const n = (v) => (v === null || v === undefined ? '—' : Number(v).toLocaleString('en-LK', { maximumFractionDigits: 3 }));
const range = (lo, hi) => (lo == null && hi == null ? '—' : `${n(lo)} – ${n(hi)}`);

/** One-line summary of an item's values for tables. */
function summary(type, it) {
  if (type === 'grades') return it.description || '—';
  if (type === 'tolerances') return `${n(it.value)}${it.isPercent ? ' %' : ''}`;
  return `allowed ${range(it.allowedMin, it.allowedMax)} · standard ${range(it.standardMin, it.standardMax)} · adjust ${range(it.adjustmentMin, it.adjustmentMax)}${it.deductionPct != null ? ` (−${n(it.deductionPct)} %)` : ''} ${it.unitCode}`;
}

export default function MasterData() {
  const { can } = useAuth();
  const [tab, setTab] = useState('grades');
  const [notice, setNotice] = useState(null);
  const canApprove = can('masterdata:approve');
  const [pendingTick, setPendingTick] = useState(0);
  const done = (msg) => { setNotice(msg); setPendingTick((t) => t + 1); };

  return (
    <>
      <PageHeader title="Master data" subtitle="Grades, finished-tea rules, tolerances and units. Changes are saved as drafts and take effect only after Management approval." />
      <p className="small muted" style={{ margin: '0 0 12px' }}>Green-leaf grading rules are maintained on <Link to="/leaf-quality/rules">Leaf Quality Rules</Link>.</p>
      {notice && <div style={{ marginBottom: 16 }}><Alert tone="success">{notice}</Alert></div>}
      {canApprove && <AwaitingApproval key={pendingTick} onDone={done} />}
      <div className="seg tabs" role="tablist">
        {TYPES.map((t) => (
          <button key={t.key} type="button" role="tab" aria-selected={tab === t.key} className={tab === t.key ? 'on' : ''} onClick={() => { setTab(t.key); setNotice(null); }}>{t.label}</button>
        ))}
      </div>
      {tab === 'units'
        ? <Units key={`units-${pendingTick}`} onDone={done} />
        : <TypeTable key={`${tab}-${pendingTick}`} type={tab} onDone={done} />}
    </>
  );
}

/** MGT: every open draft across the versioned types, with Approve (effective date) and Reject (reason). */
function AwaitingApproval({ onDone }) {
  const grades = useFetch('/master-data/grades', { status: 'DRAFT' });
  const tea = useFetch('/master-data/tea-parameters', { status: 'DRAFT' });
  const tol = useFetch('/master-data/tolerances', { status: 'DRAFT' });
  const [deciding, setDeciding] = useState(null); // { type, item, mode: 'approve' | 'reject' }
  const all = [['grades', grades], ['tea-parameters', tea], ['tolerances', tol]];
  const loading = all.some(([, f]) => f.loading);
  const drafts = all.flatMap(([type, f]) => (f.data?.items ?? []).map((item) => ({ type, item })));

  return (
    <div className="card" style={{ marginBottom: 16 }}>
      <div className="card-header"><h2 style={{ margin: 0 }}>Awaiting approval</h2>{!loading && <Badge tone={drafts.length ? 'warning' : 'neutral'}>{drafts.length}</Badge>}</div>
      {loading && <Loading />}
      {!loading && drafts.length === 0 && <div className="card-body muted">No drafts are waiting for approval.</div>}
      {!loading && drafts.length > 0 && (
        <div className="table-wrap">
          <table className="table">
            <thead><tr><th>Type</th><th>Code</th><th>Version</th><th>Proposed change</th><th>Proposed by</th><th /></tr></thead>
            <tbody>
              {drafts.map(({ type, item }) => (
                <tr key={item._id}>
                  <td className="small">{typeOf(type).label}</td>
                  <td className="mono">{item.code}</td>
                  <td>v{item.version}</td>
                  <td className="small">{item.name ? <strong>{item.name}</strong> : null} {summary(type, item)}</td>
                  <td className="small">{item.createdBy?.fullName}<div className="muted">{dateTime(item.createdAt)}</div></td>
                  <td className="nowrap">
                    <div className="row" style={{ gap: 6, justifyContent: 'flex-end' }}>
                      <button type="button" className="btn sm" onClick={() => setDeciding({ type, item, mode: 'approve' })}><Icon name="check" size={14} /> Approve</button>
                      <button type="button" className="btn danger sm" onClick={() => setDeciding({ type, item, mode: 'reject' })}>Reject</button>
                    </div>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
      {deciding && (
        <DecisionDialog {...deciding} onClose={() => setDeciding(null)}
          onDone={(msg) => { setDeciding(null); onDone(msg); }} />
      )}
    </div>
  );
}

/** Local "now" for a datetime-local input. */
const localNow = () => {
  const d = new Date();
  d.setMinutes(d.getMinutes() - d.getTimezoneOffset());
  return d.toISOString().slice(0, 16);
};

function DecisionDialog({ type, item, mode, onClose, onDone }) {
  const [effectiveFrom, setEffectiveFrom] = useState(localNow);
  const [reason, setReason] = useState('');
  const [err, setErr] = useState(null);
  const [busy, setBusy] = useState(false);
  const approve = mode === 'approve';

  const submit = async () => {
    setBusy(true); setErr(null);
    try {
      if (approve) {
        await api.post(`/master-data/${type}/${item._id}/approve`, { effectiveFrom: new Date(effectiveFrom).toISOString() });
        onDone(`${item.code} v${item.version} approved – effective from ${dateTime(new Date(effectiveFrom))}.`);
      } else {
        await api.post(`/master-data/${type}/${item._id}/reject`, { reason });
        onDone(`${item.code} v${item.version} rejected.`);
      }
    } catch (e) { setErr(apiError(e)); } finally { setBusy(false); }
  };

  return (
    <Modal title={`${approve ? 'Approve' : 'Reject'} ${item.code} v${item.version}`} onClose={onClose}
      footer={<>
        <button type="button" className="btn secondary" onClick={onClose}>Cancel</button>
        <button type="button" className={`btn ${approve ? '' : 'danger'}`} disabled={busy} onClick={submit}>{busy ? 'Saving…' : approve ? 'Approve' : 'Reject draft'}</button>
      </>}>
      <div className="form">
        <FormErrors error={err} inline={['effectiveFrom', 'reason']} />
        <p className="small muted" style={{ margin: 0 }}>{typeOf(type).label}: {item.name ? `${item.name} – ` : ''}{summary(type, item)}</p>
        {approve ? (
          <FormField label="Effective from" htmlFor="eff" error={err?.fields.effectiveFrom} hint="Now or a future date. Until then the current version stays in force.">
            <input id="eff" type="datetime-local" className="input" value={effectiveFrom} min={localNow()} onChange={(e) => setEffectiveFrom(e.target.value)} />
          </FormField>
        ) : (
          <FormField label="Reason" htmlFor="reason" error={err?.fields.reason} hint="Shown to the Quality Officer who proposed the change.">
            <textarea id="reason" className="input" rows={3} value={reason} onChange={(e) => setReason(e.target.value)} />
          </FormField>
        )}
      </div>
    </Modal>
  );
}

/** One versioned type: a row per code (the version in force, else the newest) with its version history. */
function TypeTable({ type, onDone }) {
  const { can, user, hasRole } = useAuth();
  const [q, setQ] = useState('');
  const { data, error, loading, reload } = useFetch(`/master-data/${type}`, q ? { q } : undefined);
  const [open, setOpen] = useState(null);
  const [form, setForm] = useState(null); // { item?, draft? }
  const canPropose = can('masterdata:propose');
  const meta = typeOf(type);

  const groups = useMemo(() => {
    const by = new Map();
    for (const it of data?.items ?? []) {
      if (!by.has(it.code)) by.set(it.code, []);
      by.get(it.code).push(it); // newest version first
    }
    return [...by.entries()].map(([code, versions]) => ({
      code, versions,
      current: versions.find((v) => v.isEffective) ?? versions.find((v) => v.status === 'ACTIVE') ?? versions[0],
      draft: versions.find((v) => v.status === 'DRAFT'),
    }));
  }, [data]);

  const canEditDraft = (d) => canPropose && (d.createdBy?._id === user.id || hasRole('QO'));

  return (
    <div className="card">
      <div className="card-header">
        <div>
          <div className="small muted">{meta.hint}</div>
        </div>
        <div className="row">
          <div className="search"><Icon name="search" size={16} /><input className="input" placeholder="Search code or name" value={q} onChange={(e) => setQ(e.target.value)} /></div>
          {canPropose && <button type="button" className="btn" onClick={() => setForm({})}><Icon name="plus" size={16} /> New {meta.one}</button>}
        </div>
      </div>
      {loading && <Loading />}
      {error && <div className="card-body"><Alert>{error.message}</Alert></div>}
      {data && groups.length === 0 && <Empty title="Nothing here yet">{canPropose ? `Propose the first ${meta.one}.` : 'No records.'}</Empty>}
      {data && groups.length > 0 && (
        <div className="table-wrap">
          <table className="table">
            <thead><tr><th>Code</th><th>{type === 'tolerances' ? 'Description' : 'Name'}</th><th>{type === 'grades' ? 'Description' : 'Value'}</th><th>Version</th><th>Status</th><th>Effective from</th><th /></tr></thead>
            <tbody>
              {groups.map((g) => (
                <Fragment key={g.code}>
                  <tr>
                    <td className="mono">{g.code}</td>
                    <td>{type === 'tolerances' ? (g.current.description || '—') : g.current.name}</td>
                    <td className="small">{summary(type, g.current)}</td>
                    <td>v{g.current.version}</td>
                    <td>
                      <StatusBadge status={g.current.status} />
                      {g.current.status === 'ACTIVE' && !g.current.isEffective && <span className="badge info" style={{ marginLeft: 4 }}>Scheduled</span>}
                      {g.draft && g.draft !== g.current && <span className="badge warning" style={{ marginLeft: 4 }}>Draft v{g.draft.version} pending</span>}
                    </td>
                    <td className="small nowrap">{dateTime(g.current.effectiveFrom)}</td>
                    <td className="nowrap">
                      <div className="row" style={{ gap: 6, justifyContent: 'flex-end' }}>
                        <button type="button" className="btn ghost sm" onClick={() => setOpen(open === g.code ? null : g.code)} aria-expanded={open === g.code}>
                          History ({g.versions.length})
                        </button>
                        {g.draft && canEditDraft(g.draft) && <button type="button" className="btn secondary sm" onClick={() => setForm({ draft: g.draft })}>Edit draft</button>}
                        {canPropose && !g.draft && <button type="button" className="btn secondary sm" onClick={() => setForm({ item: g.current })}>Propose change</button>}
                      </div>
                    </td>
                  </tr>
                  {open === g.code && g.versions.map((v) => (
                    <tr key={v._id} className="history">
                      <td className="small muted">↳ v{v.version}</td>
                      <td className="small">{type === 'tolerances' ? (v.description || '—') : v.name}</td>
                      <td className="small">{summary(type, v)}</td>
                      <td className="small">v{v.version}</td>
                      <td><StatusBadge status={v.status} />{v.isEffective && <span className="badge success" style={{ marginLeft: 4 }}>In force</span>}</td>
                      <td className="small">{dateTime(v.effectiveFrom)}</td>
                      <td className="small muted">
                        Proposed by {v.createdBy?.fullName}
                        {v.approvedBy && <> · {v.status === 'REJECTED' ? 'rejected' : 'approved'} by {v.approvedBy.fullName}</>}
                        {v.rejectionReason && <div>Reason: {v.rejectionReason}</div>}
                      </td>
                    </tr>
                  ))}
                </Fragment>
              ))}
            </tbody>
          </table>
        </div>
      )}
      {form && (
        <ProposeForm type={type} item={form.item} draft={form.draft} onClose={() => setForm(null)}
          onSaved={(msg) => { setForm(null); reload(); onDone(msg); }} />
      )}
    </div>
  );
}

/** Values of an item as form strings. */
function initialValues(type, src) {
  const s = (v) => (v === null || v === undefined ? '' : String(v));
  if (type === 'grades') return { code: s(src?.code), name: s(src?.name), description: s(src?.description), sortOrder: s(src?.sortOrder ?? 0) };
  if (type === 'tolerances') return { type: src?.type ?? '', value: s(src?.value), isPercent: src?.isPercent ?? true, description: s(src?.description) };
  return {
    code: s(src?.code), name: s(src?.name), unitCode: src?.unitCode ?? '%', isRequired: src?.isRequired ?? true,
    ...Object.fromEntries(RANGE_FIELDS.map(([k]) => [k, s(src?.[k])])),
  };
}

/** Form strings -> API body (numbers, empty -> null). */
function toBody(type, f) {
  const numOrNull = (v) => (v === '' ? null : Number(v));
  if (type === 'grades') return { code: f.code, name: f.name, description: f.description, sortOrder: f.sortOrder === '' ? 0 : Number(f.sortOrder) };
  if (type === 'tolerances') return { type: f.type, value: f.value === '' ? undefined : Number(f.value), isPercent: f.isPercent, description: f.description };
  return {
    code: f.code, name: f.name, unitCode: f.unitCode, isRequired: f.isRequired,
    ...Object.fromEntries(RANGE_FIELDS.map(([k]) => [k, numOrNull(f[k])])),
  };
}

function ProposeForm({ type, item, draft, onClose, onSaved }) {
  const { data: units } = useFetch(isParam(type) ? '/master-data/units' : null);
  const [f, setF] = useState(() => initialValues(type, draft ?? item));
  const [err, setErr] = useState(null);
  const [busy, setBusy] = useState(false);
  const meta = typeOf(type);
  const keyField = type === 'tolerances' ? 'type' : 'code';
  const set = (k) => (e) => setF({ ...f, [k]: e.target.type === 'checkbox' ? e.target.checked : e.target.value });
  const fe = (k) => err?.fields[k];
  const cls = (k) => `input ${fe(k) ? 'invalid' : ''}`;

  const submit = async () => {
    setBusy(true); setErr(null);
    try {
      const body = toBody(type, f);
      if (draft) {
        delete body[keyField];
        const { data } = await api.patch(`/master-data/${type}/${draft._id}`, body);
        onSaved(`Draft ${data.code} v${data.version} saved. It is not used until Management approves it.`);
      } else {
        const { data } = await api.post(`/master-data/${type}`, body);
        onSaved(`${data.code} v${data.version} saved as a draft. It is not used until Management approves it.`);
      }
    } catch (e) { setErr(apiError(e)); } finally { setBusy(false); }
  };

  const title = draft ? `Edit draft ${draft.code} v${draft.version}` : item ? `Propose change to ${item.code}` : `New ${meta.one}`;
  const lockKey = !!(draft || item);
  return (
    <Modal title={title} onClose={onClose} wide={isParam(type)}
      footer={<>
        <button type="button" className="btn secondary" onClick={onClose}>Cancel</button>
        <button type="button" className="btn" disabled={busy} onClick={submit}>{busy ? 'Saving…' : 'Save as draft'}</button>
      </>}>
      <div className="form">
        <Alert tone="info">Saved as a <strong>draft</strong>. {item ? `Version ${item.version} stays in force until Management approves the new version.` : 'Nothing uses it until Management approves it.'}</Alert>
        <FormErrors error={err} inline={['type', 'code', 'name', 'description', 'sortOrder', 'value', 'isPercent', 'unitCode', 'isRequired', ...RANGE_FIELDS.map(([k]) => k)]} />
        <div className="form-grid">
          {type === 'tolerances' ? (
            <FormField label="Tolerance type" error={fe('type')}>
              <select className={cls('type')} value={f.type} onChange={set('type')} disabled={lockKey}>
                <option value="">Select…</option>
                {TOLERANCE_TYPES.map((t) => <option key={t} value={t}>{pretty(t)}</option>)}
              </select>
            </FormField>
          ) : (
            <FormField label="Code" error={fe('code')} hint={lockKey ? undefined : 'Upper-case letters, digits, - or _'}>
              <input className={cls('code')} value={f.code} onChange={set('code')} disabled={lockKey} />
            </FormField>
          )}
          {type !== 'tolerances' && <FormField label="Name" error={fe('name')}><input className={cls('name')} value={f.name} onChange={set('name')} /></FormField>}
          {type === 'grades' && <>
            <FormField label="Description" error={fe('description')}><input className={cls('description')} value={f.description} onChange={set('description')} /></FormField>
            <FormField label="Sort order" error={fe('sortOrder')}><input type="number" min="0" className={cls('sortOrder')} value={f.sortOrder} onChange={set('sortOrder')} /></FormField>
          </>}
          {type === 'tolerances' && <>
            <FormField label="Value" error={fe('value')}><input type="number" min="0" step="0.001" className={cls('value')} value={f.value} onChange={set('value')} /></FormField>
            <FormField label="Description" error={fe('description')}><input className={cls('description')} value={f.description} onChange={set('description')} /></FormField>
            <label className="check"><input type="checkbox" checked={f.isPercent} onChange={set('isPercent')} /> Value is a percentage</label>
          </>}
          {isParam(type) && <>
            <FormField label="Unit" error={fe('unitCode')}>
              <select className={cls('unitCode')} value={f.unitCode} onChange={set('unitCode')}>
                {(units?.items ?? [{ code: f.unitCode, name: f.unitCode }]).map((u) => <option key={u.code} value={u.code}>{u.code} – {u.name}</option>)}
              </select>
            </FormField>
            {RANGE_FIELDS.map(([k, label]) => (
              <FormField key={k} label={label} error={fe(k)}>
                <input type="number" step="0.001" className={cls(k)} value={f[k]} onChange={set(k)} />
              </FormField>
            ))}
            <label className="check"><input type="checkbox" checked={f.isRequired} onChange={set('isRequired')} /> Required in every inspection</label>
          </>}
        </div>
        {isParam(type) && <p className="small muted" style={{ margin: 0 }}>Within the standard range → Accepted. Within the adjustment range → Accepted with the deduction %. Otherwise → Rejected. Values outside the allowed range cannot be entered.</p>}
      </div>
    </Modal>
  );
}

function Units({ onDone }) {
  const { can } = useAuth();
  const { data, error, loading, reload } = useFetch('/master-data/units');
  const [adding, setAdding] = useState(false);
  const [f, setF] = useState({ code: '', name: '' });
  const [err, setErr] = useState(null);
  const [busy, setBusy] = useState(false);
  const canAdd = can('masterdata:approve');

  const submit = async (e) => {
    e.preventDefault(); setBusy(true); setErr(null);
    try {
      await api.post('/master-data/units', f);
      setAdding(false); setF({ code: '', name: '' }); reload(); onDone(`Unit ${f.code} added.`);
    } catch (e2) { setErr(apiError(e2)); } finally { setBusy(false); }
  };
  return (
    <div className="card">
      <div className="card-header">
        <div className="small muted">{typeOf('units').hint}</div>
        {canAdd && !adding && <button type="button" className="btn" onClick={() => setAdding(true)}><Icon name="plus" size={16} /> Add unit</button>}
      </div>
      {adding && (
        <form className="card-body form" onSubmit={submit} noValidate style={{ borderBottom: '1px solid var(--border)' }}>
          <FormErrors error={err} inline={['code', 'name']} />
          <div className="form-grid">
            <FormField label="Code" error={err?.fields.code}><input className="input" value={f.code} onChange={(e) => setF({ ...f, code: e.target.value })} /></FormField>
            <FormField label="Name" error={err?.fields.name}><input className="input" value={f.name} onChange={(e) => setF({ ...f, name: e.target.value })} /></FormField>
          </div>
          <div className="row"><button type="button" className="btn secondary" onClick={() => setAdding(false)}>Cancel</button><button className="btn" disabled={busy}>Add unit</button></div>
        </form>
      )}
      {loading && <Loading />}
      {error && <div className="card-body"><Alert>{error.message}</Alert></div>}
      {data && (
        <div className="table-wrap">
          <table className="table">
            <thead><tr><th>Code</th><th>Name</th></tr></thead>
            <tbody>{data.items.map((u) => <tr key={u.code}><td className="mono">{u.code}</td><td>{u.name}</td></tr>)}</tbody>
          </table>
        </div>
      )}
    </div>
  );
}
