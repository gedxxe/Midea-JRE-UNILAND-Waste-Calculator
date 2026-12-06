import { graphMetrics, defaultGraphs, departmentTitle, validGraph } from './graph-schema.js';
import { translatedGraphMetric, departmentLabels, presetTitles } from './i18n/graph-labels.js';
import { formatNumber } from './numbers.js';
import { isWorkingHours, isNightShift } from './reading-period.js';

const index = (language) => ({ en: 0, 'zh-CN': 1, id: 2 })[language] ?? 0;
export function graphValueLabel(record, key) {
  const value = record?.values?.[key];
  return Number.isFinite(value)
    ? (record.stockIncrease?.includes(key) ? '+' : '') + formatNumber(value, 8)
    : '-';
}
export const graphTitleField = (language) => ['titleEn', 'titleZh', 'titleId'][index(language)];
export const metricLabel = (metric, language) => translatedGraphMetric(metric, index(language));
export const departmentLabel = (department, language) =>
  departmentLabels[department]?.[index(language)] ?? department;

export function graphDepartment(plant, config, meterConfig) {
  const metrics = graphMetrics(plant, meterConfig);
  const departments = new Set(
    config.series.map((key) => metrics.find((m) => m.key === key)?.department).filter(Boolean),
  );
  return departments.size === 1 ? [...departments][0] : 'other';
}

// Upgrade a browser layout copy. Never write into a saved report or legacy layout key.
export function upgradeGraph(plant, input, meterConfig) {
  const config = validGraph(plant, input, meterConfig);
  if (!config) return null;
  const department = graphDepartment(plant, config, meterConfig);
  const presets = defaultGraphs(plant, meterConfig);
  const preset = presets.findIndex((item) => item.series.join(',') === config.series.join(','));
  const names = preset >= 0 ? presetTitles[plant][preset] : departmentLabels[department];
  const short = (i) => plant + ' · ' + names[i];
  for (const [i, field] of ['titleEn', 'titleZh'].entries()) {
    const legacyTitles = Object.keys(departmentLabels)
      .filter((key) => key !== 'all')
      .map((key) => departmentTitle(plant, key)[i] + (i ? '用电量' : ' electrical consumption'));
    legacyTitles.push(plant + (i ? '工厂用电量' : ' electrical consumption'));
    if (legacyTitles.includes(config[field])) config[field] = short(i);
  }
  config.titleId ??= short(2);
  return config;
}

export function graphPeriodLabel(record, language) {
  const i = index(language);
  return isWorkingHours(record)
    ? record.startDate +
        ' ' +
        record.startTime +
        ' → ' +
        (isNightShift(record) ? record.readingEndDate + ' ' : '') +
        record.endTime +
        ' WIB (' +
        formatNumber(record.minutes / 60) +
        [' hours)', ' 小时)', ' jam)'][i]
    : record.startDate +
        ' 08:00 → ' +
        record.endDate +
        ' 08:00 (' +
        record.days +
        (i === 0 ? (record.days === 1 ? ' day)' : ' days)') : ['', ' 天)', ' hari)'][i]);
}
export function graphSourceLabel(record, translate) {
  if (record.derived) return translate('graphRecordedReadings');
  if (record.source === 'excel') return translate('graphImported');
  if (record.autosaved)
    return (
      translate('graphAutosave', { revision: record.revision }) +
      (record.complete === false ? ' · ' + translate('historyIncomplete') : '')
    );
  return translate('graphRevision') + ' ' + record.revision;
}

export function graphRecordStatus(record, translate) {
  if (record.dailyCoverage) return translate('graphDailyCoverage');
  if (record.overlap) return translate('graphExcluded');
  if (record.superseded) return translate('graphReplaced');
  if (record.noValues) return translate('graphEmptyWorking');
  if (record.autosaved && record.complete === false) return translate('graphPartialValues');
  return '';
}
