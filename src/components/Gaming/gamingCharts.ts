import type { EChartsOption } from "echarts";

// The dashboards' main graph: Dialled, Connected and Clean calls per date, absolute counts only.
// Three distinct, colour-blind-safe hues (blue, green, amber) so the lines can be told apart at a glance;
// each line is also named directly at its right-hand end. The heat-map below uses a blue ramp for magnitude.

export const INK = "#1f2937";
export const MUTED = "#6b7280";
export const GRID = "#e5e7eb";
export const RAMP = ["#eef3fb", "#c4d8f2", "#7fa9e0", "#2f6fc4", "#17468a"];
export const SERIES = { dialled: "#2a78d6", connected: "#1baf7a", clean: "#eda100" } as const;

const TEXT = { fontFamily: 'system-ui, -apple-system, "Segoe UI", sans-serif', color: MUTED };
const num = (n: number) => n.toLocaleString("en-IN");

export interface DayPoint { label: string; calls: number; connected: number; clean: number }

export type LineVariant = "line" | "area";

/** The measures are nested, so the area version overlaps the fills (translucent) rather than stacking them. */
export function callsLineOption(points: DayPoint[], variant: LineVariant = "line"): EChartsOption {
  // Large markers; a different shape per line so they stay distinguishable without colour.
  const line = (name: string, key: "calls" | "connected" | "clean", color: string, symbol: string, size: number) => ({
    name, type: "line" as const, data: points.map((p) => p[key]), color,
    symbol, symbolSize: size, lineStyle: { width: 4 }, itemStyle: { borderColor: "#fff", borderWidth: 3 },
    ...(variant === "area" ? { areaStyle: { color, opacity: 0.2 } } : {}),
    endLabel: { show: true, formatter: `${name}`, color: INK, fontSize: 12, fontWeight: 600 },
    labelLayout: { moveOverlap: "shiftY" },
  });
  return {
    animation: false,
    textStyle: TEXT,
    tooltip: {
      trigger: "axis", axisPointer: { type: "line", lineStyle: { color: "#9ca3af" } },
      backgroundColor: "#fff", borderWidth: 0, padding: [8, 12], textStyle: { color: INK, fontSize: 12 },
      extraCssText: "box-shadow: 0 4px 20px rgba(0,0,0,.12); border-radius: 10px;",
      formatter: (ps: unknown) => {
        const i = (ps as { dataIndex: number }[])[0].dataIndex;
        const p = points[i];
        const row = (c: string, n: string, v: number) => `<div style="display:flex;justify-content:space-between;gap:20px"><span><span style="display:inline-block;width:8px;height:8px;border-radius:50%;background:${c};margin-right:6px"></span>${n}</span><b>${num(v)}</b></div>`;
        return `<div style="font-weight:600;margin-bottom:6px">${p.label}</div>${row(SERIES.dialled, "Calls", p.calls)}`;
      },
    },
    grid: { left: 8, right: 84, top: 16, bottom: 8, containLabel: true },
    xAxis: { type: "category", data: points.map((p) => p.label), boundaryGap: false, axisLine: { lineStyle: { color: GRID } }, axisTick: { show: false }, axisLabel: { color: MUTED, fontSize: 11 } },
    yAxis: { type: "value", min: 0, axisLine: { show: false }, axisTick: { show: false }, axisLabel: { color: MUTED, fontSize: 11 }, splitLine: { lineStyle: { color: GRID } } },
    series: [line("Calls", "calls", SERIES.dialled, "circle", 16)],
  } as EChartsOption;
}

export interface DateHourRow { label: string; total: number; counts: number[] }

export function dateHourHeatmapOption(rows: DateHourRow[], hours: number[], measure: string): EChartsOption {
  const display = rows.slice().reverse(); // newest date first; the y axis is inverted so it is drawn at the top
  const max = Math.max(1, ...rows.flatMap((r) => r.counts));
  // white numbers on the dark half of the ramp, dark numbers on the light half
  const data = display.flatMap((r, y) => r.counts.map((v, x) => ({ value: [x, y, v], label: { color: v / max > 0.5 ? "#ffffff" : INK } })));
  return {
    animation: false,
    textStyle: TEXT,
    tooltip: {
      backgroundColor: "#fff", borderWidth: 0, padding: [8, 12], textStyle: { color: INK, fontSize: 12 },
      extraCssText: "box-shadow: 0 4px 20px rgba(0,0,0,.12); border-radius: 10px;",
      formatter: (p: unknown) => {
        const d = p as { value: number[] };
        const row = display[d.value[1]];
        return `<div style="font-weight:600;margin-bottom:4px">${row.label}, ${hours[d.value[0]]}:00 to ${hours[d.value[0]] + 1}:00</div><b>${num(d.value[2])}</b> ${measure.toLowerCase()}<div style="color:${MUTED};margin-top:2px">${num(row.total)} on that day</div>`;
      },
    },
    grid: { left: 4, right: 12, top: 30, bottom: 4, containLabel: true },
    xAxis: { type: "category", position: "top", data: hours.map((h) => `${h}:00`), axisLabel: { fontSize: 11, color: MUTED }, axisLine: { show: false }, axisTick: { show: false } },
    yAxis: { type: "category", inverse: true, data: display.map((r) => `${r.label}  ·  ${num(r.total)}`), axisLabel: { fontSize: 11, color: INK }, axisLine: { show: false }, axisTick: { show: false } },
    visualMap: { show: false, min: 0, max, inRange: { color: RAMP } },
    series: [{
      type: "heatmap", data,
      itemStyle: { borderColor: "#fff", borderWidth: 2, borderRadius: 3 },
      label: { show: true, fontSize: 10, formatter: (p: unknown) => { const v = (p as { value: number[] }).value[2]; return v ? String(v) : ""; } },
    }],
  } as EChartsOption;
}

