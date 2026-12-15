import { readFileSync, readdirSync, writeFileSync } from "node:fs";

// Fastest nested-JSON flattener to dotted CSV.
// Pass 1 collects the dotted column set; columns sort lexicographically.
// Pass 2 fills each row. When a full row exists, its shape becomes a
// "plan" (nested key tree with column indices): rows matching that exact
// shape take a fast path with no key-string building or Map lookups,
// concatenating cells directly in column order. Any row that deviates
// (extra/missing keys, object where a leaf was, or vice versa) falls
// back to the generic flatten walk, so heterogeneous input stays exact:
// nested plain objects flatten with '.' keys, arrays stay compact JSON,
// null/missing become empty, RFC 4180 quoting for , " and newlines.

// One regex test decides quoting; most cells need none.
const NEEDS_QUOTE = /[",\n\r]/;

function escapeCell(s) {
  return NEEDS_QUOTE.test(s) ? '"' + s.replaceAll('"', '""') + '"' : s;
}

function cellOf(v) {
  if (v === null) return "";
  const t = typeof v;
  if (t === "string") return escapeCell(v);
  if (t === "object") return escapeCell(JSON.stringify(v)); // arrays
  return String(v); // number | boolean
}

const isPlain = (v) => v !== null && typeof v === "object" && !Array.isArray(v);

function convert(text) {
  const data = JSON.parse(text);

  // Pass 1: column set.
  const columns = new Set();
  const collect = (obj, prefix) => {
    for (const k in obj) {
      const v = obj[k];
      const key = prefix === null ? k : prefix + "." + k;
      if (isPlain(v)) collect(v, key);
      else columns.add(key);
    }
  };
  for (let r = 0; r < data.length; r++) if (isPlain(data[r])) collect(data[r], null);

  const cols = [...columns].sort();
  const nCols = cols.length;
  const index = new Map();
  for (let i = 0; i < nCols; i++) index.set(cols[i], i);

  // Plan from the first row that covers every column exactly once
  // (distinct indices guard against dotted-key collisions like
  // {"a.b":1,"a":{"b":2}}, which must keep later-wins generic handling).
  let plan = null;
  let order = null; // column -> leaf position in plan order
  if (cols.length > 0) {
    const build = (obj, prefix) => {
      const nodes = [];
      let leaves = 0;
      for (const k in obj) {
        const v = obj[k];
        const key = prefix === null ? k : prefix + "." + k;
        if (isPlain(v)) {
          const sub = build(v, key);
          nodes.push({ k, sub: sub.nodes });
          leaves += sub.leaves;
        } else {
          nodes.push({ k, idx: index.get(key) });
          leaves++;
        }
      }
      return { nodes, leaves };
    };
    for (let r = 0; r < data.length && !plan; r++) {
      if (!isPlain(data[r])) continue;
      const p = build(data[r], null);
      if (p.leaves !== cols.length) continue;
      const leafIdx = [];
      const flat = (ns) => { for (const n of ns) n.sub ? flat(n.sub) : leafIdx.push(n.idx); };
      flat(p.nodes);
      if (new Set(leafIdx).size !== cols.length) continue;
      plan = p.nodes;
      order = new Array(cols.length);
      leafIdx.forEach((idx, pos) => { order[idx] = pos; });
    }
  }

  const lines = new Array(data.length + 1);
  lines[0] = cols.map(escapeCell).join(",");

  let cells = null;
  const fill = (obj, prefix) => {
    for (const k in obj) {
      const v = obj[k];
      const key = prefix === null ? k : prefix + "." + k;
      if (isPlain(v)) fill(v, key);
      else cells[index.get(key)] = cellOf(v);
    }
  };

  const leafVals = new Array(cols.length);
  let leafPos = 0;
  const applyPlan = (obj, nodes) => {
    let count = 0;
    for (const k in obj) count++;
    if (count !== nodes.length) return false;
    for (const n of nodes) {
      if (!(n.k in obj)) return false;
      const v = obj[n.k];
      if (n.sub) {
        if (!isPlain(v) || !applyPlan(v, n.sub)) return false;
      } else {
        if (isPlain(v)) return false;
        leafVals[leafPos++] = cellOf(v);
      }
    }
    return true;
  };

  for (let r = 0; r < data.length; r++) {
    const row = data[r];
    if (plan && isPlain(row)) {
      leafPos = 0;
      if (applyPlan(row, plan)) {
        let line = leafVals[order[0]];
        for (let c = 1; c < cols.length; c++) line += "," + leafVals[order[c]];
        lines[r + 1] = line;
        continue;
      }
    }
    cells = new Array(cols.length).fill("");
    if (isPlain(row)) fill(row, null);
    lines[r + 1] = cells.join(",");
  }
  return lines.join("\n") + "\n";
}

const inDir = process.env.MAKEFUN_INPUT_DIR || "/input";
const outDir = process.env.MAKEFUN_OUTPUT_DIR || "/output";
let name = null;
try {
  for (const entry of readdirSync(inDir)) {
    if (entry.endsWith(".in")) { name = entry; break; }
  }
} catch { /* no input dir: fall through to stdin */ }

if (name) {
  const text = readFileSync(inDir + "/" + name, "utf8");
  writeFileSync(outDir + "/" + name.slice(0, -3) + ".out", convert(text));
} else if (!process.stdin.isTTY) {
  process.stdout.write(convert(readFileSync(0, "utf8")));
}
