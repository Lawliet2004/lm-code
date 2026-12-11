// Lazy-loaded Apache ECharts renderer using modular echarts/core imports
// for minimal bundle weight, full interactivity (tooltips, legend filtering,
// chart-type switching, data inspection table), explicit synthetic/grounded
// provenance labeling, and CSV + PNG export.

import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Download, Table as TableIcon } from 'lucide-react';
import type { ChartArtifact } from '../artifacts/schema';
import { chartToCsv, saveExportDataUrl, saveExportText } from '../artifacts/export';
import { useKnowledgeTheme, type KnowledgePalette } from '../theme';

type EChartsInstance = import('echarts/core').ECharts;

let echartsPromise: Promise<typeof import('echarts/core')> | null = null;

function loadECharts() {
  echartsPromise ??= Promise.all([
    import('echarts/core'),
    import('echarts/charts'),
    import('echarts/components'),
    import('echarts/renderers'),
  ]).then(([core, charts, components, renderers]) => {
    core.use([
      charts.BarChart,
      charts.LineChart,
      charts.PieChart,
      charts.ScatterChart,
      charts.RadarChart,
      charts.HeatmapChart,
      charts.TreemapChart,
      charts.BoxplotChart,
      components.TitleComponent,
      components.TooltipComponent,
      components.LegendComponent,
      components.GridComponent,
      components.DataZoomComponent,
      components.VisualMapComponent,
      renderers.CanvasRenderer,
    ]);
    return core;
  });
  return echartsPromise;
}

