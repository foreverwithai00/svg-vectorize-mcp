#!/usr/bin/env node
/**
 * svg-vectorize-mcp — Zero-dependency Node.js ESM MCP Server & CLI
 * Powered by the same deterministic geometry algorithms as SVGCut Studio (https://svgcutstudio.com/mcp).
 * Tools:
 *   1. trace_svg_paths — Deterministic binary pixel mask -> clean closed SVG paths
 *   2. svg_to_dxf      — SVG shapes/paths -> AutoCAD AC1015 ASCII DXF (LWPOLYLINE + kerf offset)
 *   3. optimize_svg    — Strip editor bloat & round coordinates with exact byte savings
 */
import process from "node:process";
import { pathToFileURL } from "node:url";

export const SERVER_INFO = {
  name: "svg-vectorize-mcp",
  version: "1.0.0",
  protocolVersion: "2024-11-05",
};

function fmtNum(n, digits = 2) {
  const fixed = Number(n).toFixed(digits);
  return fixed.replace(/\.?0+$/, "") || "0";
}

function signedArea(pts) {
  let sum = 0;
  for (let i = 0; i < pts.length; i++) {
    const a = pts[i];
    const b = pts[(i + 1) % pts.length];
    sum += a.x * b.y - b.x * a.y;
  }
  return sum * 0.5;
}

function removeCollinear(pts) {
  if (pts.length < 3) return pts;
  const out = [];
  for (let i = 0; i < pts.length; i++) {
    const prev = pts[(i - 1 + pts.length) % pts.length];
    const curr = pts[i];
    const next = pts[(i + 1) % pts.length];
    const cross = (curr.x - prev.x) * (next.y - curr.y) - (curr.y - prev.y) * (next.x - curr.x);
    if (Math.abs(cross) > 1e-6) out.push(curr);
  }
  return out.length >= 3 ? out : pts;
}

function rdpOpen(pts, tolSq) {
  if (pts.length <= 2) return pts;
  let maxD = -1;
  let maxIdx = 0;
  const a = pts[0];
  const b = pts[pts.length - 1];
  const dx = b.x - a.x;
  const dy = b.y - a.y;
  const lenSq = dx * dx + dy * dy;
  for (let i = 1; i < pts.length - 1; i++) {
    const p = pts[i];
    let d;
    if (lenSq < 1e-12) {
      d = (p.x - a.x) ** 2 + (p.y - a.y) ** 2;
    } else {
      const t = Math.max(0, Math.min(1, ((p.x - a.x) * dx + (p.y - a.y) * dy) / lenSq));
      d = (p.x - (a.x + t * dx)) ** 2 + (p.y - (a.y + t * dy)) ** 2;
    }
    if (d > maxD) {
      maxD = d;
      maxIdx = i;
    }
  }
  if (maxD > tolSq) {
    const left = rdpOpen(pts.slice(0, maxIdx + 1), tolSq);
    const right = rdpOpen(pts.slice(maxIdx), tolSq);
    return left.slice(0, -1).concat(right);
  }
  return [a, b];
}

function simplifyClosed(pts, tol) {
  if (pts.length <= 4 || tol <= 0) return pts;
  const half = Math.floor(pts.length / 2);
  const s1 = rdpOpen(pts.slice(0, half + 1), tol * tol);
  const s2 = rdpOpen([...pts.slice(half), pts[0]], tol * tol);
  const merged = s1.slice(0, -1).concat(s2.slice(0, -1));
  return merged.length >= 3 ? merged : pts;
}

/**
 * Tool 1: trace_svg_paths
 * Accepts `rows` (array of strings like ["0110","1111"]) or `grid` (2D number array).
 */
