# stainedglass

Coloured panes for Claude Code replies, inline panels, and a live progress pane. Right in the terminal.

![A reply drawn by stainedglass: a blue root-cause box, a purple change box, an orange risk box, a fenced bash block and a magenta decision box](docs/reply.svg)

**Replies.** The frame colour says what a chunk is:
- findings: blue
- changes: purple
- risks: orange
- danger: red
- plans: cyan
- done: green
- questions: magenta
- everything else: gold

Inline code is blue, file paths are blue, numbers are pink, and bold lead-ins are pink. A list of choices becomes a keyed decision box, with the recommended choice in green. Code sits between markdown fences, so a copy pastes cleanly.

![A show panel: banner, step strip, a regions table with segmented state bars, CPU gauges and a totals row, a timeline with stacked labels, and a still-open list](docs/show.svg)

**Panels.** Claude draws these with the `show` tool. It can use:
- banners
- step strips
- key/value boxes
- option grids
- tables with gauge cells, segmented bars and a totals row
- timelines with numbers or ISO timestamps

A gauge with no target is progress: cyan while it fills, green when complete. A gauge with a target is capacity, and turns red at its max.

![The progress pane: session banner, arc strip, a table of turns with their stage and activity, findings, and the agent that ran](docs/progress.svg)

**`/progress`** docks a pane beside the chat that follows the session turn by turn: Asked → Found → Changed → Verified → Waiting on you. The plugin builds it by itself, so no model turn is spent, and it redraws on every tool call.
- **Investigations** (reads, commands, agents, web) lead with the arc, and show findings, agents and the open question.
- **Code work** (edits, commits) leads with the repo: `.planning/` phases and plans, branch state, and open PRs as links. The arc follows in compact form.

It refreshes every 5 minutes, and `r` refreshes it now. If you already have a `/progress` of your own, it registers as `/stainedglass-progress`.

![An Edit row with green and red diff bands, followed by a boxed reply](docs/edit.svg)

**Tool rows** collapse to one line. Edits show their hunks on diff bands. Bash commands are highlighted as shell, and a heredoc body is highlighted in the language that reads it. Test runs get a pass/fail verdict bar.

All colours come from your terminal's theme, so it works in light and dark.

## Install

```bash
claude plugin install stainedglass --marketplace synaesthetik/stainedglass
```

Or run `/plugin install stainedglass --marketplace synaesthetik/stainedglass` at a Claude Code prompt. It takes effect straight away. Tested on Claude Code 2.1.337.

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

When a watched task finishes (a rollout, a plan or apply, a CI run), Claude draws one status panel for it, and draws a failure as loudly as a success. For a panel that keeps updating, pair a read-only collect script with `/loop`:

```text
/loop 1m Run ./collect.sh, then redraw the rollout panel in the same layout
(banner, phases, pods table with cpu/mem gauges, cluster kv). Flag changes
since the last tick in the banner.
```

## For other mods

A mod that works on one sentence or table row of a reply at a time, to highlight it or attach a note, can ask stainedglass for the reply's units:

```tsx
// stainedglass writes its `prose` flag false at session start. Turning that write to true asks for units.
on('state.set', { plugin: 'stainedglass', key: 'prose' }, ($, e, next) => next({ ...e, value: true }))

// Each frame of a reply is then raised as the `prose` component. Wrap its units, or call next(e) to leave it.
on('ui.render', { plugin: 'stainedglass', component: 'prose' }, ($, e) => {
  const { Box } = $.ui.resolve(e)
  return <Box flexDirection="column">{e.props.units.map(u => <Box key={u.id}>{u.drawn}</Box>)}</Box>
})
```

A unit is a sentence, a list item's sentence, a table row, an option or a fenced block, drawn four cells narrower than its frame so a mark fits beside it. Its `source` is the markdown it came from; a table rule or a blank line has none. `Prose` and `ProseUnit` in `types/index.d.ts` describe the props. With no mod asking, a reply draws exactly as before.

## Development

```bash
git clone https://github.com/synaesthetik/stainedglass ~/code/stainedglass
claude --plugin-dir ~/code/stainedglass
claude plugin test ~/code/stainedglass
```
