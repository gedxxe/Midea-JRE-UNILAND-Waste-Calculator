import { t } from '../i18n/index.js';
import { node } from './dom.js';

export function cancelMeterConfigConfirmation() {
  document
    .getElementById('meter-config-confirm')
    ?.dispatchEvent(new Event('cancel', { cancelable: true }));
}

function translatedNode(tag, key, className) {
  const element = node(tag, t(key), className);
  element.dataset.i18n = key;
  return element;
}

export function confirmMeterConfigChange({ title, summaryLines, warning }) {
  cancelMeterConfigConfirmation();
  const opener = document.activeElement;
  const dialog = node('dialog');
  dialog.id = 'meter-config-confirm';
  dialog.setAttribute('aria-modal', 'true');
  dialog.setAttribute('aria-labelledby', 'meter-config-confirm-title');
  dialog.setAttribute('aria-describedby', 'meter-config-confirm-warning');
  const heading = node('h2', title);
  heading.id = 'meter-config-confirm-title';
  const notice = node('div', undefined, 'meter-config-confirm-warning');
  notice.id = 'meter-config-confirm-warning';
  const icon = node('span', '⚠');
  icon.setAttribute('aria-hidden', 'true');
  const warningHeading = node('h3');
  warningHeading.append(icon, translatedNode('span', 'meterConfigWarning'));
  notice.append(warningHeading, translatedNode('p', 'meterConfigConfirmQuestion'));
  if (warning) notice.append(node('p', warning));
  const summary = node('ul');
  summary.append(...summaryLines.map((line) => node('li', line)));
  summary.hidden = summaryLines.length === 0;

  const form = node('form');
  form.method = 'dialog';
  const password = node('input');
  password.type = 'password';
  password.autocomplete = 'current-password';
  password.required = true;
  password.autofocus = true;
  const label = node('label');
  label.append(translatedNode('span', 'currentPassword'), password);
  const cancel = translatedNode('button', 'meterConfigCancelChange', 'button secondary');
  cancel.type = 'button';
  const submit = translatedNode('button', 'meterConfigSubmitChange', 'button primary');
  submit.type = 'submit';
  submit.disabled = true;
  const actions = node('div', undefined, 'meter-config-confirm-actions');
  actions.append(cancel, submit);
  form.append(label, actions);
  dialog.append(heading, notice, summary, form);

  return new Promise((resolve) => {
    let settled = false;
    function finish(result) {
      if (settled) return;
      settled = true;
      password.value = '';
      dialog.close();
      dialog.remove();
      if (opener?.isConnected) opener.focus({ preventScroll: true });
      resolve(result);
    }
    const dismiss = () => finish(null);
    password.addEventListener('input', () => {
      submit.disabled = !password.value;
    });
    form.addEventListener('submit', (event) => {
      event.preventDefault();
      if (password.value) finish({ password: password.value });
    });
    cancel.addEventListener('click', dismiss);
    dialog.addEventListener('cancel', (event) => {
      event.preventDefault();
      dismiss();
    });
    dialog.addEventListener('close', dismiss);
    dialog.addEventListener('keydown', (event) => {
      if (event.key !== 'Tab') return;
      const last = submit.disabled ? cancel : submit;
      if (event.shiftKey && document.activeElement === password) {
        event.preventDefault();
        last.focus();
      } else if (!event.shiftKey && document.activeElement === last) {
        event.preventDefault();
        password.focus();
      }
    });
    document.body.append(dialog);
    dialog.showModal();
    password.focus();
  });
}

export function showStepUpError(code) {
  switch (code) {
    case 'METER_CONFIG_STEP_UP_FAILED':
      return t('meterConfigStepUpFailed');
    case 'METER_CONFIG_STEP_UP_LOCKED':
      return t('meterConfigStepUpLocked');
    case 'METER_CONFIG_FORBIDDEN':
      return t('meterConfigForbidden');
    default:
      return null;
  }
}
