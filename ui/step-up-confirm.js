import { t } from '../i18n/index.js';
import { node } from './dom.js';
import { panelIcon } from './panel-icons.js';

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

// questionKey/submitKey reuse the dialog for other step-up actions. typedConfirm adds a field
// that must equal typedConfirm.expected exactly before the submit button is enabled.
export function confirmMeterConfigChange({
  title,
  summaryLines,
  warning,
  questionKey = 'meterConfigConfirmQuestion',
  submitKey = 'meterConfigSubmitChange',
  typedConfirm,
}) {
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
  const warningHeading = node('h3');
  warningHeading.append(panelIcon('triangle-alert'), translatedNode('span', 'meterConfigWarning'));
  notice.append(warningHeading, translatedNode('p', questionKey));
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
  let typed = null;
  const typedLabel = node('label');
  if (typedConfirm) {
    typed = node('input');
    typed.type = 'text';
    typed.autocomplete = 'off';
    typed.spellcheck = false;
    typed.required = true;
    typedLabel.append(translatedNode('span', typedConfirm.labelKey), typed);
  }
  const first = typed ?? password;
  const cancel = translatedNode('button', 'meterConfigCancelChange', 'button secondary');
  cancel.type = 'button';
  const submit = translatedNode(
    'button',
    submitKey,
    typedConfirm ? 'button primary danger' : 'button primary',
  );
  submit.type = 'submit';
  submit.disabled = true;
  const actions = node('div', undefined, 'meter-config-confirm-actions');
  actions.append(cancel, submit);
  if (typed) form.append(typedLabel);
  form.append(label, actions);
  dialog.append(heading, notice, summary, form);

  return new Promise((resolve) => {
    let settled = false;
    function finish(result) {
      if (settled) return;
      settled = true;
      password.value = '';
      if (typed) typed.value = '';
      dialog.close();
      dialog.remove();
      if (opener?.isConnected) opener.focus({ preventScroll: true });
      resolve(result);
    }
    const dismiss = () => finish(null);
    const ready = () => !!password.value && (!typed || typed.value === typedConfirm.expected);
    const update = () => {
      submit.disabled = !ready();
    };
    password.addEventListener('input', update);
    typed?.addEventListener('input', update);
    form.addEventListener('submit', (event) => {
      event.preventDefault();
      if (ready())
        finish(
          typed ? { password: password.value, typed: typed.value } : { password: password.value },
        );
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
      if (event.shiftKey && document.activeElement === first) {
        event.preventDefault();
        last.focus();
      } else if (!event.shiftKey && document.activeElement === last) {
        event.preventDefault();
        first.focus();
      }
    });
    document.body.append(dialog);
    dialog.showModal();
    first.focus();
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
