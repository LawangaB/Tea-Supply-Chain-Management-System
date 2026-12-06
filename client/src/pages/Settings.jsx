import { useMemo, useState } from 'react';
import { Link } from 'react-router-dom';
import { api, apiError } from '../api/client.js';
import { useFetch } from '../api/useFetch.js';
import { Alert, FieldError, FormErrors, FormField, Loading, PageHeader } from '../components/ui.jsx';
import Icon from '../components/Icon.jsx';
import { dateTime } from '../components/format.js';

const CATEGORIES = [
  { code: 'SECURITY', title: 'Security settings', icon: 'lock', note: 'Password policy, sign-in lockout and session timeout.' },
  { code: 'TECHNICAL', title: 'Technical configuration', icon: 'settings', note: 'System behaviour that is not a business rule.' },
];

/** Form value (string for numbers, boolean for switches) from an API value and back. */
const toForm = (s, v) => (s.type === 'bool' ? !!v : String(v ?? ''));
const fromForm = (s, v) => (s.type === 'bool' ? v : (v === '' ? null : Number(v)));

/** Group settings by `group`, keeping the server's order. */
function byGroup(items) {
  const groups = [];
  for (const s of items) {
    let g = groups.find((x) => x.name === s.group);
    if (!g) groups.push(g = { name: s.group, items: [] });
    g.items.push(s);
  }
  return groups;
}

/** US-009 (ESPTSCMS-75) Settings (ADM): security settings and technical configuration. */
export default function Settings() {
  const { data, error, loading, setData } = useFetch('/settings');
  return (
    <>
      <PageHeader title="Settings"
        subtitle="Security settings and technical configuration. Every change is recorded in the audit log." />
      <Alert tone="info">
        Business rules and prices are not changed here. They go through approval on their own screens,
        e.g. <Link to="/master-data">Master Data</Link> and <Link to="/leaf-quality/rules">Leaf Quality Rules</Link>.
      </Alert>
      {loading && <div className="card"><Loading /></div>}
      {error && <Alert>{error.message}</Alert>}
      {data && <SettingsForm key={JSON.stringify(data.items.map((s) => s.value))} items={data.items} onSaved={setData} />}
    </>
  );
}

function SettingsForm({ items, onSaved }) {
  const initial = useMemo(() => Object.fromEntries(items.map((s) => [s.key, toForm(s, s.value)])), [items]);
  const [f, setF] = useState(initial);
  const [reason, setReason] = useState('');
  const [err, setErr] = useState(null);
  const [ok, setOk] = useState(false);
  const [busy, setBusy] = useState(false);
  const changed = items.filter((s) => f[s.key] !== initial[s.key]);
  const set = (key, v) => { setF({ ...f, [key]: v }); setOk(false); };

  const submit = async (e) => {
    e.preventDefault(); setErr(null); setOk(false);
    if (!changed.length) return;
    setBusy(true);
    try {
      const values = Object.fromEntries(changed.map((s) => [s.key, fromForm(s, f[s.key])]));
      const res = await api.put('/settings', { values, reason: reason || undefined });
      setOk(true);
      onSaved(res.data);
    } catch (e2) { setErr(apiError(e2)); } finally { setBusy(false); }
  };

  const fe = (key) => err?.fields[`values.${key}`];
  const labels = Object.fromEntries(items.map((s) => [`values.${s.key}`, s.label]));
  return (
    <form onSubmit={submit} noValidate>
      <FormErrors error={err} inline={['values.', 'reason']} labels={labels} />
      {ok && <Alert tone="success">Settings saved. New passwords and new sign-ins use them from now on.</Alert>}
      <div className="grid two-even">
        {CATEGORIES.map((c) => {
          const list = items.filter((s) => s.category === c.code);
          if (!list.length) return null;
          return (
            <div key={c.code} className="card card-body form">
              <h2><Icon name={c.icon} size={18} /> {c.title}</h2>
              <div className="small muted">{c.note}</div>
              {byGroup(list).map((g) => (
                <fieldset key={g.name} className="form" style={{ border: 0, padding: 0, margin: 0 }}>
                  <legend style={{ fontWeight: 600, marginBottom: 6 }}>{g.name}</legend>
                  {g.items.map((s) => <SettingInput key={s.key} s={s} value={f[s.key]} error={fe(s.key)} onChange={(v) => set(s.key, v)} />)}
                </fieldset>
              ))}
            </div>
          );
        })}
      </div>
      <div className="card card-body form" style={{ marginTop: 16 }}>
        <FormField label="Reason for the change (optional, saved in the audit log)" error={err?.fields.reason} htmlFor="set-reason">
          <input id="set-reason" className={`input ${err?.fields.reason ? 'invalid' : ''}`} maxLength={300} value={reason} onChange={(e) => setReason(e.target.value)} />
        </FormField>
        <div className="row">
          <button className="btn" disabled={busy || !changed.length}>
            {busy ? 'Saving…' : changed.length ? `Save ${changed.length} change${changed.length === 1 ? '' : 's'}` : 'No changes'}
          </button>
          {changed.length > 0 && <button type="button" className="btn ghost" onClick={() => { setF(initial); setErr(null); }}>Undo changes</button>}
        </div>
      </div>
    </form>
  );
}

function SettingInput({ s, value, error, onChange }) {
  const id = `set-${s.key}`;
  const last = s.updatedBy ? `Last changed by ${s.updatedBy.fullName}, ${dateTime(s.updatedAt)}.` : 'Default value.';
  const unit = (s.unit ?? '').trim();
  if (s.type === 'bool') {
    return (
      <div className="field">
        <label className="check" htmlFor={id}>
          <input id={id} type="checkbox" checked={value} onChange={(e) => onChange(e.target.checked)} /> {s.label}
        </label>
        {error ? <FieldError>{error}</FieldError> : <div className="hint">{last}</div>}
      </div>
    );
  }
  const hint = [s.description, `Allowed ${s.min}–${s.max}${unit ? ` ${unit}` : ''} (default ${s.default}).`, last].filter(Boolean).join(' ');
  return (
    <FormField label={unit ? `${s.label} (${unit})` : s.label} error={error} hint={hint} htmlFor={id}>
      <input id={id} type="number" min={s.min} max={s.max} step="1" className={`input ${error ? 'invalid' : ''}`}
        value={value} onChange={(e) => onChange(e.target.value)} />
    </FormField>
  );
}
