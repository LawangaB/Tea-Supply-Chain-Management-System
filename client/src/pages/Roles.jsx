import { useMemo, useState } from 'react';
import { useAuth } from '../auth/AuthContext.jsx';
import { api, apiError } from '../api/client.js';
import { useFetch } from '../api/useFetch.js';
import { Alert, Badge, FormErrors, FormField, Loading, PageHeader } from '../components/ui.jsx';
import Icon from '../components/Icon.jsx';
import { dateTime } from '../components/format.js';

const SCOPE_LABEL = { ALL: 'All records', OWN: 'Own records only' };
const SHORT = { ALL: 'All', OWN: 'Own' };

/** Group permissions by module, keeping the server's order. */
function byModule(perms) {
  const groups = [];
  for (const p of perms) {
    let g = groups.find((x) => x.module === p.module);
    if (!g) groups.push(g = { module: p.module, items: [] });
    g.items.push(p);
  }
  return groups;
}

/** US-002/008 (ESPTSCMS-74) Roles & Permissions (ADM): view the matrix and change what each role may do. */
export default function Roles() {
  const { data, error, loading, reload } = useFetch('/roles');
  const [tab, setTab] = useState('overview');

  return (
    <>
      <PageHeader title="Roles & permissions"
        subtitle="Choose what each role may do. Changes apply immediately to every user with that role and are recorded in the audit log." />
      {loading && <div className="card"><Loading /></div>}
      {error && <Alert>{error.message}</Alert>}
      {data && (
        <>
          <div className="seg" role="tablist" style={{ marginBottom: 16 }}>
            <button type="button" role="tab" aria-selected={tab === 'overview'} className={tab === 'overview' ? 'on' : ''} onClick={() => setTab('overview')}>Overview</button>
            {data.roles.map((r) => (
              <button key={r.code} type="button" role="tab" aria-selected={tab === r.code} className={tab === r.code ? 'on' : ''}
                onClick={() => setTab(r.code)} title={r.name}>{r.code}</button>
            ))}
          </div>
          {tab === 'overview'
            ? <Overview data={data} onPick={setTab} />
            : <RoleEditor key={tab} data={data} role={data.roles.find((r) => r.code === tab)} onSaved={reload} />}
        </>
      )}
    </>
  );
}

function Overview({ data, onPick }) {
  return (
    <div className="card">
      <div className="table-wrap">
        <table className="table">
          <thead>
            <tr>
              <th>Permission</th>
              {data.roles.map((r) => (
                <th key={r.code} className="nowrap" style={{ textAlign: 'center' }}>
                  <button type="button" className="btn secondary sm" onClick={() => onPick(r.code)} title={`Edit ${r.name}`}>{r.code}</button>
                </th>
              ))}
            </tr>
          </thead>
          <tbody>
            {byModule(data.permissions).map((g) => [
              <tr key={g.module}><td colSpan={data.roles.length + 1} className="small muted" style={{ fontWeight: 600 }}>{g.module}</td></tr>,
              ...g.items.map((p) => (
                <tr key={p.code}>
                  <td>{p.description} <span className="mono small muted">{p.code}</span></td>
                  {data.roles.map((r) => {
                    const s = p.grants[r.code];
                    const changed = (s ?? null) !== (p.defaults[r.code] ?? null);
                    return (
                      <td key={r.code} style={{ textAlign: 'center' }} title={changed ? 'Changed from the default' : undefined}>
                        {s ? <Badge tone={s === 'ALL' ? 'success' : 'info'}>{SHORT[s]}</Badge> : <span className="muted">—</span>}
                        {changed && <span className="muted small"> *</span>}
                      </td>
                    );
                  })}
                </tr>
              )),
            ])}
          </tbody>
        </table>
      </div>
      <div className="card-body small muted">* differs from the Role &amp; Permission Matrix v2 default. Pick a role to edit it.</div>
    </div>
  );
}

