# stainedglass

Coloured panes for Claude Code replies, inline panels, and an inline progress overview. Right in the terminal.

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

Inline code is blue, file paths are blue, numbers are pink, and bold lead-ins are pink. A list of choices becomes a keyed decision box, with the recommended choice in green. A plan put up for a go-ahead ("… Go?") draws as numbered steps, with the word to reply on a cyan chip. `==text==` gets a yellow highlighter, and Claude is asked to put it on what a reply asks of you ("Should I `==push it==`?"), or else the one fact you must act on, at most once a reply. A `>` callout is shaded, but a quote introduced by a line ending in a colon ("Draft for the team:") is material to copy, so it draws as a plain text block; Claude is asked to put drafts and messages in a ` ```text ` fence to begin with. And a `show` table cell `{heat, max}` is shaded by its value. Code sits between markdown fences, so a copy pastes cleanly.

A click on a box's title copies the box: its markdown goes on the clipboard as written, heading and all, without the border. An untitled box shows a dim `copy` where its title would be, and a Bash `Output` box copies all of its output, not only the lines it shows. The summaries Claude Code writes of the text between tool calls are boxed too, titled `summary`. Clicks need the fullscreen renderer.

![A reply with a dim copy label on an untitled box, a blue Root cause title, and a decision box titled with its question](docs/copy.svg)

![A show panel: banner, step strip, a regions table with segmented state bars, CPU gauges and a totals row, a timeline with stacked labels, and a still-open list](docs/show.svg)

**Panels.** Claude draws these with the `show` tool. It can use:
- banners
- step strips
- key/value boxes
- option grids
- tables with gauge cells, segmented bars, heat cells and a totals row
- timelines with numbers or ISO timestamps

A gauge with no target is progress: cyan while it fills, green when complete. A gauge with a target is capacity, and turns red at its max.

**`/progress`** draws where the work stands right under the command, in the transcript. No pane opens and no model turn is spent: the plugin reads git, `gh` and the session itself.
- **Arc:** a strip from what shipped, through what is in review, to what is left, and a gauge of how much has shipped. With `.planning/`, its phases, plans and commit timeline take the strip's place.
- **Pull requests:** only the ones this session touched, split into *In review* and *Shipped*, each a link.
- **Still to do:** what is waiting on you, failing tests, open tasks, the last *Still to do* or *Next steps* list in a reply, plan items, and unpushed or uncommitted work.
- **Investigations** that changed no code also list what they found.

Run it again to update; each earlier run keeps what it showed. If you already have a `/progress` of your own, it registers as `/stainedglass-progress`.

**Anchors** (off by default). Claude can look up earlier work in a repo, across sessions.
- **What is kept:** each turn that found something, asked for a decision, left work to do or committed becomes an anchor, `a1`, `a2` and so on. The first session reads them back from the repo's earlier transcripts. A dim `◆ a12 · slug` under a reply names its anchor, so "go back to a12" means the same turn to you and to Claude.
- **Decisions:** when your reply settles a choice in your own words (a steer, a no, a constraint), Claude keeps it with the `anchor` tool, along with why.
- **`recall`:** Claude's lookup. Its description lists the latest anchors; `{id}` returns that turn's full reply and the message that asked for it, `{query}` searches them all, and kept decisions rank first.
- **Turning it on:** in `/config`, by adding `--config anchors=true` to the install command, or by setting `pluginConfigs.stainedglass.options.anchors` to `true` in `settings.json`. Left off, nothing is read at session start and there is no `recall` or `anchor` tool. On, the record is read a little at each session start and finished the first time Claude calls `recall`.

In a test on this repo, four fresh sessions answered questions about earlier work with and without `recall`. With it, they answered the two questions whose reasons live only in the conversation, faster. Without it, they guessed or said they couldn't tell.

![An Edit row with green and red diff bands, followed by a boxed reply](docs/edit.svg)

**Tool rows** collapse to one line. Edits show their hunks on diff bands. Bash commands are highlighted as shell, and a heredoc body is highlighted in the language that reads it. Test runs get a pass/fail verdict bar.

**`/stainedglass-configure`** opens a pane for choosing the colours: each frame (findings, changes, risks, danger, plans, done, questions, other), inline code, paths, numbers, lead-ins, links, bullets, the highlighter and the reply chip. Each row shows a sample of its colour. A pick is kept for later sessions at once, and the replies already on screen take it when you close the pane; *Reset colours* puts the defaults back. ↑↓ move between rows, ←→ step the focused row through its colours, and Enter lists them all. The same pane switches anchors on or off, and the highlight guidance Claude is given.

Colours come from your terminal's theme. Shading (highlights, reply chips, heat cells, callouts) sets its own text colour as well, so it reads in light and dark.

## Install

```bash
claude plugin install stainedglass --marketplace synaesthetik/stainedglass
```

Or run `/plugin install stainedglass --marketplace synaesthetik/stainedglass` at a Claude Code prompt. It takes effect straight away. Tested on Claude Code 2.1.347.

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

A plugin loaded from a folder reloads in every running session when its files change, a branch switch included. To keep work in progress out of your other sessions, load a separate worktree on `main` and develop in the clone:

```bash
git -C ~/code/stainedglass worktree add --detach ~/code/stainedglass-live origin/main
export CLAUDE_CODE_PLUGIN_DIRS="$HOME/code/stainedglass-live"
```
