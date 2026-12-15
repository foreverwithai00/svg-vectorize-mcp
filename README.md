# `svg-vectorize-mcp`

Zero-dependency local **Model Context Protocol (MCP)** server and CLI for deterministic SVG path tracing, AutoCAD AC1015 ASCII DXF conversion with laser kerf compensation, and SVG optimization.

- **Website**: [SVGCut Studio](https://svgcutstudio.com) ([MCP Docs](https://svgcutstudio.com/mcp)) — 100% local execution, 0 external API keys, 0 KB uploaded.
- **Repository**: [github.com/foreverwithai00/svg-vectorize-mcp](https://github.com/foreverwithai00/svg-vectorize-mcp)

## Tools Included

1. **`trace_svg_paths`** — Converts binary pixel grids (`rows` or `grid`) into clean closed W3C `<svg>` vector paths (supporting outer contours and interior cutout holes) with physical `mm` or `in` dimensions.
2. **`svg_to_dxf`** — Compiles SVG `<path>`, `<rect>`, `<circle>`, and `<polygon>` geometry into AutoCAD AC1015 ASCII DXF (`LWPOLYLINE` entities) with `$INSUNITS` (`mm` / `in`) and optional laser `kerfMm` offset.
3. **`optimize_svg`** — Strips XML comments, Inkscape/Sodipodi/Illustrator metadata, and extra numeric precision while reporting exact byte savings.

## Claude Desktop / Cursor Configuration

```bash
git clone https://github.com/foreverwithai00/svg-vectorize-mcp.git
cd svg-vectorize-mcp
node --test ./test.mjs
```

```json
{
  "mcpServers": {
    "svg-vectorize-mcp": {
      "command": "node",
      "args": ["/path/to/svg-vectorize-mcp/index.mjs"]
    }
  }
}
```

## CLI & Tests

```bash
node ./index.mjs --self-test
node --test ./test.mjs
```

## Glama MCP Server Listing

<a href="https://glama.ai/mcp/servers/foreverwithai00/svg-vectorize-mcp">
  <img width="380" height="200" src="https://glama.ai/mcp/servers/foreverwithai00/svg-vectorize-mcp/badge" alt="svg-vectorize-mcp MCP server" />
</a>

Visit the [Glama MCP server listing](https://glama.ai/mcp/servers/foreverwithai00/svg-vectorize-mcp) to:

- browse the server's tools and check its quality score
- test the server online using [MCP Inspector](https://glama.ai/mcp/inspector)

## License

MIT
