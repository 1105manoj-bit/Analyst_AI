import { useState, useRef, useCallback } from "react";
import {
  LineChart, Line, BarChart, Bar, PieChart, Pie, Cell,
  AreaChart, Area, ScatterChart, Scatter, ZAxis,
  RadarChart, Radar, PolarGrid, PolarAngleAxis, PolarRadiusAxis,
  ComposedChart,
  XAxis, YAxis, CartesianGrid, Tooltip, Legend, ResponsiveContainer
} from "recharts";
import "./App.css";

const GROQ_API_KEY = process.env.REACT_APP_GROQ_API_KEY || "";
const COLORS = ["#00FFB2", "#FF6B6B", "#4ECDC4", "#FFE66D", "#A29BFE", "#FD79A8", "#74B9FF", "#55EFC4"];

// ─── Helpers ──────────────────────────────────────────────────────────────────

function estimateTokens(str) { return Math.ceil(str.length / 4); }

function extractYear(dateStr) {
  if (!dateStr) return null;
  if (/^\d{4}[-\/]/.test(dateStr)) return dateStr.slice(0, 4);
  const last4 = dateStr.slice(-4);
  if (/^\d{4}$/.test(last4)) return last4;
  return null;
}

function decodeHTML(str) {
  return str
    .replace(/&amp;/g, "&").replace(/&lt;/g, "<").replace(/&gt;/g, ">")
    .replace(/&quot;/g, '"').replace(/&#39;/g, "'").replace(/&nbsp;/g, " ");
}

function splitCSVLine(line, delim = ",") {
  const result = [];
  let cur = "", inQ = false;
  for (let i = 0; i < line.length; i++) {
    const ch = line[i];
    if (ch === '"') { if (inQ && line[i+1] === '"') { cur += '"'; i++; } else inQ = !inQ; }
    else if (ch === delim && !inQ) { result.push(cur.trim()); cur = ""; }
    else cur += ch;
  }
  result.push(cur.trim());
  return result;
}

function parseCSV(text) {
  let cleaned = text.replace(/^\uFEFF/, "");
  const csvStart = cleaned.search(/[a-zA-Z_][a-zA-Z0-9_]*,[a-zA-Z_][a-zA-Z0-9_]*/);
  if (csvStart > 10) {
    cleaned = cleaned.slice(csvStart);
    const htmlEnd = cleaned.indexOf("</pre>");
    if (htmlEnd !== -1) cleaned = cleaned.slice(0, htmlEnd);
  }
  cleaned = decodeHTML(cleaned);
  const lines = cleaned.split(/\r?\n/).filter(l => l.trim());
  if (lines.length < 2) return { headers: [], rows: [] };
  const delim = lines[0].split(";").length > lines[0].split(",").length ? ";" : ",";
  const headers = splitCSVLine(lines[0], delim).map(h => h.replace(/"/g, "").trim());
  const rows = lines.slice(1).map(line => {
    const vals = splitCSVLine(line, delim);
    const obj = {};
    headers.forEach((h, i) => { obj[h] = (vals[i] ?? "").replace(/"/g, "").trim(); });
    return obj;
  }).filter(r => Object.values(r).some(v => v));
  return { headers, rows };
}

function detectNumericCols(columns, data) {
  const sample = data.slice(0, 30);
  return columns.filter(c => {
    const valid = sample.filter(r => r[c] !== "" && r[c] !== undefined && !isNaN(parseFloat(r[c]))).length;
    return valid / sample.length >= 0.6;
  });
}

function detectCatCols(columns, numericCols, boolCols, data) {
  return columns.filter(c => {
    if (numericCols.includes(c)) return false;
    if (boolCols.includes(c)) return false;
    if (/date|time|timestamp/i.test(c)) return false;
    if (/^id$|_id$|^id_/i.test(c)) return false;
    if (/url|link|image|img|photo/i.test(c)) return false;
    const uniq = new Set(data.slice(0, 200).map(r => r[c])).size;
    return uniq >= 2 && uniq <= 50;
  });
}

/** Detect boolean/flag columns: values are only Yes/No, True/False, 1/0, or Y/N */
function detectBoolCols(columns, data) {
  const sample = data.slice(0, 50);
  const BOOL_VALS = new Set(["yes","no","true","false","1","0","y","n"]);
  return columns.filter(c => {
    const vals = sample.map(r => (r[c] || "").toLowerCase().trim()).filter(v => v !== "");
    if (!vals.length) return false;
    return vals.every(v => BOOL_VALS.has(v));
  });
}

/** Is a value truthy in a boolean column? */
function isTruthy(val) {
  return ["yes","true","1","y"].includes((val || "").toLowerCase().trim());
}

/**
 * For each boolean flag column, count per group:
 * { groupCol: "Brand", flagCol: "Safe_Pregnancy", yes_count: N, no_count: M, total: T, yes_pct: X }
 */
function aggregateFlagByGroup(data, groupCol, flagCol) {
  const acc = {};
  data.forEach(row => {
    const key = row[groupCol];
    if (!key && key !== 0) return;
    if (!acc[key]) acc[key] = { [groupCol]: key, yes_count: 0, no_count: 0 };
    if (isTruthy(row[flagCol])) acc[key].yes_count++;
    else acc[key].no_count++;
  });
  return Object.values(acc).map(r => ({
    ...r,
    total: r.yes_count + r.no_count,
    yes_pct: Math.round((r.yes_count / (r.yes_count + r.no_count)) * 100)
  })).sort((a, b) => b.yes_count - a.yes_count);
}

/** For a boolean flag column: overall distribution (total yes vs no across whole dataset) */
function aggregateFlagDistribution(data, flagCol) {
  let yes = 0, no = 0;
  data.forEach(row => { isTruthy(row[flagCol]) ? yes++ : no++; });
  return [
    { [flagCol]: "Yes", count: yes },
    { [flagCol]: "No",  count: no }
  ];
}

function aggregateSum(data, groupCol, valueCol) {
  const acc = {};
  data.forEach(row => {
    const key = row[groupCol]; if (!key && key !== 0) return;
    acc[key] = (acc[key] || 0) + (parseFloat(row[valueCol]) || 0);
  });
  return Object.entries(acc)
    .map(([k, v]) => ({ [groupCol]: k, [valueCol]: Math.round(v * 100) / 100 }))
    .sort((a, b) => b[valueCol] - a[valueCol]);
}

function aggregateAvg(data, groupCol, valueCol) {
  const acc = {}, cnt = {};
  data.forEach(row => {
    const key = row[groupCol]; if (!key && key !== 0) return;
    acc[key] = (acc[key] || 0) + (parseFloat(row[valueCol]) || 0);
    cnt[key] = (cnt[key] || 0) + 1;
  });
  const avgKey = `avg_${valueCol}`;
  return Object.entries(acc)
    .map(([k, v]) => ({ [groupCol]: k, [avgKey]: Math.round((v / cnt[k]) * 100) / 100 }))
    .sort((a, b) => b[avgKey] - a[avgKey]);
}

function aggregateCount(data, groupCol) {
  const acc = {};
  data.forEach(row => { const k = row[groupCol]; if (!k && k !== 0) return; acc[k] = (acc[k] || 0) + 1; });
  return Object.entries(acc).map(([k, v]) => ({ [groupCol]: k, count: v })).sort((a, b) => b.count - a.count);
}

function buildTimeSeries(data, dateCol, numericCols) {
  const yearAgg = {}, monthAgg = {};
  data.forEach(row => {
    const d = row[dateCol] || "";
    const year = extractYear(d); if (!year) return;
    let monthKey = /^\d{4}-\d{2}/.test(d) ? d.slice(0, 7) : null;
    if (!yearAgg[year]) yearAgg[year] = { Year: year };
    numericCols.forEach(col => { yearAgg[year][col] = (yearAgg[year][col] || 0) + (parseFloat(row[col]) || 0); });
    if (monthKey) {
      if (!monthAgg[monthKey]) monthAgg[monthKey] = { Month: monthKey };
      numericCols.forEach(col => { monthAgg[monthKey][col] = (monthAgg[monthKey][col] || 0) + (parseFloat(row[col]) || 0); });
    }
  });
  const round = obj => { const r = {}; Object.entries(obj).forEach(([k,v]) => { r[k] = typeof v === "number" ? Math.round(v*100)/100 : v; }); return r; };
  return {
    yearRows: Object.values(yearAgg).sort((a,b)=>a.Year-b.Year).map(round),
    monthRows: Object.values(monthAgg).sort((a,b)=>a.Month.localeCompare(b.Month)).map(round)
  };
}

function trimData(obj, maxTokens = 3500) {
  const result = {}; let used = 0;
  for (const [k, v] of Object.entries(obj)) {
    const rows = Array.isArray(v) ? v.slice(0, 15) : v;
    const cost = estimateTokens(JSON.stringify(rows));
    if (used + cost > maxTokens) break;
    result[k] = rows; used += cost;
  }
  return result;
}

// ─── API ──────────────────────────────────────────────────────────────────────

async function askGroq(prompt, maxTokens = 2000) {
  if (!GROQ_API_KEY) throw new Error("API key missing — add REACT_APP_GROQ_API_KEY to your .env and restart.");
  const res = await fetch("https://api.groq.com/openai/v1/chat/completions", {
    method: "POST",
    headers: { "Content-Type": "application/json", "Authorization": `Bearer ${GROQ_API_KEY}` },
    body: JSON.stringify({
      model: "llama-3.3-70b-versatile",
      max_tokens: maxTokens,
      temperature: 0.1,
      messages: [{ role: "user", content: prompt }]
    })
  });
  const data = await res.json();
  if (!res.ok) throw new Error(`Groq error (${res.status}): ${data?.error?.message || JSON.stringify(data)}`);
  return data.choices?.[0]?.message?.content || "";
}

function parseJSON(text) {
  try {
    const clean = text.replace(/```json|```/gi, "").trim();
    const arr = clean.match(/\[[\s\S]*\]/);
    if (arr) return JSON.parse(arr[0]);
    const obj = clean.match(/\{[\s\S]*\}/);
    if (obj) return JSON.parse(obj[0]);
    return null;
  } catch { return null; }
}

// ─── Components ───────────────────────────────────────────────────────────────

function ConfidenceBadge({ confidence, reasoning }) {
  const pct = Math.round((confidence || 0) * 100);
  const color = pct >= 80 ? "#00FFB2" : pct >= 60 ? "#FFE66D" : "#FF6B6B";
  return (
    <div className="confidence-badge" style={{ borderColor: color }}>
      <span className="conf-pct" style={{ color }}>{pct}% confident</span>
      <span className="conf-reason">{reasoning}</span>
    </div>
  );
}

const fmt = v => {
  const n = parseFloat(v);
  if (isNaN(n)) return v;
  if (Math.abs(n) >= 1_000_000) return (n/1_000_000).toFixed(1)+"M";
  if (Math.abs(n) >= 1_000) return (n/1_000).toFixed(1)+"K";
  return n % 1 === 0 ? n.toString() : n.toFixed(2);
};

/** Detect if two yKeys have very different scales (ratio > 10x) → needs dual axis */
function needsDualAxis(data, yKeys) {
  if (yKeys.length < 2) return false;
  const maxA = Math.max(...data.map(d => Math.abs(parseFloat(d[yKeys[0]]) || 0)));
  const maxB = Math.max(...data.map(d => Math.abs(parseFloat(d[yKeys[1]]) || 0)));
  if (!maxA || !maxB) return false;
  return Math.max(maxA, maxB) / Math.min(maxA, maxB) > 10;
}

function ChartRenderer({ chartData }) {
  const { chartType, data, xKey, yKeys, title, confidence, reasoning } = chartData;

  if (!data?.length || !xKey || !yKeys?.length) {
    return (
      <div className="chart-card">
        <h3 className="chart-title">{title || "Chart"}</h3>
        <div className="error-box">⚠ Chart data is missing or malformed.</div>
      </div>
    );
  }

  const ttStyle  = { background: "#0d0d1a", border: "1px solid #1e1e3a", borderRadius: 8, fontFamily: "DM Mono", fontSize: 12 };
  const tickStyle = { fill: "#666", fontFamily: "DM Mono", fontSize: 11 };
  const margin    = { top: 5, right: 30, left: 10, bottom: 5 };

  const renderChart = () => {

    // ── PIE ───────────────────────────────────────────────────────────────────
    if (chartType === "pie") {
      const pieKey  = yKeys[0];
      const pieData = data
        .map(d => ({ name: String(d[xKey] ?? "Unknown"), value: Math.abs(parseFloat(d[pieKey]) || 0) }))
        .filter(d => d.value > 0);
      const total = pieData.reduce((s, d) => s + d.value, 0);
      return (
        <ResponsiveContainer width="100%" height={340}>
          <PieChart>
            <Pie data={pieData} cx="50%" cy="50%" outerRadius={110} dataKey="value"
              label={({ name, value }) => `${name}: ${fmt(value)} (${total ? ((value/total)*100).toFixed(1) : 0}%)`}
              labelLine>
              {pieData.map((_, i) => <Cell key={i} fill={COLORS[i % COLORS.length]} />)}
            </Pie>
            <Tooltip contentStyle={ttStyle} formatter={v => [fmt(v)]} />
            <Legend />
          </PieChart>
        </ResponsiveContainer>
      );
    }

    // ── SCATTER / BUBBLE ──────────────────────────────────────────────────────
    if (chartType === "scatter" || chartType === "bubble") {
      const xNumKey = yKeys[0]; // first yKey = X axis value
      const yNumKey = yKeys[1] || yKeys[0]; // second yKey = Y axis value
      const zNumKey = yKeys[2] || null;     // optional third = bubble size
      const scatterData = data.map(d => ({
        name:    String(d[xKey] ?? ""),
        x:       parseFloat(d[xNumKey]) || 0,
        y:       parseFloat(d[yNumKey]) || 0,
        z:       zNumKey ? (parseFloat(d[zNumKey]) || 10) : 50,
      }));
      return (
        <ResponsiveContainer width="100%" height={320}>
          <ScatterChart margin={margin}>
            <CartesianGrid strokeDasharray="3 3" stroke="#1a1a2e" />
            <XAxis dataKey="x" name={xNumKey} tick={tickStyle} tickFormatter={fmt} label={{ value: xNumKey, position: "insideBottom", offset: -2, fill: "#666", fontSize: 11 }} />
            <YAxis dataKey="y" name={yNumKey} tick={tickStyle} tickFormatter={fmt} width={65} />
            {zNumKey && <ZAxis dataKey="z" range={[40, 400]} name={zNumKey} />}
            <Tooltip contentStyle={ttStyle} cursor={{ strokeDasharray: "3 3" }}
              content={({ payload }) => {
                if (!payload?.length) return null;
                const d = payload[0]?.payload;
                return (
                  <div style={ttStyle} className="p-2">
                    <p style={{ color: "#00FFB2", marginBottom: 4 }}>{d.name}</p>
                    <p>{xNumKey}: {fmt(d.x)}</p>
                    <p>{yNumKey}: {fmt(d.y)}</p>
                    {zNumKey && <p>{zNumKey}: {fmt(d.z)}</p>}
                  </div>
                );
              }} />
            <Scatter data={scatterData} fill={COLORS[0]}>
              {scatterData.map((_, i) => <Cell key={i} fill={COLORS[i % COLORS.length]} />)}
            </Scatter>
          </ScatterChart>
        </ResponsiveContainer>
      );
    }

    // ── RADAR ─────────────────────────────────────────────────────────────────
    if (chartType === "radar") {
      return (
        <ResponsiveContainer width="100%" height={320}>
          <RadarChart data={data} cx="50%" cy="50%" outerRadius={110}>
            <PolarGrid stroke="#1e1e3a" />
            <PolarAngleAxis dataKey={xKey} tick={{ fill: "#999", fontSize: 11 }} />
            <PolarRadiusAxis tick={tickStyle} tickFormatter={fmt} />
            {yKeys.map((k, i) => (
              <Radar key={k} name={k} dataKey={k}
                stroke={COLORS[i % COLORS.length]} fill={COLORS[i % COLORS.length]} fillOpacity={0.25} />
            ))}
            <Tooltip contentStyle={ttStyle} formatter={v => [fmt(v)]} />
            <Legend />
          </RadarChart>
        </ResponsiveContainer>
      );
    }

    // ── HISTOGRAM (uses bar chart on pre-bucketed data) ────────────────────────
    if (chartType === "histogram") {
      return (
        <ResponsiveContainer width="100%" height={300}>
          <BarChart data={data} margin={margin} barCategoryGap="2%">
            <CartesianGrid strokeDasharray="3 3" stroke="#1a1a2e" />
            <XAxis dataKey={xKey} tick={tickStyle} />
            <YAxis tick={tickStyle} tickFormatter={fmt} width={65} />
            <Tooltip contentStyle={ttStyle} formatter={v => [fmt(v)]} />
            {yKeys.map((k, i) => <Bar key={k} dataKey={k} fill={COLORS[i % COLORS.length]} radius={[2,2,0,0]} />)}
          </BarChart>
        </ResponsiveContainer>
      );
    }

    // ── LINE ──────────────────────────────────────────────────────────────────
    if (chartType === "line") {
      const dual = needsDualAxis(data, yKeys);
      return (
        <ResponsiveContainer width="100%" height={300}>
          <LineChart data={data} margin={margin}>
            <CartesianGrid strokeDasharray="3 3" stroke="#1a1a2e" />
            <XAxis dataKey={xKey} tick={tickStyle} />
            <YAxis yAxisId="left"  tick={tickStyle} tickFormatter={fmt} width={65} />
            {dual && <YAxis yAxisId="right" orientation="right" tick={tickStyle} tickFormatter={fmt} width={65} />}
            <Tooltip contentStyle={ttStyle} formatter={v => [fmt(v)]} />
            <Legend />
            {yKeys.map((k, i) => (
              <Line key={k} yAxisId={dual && i === 1 ? "right" : "left"}
                type="monotone" dataKey={k} stroke={COLORS[i%COLORS.length]}
                strokeWidth={2} dot={{ fill: COLORS[i%COLORS.length], r: 4 }} activeDot={{ r: 6 }} />
            ))}
          </LineChart>
        </ResponsiveContainer>
      );
    }

    // ── AREA ──────────────────────────────────────────────────────────────────
    if (chartType === "area") {
      const dual = needsDualAxis(data, yKeys);
      return (
        <ResponsiveContainer width="100%" height={300}>
          <AreaChart data={data} margin={margin}>
            <CartesianGrid strokeDasharray="3 3" stroke="#1a1a2e" />
            <XAxis dataKey={xKey} tick={tickStyle} />
            <YAxis yAxisId="left"  tick={tickStyle} tickFormatter={fmt} width={65} />
            {dual && <YAxis yAxisId="right" orientation="right" tick={tickStyle} tickFormatter={fmt} width={65} />}
            <Tooltip contentStyle={ttStyle} formatter={v => [fmt(v)]} />
            <Legend />
            {yKeys.map((k, i) => (
              <Area key={k} yAxisId={dual && i === 1 ? "right" : "left"}
                type="monotone" dataKey={k}
                stroke={COLORS[i%COLORS.length]} fill={COLORS[i%COLORS.length]+"33"} strokeWidth={2} />
            ))}
          </AreaChart>
        </ResponsiveContainer>
      );
    }

    // ── BAR (default) — with dual Y-axis when scales differ ──────────────────
    const dual = needsDualAxis(data, yKeys);
    if (dual) {
      // Use ComposedChart: first metric as Bar, second as Line on right axis
      return (
        <ResponsiveContainer width="100%" height={300}>
          <ComposedChart data={data} margin={margin}>
            <CartesianGrid strokeDasharray="3 3" stroke="#1a1a2e" />
            <XAxis dataKey={xKey} tick={tickStyle} />
            <YAxis yAxisId="left"  tick={tickStyle} tickFormatter={fmt} width={65} label={{ value: yKeys[0], angle: -90, position: "insideLeft", fill: COLORS[0], fontSize: 10 }} />
            <YAxis yAxisId="right" orientation="right" tick={tickStyle} tickFormatter={fmt} width={65} label={{ value: yKeys[1], angle: 90, position: "insideRight", fill: COLORS[1], fontSize: 10 }} />
            <Tooltip contentStyle={ttStyle} formatter={v => [fmt(v)]} />
            <Legend />
            <Bar    yAxisId="left"  dataKey={yKeys[0]} fill={COLORS[0]} radius={[4,4,0,0]} />
            {yKeys[1] && <Line yAxisId="right" type="monotone" dataKey={yKeys[1]} stroke={COLORS[1]} strokeWidth={2} dot={{ r: 4 }} />}
          </ComposedChart>
        </ResponsiveContainer>
      );
    }
    return (
      <ResponsiveContainer width="100%" height={300}>
        <BarChart data={data} margin={margin}>
          <CartesianGrid strokeDasharray="3 3" stroke="#1a1a2e" />
          <XAxis dataKey={xKey} tick={tickStyle} />
          <YAxis tick={tickStyle} tickFormatter={fmt} width={65} />
          <Tooltip contentStyle={ttStyle} formatter={v => [fmt(v)]} />
          <Legend />
          {yKeys.map((k, i) => <Bar key={k} dataKey={k} fill={COLORS[i%COLORS.length]} radius={[4,4,0,0]} />)}
        </BarChart>
      </ResponsiveContainer>
    );
  };

  return (
    <div className="chart-card">
      <h3 className="chart-title">{title}</h3>
      <ConfidenceBadge confidence={confidence} reasoning={reasoning} />
      {renderChart()}
    </div>
  );
}

function ColumnPreview({ columns, rowCount }) {
  return (
    <div className="column-preview">
      <div className="preview-header">
        <span className="preview-label">DATASET LOADED</span>
        <span className="preview-meta">{rowCount.toLocaleString()} rows · {columns.length} columns</span>
      </div>
      <div className="columns-list">
        {columns.map(col => <span key={col} className="col-chip">{col}</span>)}
      </div>
    </div>
  );
}

// ─── Main App ─────────────────────────────────────────────────────────────────

export default function App() {
  const [csvData, setCsvData]         = useState(null);
  const [columns, setColumns]         = useState([]);
  const [fileName, setFileName]       = useState("");
  const [query, setQuery]             = useState("");
  const [charts, setCharts]           = useState([]);
  const [loading, setLoading]         = useState(false);
  const [error, setError]             = useState("");
  const [suggestions, setSuggestions] = useState([]);
  const [dragOver, setDragOver]       = useState(false);
  const [fallback, setFallback]       = useState("");
  const fileRef = useRef();

  const processFile = useCallback((file) => {
    if (!file) return;
    if (!file.name.endsWith(".csv")) { setError("Only CSV files are supported."); return; }
    setFileName(file.name);
    setError("");
    const reader = new FileReader();
    reader.onload = async (e) => {
      const { headers, rows } = parseCSV(e.target.result);
      if (!headers.length || !rows.length) { setError("Couldn't parse this CSV — is it valid?"); return; }
      setCsvData(rows);
      setColumns(headers);
      setCharts([]); setSuggestions([]); setFallback("");

      const numCols  = detectNumericCols(headers, rows);
      const boolCols = detectBoolCols(headers, rows);
      const catCols  = detectCatCols(headers, numCols, boolCols, rows);
      const dateCol  = headers.find(c => /date|time/i.test(c));
      const suggestPrompt = `You are a data analyst. A CSV has columns: ${headers.join(", ")}.
Numeric: ${numCols.join(", ")}. Categorical: ${catCols.join(", ")}. Boolean/flag: ${boolCols.join(", ")}. ${dateCol ? `Date: ${dateCol}.` : ""}
Return ONLY a JSON array of exactly 3 insightful questions under 10 words each.
Mix numeric, categorical AND boolean columns. Use actual column names. No markdown. No explanation.
Example: ["Compare Price_INR by Brand", "Which Brand has most Safe_Pregnancy products", "Show product count by Suitable_Dosha"]`;
      try {
        const raw = await askGroq(suggestPrompt, 250);
        const parsed = parseJSON(raw);
        if (Array.isArray(parsed) && parsed.length) setSuggestions(parsed.slice(0, 3));
      } catch (err) { console.warn("Suggestions failed:", err.message); }
    };
    reader.readAsText(file);
  }, []);

  const handleDrop = useCallback((e) => {
    e.preventDefault(); setDragOver(false); processFile(e.dataTransfer.files[0]);
  }, [processFile]);

  const handleQuery = async () => {
    if (!csvData || !query.trim()) return;
    setLoading(true); setCharts([]); setFallback(""); setError("");
    try {
      const numericCols = detectNumericCols(columns, csvData);
      const boolCols    = detectBoolCols(columns, csvData);
      const catCols     = detectCatCols(columns, numericCols, boolCols, csvData);
      const dateCol     = columns.find(c => /date|time/i.test(c));

      // Build all real pre-computed aggregations
      const allData = {};

      // Numeric × categorical: sum and avg
      catCols.forEach(cat => {
        numericCols.forEach(num => {
          allData[`SUM_${num}_by_${cat}`] = aggregateSum(csvData, cat, num);
          allData[`AVG_${num}_by_${cat}`] = aggregateAvg(csvData, cat, num);
        });
        allData[`COUNT_by_${cat}`] = aggregateCount(csvData, cat);
      });

      // Boolean × categorical: how many Yes per group
      boolCols.forEach(flag => {
        catCols.forEach(cat => {
          allData[`${flag}_yes_count_by_${cat}`] = aggregateFlagByGroup(csvData, cat, flag);
        });
        // Overall distribution of the flag itself
        allData[`${flag}_overall_distribution`] = aggregateFlagDistribution(csvData, flag);
      });

      // Time series
      if (dateCol) {
        const { yearRows, monthRows } = buildTimeSeries(csvData, dateCol, numericCols);
        if (yearRows.length > 1)  allData["yearly_totals"]  = yearRows;
        if (monthRows.length > 1) allData["monthly_totals"] = monthRows;
      }

      const trimmed = trimData(allData);

      const dataBlock = Object.entries(trimmed).map(([label, rows]) =>
        `[TABLE: ${label}]\n` +
        rows.map(r => "  " + Object.entries(r).map(([k,v]) => `${k}=${v}`).join(", ")).join("\n")
      ).join("\n\n");

      const prompt = `You are a senior data analyst. Dataset: ${csvData.length.toLocaleString()} rows.
Columns: ${columns.join(", ")}.
Numeric columns: ${numericCols.join(", ") || "none"}.
Categorical columns: ${catCols.join(", ") || "none"}.
Boolean/flag columns (Yes/No values): ${boolCols.join(", ") || "none"}.

PRE-COMPUTED REAL DATA — USE ONLY THESE NUMBERS, DO NOT INVENT ANY VALUES:
${dataBlock}

USER QUESTION: "${query}"

AVAILABLE CHART TYPES (choose the best fit):
- "bar"       → category comparisons. If 2 yKeys have very different scales (e.g. revenue vs percent), still use "bar" — the renderer auto-splits to dual Y-axis.
- "line"      → trends over time or ordered categories. Dual Y-axis auto-applied if scales differ.
- "area"      → same as line but filled. Good for cumulative trends.
- "pie"       → proportions/share. Only use when user explicitly asks for pie.
- "scatter"   → correlation between 2 numeric values. Use xKey=category, yKeys=[metricA, metricB]. Each point = one category row.
- "bubble"    → like scatter but with a 3rd size metric. yKeys=[xMetric, yMetric, sizeMetric].
- "radar"     → comparing multiple metrics across categories. Good for profiles/comparisons.
- "histogram" → distribution of a single numeric column (pre-bucketed data).

RULES:
1. Pick the TABLE(s) above that best answer the question.
2. For boolean/flag questions: use TABLE "${boolCols[0] || "flag"}_yes_count_by_<cat>", xKey=category, yKeys=["yes_count"].
3. Copy data EXACTLY from tables — never calculate or invent values.
4. xKey = exact group column name from the table.
5. yKeys = exact numeric column name(s) from the table rows.
6. Every row in "data" MUST contain xKey and all yKeys as actual keys.
7. For scatter/bubble: each row needs xKey (label) + yKeys (numeric values).
8. If no table answers the question: [{"cannotAnswer":true,"reason":"..."}]

OUTPUT: raw JSON array only. No markdown. No backticks.
[{"chartType":"bar","title":"...","xKey":"product_category","yKeys":["total_revenue"],"data":[{"product_category":"Beauty","total_revenue":5550625}],"confidence":0.95,"reasoning":"..."}]`;

      const raw = await askGroq(prompt, 2000);
      const parsed = parseJSON(raw);

      if (!parsed) { setError("Couldn't parse AI response. Try rephrasing."); return; }
      if (parsed[0]?.cannotAnswer) { setFallback(parsed[0].reason || "Can't answer with available data."); return; }
      if (!Array.isArray(parsed) || !parsed.length) { setError("No charts returned. Try a different question."); return; }

      // Validate chart structure
      const valid = parsed.filter(c => {
        if (!c.data?.length || !c.xKey || !c.yKeys?.length) return false;
        const sample = c.data[0];
        return (c.xKey in sample) && c.yKeys.some(k => k in sample);
      });

      if (!valid.length) { setError("AI returned charts with wrong column names. Try rephrasing."); return; }
      setCharts(valid);
    } catch (e) {
      setError(e.message);
    } finally {
      setLoading(false);
    }
  };

  const resetAll = () => {
    setCsvData(null); setColumns([]); setCharts([]);
    setSuggestions([]); setFileName(""); setFallback(""); setError(""); setQuery("");
  };

  const gridClass = `charts-grid ${charts.length > 1 ? "charts-2" : "charts-1"}`;

  return (
    <div className="app">
      <div className="bg-grid" />
      <header className="header">
        <div className="logo">
          <span className="logo-icon">◈</span>
          <div>
            <div className="logo-text">AnalystAI</div>
            <div className="logo-tagline">Natural Language → Business Intelligence</div>
          </div>
        </div>
      </header>

      <main className="main">
        {!csvData ? (
          <div
            className={`upload-zone ${dragOver ? "drag-over" : ""}`}
            onDragOver={(e) => { e.preventDefault(); setDragOver(true); }}
            onDragLeave={() => setDragOver(false)}
            onDrop={handleDrop}
            onClick={() => fileRef.current.click()}
          >
            <input ref={fileRef} type="file" accept=".csv" style={{ display: "none" }}
              onChange={e => processFile(e.target.files[0])} />
            <div className="upload-icon">⬆</div>
            <p className="upload-title">Drop your CSV here</p>
            <p className="upload-sub">or click to browse · CSV files only</p>
          </div>
        ) : (
          <div className="workspace">
            <div className="file-bar">
              <div className="file-info">
                <span className="file-dot" />
                <span className="file-name">{fileName}</span>
              </div>
              <button className="reset-btn" onClick={resetAll}>✕ Change file</button>
            </div>

            <ColumnPreview columns={columns} rowCount={csvData.length} />

            {suggestions.length > 0 && (
              <div className="suggestions">
                <p className="suggestions-label">SUGGESTED QUESTIONS</p>
                <div className="suggestions-list">
                  {suggestions.map((s, i) => (
                    <button key={i} className="suggestion-chip" onClick={() => setQuery(s)}>{s}</button>
                  ))}
                </div>
              </div>
            )}

            <div className="query-box">
              <textarea
                className="query-input"
                placeholder="Ask anything… e.g. 'Show revenue by region' or 'Compare sales trends over time'"
                value={query}
                onChange={e => setQuery(e.target.value)}
                onKeyDown={e => { if (e.key === "Enter" && !e.shiftKey) { e.preventDefault(); handleQuery(); } }}
                rows={2}
              />
              <button className="query-btn" onClick={handleQuery} disabled={loading || !query.trim()}>
                {loading
                  ? <span className="loading-dots"><span>.</span><span>.</span><span>.</span></span>
                  : "Analyze →"}
              </button>
            </div>

            {error && <div className="error-box">⚠ {error}</div>}

            {fallback && (
              <div className="fallback-box">
                <span className="fallback-icon">🤖</span>
                <div>
                  <p className="fallback-title">Can't answer with this data</p>
                  <p className="fallback-reason">{fallback}</p>
                </div>
              </div>
            )}

            {loading && (
              <div className="loading-state">
                <div className="loading-bar"><div className="loading-fill" /></div>
                <p>Analyzing your data with AI…</p>
              </div>
            )}

            {charts.length > 0 && (
              <div className={gridClass}>
                {charts.map((c, i) => <ChartRenderer key={i} chartData={c} />)}
              </div>
            )}
          </div>
        )}
      </main>
    </div>
  );
}