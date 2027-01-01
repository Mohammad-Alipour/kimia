export interface BrowserElementDescriptor {
  found: boolean;
  tag?: string;
  type?: string;
  label?: string;
  isPassword?: boolean;
  formAction?: string;
  inForm?: boolean;
  formMethod?: string;
  formTarget?: string;
  formaction?: string;
  role?: string;
  ariaExpanded?: boolean | null;
  href?: string;
}

/**
 * Conservative mutating-action policy based on DOM semantics and form semantics, not button text regex.
 * - Pure navigation <a href="https://..."> without download/javascript URL: allowed without extra approval.
 * - Disclosure/tab state toggles (aria-expanded / role=tab) outside forms: allowed.
 * - Any form control interaction, submit/image/formaction control, unclassified button/role=button, checkbox/radio
 *   state mutation or javascript: link: requires explicit user approval.
 */
export function classifyBrowserClickApproval(desc: BrowserElementDescriptor): { requiresApproval: boolean; reason: string } {
  const tag = (desc.tag ?? '').toLowerCase();
  const type = (desc.type ?? '').toLowerCase();
  const role = (desc.role ?? '').toLowerCase();

  if (desc.inForm || desc.formAction) {
    return { requiresApproval: true, reason: 'Control belongs to a form' };
  }
  if (desc.formaction) return { requiresApproval: true, reason: 'Control specifies formaction target' };
  if (type === 'submit' || type === 'image') return { requiresApproval: true, reason: 'Submit control' };
  if (type === 'checkbox' || type === 'radio') return { requiresApproval: true, reason: 'Mutates selection state' };

  if (tag === 'a') {
    const href = (desc.href ?? '').trim();
    if (!href || /^javascript:/i.test(href)) return { requiresApproval: true, reason: 'Script-driven link without plain http navigation target' };
    return { requiresApproval: false, reason: 'Plain navigation link' };
  }

  if (role === 'tab' || typeof desc.ariaExpanded === 'boolean') {
    return { requiresApproval: false, reason: 'Disclosure or tab view-state control' };
  }

  if (tag === 'button' || role === 'button' || tag === 'input' || type === 'button') {
    return { requiresApproval: true, reason: 'Unclassified action button under conservative policy' };
  }
  return { requiresApproval: true, reason: 'Unclassified interactive target' };
}

export function classifyBrowserTypeApproval(submit?: boolean): { requiresApproval: boolean; reason: string } {
  // Typing mutates field state and dispatches input/change events (which pages may use to autosave or send requests).
  return {
    requiresApproval: true,
    reason: submit === true
      ? 'Typing (fires input/change events) and form submission requested'
      : 'Typing mutates input value and fires input/change events that may trigger page network or state updates',
  };
}

export interface TabLeaseSnapshot {
  id: string;
  projectId: string;
  controller: 'user' | 'agent';
  agentId: string | null;
  url: string;
}

export function checkAgentTabOwnership(identity: { agentId: string; projectId: string }, rec: TabLeaseSnapshot | null): { ok: boolean; reason?: string } {
  if (!rec) return { ok: false, reason: 'Browser tab no longer exists.' };
  if (rec.projectId !== identity.projectId) return { ok: false, reason: 'Tab belongs to a different project.' };
  if (rec.controller !== 'agent') {
    return { ok: false, reason: 'Tab is under user control (controller=user). Use Take control / Hand back or release the tab to the agent first.' };
  }
  if (rec.agentId !== null && rec.agentId !== identity.agentId) {
    return { ok: false, reason: 'Tab is leased to another agent. Ask that agent to finish or take over in the UI first.' };
  }
  return { ok: true };
}

