# whatamievendoing

A local web page, started from the command line, that shows one person's GitHub PRs and Linear tickets as a floating board of linked cards.
It only reads from GitHub and Linear, and the page is served only to this machine.

![The board, with made-up data](docs/board.png)

## Before you start

Requires Node 22 or newer.

Connect GitHub first. The server will not start without it.

- Set `WHATAMIEVENDOING_ORG` to the GitHub organisation to watch, either in the environment or in `.env` at the top of the repo.
- Either run `gh auth login` once (the page uses `gh auth token`), or set `GITHUB_TOKEN` to a token that can read the organisation's pull requests.

Linear is optional. Without a key, the page shows the Linear data saved on this machine instead of asking Linear. To connect it, see below.

## Start it

```sh
npm ci
npm start
```

The board opens at `http://127.0.0.1:8787`. Pass `-- --port 9000` to use another port, or `-- --no-open` to leave the browser alone. The board refreshes itself every five minutes. The Refresh button at the top left refreshes it now.

## Connect Linear

Make a read-only personal API key in Linear's account settings, and add it to `.env` at the top of the repo, next to `WHATAMIEVENDOING_ORG`:

```sh
WHATAMIEVENDOING_ORG=your-org
LINEAR_API_KEY=your-read-only-key
```

`.env` is in `.gitignore`. Never commit the key, and never paste it into an issue.

## Hide labels

`config.json` in the repo root names the Linear labels and label groups that the board leaves off every ticket. The committed file hides the Triage group, so its labels never show:

```json
{
  "hiddenLabels": [],
  "hiddenLabelGroups": ["Triage"]
}
```

`hiddenLabels` are single label names. `hiddenLabelGroups` are Linear label group names, and every label in such a group is hidden. Names match whole, ignoring capitals and spaces at the ends. Pull request labels are not affected. A list left out of the file counts as empty. With no file, nothing is hidden. The file is read at start, so restart the board after you change it. A broken file, a list that is not a list of strings, or a key other than these two stops the start, with a message that names the file.

Groups come from Linear. Without `LINEAR_API_KEY` the board reads the saved `data/linear.json`, and a file saved before label groups were read has no group on its labels. Its Triage labels then still show, until you replace the file with a snapshot that includes label groups. To hide them meanwhile, list their names in `hiddenLabels`.

## Two views

The board has two views, built from the same tickets and PRs.

- **Me** (`http://127.0.0.1:8787/`) groups the board around you: your own tickets and PRs first, then what you could review or pick up.
- **Team** (`http://127.0.0.1:8787/?view=team`) is the same board for anyone, so it does not depend on who is looking. It shows every ticket in the current cycle and every open PR, in five groups: In Progress/TODO, In Review, Sprint backlog, Other CBH PRs and Done. Your own tickets look like anyone's.

Switch with the Me and Team links beside the status pill at the top left. The current view is in bold and underlined. Each view keeps its own card positions, zoom and pan, so switching back finds the board where you left it.

## Move around

- Drag a card to move it. Drag a cloud (a group, or a subgroup inside one) to move all its cards together.
- Drag the background to pan. Hold Space and drag anywhere to pan, or drag with the middle button.
- The mouse wheel pans. Ctrl and the wheel zoom.
- Arrow keys pan. `+` and `=` zoom in, `-` zooms out, `0` shows everything, and `b` goes back to the last view.
- The `−`, `+`, `All` and `Back` buttons at the top right do the same. Click the minimap to move there.
- The labels at the screen edges name a group or card that is off screen. Click one to go there.
- Click a link line, or a card's link button (Tab reaches it after the card), to frame both ends of the link at a zoom where the titles are readable. If both ends don't fit at that zoom, the page centres on one end instead, at that zoom. A line click goes to the end that is not fully on screen (to the source, if both are on screen). A card's link button goes to the other card. `b` or the Back button returns to where you were.
- Panning with a trackpad does not work yet (issue #9).

## Status

The pill at the top left says how old the board is. Hover it to see GitHub's and Linear's own ages. Click it (or press Enter or Space on it) to keep them open. Escape, or a second click, closes them, and hovering does not open them again until the pointer has left the pill and come back. When a source fails, the pill turns orange and says which one, and the details show the source's own message. If the server has stopped, the pill says so: start it again in your terminal, and the page catches up by itself. On a window 480 px wide or narrower, the pill moves to the bottom left.

## Test

```sh
npm test
```

## Lint

```sh
npm run lint
```