function buildOption(
  artifact: ChartArtifact,
  activeType: ChartArtifact['chartType'],
  palette: KnowledgePalette,
): Record<string, unknown> {
  const baseText = { color: palette.text, fontFamily: palette.fontSans };
  const axisLabel = { color: palette.secondary, fontFamily: palette.fontSans, fontSize: 11 };
  const axisLine = { lineStyle: { color: palette.borderStrong } };
  const splitLine = { lineStyle: { color: palette.border, type: 'dashed' } };

  const hasLegend = artifact.series.length > 1 || activeType === 'pie' || activeType === 'doughnut';
  const common = {
    backgroundColor: 'transparent',
    color: palette.series,
    textStyle: baseText,
    tooltip: {
      trigger:
        activeType === 'pie' ||
        activeType === 'doughnut' ||
        activeType === 'scatter' ||
        activeType === 'bubble' ||
        activeType === 'treemap' ||
        activeType === 'heatmap'
          ? 'item'
          : 'axis',
      confine: true,
      backgroundColor: palette.elevated,
      borderColor: palette.borderStrong,
      textStyle: { color: palette.text, fontSize: 12 },
    },
    legend: hasLegend
      ? {
          type: 'scroll',
          bottom: 4,
          itemWidth: 12,
          itemHeight: 8,
          pageIconColor: palette.accent,
          pageTextStyle: { color: palette.secondary, fontSize: 11 },
          textStyle: { color: palette.secondary, fontSize: 11 },
        }
      : undefined,
  };

  if (activeType === 'pie' || activeType === 'doughnut') {
    const first = artifact.series[0];
    const pieData = first.data.map((d, i) => {
      if (typeof d === 'number') {
        return { name: artifact.categories?.[i] ?? `Item ${i + 1}`, value: Math.max(0, d) };
      }
      if (d && typeof d === 'object' && !Array.isArray(d)) {
        return { name: d.name, value: Array.isArray(d.value) ? d.value[0] : d.value };
      }
      return { name: artifact.categories?.[i] ?? `Item ${i + 1}`, value: 0 };
    });
    return {
      ...common,
      series: [
        {
          name: first.name,
          type: 'pie',
          radius: activeType === 'doughnut' ? ['38%', '62%'] : '60%',
          center: ['50%', hasLegend ? '43%' : '48%'],
          avoidLabelOverlap: true,
          itemStyle: { borderRadius: 6, borderColor: palette.surface, borderWidth: 2 },
          label: { color: palette.text, fontSize: 11, formatter: '{b}: {d}%', overflow: 'truncate' },
          data: pieData,
        },
      ],
    };
  }

  if (activeType === 'radar') {
    const indicators =
      artifact.radarIndicators ??
      (artifact.categories ?? []).map((name, idx) => {
        const maxVal = Math.max(
          10,
          ...artifact.series.map((s) => {
            const v = s.data[idx];
            return typeof v === 'number' ? v : 0;
          }),
        );
        return { name, max: Math.ceil(maxVal * 1.15) };
      });
    return {
      ...common,
      radar: {
        center: ['50%', hasLegend ? '45%' : '50%'],
        radius: '58%',
        indicator: indicators.length ? indicators : [{ name: 'Metric', max: 100 }],
        axisName: { color: palette.secondary, fontSize: 11 },
        splitArea: { areaStyle: { color: [palette.surface, palette.elevated] } },
        splitLine,
        axisLine,
      },
      series: [
        {
          type: 'radar',
          data: artifact.series.map((s) => ({
            name: s.name,
            value: s.data.map((d) => (typeof d === 'number' ? d : 0)),
          })),
        },
      ],
    };
  }

  if (activeType === 'treemap') {
    const first = artifact.series[0];
    const nodes = first.data.map((d, i) => {
      if (d && typeof d === 'object' && !Array.isArray(d)) {
        return d;
      }
      return { name: artifact.categories?.[i] ?? `Group ${i + 1}`, value: typeof d === 'number' ? d : 0 };
    });
    return {
      ...common,
      series: [
        {
          name: first.name,
          type: 'treemap',
          roam: false,
          nodeClick: false,
          breadcrumb: { show: false },
          label: { color: palette.dark ? palette.background : palette.elevated, fontSize: 11 },
          itemStyle: { borderColor: palette.surface, borderWidth: 2 },
          data: nodes,
        },
      ],
    };
  }

  if (activeType === 'heatmap') {
    const points = artifact.series[0].data
      .map((d) => (Array.isArray(d) ? d : null))
      .filter((d): d is number[] => Boolean(d && d.length >= 3));
    const vals = points.map((p) => p[2]);
    const min = vals.length ? Math.min(...vals) : 0;
    const max = vals.length ? Math.max(...vals) : 10;
    const span = max === min ? 1 : max - min;
    const styledPoints = points.map((p) => {
      const ratio = (p[2] - min) / span;
      const highFill = ratio > 0.52;
      const labelColor = palette.dark
        ? highFill
          ? palette.background
          : palette.text
        : highFill
          ? '#fcfcf8'
          : '#1b2820';
      return {
        value: p,
        label: { color: labelColor, fontWeight: 500, fontSize: 11 },
      };
    });
    return {
      ...common,
      legend: undefined,
      grid: { left: 16, right: 20, top: 20, bottom: 72, containLabel: true },
      xAxis: { type: 'category', data: artifact.categories ?? [], axisLabel: { ...axisLabel, margin: 10 }, axisLine },
      yAxis: { type: 'category', data: artifact.heatmapYLabels ?? [], axisLabel: { ...axisLabel, margin: 10 }, axisLine },
      visualMap: {
        min,
        max: max === min ? min + 1 : max,
        calculable: false,
        itemWidth: 12,
        itemHeight: 110,
        orient: 'horizontal',
        left: 'center',
        bottom: 6,
        textStyle: { color: palette.secondary, fontSize: 11 },
        inRange: { color: [palette.accentSoft, palette.accent] },
      },
      series: [
        {
          name: artifact.series[0].name,
          type: 'heatmap',
          data: styledPoints,
          itemStyle: { borderColor: palette.surface, borderWidth: 1.5, borderRadius: 3 },
          label: { show: points.length <= 49 },
        },
      ],
    };
  }

  if (activeType === 'scatter' || activeType === 'bubble') {
    const bottomPad = hasLegend ? (artifact.xLabel ? 76 : 56) : artifact.xLabel ? 50 : 32;
    return {
      ...common,
      grid: { left: 16, right: 22, top: 28, bottom: bottomPad, containLabel: true },
      xAxis: {
        type: 'value',
        name: artifact.xLabel,
        nameLocation: 'middle',
        nameGap: 26,
        nameTextStyle: { color: palette.secondary, fontSize: 11 },
        axisLabel,
        axisLine,
        splitLine,
      },
      yAxis: {
        type: 'value',
        name: artifact.yLabel,
        nameTextStyle: { color: palette.secondary, fontSize: 11, padding: [0, 0, 4, 0] },
        axisLabel,
        axisLine,
        splitLine,
      },
      series: artifact.series.map((s) => ({
        name: s.name,
        type: 'scatter',
        symbolSize:
          activeType === 'bubble'
            ? (val: unknown) => {
                const sz = Array.isArray(val) && typeof val[2] === 'number' ? val[2] : 10;
                return Math.max(8, Math.min(44, Math.sqrt(Math.max(1, sz)) * 4));
              }
            : 10,
        data: s.data,
      })),
    };
  }

  if (activeType === 'boxplot') {
    return {
      ...common,
      grid: { left: 16, right: 20, top: 28, bottom: hasLegend ? 62 : 42, containLabel: true },
      xAxis: { type: 'category', data: artifact.categories ?? [], axisLabel, axisLine },
      yAxis: {
        type: 'value',
        name: artifact.yLabel,
        nameTextStyle: { color: palette.secondary, fontSize: 11, padding: [0, 0, 4, 0] },
        axisLabel,
        axisLine,
        splitLine,
      },
      series: artifact.series.map((s) => ({
        name: s.name,
        type: 'boxplot',
        data: s.data,
      })),
    };
  }

  // Standard Cartesian charts: bar, line, area, histogram.
  const categories =
    artifact.categories ??
    artifact.series[0].data.map((d, i) =>
      d && typeof d === 'object' && !Array.isArray(d) ? d.name : String(i + 1),
    );
  const echartSeriesType = activeType === 'line' || activeType === 'area' ? 'line' : 'bar';
  const typeOverridden = activeType !== artifact.chartType;
  const bottomPad = hasLegend ? (artifact.xLabel ? 76 : 56) : artifact.xLabel ? 50 : 32;

  return {
    ...common,
    grid: { left: 16, right: 22, top: 32, bottom: bottomPad, containLabel: true },
    xAxis: {
      type: 'category',
      name: artifact.xLabel,
      nameLocation: 'middle',
      nameGap: 26,
      nameTextStyle: { color: palette.secondary, fontSize: 11 },
      data: categories,
      axisLabel: { ...axisLabel, hideOverlap: true },
      axisLine,
    },
    yAxis: {
      type: 'value',
      name: artifact.yLabel,
      nameTextStyle: { color: palette.secondary, fontSize: 11, padding: [0, 0, 4, 0] },
      axisLabel,
      axisLine,
      splitLine,
    },
    series: artifact.series.map((s) => {
      const resolvedType = typeOverridden
        ? echartSeriesType
        : s.type === 'line' || s.type === 'area'
          ? 'line'
          : s.type === 'bar'
            ? 'bar'
            : echartSeriesType;
      return {
        name: s.name,
        type: resolvedType,
        smooth: activeType === 'line' || activeType === 'area' || s.type === 'area',
        areaStyle:
          activeType === 'area' || (!typeOverridden && s.type === 'area')
            ? { opacity: 0.22 }
            : undefined,
        stack: artifact.stacked && resolvedType === 'bar' ? 'total' : undefined,
        barCategoryGap: activeType === 'histogram' ? '4%' : '28%',
        itemStyle: resolvedType === 'bar' ? { borderRadius: [4, 4, 0, 0] } : undefined,
        data: s.data.map((d) =>
          d && typeof d === 'object' && !Array.isArray(d)
            ? Array.isArray(d.value)
              ? d.value[0]
              : d.value
            : d,
        ),
      };
    }),
  };
}