export function verifyPostApprovalExecution(args: {
  identity: { agentId: string; projectId: string };
  tabAfter: TabLeaseSnapshot | null;
  beforeUrl: string;
  approvedScope: string;
  beforeDesc: BrowserElementDescriptor;
  afterDesc: BrowserElementDescriptor | null;
  emergencyStopped: boolean;
}): { ok: boolean; reason?: string } {
  if (args.emergencyStopped) return { ok: false, reason: 'Emergency stop is active; browser action aborted after approval.' };
  const own = checkAgentTabOwnership(args.identity, args.tabAfter);
  if (!own.ok) return { ok: false, reason: `Lease changed after approval: ${own.reason}` };
  const originNow = safeOrigin(args.tabAfter!.url);
  const originBefore = safeOrigin(args.beforeUrl);
  if (!originNow || originNow !== originBefore || normalizeApprovalUrl(args.approvedScope) !== normalizeApprovalUrl(args.beforeUrl)) {
    return { ok: false, reason: 'Approved scope does not match original page URL; action aborted.' };
  }
  if (normalizeApprovalUrl(args.tabAfter!.url) !== normalizeApprovalUrl(args.beforeUrl)) {
    return { ok: false, reason: 'Page URL (path or query) changed while waiting for approval; fresh approval required.' };
  }
  if (!args.afterDesc || !args.afterDesc.found) return { ok: false, reason: 'Target element no longer exists after approval.' };
  if (
    args.afterDesc.tag !== args.beforeDesc.tag ||
    args.afterDesc.formAction !== args.beforeDesc.formAction ||
    args.afterDesc.label !== args.beforeDesc.label ||
    Boolean(args.afterDesc.isPassword) ||
    (args.beforeDesc.inForm ?? false) !== (args.afterDesc.inForm ?? false) ||
    String(args.beforeDesc.formMethod ?? '') !== String(args.afterDesc.formMethod ?? '') ||
    String(args.beforeDesc.formTarget ?? '') !== String(args.afterDesc.formTarget ?? '') ||
    String(args.beforeDesc.formaction ?? '') !== String(args.afterDesc.formaction ?? '')
  ) {
    return { ok: false, reason: 'Target element or form destination/method changed after approval; action aborted.' };
  }
  return { ok: true };
}

export function normalizeApprovalUrl(url: string): string {
  try {
    const u = new URL(url);
    u.hash = '';
    return u.toString();
  } catch {
    return url.split('#')[0];
  }
}

function safeOrigin(url: string): string {
  try {
    return new URL(url).origin;
  } catch {
    return url;
  }
}

const SENSITIVE_URL_QUERY_RE = /(?:token|secret|password|passwd|api[_-]?key|access[_-]?key|auth|session|credential|private[_-]?key|code|sig|signature|jwt)/i;

/** Strips URL fragment and redacts sensitive query values for notifications, history and persisted display strings. */
export function sanitizeUrlForStorage(rawUrl: string): string {
  try {
    const u = new URL(rawUrl);
    u.hash = '';
    const keys = [...new Set([...u.searchParams.keys()])];
    for (const k of keys) {
      if (SENSITIVE_URL_QUERY_RE.test(k)) u.searchParams.set(k, 'redacted');
    }
    return u.toString();
  } catch {
    return String(rawUrl || '').split('#')[0];
  }
}

export type BrowserSubmitOutcomeCode =
  | 'SUBMISSION_REQUESTED'
  | 'BLOCKED_DESCRIPTOR_CHANGED'
  | 'BLOCKED_NO_FORM'
  | 'BLOCKED_TOKEN_INVALID'
  | 'SUBMIT_NOT_DISPATCHED'
  | 'SUBMIT_PREVENTED'
  | 'UNKNOWN_OUTCOME';

export function presentBrowserSubmitOutcome(result: { code: BrowserSubmitOutcomeCode; navigated?: boolean }): { text: string; isError: boolean } {
  switch (result.code) {
    case 'SUBMISSION_REQUESTED':
      return {
        text: `Text entered and form submission requested${result.navigated ? ' (page navigation started)' : ''} with user approval; remote server outcome was not verified locally.`,
        isError: false,
      };
    case 'SUBMIT_PREVENTED':
      return { text: 'Text was entered, but form submission was cancelled by the page (submit handler called preventDefault); form was not submitted.', isError: true };
    case 'SUBMIT_NOT_DISPATCHED':
      return { text: 'Text was entered, but no form submission was dispatched (form validation or page gating prevented the submit event); form was not submitted.', isError: true };
    case 'BLOCKED_NO_FORM':
      return { text: 'Text was entered, but submission was not requested because the field has no associated form (input-only outcome; nothing submitted).', isError: true };
    case 'BLOCKED_DESCRIPTOR_CHANGED':
      return { text: 'Text was entered, but form submission was blocked because form action, method or target changed before submit; no submission was requested.', isError: true };
    case 'BLOCKED_TOKEN_INVALID':
      return { text: 'Text may have been entered, but submission was blocked because the bound element or page context changed; no submission was confirmed.', isError: true };
    case 'UNKNOWN_OUTCOME':
      return { text: 'Form submission outcome is unknown because page context changed during submission; check page/server state before retrying to avoid duplicate submission.', isError: true };
  }
}