export function traceSvgPaths(args = {}) {
  let height = 0;
  let width = 0;
  let mask;

  if (Array.isArray(args.rows) && args.rows.length > 0) {
    height = args.rows.length;
    width = Math.max(...args.rows.map((r) => String(r).length));
    mask = new Uint8Array(width * height);
    for (let y = 0; y < height; y++) {
      const row = String(args.rows[y]);
      for (let x = 0; x < row.length; x++) {
        const ch = row[x];
        if (ch === "1" || ch === "#" || ch === "X" || ch === "x") mask[y * width + x] = 1;
      }
    }
  } else if (Array.isArray(args.grid) && args.grid.length > 0) {
    height = args.grid.length;
    width = Math.max(...args.grid.map((r) => (Array.isArray(r) ? r.length : 0)));
    mask = new Uint8Array(width * height);
    for (let y = 0; y < height; y++) {
      const row = args.grid[y] || [];
      for (let x = 0; x < row.length; x++) {
        if (Number(row[x]) > 0) mask[y * width + x] = 1;
      }
    }
  } else {
    throw new Error("Provide either `rows` (string[]) or `grid` (number[][]).");
  }

  const color = typeof args.color === "string" && /^#[0-9a-fA-F]{3,6}$/.test(args.color) ? args.color : "#14161A";
  const tolerance = Number.isFinite(Number(args.tolerance)) ? Number(args.tolerance) : 0.6;
  const widthMm = Number.isFinite(Number(args.widthMm)) && Number(args.widthMm) > 0 ? Number(args.widthMm) : 100;
  const unit = args.unit === "in" ? "in" : "mm";

  const strideX = width + 1;
  const edgesByStart = new Map();
  const addEdge = (x0, y0, x1, y1, dir) => {
    const key = y0 * strideX + x0;
    const edge = { x0, y0, x1, y1, dir, used: false };
    const list = edgesByStart.get(key);
    if (list) list.push(edge);
    else edgesByStart.set(key, [edge]);
  };

  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      if (!mask[y * width + x]) continue;
      if (y === 0 || !mask[(y - 1) * width + x]) addEdge(x, y, x + 1, y, 0);
      if (x === width - 1 || !mask[y * width + x + 1]) addEdge(x + 1, y, x + 1, y + 1, 1);
      if (y === height - 1 || !mask[(y + 1) * width + x]) addEdge(x + 1, y + 1, x, y + 1, 2);
      if (x === 0 || !mask[y * width + x - 1]) addEdge(x, y + 1, x, y, 3);
    }
  }

  const loops = [];
  for (const list of edgesByStart.values()) {
    for (const startEdge of list) {
      if (startEdge.used) continue;
      const pts = [];
      let cur = startEdge;
      while (cur && !cur.used) {
        cur.used = true;
        pts.push({ x: cur.x0, y: cur.y0 });
        const nextList = edgesByStart.get(cur.y1 * strideX + cur.x1) || [];
        const prefs = [(cur.dir + 1) & 3, cur.dir, (cur.dir + 3) & 3, (cur.dir + 2) & 3];
        cur = undefined;
        for (const d of prefs) {
          const hit = nextList.find((e) => !e.used && e.dir === d);
          if (hit) {
            cur = hit;
            break;
          }
        }
      }
      if (pts.length >= 4) {
        const clean = simplifyClosed(removeCollinear(pts), tolerance);
        if (clean.length >= 3) loops.push(clean);
      }
    }
  }

  const pathD = loops
    .map((pts) => `${pts.map((p, i) => `${i === 0 ? "M" : "L"}${fmtNum(p.x)} ${fmtNum(p.y)}`).join(" ")} Z`)
    .join(" ");

  const heightMm = width > 0 ? (height / width) * widthMm : widthMm;
  const physW = unit === "in" ? widthMm / 25.4 : widthMm;
  const physH = unit === "in" ? heightMm / 25.4 : heightMm;
  const svg =
    `<?xml version="1.0" encoding="UTF-8"?>\n` +
    `<svg xmlns="http://www.w3.org/2000/svg" width="${fmtNum(physW)}${unit}" height="${fmtNum(physH)}${unit}" viewBox="0 0 ${width} ${height}">\n` +
    `  <g id="layer-color-1" data-color="${color}">\n` +
    `    <path d="${pathD}" fill="${color}" fill-rule="evenodd" />\n` +
    `  </g>\n` +
    `</svg>`;

  return {
    svg,
    contourCount: loops.length,
    nodeCount: loops.reduce((acc, l) => acc + l.length, 0),
    width,
    height,
    unit,
  };
}

