# stainedglass

Coloured panes for Claude Code replies, plus inline tables, gauges and timelines. Right in the terminal.

![A reply drawn by stainedglass: a blue root-cause box, a purple diff, a yellow risk box and a magenta decision box](docs/reply.svg)

The frame colour says what a chunk is: **findings** blue, **changes** purple, **risks** yellow, **danger** red, **plans** cyan, **done** green, **questions** magenta. A closing question with options becomes a keyed decision box, with the recommended one in green.

![An htop-style rollout panel: banner, step strip, pods table with CPU and memory gauges, cluster stats and a latency timeline](docs/show.svg)

Claude can draw panels like this with the `show` tool: banners, tables with gauge cells, key/value boxes, step strips, option grids and timelines.

![An Edit row with green and red diff bands, followed by a boxed reply](docs/edit.svg)

Tool rows collapse to one line, edits show their hunks on diff bands, and code blocks are highlighted between markdown fences, so a copy pastes as markdown.

All colours come from your terminal's own 16-colour theme, so it works in light and dark.

## Install

```bash
claude plugin install stainedglass --marketplace synaesthetik/stainedglass
```

Or `/plugin install stainedglass --marketplace synaesthetik/stainedglass` at a Claude Code prompt. It takes effect straight away. Tested on Claude Code 2.1.329.

```bash
claude plugin update stainedglass
claude plugin disable stainedglass
claude plugin uninstall stainedglass
```

## Getting visuals

Name the shape you want:

- "Compare these instance types in a table, with gauges for memory and cost."
- "Show the migration as a step strip."
- "Put each endpoint's p95 on a timeline against the 300ms target."

For a live panel, pair a read-only collect script with `/loop`:

```text
/loop 1m Run ./collect.sh, then redraw the rollout panel in the same layout
(banner, phases, pods table with cpu/mem gauges, cluster kv). Flag changes
since the last tick in the banner.
```

## Development

```bash
git clone https://github.com/synaesthetik/stainedglass ~/code/stainedglass
claude --plugin-dir ~/code/stainedglass
claude plugin test ~/code/stainedglass
```
