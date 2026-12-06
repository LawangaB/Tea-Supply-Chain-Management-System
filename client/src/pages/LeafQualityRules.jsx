import { useMemo, useState } from 'react';
import { useAuth } from '../auth/AuthContext.jsx';
import { api, apiError } from '../api/client.js';
import { useFetch } from '../api/useFetch.js';
import { Alert, Badge, Empty, FormErrors, FormField, Loading, PageHeader } from '../components/ui.jsx';
import { date } from '../components/format.js';

/**
 * US-027 (ESPTSCMS-87, ESPTSCMS-181) Inspection parameters & grading rules (Figma W08).
 * QO proposes changes as drafts; Management approves them with an effective date or returns them with a reason.
 * Inspections (US-025) keep using the active version until a draft is approved and its date is reached.
 */
const RANGE_FIELDS = [
  ['allowed', 'Allowed (valid reading)'],
  ['standard', 'Accept (standard)'],
  ['adjustment', 'Adjust (accepted with deduction)'],
];
const isSet = (v) => v !== null && v !== undefined && v !== '';
const nf = (v) => Number(v).toLocaleString('en-LK', { maximumFractionDigits: 3 });

function bandText({ min, max }, unit = '') {
  const u = unit ? ` ${unit}` : '';
  if (isSet(min) && isSet(max)) return `${nf(min)} – ${nf(max)}${u}`;
  if (isSet(min)) return `≥ ${nf(min)}${u}`;
  if (isSet(max)) return `≤ ${nf(max)}${u}`;
  return '—';
}

/** Outside both the standard and the adjustment band = Rejected (US-025 rule). */
function rejectText(p) {
  const lo = [p.standard.min, p.adjustment.min].filter(isSet);
  const hi = [p.standard.max, p.adjustment.max].filter(isSet);
  const parts = [];
  if (isSet(p.standard.min)) parts.push(`< ${nf(Math.min(...lo))}`);
  if (isSet(p.standard.max)) parts.push(`> ${nf(Math.max(...hi))}`);
  return parts.length ? parts.join(' or ') : '—';
}

/** Draft / Active / Scheduled / Superseded / Rejected / Retired, from status + whether it is in force now. */
function statusOf(p) {
  if (p.status === 'ACTIVE') {
    if (p.inForce) return ['Active', 'success'];
    return new Date(p.effectiveFrom) > new Date() ? ['Scheduled', 'info'] : ['Superseded', 'neutral'];
  }
  return { DRAFT: ['Draft', 'warning'], REJECTED: ['Rejected', 'danger'], RETIRED: ['Retired', 'neutral'] }[p.status] ?? [p.status, 'neutral'];
}
const StatusOf = ({ p }) => { const [label, tone] = statusOf(p); return <Badge tone={tone}>{label}</Badge>; };

/** yyyy-mm-dd (Sri Lanka time) -> ISO timestamp; today means "now" so it is never in the past. */
function effectiveIso(d) {
  if (!d) return null;
  const start = new Date(`${d}T00:00:00+05:30`);
  return start < new Date() ? new Date().toISOString() : start.toISOString();
}
const todayLk = () => new Date().toLocaleDateString('en-CA', { timeZone: 'Asia/Colombo' });
const dateInput = (iso) => (iso ? new Date(iso).toLocaleDateString('en-CA', { timeZone: 'Asia/Colombo' }) : '');