/** The simple dashboards' one chart: a single series of thin bars, with the exact figure on hover. */
export interface VolumePoint {
  label: string; calls: number; connected: number; registered: number; activated: number; talk: number; clean: number; cleanSecs: number;
}

const talkText = (secs: number) => {
  if (!secs) return "0s";
  const h = Math.floor(secs / 3600), m = Math.floor((secs % 3600) / 60), s = secs % 60;
  return h ? `${h}h ${String(m).padStart(2, "0")}m ${String(s).padStart(2, "0")}s` : m ? `${m}m ${String(s).padStart(2, "0")}s` : `${s}s`;
};
const mins = (secs: number) => Math.round((secs / 60) * 10) / 10;

/** Calls, connected, registered, activated and clean calls as bars; talk time and clean time (minutes) as lines. */
export function volumeOption(points: VolumePoint[]): EChartsOption {
  const bar = (name: string, key: "calls" | "connected" | "registered" | "activated" | "clean", color: string) => ({
    name, type: "bar", data: points.map((p) => p[key]), color, barMaxWidth: 14, itemStyle: { borderRadius: [3, 3, 0, 0] },
  });
  const line = (name: string, key: "talk" | "cleanSecs", color: string, symbol: string) => ({
    name, type: "line", yAxisIndex: 1, data: points.map((p) => mins(p[key])), color, symbol, symbolSize: 7, lineStyle: { width: 2 },
  });
  return {
    animation: false,
    textStyle: TEXT,
    legend: { top: 0, left: 0, itemWidth: 12, itemHeight: 8, textStyle: { color: MUTED, fontSize: 11 } },
    tooltip: {
      trigger: "axis", axisPointer: { type: "shadow" }, backgroundColor: "#fff", borderWidth: 0, padding: [8, 12], textStyle: { color: INK, fontSize: 12 },
      extraCssText: "box-shadow: 0 4px 20px rgba(0,0,0,.12); border-radius: 10px;",
      formatter: (ps: unknown) => {
        const p = points[(ps as { dataIndex: number }[])[0].dataIndex];
        const row = (k: string, v: string) => `<div style="display:flex;justify-content:space-between;gap:16px"><span>${k}</span><b>${v}</b></div>`;
        return `<div style="font-weight:600;margin-bottom:4px">${p.label}</div>` +
          row("Calls", num(p.calls)) + row("Connected", num(p.connected)) + row("Registered", num(p.registered)) +
          row("Activated", num(p.activated)) + row("Talk time", talkText(p.talk)) + row("Clean calls", num(p.clean)) +
          row("Clean time", talkText(p.cleanSecs));
      },
    },
    grid: { left: 8, right: 8, top: 36, bottom: 8, containLabel: true },
    xAxis: { type: "category", data: points.map((p) => p.label), axisLine: { lineStyle: { color: GRID } }, axisTick: { show: false }, axisLabel: { color: MUTED, fontSize: 11, hideOverlap: true } },
    yAxis: [
      { type: "value", name: "Calls", nameTextStyle: { color: MUTED, fontSize: 10 }, min: 0, minInterval: 1, axisLine: { show: false }, axisTick: { show: false }, axisLabel: { color: MUTED, fontSize: 11 }, splitLine: { lineStyle: { color: GRID } } },
      { type: "value", name: "Minutes", nameTextStyle: { color: MUTED, fontSize: 10 }, min: 0, axisLine: { show: false }, axisTick: { show: false }, axisLabel: { color: MUTED, fontSize: 11 }, splitLine: { show: false } },
    ],
    series: [
      bar("Calls", "calls", SERIES.dialled),
      bar("Connected", "connected", SERIES.connected),
      bar("Registered", "registered", "#7c5cd6"),
      bar("Activated", "activated", "#d6457a"),
      bar("Clean calls", "clean", SERIES.clean),
      line("Talk time", "talk", "#0f6e8c", "circle"),
      line("Clean time", "cleanSecs", "#b36b00", "diamond"),
    ],
  } as EChartsOption;
}
