import { useState } from 'react';
import { useAuth } from '../auth/AuthContext.jsx';
import { api, apiError } from '../api/client.js';
import { useFetch } from '../api/useFetch.js';
import { Alert, FormErrors, FormField, PageHeader } from '../components/ui.jsx';
import Icon from '../components/Icon.jsx';

/**
 * The password policy the administrator configured in Settings (US-009, GET /auth/password-policy), same checks as
 * the server (services/settings.service.js). Shown up front and ticked off while typing.
 */
function passwordRules(policy) {
  if (!policy) return [];
  return [
    { label: `At least ${policy.minLength} characters`, test: (p) => p.length >= policy.minLength },
    policy.requireUppercase && { label: 'An upper-case letter (A–Z)', test: (p) => /[A-Z]/.test(p) },
    policy.requireLowercase && { label: 'A lower-case letter (a–z)', test: (p) => /[a-z]/.test(p) },
    policy.requireNumber && { label: 'A number (0–9)', test: (p) => /[0-9]/.test(p) },
    policy.requireSymbol && { label: 'A symbol (e.g. ! # @)', test: (p) => /[^A-Za-z0-9]/.test(p) },
  ].filter(Boolean);
}

/** US-006 (ESPTSCMS-72): every user edits their own name / phone and changes their password. */
export default function Profile() {
  const { user } = useAuth();
  return (
    <>
      <PageHeader title="My profile" subtitle="Update your contact details and change your password. Email and roles are managed by the administrator." />
      <div className="grid two-even">
        <ProfileForm user={user} />
        <PasswordForm />
      </div>
    </>
  );
}

function ProfileForm({ user }) {
  const { setSession } = useAuth();
  const [f, setF] = useState({ fullName: user.fullName, phone: user.phone ?? '' });
  const [err, setErr] = useState(null);
  const [ok, setOk] = useState(false);
  const [busy, setBusy] = useState(false);
  const set = (k) => (e) => { setF({ ...f, [k]: e.target.value }); setOk(false); };

  const submit = async (e) => {
    e.preventDefault(); setBusy(true); setErr(null); setOk(false);
    try {
      const { data } = await api.patch('/auth/me', f);
      setSession(data); // the response is the refreshed session (same as GET /auth/me)
      setOk(true);
    } catch (e2) { setErr(apiError(e2)); } finally { setBusy(false); }
  };
  const fe = (k) => err?.fields[k];
  return (
    <form className="card card-body form" onSubmit={submit} noValidate>
      <h2>Contact details</h2>
      <FormErrors error={err} inline={['fullName', 'phone']} />
      {ok && <Alert tone="success">Your profile has been saved.</Alert>}
      <FormField label="Full name" error={fe('fullName')} htmlFor="p-name">
        <input id="p-name" className={`input ${fe('fullName') ? 'invalid' : ''}`} value={f.fullName} onChange={set('fullName')} autoComplete="name" />
      </FormField>
      <FormField label="Phone" error={fe('phone')} hint="e.g. 0771234567 — leave empty to remove" htmlFor="p-phone">
        <input id="p-phone" className={`input ${fe('phone') ? 'invalid' : ''}`} value={f.phone} onChange={set('phone')} autoComplete="tel" />
      </FormField>
      <FormField label="Email" hint="Ask the administrator to change your email address.">
        <input className="input" value={user.email} disabled />
      </FormField>
      <FormField label="Roles">
        <div className="row" style={{ gap: 4 }}>{user.roles.map((r, i) => <span key={r} className="badge info" title={user.roleNames[i]}>{r}</span>)}</div>
      </FormField>
      <div className="row"><button className="btn" disabled={busy}>{busy ? 'Saving…' : 'Save details'}</button></div>
    </form>
  );
}

function PasswordForm() {
  const { data: policy } = useFetch('/auth/password-policy');
  const rules = passwordRules(policy);
  const empty = { currentPassword: '', newPassword: '', confirm: '' };
  const [f, setF] = useState(empty);
  const [err, setErr] = useState(null);
  const [ok, setOk] = useState(false);
  const [busy, setBusy] = useState(false);
  const set = (k) => (e) => { setF({ ...f, [k]: e.target.value }); setOk(false); };
  const mismatch = f.confirm && f.confirm !== f.newPassword;

  const submit = async (e) => {
    e.preventDefault(); setErr(null); setOk(false);
    if (f.newPassword !== f.confirm) {
      setErr({ message: 'Validation failed', fields: { confirm: 'The passwords do not match' } });
      return;
    }
    setBusy(true);
    try {
      await api.post('/auth/password', { currentPassword: f.currentPassword, newPassword: f.newPassword });
      setF(empty);
      setOk(true);
    } catch (e2) { setErr(apiError(e2)); } finally { setBusy(false); }
  };
  const fe = (k) => err?.fields[k];
  // The API names every broken rule in one newPassword message; the checklist ticks them off while typing.
  return (
    <form className="card card-body form" onSubmit={submit} noValidate>
      <h2><Icon name="lock" size={18} /> Change password</h2>
      <FormErrors error={err} inline={['currentPassword', 'newPassword', 'confirm']} />
      {ok && <Alert tone="success">Your password has been changed. Use the new password next time you sign in.</Alert>}
      <div>
        <div className="small" style={{ fontWeight: 600, marginBottom: 6 }}>Your new password needs:</div>
        <ul className="rules">
          {rules.map((r) => {
            const met = r.test(f.newPassword);
            return (
              <li key={r.label} className={met ? 'met' : ''}>
                <Icon name={met ? 'check' : 'x'} size={14} /> {r.label}
              </li>
            );
          })}
        </ul>
      </div>
      <FormField label="Current password" error={fe('currentPassword')} htmlFor="pw-current">
        <input id="pw-current" type="password" autoComplete="current-password" className={`input ${fe('currentPassword') ? 'invalid' : ''}`} value={f.currentPassword} onChange={set('currentPassword')} />
      </FormField>
      <FormField label="New password" error={fe('newPassword')} htmlFor="pw-new">
        <input id="pw-new" type="password" autoComplete="new-password" className={`input ${fe('newPassword') ? 'invalid' : ''}`} value={f.newPassword} onChange={set('newPassword')} />
      </FormField>
      <FormField label="Confirm new password" error={fe('confirm') || (mismatch ? 'The passwords do not match' : null)} htmlFor="pw-confirm">
        <input id="pw-confirm" type="password" autoComplete="new-password" className={`input ${fe('confirm') || mismatch ? 'invalid' : ''}`} value={f.confirm} onChange={set('confirm')} />
      </FormField>
      <div className="row"><button className="btn" disabled={busy}>{busy ? 'Changing…' : 'Change password'}</button></div>
    </form>
  );
}
