import test from "node:test";
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { optimizeSvg, svgToDxf, traceSvgPaths } from "./index.mjs";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const BIN_PATH = path.join(__dirname, "index.mjs");

test("trace_svg_paths extracts outer contour and interior cutout hole into valid SVG", () => {
  const res = traceSvgPaths({
    rows: [
      "00000000",
      "01111110",
      "01111110",
      "01100110",
      "01100110",
      "01111110",
      "01111110",
      "00000000",
    ],
    color: "#E04F26",
    widthMm: 80,
    unit: "mm",
  });

  assert.equal(res.contourCount, 2, "Should trace 1 outer loop + 1 inner hole loop");
  assert.ok(res.svg.includes('<svg xmlns="http://www.w3.org/2000/svg"'));
  assert.ok(res.svg.includes('width="80mm"'));
  assert.ok(res.svg.includes('fill="#E04F26"'));
});

test("svg_to_dxf produces valid AutoCAD AC1015 ASCII DXF with LWPOLYLINE and kerf", () => {
  const sampleSvg =
    '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 100 100">' +
    '<rect x="10" y="10" width="80" height="80" fill="#14161A" />' +
    '<circle cx="50" cy="50" r="20" fill="#E04F26" />' +
    "</svg>";

  const res = svgToDxf({ svg: sampleSvg, widthMm: 100, unit: "mm", kerfMm: 0.2 });

  assert.equal(res.entityCount, 2);
  assert.ok(res.dxf.includes("AC1015"));
  assert.ok(res.dxf.includes("$INSUNITS\n70\n4"));
  assert.ok(res.dxf.includes("0\nLWPOLYLINE\n"));
  assert.ok(res.dxf.trimEnd().endsWith("EOF"));
});

test("optimize_svg removes editor metadata, comments, and excessive decimals", () => {
  const bloated = `
    <!-- Inkscape export -->
    <svg xmlns="http://www.w3.org/2000/svg" inkscape:version="1.3" viewBox="0 0 100 100">
      <metadata><rdf:RDF>heavy metadata block here</rdf:RDF></metadata>
      <path d="M 10.123456 20.987654 L 90.000001 20.000000 Z" fill="#14161A" />
    </svg>
  `;
  const res = optimizeSvg({ svg: bloated, precision: 2 });

  assert.ok(!res.svg.includes("<!--"));
  assert.ok(!res.svg.includes("<metadata"));
  assert.ok(!res.svg.includes("inkscape:version"));
  assert.ok(res.svg.includes("10.12 20.99"));
  assert.ok(res.optimizedBytes < res.originalBytes);
  assert.ok(res.savedPercent > 20);
});

test("MCP stdio JSON-RPC server handles initialize, tools/list, and all 3 tools/call end-to-end", async () => {
  const child = spawn(process.execPath, [BIN_PATH], {
    stdio: ["pipe", "pipe", "pipe"],
  });

  const responses = [];
  let stderrText = "";
  child.stderr.on("data", (chunk) => {
    stderrText += chunk.toString("utf8");
  });

  const collectDone = new Promise((resolve, reject) => {
    let buf = "";
    const timer = setTimeout(
      () => reject(new Error(`Timeout waiting for MCP responses. Got ${responses.length}`)),
      5000
    );
    child.stdout.on("data", (chunk) => {
      buf += chunk.toString("utf8");
      const lines = buf.split("\n");
      buf = lines.pop() ?? "";
      for (const line of lines) {
        if (!line.trim()) continue;
        responses.push(JSON.parse(line));
        if (responses.length >= 5) {
          clearTimeout(timer);
          resolve();
        }
      }
    });
    child.on("error", (err) => {
      clearTimeout(timer);
      reject(err);
    });
  });

  const messages = [
    { jsonrpc: "2.0", id: 1, method: "initialize", params: { protocolVersion: "2024-11-05" } },
    { jsonrpc: "2.0", method: "notifications/initialized" },
    { jsonrpc: "2.0", id: 2, method: "tools/list" },
    {
      jsonrpc: "2.0",
      id: 3,
      method: "tools/call",
      params: {
        name: "trace_svg_paths",
        arguments: { rows: ["0000", "0110", "0110", "0000"], widthMm: 40 },
      },
    },
    {
      jsonrpc: "2.0",
      id: 4,
      method: "tools/call",
      params: {
        name: "svg_to_dxf",
        arguments: {
          svg: '<svg viewBox="0 0 20 20"><rect x="2" y="2" width="16" height="16" /></svg>',
          widthMm: 50,
          unit: "in",
          kerfMm: 0.15,
        },
      },
    },
    {
      jsonrpc: "2.0",
      id: 5,
      method: "tools/call",
      params: {
        name: "optimize_svg",
        arguments: {
          svg: '<svg viewBox="0 0 10 10"><!-- drop --><path d="M1.2345 2.3456 L9 9 Z" /></svg>',
          precision: 1,
        },
      },
    },
  ];

  for (const m of messages) {
    child.stdin.write(`${JSON.stringify(m)}\n`);
  }

  await collectDone;
  child.stdin.end();
  child.kill();

  assert.equal(stderrText, "");
  assert.equal(responses[0].result.serverInfo.name, "svg-vectorize-mcp");
  assert.equal(responses[1].result.tools.length, 3);
  assert.deepEqual(
    responses[1].result.tools.map((t) => t.name),
    ["trace_svg_paths", "svg_to_dxf", "optimize_svg"]
  );
  assert.equal(responses[2].result.structuredContent.contourCount, 1);
  assert.equal(responses[3].result.structuredContent.entityCount, 1);
  assert.equal(responses[3].result.structuredContent.unit, "in");
  assert.ok(responses[3].result.structuredContent.dxf.includes("$INSUNITS\n70\n1"));
  assert.ok(responses[4].result.structuredContent.svg.includes("1.2 2.3"));
});