function parseAttr(tag, name) {
  const m = tag.match(new RegExp(`\\b${name}\\s*=\\s*(?:"([^"]*)"|'([^']*)')`, "i"));
  return m ? (m[1] ?? m[2] ?? null) : null;
}

function parsePathLoops(d) {
  const tokens = d.match(/[a-zA-Z]|[-+]?(?:\d*\.\d+|\d+\.?)(?:[eE][-+]?\d+)?/g);
  if (!tokens) return [];
  const loops = [];
  let cur = [];
  let cx = 0;
  let cy = 0;
  let sx = 0;
  let sy = 0;
  let cmd = "";
  let i = 0;
  const isCmd = (t) => Boolean(t && /^[a-zA-Z]$/.test(t));
  const nextNum = () => Number.parseFloat(tokens[i++] ?? "0");
  const flush = () => {
    if (cur.length >= 3) loops.push(cur);
    cur = [];
  };

  while (i < tokens.length) {
    if (isCmd(tokens[i])) cmd = tokens[i++];
    else if (!cmd) break;

    if (cmd === "M" || cmd === "m") {
      flush();
      const x = nextNum();
      const y = nextNum();
      cx = cmd === "m" ? cx + x : x;
      cy = cmd === "m" ? cy + y : y;
      sx = cx;
      sy = cy;
      cur.push({ x: cx, y: cy });
      cmd = cmd === "m" ? "l" : "L";
    } else if (cmd === "L" || cmd === "l") {
      const x = nextNum();
      const y = nextNum();
      cx = cmd === "l" ? cx + x : x;
      cy = cmd === "l" ? cy + y : y;
      cur.push({ x: cx, y: cy });
    } else if (cmd === "H" || cmd === "h") {
      const x = nextNum();
      cx = cmd === "h" ? cx + x : x;
      cur.push({ x: cx, y: cy });
    } else if (cmd === "V" || cmd === "v") {
      const y = nextNum();
      cy = cmd === "v" ? cy + y : y;
      cur.push({ x: cx, y: cy });
    } else if (cmd === "Q" || cmd === "q") {
      const x1 = nextNum();
      const y1 = nextNum();
      const x2 = nextNum();
      const y2 = nextNum();
      const p0 = { x: cx, y: cy };
      const p1 = { x: cmd === "q" ? cx + x1 : x1, y: cmd === "q" ? cy + y1 : y1 };
      const p2 = { x: cmd === "q" ? cx + x2 : x2, y: cmd === "q" ? cy + y2 : y2 };
      for (let s = 1; s <= 6; s++) {
        const t = s / 6;
        const mt = 1 - t;
        cur.push({
          x: mt * mt * p0.x + 2 * mt * t * p1.x + t * t * p2.x,
          y: mt * mt * p0.y + 2 * mt * t * p1.y + t * t * p2.y,
        });
      }
      cx = p2.x;
      cy = p2.y;
    } else if (cmd === "C" || cmd === "c") {
      const x1 = nextNum();
      const y1 = nextNum();
      const x2 = nextNum();
      const y2 = nextNum();
      const x3 = nextNum();
      const y3 = nextNum();
      const p0 = { x: cx, y: cy };
      const p1 = { x: cmd === "c" ? cx + x1 : x1, y: cmd === "c" ? cy + y1 : y1 };
      const p2 = { x: cmd === "c" ? cx + x2 : x2, y: cmd === "c" ? cy + y2 : y2 };
      const p3 = { x: cmd === "c" ? cx + x3 : x3, y: cmd === "c" ? cy + y3 : y3 };
      for (let s = 1; s <= 8; s++) {
        const t = s / 8;
        const mt = 1 - t;
        cur.push({
          x: mt ** 3 * p0.x + 3 * mt ** 2 * t * p1.x + 3 * mt * t ** 2 * p2.x + t ** 3 * p3.x,
          y: mt ** 3 * p0.y + 3 * mt ** 2 * t * p1.y + 3 * mt * t ** 2 * p2.y + t ** 3 * p3.y,
        });
      }
      cx = p3.x;
      cy = p3.y;
    } else if (cmd === "Z" || cmd === "z") {
      cx = sx;
      cy = sy;
      flush();
      cmd = "";
    } else if (!isCmd(tokens[i])) {
      i++;
    }
  }
  flush();
  return loops;
}

