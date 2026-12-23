import { graphMetrics, defaultGraphs, departmentTitle, validGraph } from './graph-schema.js';
import { translatedGraphMetric, departmentLabels, presetTitles } from './i18n/graphs.js';
import { formatNumber } from './numbers.js';
import { isWorkingHours, isNightShift } from './reading-period.js';

// Shape-preserving cubic segments. The curve joins observations, not estimated readings.
export function smoothPath(points) {
  if (!points.length) return '';
  const start = 'M' + points[0].join(' ');
  if (points.length < 3)
    return (
      start +
      points
        .slice(1)
        .map((p) => 'L' + p.join(' '))
        .join(' ')
    );
  const slopes = points.slice(1).map((p, i) => (p[1] - points[i][1]) / (p[0] - points[i][0]));
  const tangents = points.map((_, i) => {
    if (!i) return slopes[0];
    if (i === points.length - 1) return slopes[i - 1];
    const a = slopes[i - 1],
      b = slopes[i];
    return a * b <= 0 ? 0 : (2 * a * b) / (a + b);
  });
  slopes.forEach((slope, i) => {
    if (!slope) tangents[i] = tangents[i + 1] = 0;
    else {
      const a = tangents[i] / slope,
        b = tangents[i + 1] / slope;
      const length = Math.hypot(a, b);
      if (length > 3) {
        tangents[i] = (3 * a * slope) / length;
        tangents[i + 1] = (3 * b * slope) / length;
      }
    }
  });
  return (
    start +
    points
      .slice(1)
      .map((point, i) => {
        const previous = points[i],
          dx = (point[0] - previous[0]) / 3;
        return (
          'C' +
          [
            previous[0] + dx,
            previous[1] + tangents[i] * dx,
            point[0] - dx,
            point[1] - tangents[i + 1] * dx,
            ...point,
          ].join(' ')
        );
      })
      .join(' ')
  );
}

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
