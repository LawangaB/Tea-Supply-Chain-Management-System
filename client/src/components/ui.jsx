/* Small shared UI pieces. */
import { useEffect } from 'react';
import Icon from './Icon.jsx';
import { fieldLabel } from './format.js';

export function Loading() {
  return <div className="loading"><div className="spinner" aria-label="Loading" /></div>;
}

export function PageHeader({ title, subtitle, breadcrumb, actions }) {
  return (
    <div className="page-header">
      <div>
        {breadcrumb && <div className="breadcrumb">{breadcrumb}</div>}
        <h1>{title}</h1>
        {subtitle && <p className="muted">{subtitle}</p>}
      </div>
      {actions && <div className="row">{actions}</div>}
    </div>
  );
}

const STATUS_TONE = {
  VERIFIED: 'success', ACTIVE: 'success', ACCEPTED: 'success',
  PENDING: 'warning', ADJUSTED: 'warning', IN_TRANSIT: 'info', RECEIVED: 'info',
  REJECTED: 'danger', DEACTIVATED: 'danger',
  // US-019 collection requests
  REQUESTED: 'info', SCHEDULED: 'warning', COLLECTED: 'success', CANCELLED: 'neutral',
  ASSIGNED: 'info',
  // US-007 master data
  DRAFT: 'warning', RETIRED: 'neutral',
};
const pretty = (s) => s.charAt(0) + s.slice(1).toLowerCase().replace(/_/g, ' ');

export function StatusBadge({ status }) {
  if (!status) return null;
  return <span className={`badge ${STATUS_TONE[status] || 'neutral'}`}>{pretty(status)}</span>;
}

export function Badge({ tone = 'neutral', children }) {
  return <span className={`badge ${tone}`}>{children}</span>;
}

// US-024/025 incoming-leaf decision
const LEAF_DECISION = {
  ACCEPTED: ['Accepted', 'success'],
  ACCEPTED_WITH_ADJUSTMENT: ['Accepted with adjustment', 'warning'],
  REJECTED: ['Rejected', 'danger'],
};

/** Quality decision of a leaf delivery; "Awaiting inspection" when there is none yet. */
export function DecisionBadge({ decision }) {
  if (!decision) return <Badge>Awaiting inspection</Badge>;
  const [label, tone] = LEAF_DECISION[decision] ?? [decision, 'neutral'];
  return <Badge tone={tone}>{label}</Badge>;
}

export function FieldError({ children }) {
  return children ? <div className="field-error" role="alert">{children}</div> : null;
}

/** Labelled input with an API field error underneath. */
export function FormField({ label, error, hint, htmlFor, children }) {
  return (
    <div className="field">
      {label && <label htmlFor={htmlFor}>{label}</label>}
      {children}
      {hint && !error && <div className="hint">{hint}</div>}
      <FieldError>{error}</FieldError>
    </div>
  );
}

export function Alert({ tone = 'error', children }) {
  return children ? <div className={`alert ${tone}`} role={tone === 'error' ? 'alert' : 'status'}>{children}</div> : null;
}

/**
 * US-004 (ESPTSCMS-70 / ESPTSCMS-163): the error summary at the top of a form.
 * - No field errors: the API message (e.g. "Batch GL-… has already been decided").
 * - Field errors: "Please correct the highlighted fields." and a list of every field error that has no input on this
 *   form to show it next to, so no message from the API is ever lost.
 * `inline` = field keys the form shows under its inputs; a key ending in "." covers all keys with that prefix
 * (e.g. "results." for results.FINE_LEAF).
 */
export function FormErrors({ error, inline = [], labels = {} }) {
  if (!error) return null;
  const entries = Object.entries(error.fields || {});
  if (!entries.length) return <Alert>{error.message}</Alert>;
  const isInline = (k) => inline.some((i) => (i.endsWith('.') ? k.startsWith(i) : k === i));
  const extra = entries.filter(([k]) => !isInline(k));
  const text = (k, m) => {
    if (k === '_') return m;
    const label = labels[k] ?? fieldLabel(k);
    return m.toLowerCase().startsWith(label.toLowerCase()) ? m : `${label}: ${m}`;
  };
  return (
    <Alert>
      {extra.length < entries.length ? 'Please correct the highlighted fields.' : 'Please correct the following:'}
      {extra.length > 0 && (
        <ul className="error-list">
          {extra.map(([k, m]) => <li key={k}>{text(k, m)}</li>)}
        </ul>
      )}
    </Alert>
  );
}

export function Empty({ icon = 'leaf', title, children }) {
  return (
    <div className="empty">
      <div className="big-icon"><Icon name={icon} size={26} /></div>
      <h3>{title}</h3>
      {children && <p className="muted">{children}</p>}
    </div>
  );
}


/** Simple dialog: closes on Escape or a click on the backdrop. `footer` holds the action buttons. */
export function Modal({ title, onClose, children, footer, wide = false }) {
  useEffect(() => {
    const onKey = (e) => { if (e.key === 'Escape') onClose(); };
    document.addEventListener('keydown', onKey);
    return () => document.removeEventListener('keydown', onKey);
  }, [onClose]);
  return (
    <div className="modal-backdrop" onMouseDown={(e) => { if (e.target === e.currentTarget) onClose(); }}>
      <div className={`modal card ${wide ? 'wide' : ''}`} role="dialog" aria-modal="true" aria-label={title}>
        <div className="card-header">
          <h2 style={{ margin: 0 }}>{title}</h2>
          <button type="button" className="icon-btn" onClick={onClose} aria-label="Close"><Icon name="x" size={18} /></button>
        </div>
        <div className="card-body">{children}</div>
        {footer && <div className="modal-footer">{footer}</div>}
      </div>
    </div>
  );
}