function offsetPolygonCad(pts, offset) {
  if (pts.length < 3 || Math.abs(offset) < 1e-6) return pts;
  const miter = Math.abs(offset) * 2.5;
  return pts.map((curr, i) => {
    const prev = pts[(i - 1 + pts.length) % pts.length];
    const next = pts[(i + 1) % pts.length];
    const e1x = curr.x - prev.x;
    const e1y = curr.y - prev.y;
    const e2x = next.x - curr.x;
    const e2y = next.y - curr.y;
    const l1 = Math.hypot(e1x, e1y);
    const l2 = Math.hypot(e2x, e2y);
    if (l1 < 1e-7 || l2 < 1e-7) return curr;
    const n1x = e1y / l1;
    const n1y = -e1x / l1;
    const n2x = e2y / l2;
    const n2y = -e2x / l2;
    let bx = n1x + n2x;
    let by = n1y + n2y;
    const bl = Math.hypot(bx, by);
    if (bl < 1e-6) return { x: curr.x + n1x * offset, y: curr.y + n1y * offset };
    bx /= bl;
    by /= bl;
    const dot = Math.max(0.35, bx * n1x + by * n1y);
    const dist = Math.sign(offset) * Math.min(Math.abs(offset / dot), miter);
    return { x: curr.x + bx * dist, y: curr.y + by * dist };
  });
}

/**
 * Tool 2: svg_to_dxf
 * Compiles SVG `<path>`, `<rect>`, `<circle>`, `<polygon>` into standard AutoCAD AC1015 ASCII DXF.
 */