export interface EChartArtifactProps {
  artifact: ChartArtifact;
  expanded?: boolean;
}

export function EChartArtifact({ artifact, expanded = false }: EChartArtifactProps) {
  const palette = useKnowledgeTheme();
  const hostRef = useRef<HTMLDivElement>(null);
  const chartRef = useRef<EChartsInstance | null>(null);
  const [chartType, setChartType] = useState<ChartArtifact['chartType']>(artifact.chartType);
  const [showData, setShowData] = useState(false);
  const [status, setStatus] = useState('');
  const [loadError, setLoadError] = useState('');

  useEffect(() => {
    setChartType(artifact.chartType);
  }, [artifact.chartType, artifact.id]);

  const switchableTypes = useMemo<ChartArtifact['chartType'][]>(() => {
    if (['bar', 'line', 'area', 'histogram'].includes(artifact.chartType)) {
      return ['bar', 'line', 'area', ...(artifact.series.length === 1 ? (['pie', 'doughnut'] as const) : [])];
    }
    if (['pie', 'doughnut'].includes(artifact.chartType)) {
      return ['pie', 'doughnut', 'bar'];
    }
    return [artifact.chartType];
  }, [artifact.chartType, artifact.series.length]);

  const option = useMemo(
    () => buildOption(artifact, chartType, palette),
    [artifact, chartType, palette],
  );

  useEffect(() => {
    let disposed = false;
    const node = hostRef.current;
    if (!node) return;

    void loadECharts()
      .then((core) => {
        if (disposed || !hostRef.current) return;
        let instance = chartRef.current;
        if (!instance || instance.isDisposed()) {
          instance = core.init(hostRef.current, undefined, { renderer: 'canvas' });
          chartRef.current = instance;
        }
        instance.setOption(option, true);
        setLoadError('');
      })
      .catch((err) => {
        if (!disposed) {
          setLoadError(err instanceof Error ? err.message : 'Chart renderer unavailable.');
        }
      });

    const observer =
      typeof ResizeObserver !== 'undefined'
        ? new ResizeObserver(() => {
            chartRef.current?.resize();
          })
        : null;
    observer?.observe(node);

    return () => {
      disposed = true;
      observer?.disconnect();
    };
  }, [option]);

  useEffect(
    () => () => {
      chartRef.current?.dispose();
      chartRef.current = null;
    },
    [],
  );

  const handleCsv = useCallback(async () => {
    try {
      const csv = chartToCsv(artifact);
      const saved = await saveExportText(`${artifact.id}.csv`, csv, 'text/csv', 'csv');
      if (saved) setStatus('CSV exported.');
    } catch {
      setStatus('CSV export failed.');
    }
  }, [artifact]);

  const handlePng = useCallback(async () => {
    const inst = chartRef.current;
    if (!inst) return;
    try {
      const dataUrl = inst.getDataURL({
        type: 'png',
        pixelRatio: 2,
        backgroundColor: palette.surface,
      });
      await saveExportDataUrl(`${artifact.id}.png`, dataUrl);
      setStatus('PNG exported.');
    } catch {
      setStatus('PNG export unavailable in this environment.');
    }
  }, [artifact.id, palette.surface]);

  const tableRows = useMemo(() => {
    const maxLen = Math.max(
      artifact.categories?.length ?? 0,
      ...artifact.series.map((s) => s.data.length),
    );
    const cats =
      artifact.categories && artifact.categories.length >= maxLen
        ? artifact.categories
        : Array.from({ length: maxLen }, (_, i) => {
            const d = artifact.series[0]?.data[i];
            if (d && typeof d === 'object' && !Array.isArray(d)) return d.name;
            return artifact.categories?.[i] ?? `#${i + 1}`;
          });
    return cats.map((cat, idx) => ({
      category: cat,
      values: artifact.series.map((s) => {
        const v = s.data[idx];
        if (v === null || v === undefined) return '—';
        if (typeof v === 'number') return String(v);
        if (Array.isArray(v)) return `(${v.join(', ')})`;
        return Array.isArray(v.value) ? `(${v.value.join(', ')})` : String(v.value);
      }),
    }));
  }, [artifact]);

  return (
    <div className="kw-chart-wrap">
      <div className="kw-subtoolbar" role="toolbar" aria-label="Chart controls">
        <div className="kw-subtoolbar-group">
          <span
            className={`kw-badge ${artifact.dataOrigin === 'grounded' ? 'is-grounded' : 'is-demo'}`}
            title={
              artifact.dataOrigin === 'grounded'
                ? 'Values come from supplied or retrieved data.'
                : 'Illustrative synthetic data for conceptual explanation.'
            }
          >
            {artifact.dataOrigin === 'grounded' ? 'Grounded data' : 'Synthetic example data'}
          </span>
          {switchableTypes.length > 1 && (
            <label className="kw-inline-select">
              <span className="sr-only">Chart type</span>
              <select
                aria-label="Chart type"
                value={chartType}
                onChange={(e) => setChartType(e.target.value as ChartArtifact['chartType'])}
              >
                {switchableTypes.map((t) => (
                  <option key={t} value={t}>
                    {t.charAt(0).toUpperCase() + t.slice(1)}
                  </option>
                ))}
              </select>
            </label>
          )}
        </div>
        <div className="kw-subtoolbar-group">
          <button
            type="button"
            className="kw-mini-btn"
            aria-pressed={showData}
            onClick={() => setShowData((v) => !v)}
            title="Inspect data table"
          >
            <TableIcon size={12} />
            <span>{showData ? 'Hide data' : 'Data'}</span>
          </button>
          <button type="button" className="kw-mini-btn" onClick={() => void handleCsv()} title="Export CSV">
            <Download size={12} />
            <span>CSV</span>
          </button>
          <button type="button" className="kw-mini-btn" onClick={() => void handlePng()} title="Export PNG">
            <Download size={12} />
            <span>PNG</span>
          </button>
        </div>
      </div>

      {artifact.subtitle && <p className="kw-chart-subtitle">{artifact.subtitle}</p>}
      {artifact.dataNote && <p className="kw-status-note">{artifact.dataNote}</p>}

      {loadError ? (
        <div className="kw-engine-error" role="alert">
          <p>{loadError}</p>
        </div>
      ) : (
        <div
          ref={hostRef}
          className={`kw-echart-canvas ${expanded ? 'is-expanded' : ''}`}
          role="img"
          aria-label={`${chartType} chart: ${artifact.title}`}
        />
      )}

      {showData && (
        <div className="kw-data-table-wrap">
          <table className="kw-data-table">
            <thead>
              <tr>
                <th>{artifact.xLabel || 'Category'}</th>
                {artifact.series.map((s) => (
                  <th key={s.name}>{s.name}</th>
                ))}
              </tr>
            </thead>
            <tbody>
              {tableRows.map((row, idx) => (
                <tr key={idx}>
                  <td>{row.category}</td>
                  {row.values.map((val, j) => (
                    <td key={j}>{val}</td>
                  ))}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}

      {status && (
        <p className="kw-status-note" role="status">
          {status}
        </p>
      )}
    </div>
  );
}

export default EChartArtifact;
