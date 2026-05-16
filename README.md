# AnalystAI

Drop a CSV, ask a question in plain English, get a chart. That's it.
No SQL. No formulas. No pivot tables. Just type what you want to see and it figures out the rest.

## What it does

You upload any CSV file and the app reads through it — figures out which columns are numbers, which are categories, which are yes/no flags. Then you ask something like:

- *"Compare revenue by region"*
- *"Which product category has the most sales?"*
- *"Show discount percent vs total revenue"*
- *"Which brands are safe for pregnancy?"* (works with Yes/No columns too)

It crunches the real numbers on your data first, then sends that to an AI which decides what chart makes the most sense. You get back an actual chart with real values — not made-up ones.

## Charts it supports

- Bar chart
- Line chart
- Area chart
- Pie chart
- Scatter / Bubble chart
- Radar chart
- Histogram
- Dual Y-axis (auto-switches when two metrics have very different scales)

## Project structure

```
analystai/
│
├── public/
│   └── index.html           # app shell, loads google fonts
│
├── src/
│   ├── App.js               # everything — parsing, charts, AI logic
│   ├── App.css              # dark theme styles
│   └── index.js             # react entry point
│
├── .env                     # your API key goes here (never commit this)
├── .gitignore
├── package.json
└── README.md
```

Most of the logic lives in `App.js`. It's split into sections:
- CSV parsing (handles quoted fields, HTML entities, BOM etc.)
- Column detection (numeric, categorical, boolean)
- Aggregations (sum, avg, count, time series) — all done client-side before AI sees anything
- Groq API call with the pre-computed data
- Chart rendering with Recharts

## Setup

You need Node.js (v16 or above) and a free Groq API key.

**1. Clone it**
```bash
git clone https://github.com/yourusername/analystai.git
cd analystai
```

**2. Install dependencies**
```bash
npm install
```

**3. Add your API key**

Create a `.env` file in the root folder:
```
REACT_APP_GROQ_API_KEY=your_key_here
```

Get a free key at [console.groq.com](https://console.groq.com)

**4. Run it**
```bash
npm start
```
Opens at `http://localhost:3000`

## How the AI part works

A lot of AI data tools just hand your raw CSV to an LLM and hope for the best. That leads to hallucinated numbers and wrong charts.
This app does it differently — before calling the AI, it computes all the aggregations itself (sum by category, averages, counts, time series). The AI only picks *which* pre-computed table to use and *what chart type* fits best. It never does the math.
If the data is too uniform to show meaningful differences, the app warns you instead of pretending the chart is useful.

## Stack

- React (no TypeScript, just plain JS)
- Recharts for all charts
- Groq API with `llama-3.3-70b-versatile` model
- No backend — runs entirely in the browser

## Known limitations

- CSV only (no Excel, no Google Sheets link)
- Big files (500k+ rows) might slow down the aggregation step
- The AI sometimes picks the wrong chart for ambiguous questions — just rephrase and try again
- API key is exposed in the browser bundle — fine for local use, don't deploy publicly without a backend proxy