export function svgToDxf(args = {}) {
  const svg = String(args.svg || "");
  if (!svg.includes("<svg")) {
    throw new Error("`svg` must be a valid SVG markup string containing an <svg> root.");
  }

  const widthMm = Number.isFinite(Number(args.widthMm)) && Number(args.widthMm) > 0 ? Number(args.widthMm) : 100;
  const unit = args.unit === "in" ? "in" : "mm";
  const kerfMm = Number.isFinite(Number(args.kerfMm)) ? Number(args.kerfMm) : 0;

  const svgTag = svg.match(/<svg\b[^>]*>/i)?.[0] || "";
  let srcW = 100;
  let srcH = 100;
  const vb = parseAttr(svgTag, "viewBox");
  if (vb) {
    const nums = vb.trim().split(/[\s,]+/).map(Number.parseFloat).filter(Number.isFinite);
    if (nums.length === 4 && nums[2] > 0 && nums[3] > 0) {
      srcW = nums[2];
      srcH = nums[3];
    }
  }

  const contours = [];
  for (const m of svg.matchAll(/<path\b[^>]*>/gi)) {
    const d = parseAttr(m[0], "d");
    if (d) {
      for (const loop of parsePathLoops(d)) contours.push(loop);
    }
  }
  for (const m of svg.matchAll(/<rect\b[^>]*>/gi)) {
    const x = Number.parseFloat(parseAttr(m[0], "x") || "0") || 0;
    const y = Number.parseFloat(parseAttr(m[0], "y") || "0") || 0;
    const w = Number.parseFloat(parseAttr(m[0], "width") || "0") || 0;
    const h = Number.parseFloat(parseAttr(m[0], "height") || "0") || 0;
    if (w > 0 && h > 0) {
      contours.push([
        { x, y },
        { x: x + w, y },
        { x: x + w, y: y + h },
        { x, y: y + h },
      ]);
    }
  }
  for (const m of svg.matchAll(/<circle\b[^>]*>/gi)) {
    const cx = Number.parseFloat(parseAttr(m[0], "cx") || "0") || 0;
    const cy = Number.parseFloat(parseAttr(m[0], "cy") || "0") || 0;
    const r = Number.parseFloat(parseAttr(m[0], "r") || "0") || 0;
    if (r > 0) {
      const pts = [];
      for (let k = 0; k < 32; k++) {
        const ang = (k / 32) * Math.PI * 2;
        pts.push({ x: cx + Math.cos(ang) * r, y: cy + Math.sin(ang) * r });
      }
      contours.push(pts);
    }
  }
  for (const m of svg.matchAll(/<polygon\b[^>]*>/gi)) {
    const raw = parseAttr(m[0], "points") || "";
    const nums = raw.trim().split(/[\s,]+/).map(Number.parseFloat).filter(Number.isFinite);
    const pts = [];
    for (let k = 0; k + 1 < nums.length; k += 2) pts.push({ x: nums[k], y: nums[k + 1] });
    if (pts.length >= 3) contours.push(pts);
  }

  const unitFactor = unit === "in" ? 1 / 25.4 : 1;
  const scale = (widthMm / srcW) * unitFactor;
  const widthUnits = srcW * scale;
  const heightUnits = srcH * scale;
  const halfKerf = kerfMm * 0.5 * unitFactor;
  const insUnits = unit === "in" ? 1 : 4;

  const lines = [
    "0", "SECTION", "2", "HEADER",
    "9", "$ACADVER", "1", "AC1015",
    "9", "$INSUNITS", "70", String(insUnits),
    "9", "$EXTMIN", "10", "0.0000", "20", "0.0000", "30", "0.0000",
    "9", "$EXTMAX", "10", widthUnits.toFixed(4), "20", heightUnits.toFixed(4), "30", "0.0000",
    "0", "ENDSEC",
    "0", "SECTION", "2", "TABLES",
    "0", "TABLE", "2", "LAYER", "70", "1",
    "0", "LAYER", "2", "CUT_LAYER_1", "70", "0", "62", "1", "6", "CONTINUOUS",
    "0", "ENDTAB", "0", "ENDSEC",
    "0", "SECTION", "2", "ENTITIES",
  ];

  let entityCount = 0;
  let vertexCount = 0;
  for (const loop of contours) {
    const srcArea = signedArea(loop);
    if (loop.length < 3 || Math.abs(srcArea) < 1e-6) continue;
    const isHole = srcArea < 0;
    let cadPts = loop.map((p) => ({ x: p.x * scale, y: (srcH - p.y) * scale }));
    const cadArea = signedArea(cadPts);
    if (!isHole && cadArea < 0) cadPts = cadPts.reverse();
    if (isHole && cadArea > 0) cadPts = cadPts.reverse();
    const pts = halfKerf !== 0 ? offsetPolygonCad(cadPts, halfKerf) : cadPts;
    lines.push("0", "LWPOLYLINE", "8", "CUT_LAYER_1", "90", String(pts.length), "70", "1");
    for (const pt of pts) {
      lines.push("10", pt.x.toFixed(4), "20", pt.y.toFixed(4));
    }
    entityCount += 1;
    vertexCount += pts.length;
  }

  lines.push("0", "ENDSEC", "0", "EOF", "");

  return {
    dxf: lines.join("\n"),
    entityCount,
    vertexCount,
    unit,
    kerfMm,
    widthUnits: Number(widthUnits.toFixed(3)),
    heightUnits: Number(heightUnits.toFixed(3)),
  };
}

/**
 * Tool 3: optimize_svg
 */
export function optimizeSvg(args = {}) {
  const input = String(args.svg || "");
  if (!input.includes("<svg")) {
    throw new Error("`svg` must contain an <svg> element.");
  }
  const precision = Number.isFinite(Number(args.precision))
    ? Math.max(0, Math.min(4, Math.round(Number(args.precision))))
    : 2;

  const originalBytes = Buffer.byteLength(input, "utf8");
  let out = input
    .replace(/<!--[\s\S]*?-->/g, "")
    .replace(/<metadata[\s\S]*?<\/metadata>/gi, "")
    .replace(/<sodipodi:namedview[\s\S]*?\/>/gi, "")
    .replace(/\s+(?:inkscape|sodipodi|xmlns:inkscape|xmlns:sodipodi|xmlns:dc|xmlns:cc|xmlns:rdf):?[a-zA-Z0-9_-]*="[^"]*"/g, "")
    .replace(/(\d+\.\d{3,})/g, (m) => {
      const n = Number.parseFloat(m);
      return Number.isFinite(n) ? fmtNum(n, precision) : m;
    })
    .replace(/>\s+</g, "><")
    .replace(/\s{2,}/g, " ")
    .trim();

  if (!out.includes("xmlns=")) {
    out = out.replace("<svg", '<svg xmlns="http://www.w3.org/2000/svg"');
  }

  const optimizedBytes = Buffer.byteLength(out, "utf8");
  const savedPercent =
    originalBytes > 0 ? Math.max(0, Number((((originalBytes - optimizedBytes) / originalBytes) * 100).toFixed(1))) : 0;

  return {
    svg: out,
    originalBytes,
    optimizedBytes,
    savedPercent,
  };
}

