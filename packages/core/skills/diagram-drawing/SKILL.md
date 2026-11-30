---
name: diagram-drawing
description: Draw clear, readable diagrams using Mermaid or inline SVG rendered directly in the neko Web UI. Use whenever the user asks to draw, visualize, or illustrate an architecture, flowchart, sequence, state machine, ER/class diagram, neural network topology, geometry, or technical schematic.
---

# Diagram Drawing

The neko Web UI renders fenced `mermaid` and `svg` code blocks inline with Diagram/Source switching, zoom/pan preview, and SVG download. Choose the right format for the geometry of the diagram instead of forcing everything into one syntax.

## Choosing the Right Format

- **Use `mermaid`** when automatic graph layout helps: flowcharts, sequence diagrams, state machines, ER diagrams, class diagrams, Gantt charts, timelines, mindmaps, and git graphs.
- **Use `svg`** when exact coordinates, strict node ordering, or dense straight connections matter: neural network layers (e.g., `nn.Linear(5, 6)`), mathematical or geometric schematics, matrix/tensor layouts, signal waveforms, or custom layered architecture illustrations where Mermaid's orthogonal edge routing would tangle wires or reorder nodes.
- **Use plain ASCII** only when the user explicitly asks for plain text / terminal-friendly output or a tiny 3-line inline sketch.

## Mermaid Guidelines

- Always quote node labels that contain non-ASCII text, spaces, parentheses, brackets, or colons:
  - Good: `A["Input Layer (5 nodes)"]`
  - Avoid: `A[Input Layer (5 nodes)]`
- Avoid drawing dense complete bipartite graphs (>12 crossing edges) in `flowchart` — dagre routes them like circuit boards and may reorder nodes. Either summarize the dense layer as a single transform node (e.g., `W (6x5)`) or switch to `svg`.
- Use only standard Mermaid diagram types (`flowchart`, `sequenceDiagram`, `stateDiagram-v2`, `classDiagram`, `erDiagram`, `gantt`, `pie`, `mindmap`, `timeline`, `gitGraph`, `xychart-beta`).

## SVG Guidelines

- Always fence the diagram with ` ```svg ` (not ` ```xml `) and include a valid root `<svg>` element with an explicit `viewBox` and `xmlns`:
  ```svg
  <svg viewBox="0 0 640 380" xmlns="http://www.w3.org/2000/svg">
    ...
  </svg>
  ```
- **Pure SVG only**: use standard vector primitives (`<rect>`, `<circle>`, `<ellipse>`, `<line>`, `<polyline>`, `<polygon>`, `<path>`, `<text>`, `<tspan>`, `<g>`, `<defs>`, `<marker>`, `<linearGradient>`, `<radialGradient>`, `<style>`). Never use `<foreignObject>`, `<script>`, SMIL animations (`<animate>`, `<set>`, `<animateTransform>`), event attributes (`onload`, `onclick`), or external URLs — the UI strips them for security.
- **Layout and legibility**:
  - Keep generous outer padding (at least 24px from `viewBox` edges) so labels and strokes are never clipped.
  - Space nodes and labels cleanly so text never overlaps lines or sibling boxes; use `text-anchor="middle"` and `dominant-baseline="central"` for centered node labels.
  - For dense connections (such as fully connected neural layers), draw lines BEFORE nodes (so circles sit cleanly on top) and use low opacity (`stroke-opacity="0.3"` to `0.45`) with thin strokes (`1.2`–`1.6`).
  - Design for a light paper canvas (dark ink `#222731` / `#334155`, soft pastel node fills with crisp borders) — the Web UI displays SVGs on a light canvas even in dark theme so diagrams remain legible across all themes.
- **Delivery**: output the fenced diagram directly in your reply. Do not instruct the user to save the SVG to a file and open it in a browser unless they specifically asked for a saved file.