export default function LeafQualityRules() {
  const { can } = useAuth();
  const canConfigure = can('leafquality:configure');
  const canApprove = can('leafquality:approve');
  const [history, setHistory] = useState(false);
  const [editing, setEditing] = useState(null); // { mode: 'new' | 'version' | 'draft', item? }
  const [deciding, setDeciding] = useState(null); // draft being approved / returned
  const [done, setDone] = useState(null);
  const list = useFetch('/leaf-quality/parameters/versions');

  const items = useMemo(() => list.data?.items ?? [], [list.data]);
  const drafts = items.filter((p) => p.status === 'DRAFT');
  const hasDraft = (code) => drafts.some((d) => d.code === code);
  // Current view: what is in force, what is scheduled and what is waiting for approval.
  const shown = history ? items : items.filter((p) => p.status === 'DRAFT' || (p.status === 'ACTIVE' && statusOf(p)[0] !== 'Superseded'));
  const units = [...new Set(items.map((p) => p.unit))];
  const inForce = (code) => items.find((p) => p.code === code && p.inForce);

  const saved = (msg) => { setEditing(null); setDeciding(null); setDone(msg); list.reload(); };
  const start = (e) => { setDone(null); setDeciding(null); setEditing(e); };

  return (
    <>
      <PageHeader breadcrumb="Leaf Quality / Rules" title="Inspection parameters & grading rules"
        subtitle="QO proposes changes as Draft; Management approves before they become Active (M4-R4, US-027)."
        actions={(
          <>
            <button type="button" className="btn secondary" aria-pressed={history} onClick={() => setHistory((h) => !h)}>
              {history ? 'Current rules' : 'Version history'}
            </button>
            {canConfigure && <button type="button" className="btn" onClick={() => start({ mode: 'new' })}>+ New rule</button>}
          </>
        )} />

      {done && <div style={{ marginBottom: 16 }}><Alert tone="success">{done}</Alert></div>}
      {drafts.length > 0 && (
        <div style={{ marginBottom: 16 }}>
          <Alert tone="info">
            <strong>{drafts.length} draft{drafts.length > 1 ? 's' : ''} awaiting Management approval</strong>
            <div className="small">Inspections keep using the active versions until a draft is approved and its effective date is reached.</div>
          </Alert>
        </div>
      )}

      {editing && <ParameterForm key={`${editing.mode}-${editing.item?._id ?? ''}`} {...editing} units={units}
        onCancel={() => setEditing(null)} onSaved={saved} />}

      <div className="card" style={{ marginBottom: 16 }}>
        <div className="card-header"><h2>{history ? 'All versions' : 'Inspection parameters'}</h2></div>
        {list.loading && <Loading />}
        {list.error && <div className="card-body"><Alert>{list.error.message}</Alert></div>}
        {list.data && shown.length === 0 && <Empty icon="leaf-quality" title="No inspection parameters yet" />}
        {list.data && shown.length > 0 && (
          <div className="table-wrap">
            <table className="table">
              <thead>
                <tr>
                  <th>Parameter</th><th>Unit</th><th>Accept</th><th>Adjust</th><th>Reject</th><th>Allowed</th>
                  <th>Version</th><th>Status</th><th>Effective</th><th />
                </tr>
              </thead>
              <tbody>
                {shown.map((p) => (
                  <tr key={p._id} className={deciding?._id === p._id || editing?.item?._id === p._id ? 'selected' : ''}>
                    <td>
                      {p.name} <span className="mono small muted">{p.code}</span>
                      {!p.isRequired && <span className="muted small"> (optional)</span>}
                      {p.status === 'REJECTED' && p.rejectionReason && <div className="small muted">Returned: {p.rejectionReason}</div>}
                    </td>
                    <td>{p.unit}</td>
                    <td className="nowrap">{bandText(p.standard)}</td>
                    <td className="nowrap">{isSet(p.adjustment.min) || isSet(p.adjustment.max)
                      ? `${bandText(p.adjustment)} (−${nf(p.deductionPct ?? 0)}%)` : '—'}</td>
                    <td className="nowrap">{rejectText(p)}</td>
                    <td className="nowrap small muted">{bandText(p.allowed)}</td>
                    <td>v{p.version}</td>
                    <td><StatusOf p={p} /></td>
                    <td className="small nowrap">{p.effectiveFrom ? `${p.status === 'DRAFT' ? 'proposed ' : ''}${date(p.effectiveFrom)}` : '—'}</td>
                    <td className="nowrap" style={{ textAlign: 'right' }}>
                      {canConfigure && p.status === 'DRAFT' && (
                        <button type="button" className="btn secondary sm" onClick={() => start({ mode: 'draft', item: p })}>Edit draft</button>
                      )}
                      {canConfigure && p.inForce && !hasDraft(p.code) && (
                        <button type="button" className="btn secondary sm" onClick={() => start({ mode: 'version', item: p })}>Propose change</button>
                      )}
                      {canApprove && p.status === 'DRAFT' && (
                        <button type="button" className="btn sm" onClick={() => { setDone(null); setEditing(null); setDeciding(p); }}>Review</button>
                      )}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </div>

      <div className="form-grid" style={{ alignItems: 'start' }}>
        <DecisionRules />
        {canApprove && (deciding
          ? <ApprovalPanel key={deciding._id} draft={deciding} current={inForce(deciding.code)} onCancel={() => setDeciding(null)} onDone={saved} />
          : (
            <div className="card card-body">
              <h2>Approval</h2>
              <p className="muted small">{drafts.length ? 'Select Review on a draft to approve it or return it to the Quality Officer.' : 'No drafts are waiting for approval.'}</p>
            </div>
          ))}
      </div>
    </>
  );
}

/** How the parameters are used by the US-025 decision (read-only; the rule itself lives in rules/leafQuality.js). */
function DecisionRules() {
  const rows = [
    ['IQ-R1', 'Any parameter in the Reject band', 'Rejected', 'danger'],
    ['IQ-R2', 'All parameters in the Accept band', 'Accepted', 'success'],
    ['IQ-R3', 'Any parameter in the Adjust band (none rejected)', 'Accepted with adjustment', 'warning'],
    ['IQ-R4', 'Deductions of the parameters in the Adjust band add up (max 100 %)', 'Accepted with adjustment', 'warning'],
  ];
  return (
    <div className="card">
      <div className="card-header"><h2>Decision rules</h2></div>
      <div className="table-wrap">
        <table className="table">
          <thead><tr><th>Rule</th><th>Logic</th><th>Outcome</th></tr></thead>
          <tbody>
            {rows.map(([id, logic, outcome, tone]) => (
              <tr key={id}><td className="mono">{id}</td><td>{logic}</td><td><Badge tone={tone}>{outcome}</Badge></td></tr>
            ))}
          </tbody>
        </table>
      </div>
    </div>
  );
}

const EMPTY = {
  code: '', name: '', unitCode: '%', isRequired: true, deductionPct: '', effectiveFrom: '',
  allowedMin: '', allowedMax: '', standardMin: '', standardMax: '', adjustmentMin: '', adjustmentMax: '',
};
const fromItem = (p) => ({
  code: p.code, name: p.name, unitCode: p.unit, isRequired: p.isRequired, deductionPct: p.deductionPct ?? '',
  effectiveFrom: p.status === 'DRAFT' ? dateInput(p.effectiveFrom) : '',
  ...Object.fromEntries(RANGE_FIELDS.flatMap(([k]) => [[`${k}Min`, p[k].min ?? ''], [`${k}Max`, p[k].max ?? '']])),
});
const toNum = (v) => (v === '' || v === null ? null : Number(v));

/** Same rules as the API (validation/schemas.js checkLeafParameter) so errors show before saving. */
function checkForm(f) {
  const e = {};
  if (!f.code.trim()) e.code = 'Code is required';
  else if (!/^[A-Za-z0-9][A-Za-z0-9_-]*$/.test(f.code.trim())) e.code = 'Use letters, digits, "-" or "_" (e.g. FINE_LEAF)';
  if (!f.name.trim()) e.name = 'Name is required';
  if (!f.unitCode.trim()) e.unitCode = 'Unit is required';
  const n = {};
  for (const k of ['allowedMin', 'allowedMax', 'standardMin', 'standardMax', 'adjustmentMin', 'adjustmentMax', 'deductionPct']) {
    if (f[k] === '') continue;
    if (!Number.isFinite(Number(f[k]))) e[k] = 'Must be a number'; else n[k] = Number(f[k]);
  }
  for (const [k, label] of RANGE_FIELDS.map(([x]) => [x, x.charAt(0).toUpperCase() + x.slice(1)])) {
    if (n[`${k}Min`] !== undefined && n[`${k}Max`] !== undefined && n[`${k}Min`] > n[`${k}Max`]) {
      e[`${k}Max`] ??= `${label} max must be greater than or equal to ${k} min`;
    }
  }
  for (const k of ['standardMin', 'standardMax', 'adjustmentMin', 'adjustmentMax']) {
    if (n[k] === undefined || e[k]) continue;
    if (n.allowedMin !== undefined && n[k] < n.allowedMin) e[k] = `Must be inside the allowed range (min ${n.allowedMin})`;
    else if (n.allowedMax !== undefined && n[k] > n.allowedMax) e[k] = `Must be inside the allowed range (max ${n.allowedMax})`;
  }
  if (n.deductionPct !== undefined && (n.deductionPct < 0 || n.deductionPct > 100)) e.deductionPct = 'Deduction % must be between 0 and 100';
  if ((f.adjustmentMin !== '' || f.adjustmentMax !== '') && f.deductionPct === '') e.deductionPct = 'Deduction % is required when an adjustment range is set';
  if (f.effectiveFrom && f.effectiveFrom < todayLk()) e.effectiveFrom = 'Effective date cannot be in the past';
  return e;
}

/** QO: new parameter, new version of an active one ("Propose change"), or edit of an open draft. */
function ParameterForm({ mode, item, units, onCancel, onSaved }) {
  const [f, setF] = useState(item ? fromItem(item) : EMPTY);
  const [local, setLocal] = useState({});
  const [err, setErr] = useState(null);
  const [busy, setBusy] = useState(false);
  const set = (k) => (e) => setF({ ...f, [k]: e.target.type === 'checkbox' ? e.target.checked : e.target.value });
  const fe = (k) => local[k] ?? err?.fields[k];
  const cls = (k) => `input ${fe(k) ? 'invalid' : ''}`;

  const submit = async (e) => {
    e.preventDefault();
    const errors = checkForm(f);
    setLocal(errors); setErr(null);
    if (Object.keys(errors).length) return;
    const payload = {
      name: f.name.trim(), unitCode: f.unitCode.trim(), isRequired: f.isRequired, deductionPct: toNum(f.deductionPct),
      effectiveFrom: effectiveIso(f.effectiveFrom),
      ...Object.fromEntries(RANGE_FIELDS.flatMap(([k]) => [[`${k}Min`, toNum(f[`${k}Min`])], [`${k}Max`, toNum(f[`${k}Max`])]])),
    };
    setBusy(true);
    try {
      const { data } = mode === 'draft'
        ? await api.patch(`/leaf-quality/parameters/${item._id}`, payload)
        : await api.post('/leaf-quality/parameters', { code: f.code.trim(), ...payload });
      onSaved(`${data.code} v${data.version} saved as a draft. It is not used until Management approves it.`);
    } catch (e2) { setErr(apiError(e2)); } finally { setBusy(false); }
  };

  const title = { new: 'New inspection parameter', version: `Propose a change to ${item?.code}`, draft: `Edit draft ${item?.code} v${item?.version}` }[mode];
  return (
    <form className="card card-body form" style={{ marginBottom: 16 }} onSubmit={submit} noValidate>
      <h2>{title}</h2>
      <Alert tone="info">
        Saved as a <strong>Draft</strong>. {{ new: 'Nothing uses it', version: `The active version (v${item?.version}) stays in force`, draft: 'The active version stays in force' }[mode]} until Management approves it.
      </Alert>
      <div className="form-grid">
        <FormField label="Code" htmlFor="pr-code" error={fe('code')} hint={mode === 'new' ? 'Upper-case letters, digits, - or _' : undefined}>
          <input id="pr-code" className={`${cls('code')} mono`} value={f.code} disabled={mode !== 'new'} maxLength={30}
            onChange={(e) => setF({ ...f, code: e.target.value.toUpperCase() })} />
        </FormField>
        <FormField label="Name" htmlFor="pr-name" error={fe('name')}>
          <input id="pr-name" className={cls('name')} value={f.name} maxLength={80} onChange={set('name')} />
        </FormField>
        <FormField label="Unit" htmlFor="pr-unit" error={fe('unitCode')}>
          <input id="pr-unit" className={cls('unitCode')} value={f.unitCode} maxLength={20} list="pr-units" onChange={set('unitCode')} />
          <datalist id="pr-units">{units.map((u) => <option key={u} value={u} />)}</datalist>
        </FormField>
        <FormField label="Reading" htmlFor="pr-req">
          <label className="check"><input id="pr-req" type="checkbox" checked={f.isRequired} onChange={set('isRequired')} /> Required on every inspection</label>
        </FormField>
        {RANGE_FIELDS.map(([k, label]) => (
          <FormField key={k} label={label} error={fe(`${k}Min`) ?? fe(`${k}Max`)}>
            <div className="row" style={{ flexWrap: 'nowrap' }}>
              <input className={cls(`${k}Min`)} inputMode="decimal" placeholder="min" aria-label={`${label} min`} value={f[`${k}Min`]} onChange={set(`${k}Min`)} />
              <span className="muted">–</span>
              <input className={cls(`${k}Max`)} inputMode="decimal" placeholder="max" aria-label={`${label} max`} value={f[`${k}Max`]} onChange={set(`${k}Max`)} />
            </div>
          </FormField>
        ))}
        <FormField label="Deduction (%)" htmlFor="pr-pct" error={fe('deductionPct')} hint="Weight deduction when a reading is in the Adjust band">
          <input id="pr-pct" className={cls('deductionPct')} inputMode="decimal" value={f.deductionPct} onChange={set('deductionPct')} />
        </FormField>
        <FormField label="Proposed effective date" htmlFor="pr-eff" error={fe('effectiveFrom')} hint="Optional. Management confirms or changes it on approval.">
          <input id="pr-eff" type="date" className={cls('effectiveFrom')} min={todayLk()} value={f.effectiveFrom} onChange={set('effectiveFrom')} />
        </FormField>
      </div>
      <FormErrors error={err} inline={['code', 'name', 'unitCode', 'allowedMin', 'allowedMax', 'standardMin', 'standardMax', 'adjustmentMin', 'adjustmentMax', 'deductionPct', 'effectiveFrom']} />
      <div className="row">
        <button type="button" className="btn secondary" onClick={onCancel}>Cancel</button>
        <button className="btn" disabled={busy}>{busy ? 'Saving…' : 'Save draft'}</button>
      </div>
    </form>
  );
}

/** MGT: compare the draft with the version in force, then approve (effective date) or return it (reason). */
function ApprovalPanel({ draft, current, onCancel, onDone }) {
  const [mode, setMode] = useState('approve');
  const [eff, setEff] = useState(() => {
    const proposed = dateInput(draft.effectiveFrom);
    return proposed && proposed >= todayLk() ? proposed : todayLk();
  });
  const [reason, setReason] = useState('');
  const [err, setErr] = useState(null);
  const [busy, setBusy] = useState(false);

  const rows = [
    ['Name', (p) => p.name],
    ['Unit', (p) => p.unit],
    ['Accept', (p) => bandText(p.standard)],
    ['Adjust', (p) => (isSet(p.adjustment.min) || isSet(p.adjustment.max) ? `${bandText(p.adjustment)} (−${nf(p.deductionPct ?? 0)}%)` : '—')],
    ['Reject', rejectText],
    ['Allowed', (p) => bandText(p.allowed)],
    ['Required', (p) => (p.isRequired ? 'Yes' : 'No')],
  ];
  const changes = current ? rows.filter(([, get]) => get(current) !== get(draft)).length : rows.length;

  const submit = async (e) => {
    e.preventDefault();
    if (mode === 'reject' && reason.trim().length < 3) { setErr({ message: '', fields: { reason: 'A reason is required' } }); return; }
    if (mode === 'approve' && eff < todayLk()) { setErr({ message: '', fields: { effectiveFrom: 'Effective date cannot be in the past' } }); return; }
    setBusy(true); setErr(null);
    try {
      if (mode === 'approve') {
        const { data } = await api.post(`/leaf-quality/parameters/${draft._id}/approve`, { effectiveFrom: effectiveIso(eff) });
        onDone(`${data.code} v${data.version} approved – ${data.inForce ? 'in force now' : `effective from ${date(data.effectiveFrom)}`}.`);
      } else {
        const { data } = await api.post(`/leaf-quality/parameters/${draft._id}/reject`, { reason: reason.trim() });
        onDone(`${data.code} v${data.version} returned to the Quality Officer.`);
      }
    } catch (e2) { setErr(apiError(e2)); } finally { setBusy(false); }
  };

  return (
    <form className="card card-body form" onSubmit={submit} noValidate>
      <div>
        <h2>Approval</h2>
        <p className="muted small">
          Draft {draft.code} v{draft.version} · proposed by {draft.createdBy?.fullName} on {date(draft.createdAt)} ·{' '}
          {changes} change{changes === 1 ? '' : 's'}{current ? ` from v${current.version}` : ' (new parameter)'}
        </p>
      </div>
      <div className="table-wrap">
        <table className="table">
          <thead><tr><th /><th>{current ? `Active v${current.version}` : 'Active'}</th><th>Draft v{draft.version}</th></tr></thead>
          <tbody>
            {rows.map(([label, get]) => {
              const changed = !current || get(current) !== get(draft);
              return (
                <tr key={label}>
                  <td className="small muted">{label}</td>
                  <td className="small">{current ? get(current) : '—'}</td>
                  <td className="small">{changed ? <strong>{get(draft)}</strong> : get(draft)}</td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>
      <div className="seg" role="tablist">
        {[['approve', 'Approve'], ['reject', 'Return to QO']].map(([v, label]) => (
          <button key={v} type="button" role="tab" aria-selected={mode === v} className={mode === v ? 'on' : ''}
            onClick={() => { setMode(v); setErr(null); }}>{label}</button>
        ))}
      </div>
      {mode === 'approve' ? (
        <FormField label="Effective date" htmlFor="ap-eff" error={err?.fields.effectiveFrom}
          hint="Today or later. Until then the current version stays in force.">
          <input id="ap-eff" type="date" className={`input ${err?.fields.effectiveFrom ? 'invalid' : ''}`} min={todayLk()} value={eff}
            onChange={(e) => setEff(e.target.value)} />
        </FormField>
      ) : (
        <FormField label="Reason" htmlFor="ap-reason" error={err?.fields.reason} hint="Shown to the Quality Officer who proposed the change.">
          <textarea id="ap-reason" className={`input ${err?.fields.reason ? 'invalid' : ''}`} maxLength={300} value={reason}
            onChange={(e) => setReason(e.target.value)} />
        </FormField>
      )}
      <FormErrors error={err} inline={['effectiveFrom', 'reason']} />
      <div className="row" style={{ justifyContent: 'flex-end' }}>
        <button type="button" className="btn secondary" onClick={onCancel}>Cancel</button>
        <button className={`btn ${mode === 'reject' ? 'danger' : ''}`} disabled={busy}>
          {busy ? 'Saving…' : mode === 'approve' ? `Approve v${draft.version}` : 'Return to QO'}
        </button>
      </div>
    </form>
  );
}