export const TOOL_DEFINITIONS = [
  {
    name: "trace_svg_paths",
    description:
      "Trace a 2D pixel grid (`rows` string[] or `grid` number[][]) into simplified closed W3C SVG vector paths with mm or inch dimensions.",
    inputSchema: {
      type: "object",
      properties: {
        rows: {
          type: "array",
          items: { type: "string" },
          description: "Binary ASCII rows where '1' or '#' is foreground and '0' or '.' is background.",
        },
        grid: {
          type: "array",
          items: { type: "array", items: { type: "number" } },
          description: "2D numeric mask (>0 = foreground).",
        },
        color: { type: "string", description: "Hex fill color (default #14161A)." },
        tolerance: { type: "number", description: "Douglas-Peucker tolerance (default 0.6)." },
        widthMm: { type: "number", description: "Physical output width in mm (default 100)." },
        unit: { type: "string", enum: ["mm", "in"], description: "Physical dimension unit." },
      },
    },
  },
  {
    name: "svg_to_dxf",
    description:
      "Compile SVG <path>, <rect>, <circle>, and <polygon> elements into standard AutoCAD AC1015 ASCII DXF (LWPOLYLINE entities) with optional laser kerf compensation.",
    inputSchema: {
      type: "object",
      required: ["svg"],
      properties: {
        svg: { type: "string", description: "Raw SVG markup string." },
        widthMm: { type: "number", description: "Target physical width in mm (default 100)." },
        unit: { type: "string", enum: ["mm", "in"], description: "CAD $INSUNITS unit (mm=4, in=1)." },
        kerfMm: { type: "number", description: "Laser kerf width in mm (default 0)." },
      },
    },
  },
  {
    name: "optimize_svg",
    description:
      "Clean and compress SVG markup by stripping XML comments, editor metadata, and extra numeric precision.",
    inputSchema: {
      type: "object",
      required: ["svg"],
      properties: {
        svg: { type: "string", description: "Raw SVG markup string." },
        precision: { type: "number", description: "Decimal places to keep (0-4, default 2)." },
      },
    },
  },
];

export function handleJsonRpcMessage(msg) {
  if (!msg || typeof msg !== "object") return null;
  const { id, method, params } = msg;

  // Notifications have no id and require no response
  if (method === "notifications/initialized" || method === "notifications/cancelled") {
    return null;
  }

  if (method === "initialize") {
    return {
      jsonrpc: "2.0",
      id,
      result: {
        protocolVersion: SERVER_INFO.protocolVersion,
        capabilities: { tools: {} },
        serverInfo: { name: SERVER_INFO.name, version: SERVER_INFO.version },
      },
    };
  }

  if (method === "ping") {
    return { jsonrpc: "2.0", id, result: {} };
  }

  if (method === "tools/list") {
    return { jsonrpc: "2.0", id, result: { tools: TOOL_DEFINITIONS } };
  }

  if (method === "tools/call") {
    const toolName = params?.name;
    const toolArgs = params?.arguments || {};
    try {
      let data;
      if (toolName === "trace_svg_paths") data = traceSvgPaths(toolArgs);
      else if (toolName === "svg_to_dxf") data = svgToDxf(toolArgs);
      else if (toolName === "optimize_svg") data = optimizeSvg(toolArgs);
      else {
        return {
          jsonrpc: "2.0",
          id,
          error: { code: -32601, message: `Unknown tool: ${toolName}` },
        };
      }
      return {
        jsonrpc: "2.0",
        id,
        result: {
          content: [{ type: "text", text: JSON.stringify(data, null, 2) }],
          structuredContent: data,
        },
      };
    } catch (err) {
      return {
        jsonrpc: "2.0",
        id,
        result: {
          isError: true,
          content: [{ type: "text", text: err instanceof Error ? err.message : String(err) }],
        },
      };
    }
  }

  if (id !== undefined) {
    return {
      jsonrpc: "2.0",
      id,
      error: { code: -32601, message: `Method not found: ${method}` },
    };
  }
  return null;
}

