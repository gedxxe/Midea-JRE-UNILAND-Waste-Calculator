import { formatBlankReadingTemplate } from '../raw-export.js';
import { t } from '../i18n/index.js';
import { $ } from './dom.js';
import { createLazyGlassSurface, createDialogMotion } from './dialog-motion.js';

export function initRawTemplate({
  getPlant,
  toast,
  getConfig,
  getPublicConfig,
  isSignedIn,
  configReady = () => true,
  loadConfig,
}) {
  const dialog = $('raw-template-dialog');
  const motion = createDialogMotion(dialog, { enter: () => createLazyGlassSurface(dialog) });
  const factory = $('raw-template-plant');
  const preview = $('raw-template-preview');
  let request = 0;
  const status = document.createElement('p');
  status.setAttribute('role', 'status');
  status.hidden = true;
  preview.before(status);
  const render = () => {
    const ticket = ++request;
    const plant = factory.value;
    const shift = $('raw-template-kind').value !== 'daily';
    const signedIn = isSignedIn?.() === true;
    status.hidden = true;
    if (signedIn && !configReady() && loadConfig) {
      // Never show the built-in layout to a signed-in user while the published catalog loads.
      preview.value = '';
      status.textContent = t('meterConfigCatalogLoading');
      status.hidden = false;
      void loadConfig().then(() => {
        if (ticket === request && isSignedIn?.() && configReady()) render();
      });
      return;
    }
    preview.value = formatBlankReadingTemplate(
      plant,
      shift,
      signedIn ? getConfig?.(plant) : undefined,
      { includeNotes: signedIn },
    );
    if (!signedIn && getPublicConfig)
      void getPublicConfig(plant)
        .then((projection) => {
          if (projection && ticket === request && !isSignedIn?.())
            preview.value = formatBlankReadingTemplate(plant, shift, undefined, { projection });
        })
        .catch(() => {
          if (ticket !== request || isSignedIn?.()) return;
          status.textContent = t('meterConfigPublicFallback');
          status.hidden = false;
        });
    preview.scrollTop = 0;
  };
  for (const button of document.querySelectorAll('[data-open-raw-template]')) {
    button.addEventListener('click', () => {
      factory.value = getPlant();
      render();
      motion.open();
    });
  }
  factory.addEventListener('change', render);
  $('raw-template-kind').addEventListener('change', render);
  $('copy-raw-template').addEventListener('click', async () => {
    const text = preview.value;
    try {
      await navigator.clipboard.writeText(text);
      if (dialog.open && preview.value === text) toast(t('copied'));
    } catch {
      if (!dialog.open || preview.value !== text) return;
      preview.focus();
      preview.select();
      toast(t('clipboard'));
    }
  });
  $('download-raw-template').addEventListener('click', () => {
    const url = URL.createObjectURL(
      new Blob([preview.value], { type: 'text/plain;charset=utf-8' }),
    );
    const link = document.createElement('a');
    link.href = url;
    link.download = `${factory.value.toLowerCase()}${$('raw-template-kind').value !== 'daily' ? '-' + $('raw-template-kind').value : ''}-blank-readings.txt`;
    document.body.append(link);
    link.click();
    link.remove();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  });
  return {
    reset() {
      request++;
      dialog.close();
      preview.value = '';
      status.hidden = true;
    },
  };
}