function RoleEditor({ data, role, onSaved }) {
  const { user, refresh } = useAuth();
  const saved = useMemo(() => Object.fromEntries(data.permissions.filter((p) => p.grants[role.code])
    .map((p) => [p.code, p.grants[role.code]])), [data, role.code]);
  const [draft, setDraft] = useState(saved);
  const [reason, setReason] = useState('');
  const [err, setErr] = useState(null);
  const [ok, setOk] = useState(null);
  const [busy, setBusy] = useState(false);
  const locked = data.locked[role.code] ?? [];

  const changes = data.permissions.filter((p) => (saved[p.code] ?? null) !== (draft[p.code] ?? null));
  const set = (code, value) => {
    const next = { ...draft };
    if (value) next[code] = value; else delete next[code];
    setDraft(next); setOk(null);
  };

  const after = async (res, verb) => {
    const n = res.data.changes.length;
    setOk(n ? `${verb} ${n} permission${n === 1 ? '' : 's'} for ${role.name}.` : 'No changes to save.');
    setReason('');
    setDraft(res.data.grants);
    if (user.roles.includes(role.code)) await refresh(); // my own menu/permissions may have changed
    onSaved();
  };

  const save = async () => {
    const sensitive = changes.filter((p) => p.isSensitive);
    if (sensitive.length && !window.confirm(`You are changing sensitive permissions (${sensitive.map((p) => p.code).join(', ')}) for ${role.name}. Continue?`)) return;
    setBusy(true); setErr(null); setOk(null);
    try {
      await after(await api.put(`/roles/${role.code}/permissions`, { grants: draft, reason }), 'Updated');
    } catch (e) { setErr(apiError(e)); } finally { setBusy(false); }
  };

  const reset = async () => {
    if (!window.confirm(`Reset ${role.name} to the default permissions?`)) return;
    setBusy(true); setErr(null); setOk(null);
    try {
      await after(await api.post(`/roles/${role.code}/reset`, { reason }), 'Reset');
    } catch (e) { setErr(apiError(e)); } finally { setBusy(false); }
  };

  const fieldErr = (code) => err?.fields[`grants.${code}`];

  return (
    <div className="card">
      <div className="card-header">
        <h2>{role.name} <span className="mono small muted">{role.code}</span></h2>
        <span className="muted small">{role.activeUsers} active user{role.activeUsers === 1 ? '' : 's'}</span>
      </div>
      <div className="table-wrap">
        <table className="table">
          <thead><tr><th>Permission</th><th>Access</th><th>Default</th><th>Last changed</th></tr></thead>
          <tbody>
            {byModule(data.permissions).map((g) => [
              <tr key={g.module}><td colSpan={4} className="small muted" style={{ fontWeight: 600 }}>{g.module}</td></tr>,
              ...g.items.map((p) => {
                const isLocked = locked.includes(p.code);
                const changed = (saved[p.code] ?? null) !== (draft[p.code] ?? null);
                return (
                  <tr key={p.code}>
                    <td>
                      <div style={{ fontWeight: 500 }}>{p.description} {p.isSensitive && <Badge tone="warning">Sensitive</Badge>}</div>
                      <div className="mono small muted">{p.code}</div>
                    </td>
                    <td>
                      <select className={`input ${fieldErr(p.code) ? 'invalid' : ''}`} style={{ minWidth: 170 }} aria-label={`Access for ${p.code}`}
                        value={draft[p.code] ?? ''} disabled={isLocked || busy} onChange={(e) => set(p.code, e.target.value)}>
                        <option value="">No access</option>
                        {p.scopes.map((s) => <option key={s} value={s}>{SCOPE_LABEL[s]}</option>)}
                      </select>
                      {isLocked && <div className="small muted"><Icon name="lock" size={12} /> Always on for administrators</div>}
                      {changed && <div className="small" style={{ color: 'var(--warning)' }}>Unsaved change</div>}
                      {fieldErr(p.code) && <div className="field-error">{fieldErr(p.code)}</div>}
                    </td>
                    <td className="small">{p.defaults[role.code] ? SCOPE_LABEL[p.defaults[role.code]] : <span className="muted">No access</span>}</td>
                    <td className="small muted nowrap">{p.lastChange ? `${dateTime(p.lastChange.at)} · ${p.lastChange.by.fullName}` : '—'}</td>
                  </tr>
                );
              }),
            ])}
          </tbody>
        </table>
      </div>
      <div className="card-body form" style={{ borderTop: '1px solid var(--border)' }}>
        <FormErrors error={err} inline={['reason', 'grants.']} />
        {ok && <Alert tone="success">{ok}</Alert>}
        <FormField label="Reason for the change (optional, saved in the audit log)" htmlFor="role-reason" error={err?.fields.reason}>
          <input id="role-reason" className="input" value={reason} maxLength={300} onChange={(e) => setReason(e.target.value)} placeholder="e.g. QO needs the daily totals" />
        </FormField>
        <div className="row">
          <button type="button" className="btn secondary" disabled={busy} onClick={reset}>Reset to defaults</button>
          <button type="button" className="btn secondary" disabled={busy || !changes.length} onClick={() => { setDraft(saved); setErr(null); }}>Discard changes</button>
          <button type="button" className="btn" disabled={busy || !changes.length} onClick={save}>
            {busy ? 'Saving…' : `Save${changes.length ? ` (${changes.length})` : ''}`}
          </button>
        </div>
      </div>
    </div>
  );
}