function runStdioServer() {
  let buffer = "";
  let useContentLength = false;

  const sendResponse = (resp) => {
    const json = JSON.stringify(resp);
    if (useContentLength) {
      const bytes = Buffer.byteLength(json, "utf8");
      process.stdout.write(`Content-Length: ${bytes}\r\n\r\n${json}`);
    } else {
      process.stdout.write(`${json}\n`);
    }
  };

  process.stdin.setEncoding("utf8");
  process.stdin.on("data", (chunk) => {
    buffer += chunk;

    while (buffer.length > 0) {
      if (buffer.startsWith("Content-Length:")) {
        useContentLength = true;
        const headerEnd = buffer.indexOf("\r\n\r\n");
        if (headerEnd < 0) break;
        const header = buffer.slice(0, headerEnd);
        const match = header.match(/Content-Length:\s*(\d+)/i);
        if (!match) {
          buffer = buffer.slice(headerEnd + 4);
          continue;
        }
        const len = Number.parseInt(match[1], 10);
        const bodyStart = headerEnd + 4;
        if (Buffer.byteLength(buffer.slice(bodyStart), "utf8") < len) break;
        const rawBuf = Buffer.from(buffer.slice(bodyStart), "utf8");
        const body = rawBuf.subarray(0, len).toString("utf8");
        buffer = rawBuf.subarray(len).toString("utf8");
        try {
          const resp = handleJsonRpcMessage(JSON.parse(body));
          if (resp) sendResponse(resp);
        } catch {
          sendResponse({ jsonrpc: "2.0", id: null, error: { code: -32700, message: "Parse error" } });
        }
      } else {
        const nl = buffer.indexOf("\n");
        if (nl < 0) break;
        const line = buffer.slice(0, nl).trim();
        buffer = buffer.slice(nl + 1);
        if (!line) continue;
        try {
          const resp = handleJsonRpcMessage(JSON.parse(line));
          if (resp) sendResponse(resp);
        } catch {
          sendResponse({ jsonrpc: "2.0", id: null, error: { code: -32700, message: "Parse error" } });
        }
      }
    }
  });
}

function runCli() {
  const argv = process.argv.slice(2);
  if (argv.includes("--version") || argv.includes("-v")) {
    console.log(`${SERVER_INFO.name} ${SERVER_INFO.version}`);
    return;
  }
  if (argv.includes("--help") || argv.includes("-h")) {
    console.log(
      `${SERVER_INFO.name} v${SERVER_INFO.version}\n` +
        `Zero-dependency MCP stdio server for local SVG tracing, AutoCAD AC1015 DXF export, and SVG optimization.\n\n` +
        `Usage:\n` +
        `  svg-vectorize-mcp              Start MCP JSON-RPC 2.0 stdio server\n` +
        `  svg-vectorize-mcp --self-test  Run deterministic geometry smoke check\n` +
        `  svg-vectorize-mcp --version    Print version\n`
    );
    return;
  }
  if (argv.includes("--self-test")) {
    const traced = traceSvgPaths({
      rows: [
        "000000",
        "011110",
        "010010",
        "011110",
        "000000",
      ],
      widthMm: 50,
    });
    const dxf = svgToDxf({ svg: traced.svg, widthMm: 50, kerfMm: 0.15, unit: "mm" });
    const opt = optimizeSvg({ svg: `<!-- editor bloat -->\n${traced.svg}`, precision: 2 });
    if (traced.contourCount < 2 || dxf.entityCount < 2 || opt.optimizedBytes >= opt.originalBytes) {
      console.error("Self-test failed");
      process.exit(1);
    }
    console.log(
      JSON.stringify({
        ok: true,
        tracedContours: traced.contourCount,
        dxfEntities: dxf.entityCount,
        savedPercent: opt.savedPercent,
      })
    );
    return;
  }
  runStdioServer();
}

const isMain = process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href;
if (isMain) {
  runCli();
}
