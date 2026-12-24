# Theme tokens

The one list of what every theme file (`css/themes/<id>.css`) must declare, in `:root[data-look="<id>"]{...}`. The page picks a theme by `data-look` on `<html>`. A token is added or dropped here and nowhere else.

- **colour**: written `light-dark(#rrggbb, #rrggbb)` (light scheme, dark scheme), six hex digits each, so the contrast tests can read it.
- **any**: any CSS value of the kind named; it may use `light-dark()`, gradients, other tokens (`var(--ink)`) and the theme's own `--helpers`.

The board's own styles paint only with these tokens and hold no colour, shadow, radius or font of their own.

| token | kind | what it paints |
|---|---|---|
| `--font-text` | any | font family of the page's text, cards and buttons |
| `--font-head` | any | font family of group titles and the page title |
| `--font-code` | any | font family of ticket ids, PR numbers and branch names |
| `--page-bg` | any | `background` of the page |
| `--page-ink` | colour | text on the page: the title and group titles |
| `--page-ink-soft` | colour | quieter text on the page: the sources line and the footer |
| `--panel-bg` | any | `background` of the header and status panels |
| `--border` | any | `border` of panels, cards and group frames |
| `--radius` | any | corner radius of panels, cards and buttons |
| `--bundle-radius` | any | corner radius of the one frame round a bundle's two columns |
| `--bundle-seam-radius` | any | corner radius of the cards in a framed column where they touch |
| `--bundle-step-radius` | any | the most a frame's curve inwards gets, where its two columns differ in height |
| `--panel-shadow` | any | `box-shadow` of panels and cards |
| `--ink` | colour | text on a panel |
| `--ink-soft` | colour | quieter text on a panel: times, counts, error text |
| `--focus` | colour | the keyboard focus ring |
| `--focus-halo` | colour | a ring around the focus ring, so it shows on any colour |
| `--button-bg` | any | `background` of the buttons |
| `--button-ink` | colour | text of the buttons |
| `--button-border` | any | `border` of the buttons |
| `--warn-bg` | colour | background of the status pill while a source or the server is failing |
| `--warn-ink` | colour | text of the status pill while a source or the server is failing |
| `--card-ready-bg` | colour | background of a PR card whose turn is `ready` |
| `--card-ready-ink` | colour | text on a PR card whose turn is `ready` |
| `--card-ci-pending-bg` | colour | background of a PR card whose turn is `ci-pending` |
| `--card-ci-pending-ink` | colour | text on a PR card whose turn is `ci-pending` |
| `--card-ci-failing-bg` | colour | background of a PR card whose turn is `ci-failing` |
| `--card-ci-failing-ink` | colour | text on a PR card whose turn is `ci-failing` |
| `--card-reviewer-bg` | colour | background of a PR card whose turn is `reviewer` |
| `--card-reviewer-ink` | colour | text on a PR card whose turn is `reviewer` |
| `--card-author-bg` | colour | background of a PR card whose turn is `author` |
| `--card-author-ink` | colour | text on a PR card whose turn is `author` |
| `--card-draft-bg` | colour | background of a PR card whose turn is `draft` |
| `--card-draft-ink` | colour | text on a PR card whose turn is `draft` |
| `--card-branch-bg` | colour | background of a branch card |
| `--card-branch-ink` | colour | text on a branch card |
| `--card-ticket-bg` | colour | background of a ticket card |
| `--card-ticket-ink` | colour | text on a ticket card |
| `--card-mine-bg` | colour | background of a ticket card assigned to the viewer |
| `--card-mine-ink` | colour | text on a ticket card assigned to the viewer |
| `--ci-pass-bg` | colour | background of the round icon for passing checks: a green circle with a check |
| `--ci-pass-ink` | colour | the check on the round icon for passing checks |
| `--ci-fail-bg` | colour | background of the round icon for failing checks: a red circle with an x |
| `--ci-fail-ink` | colour | the x on the round icon for failing checks |
| `--ci-run-bg` | colour | background of the round icon for running checks: a yellow circle with a dot |
| `--ci-run-ink` | colour | the dot on the round icon for running checks |
| `--ci-none-bg` | colour | background of the round icon for auto-merge on a PR: neutral grey, not CI |
| `--ci-none-ink` | colour | the git-merge icon on the round icon for auto-merge on a PR |
| `--merged-bg` | colour | background of the round icon for a branch whose PR is already merged: purple |
| `--merged-ink` | colour | the git-merge icon on the merged-branch round icon |
| `--mark-approved-bg` | colour | background of the review mark for an approval, and of the Approved round icon on a PR card: green |
| `--mark-approved-ink` | colour | the check on the review mark for an approval, and on the Approved round icon |
| `--mark-changes` | colour | the review mark for requested changes |
| `--mark-commented` | colour | the review mark for a comment |
| `--link-blocked-by` | colour | a blocked-by link line whose blocker is unfinished |
| `--link-blocker-done` | colour | a blocked-by link line whose blocker is finished |
| `--link-stack` | colour | a stack link line |
| `--outline` | colour | the edge of a group or subgroup blob and of its tether arms (subgroups dashed). Non-text: at least 3:1 against the page and every group background |
| `--group-my-in-progress-bg` | colour | background of the `my-in-progress` group frame |
| `--group-my-in-review-bg` | colour | background of the `my-in-review` group frame |
| `--group-could-review-bg` | colour | background of the `could-review` group frame |
| `--group-could-pick-up-bg` | colour | background of the `could-pick-up` group frame |
| `--group-my-other-prs-bg` | colour | background of the `my-other-prs` group frame |
| `--group-my-done-bg` | colour | background of the `my-done` group frame |

## Hue rules

- `reviewer` and `author` are far apart in hue: blue and orange.
- Green cards are for `ready` only. Small icons may be green: the Approved and passing-CI round icons and the approved-review mark each show a green circle with a check. Approved and passing CI differ in shape (a circle around the check or not), so they do not rely on colour.
- Branches and drafts are grey.
- Every text colour must reach a contrast ratio of 4.5:1 against the background it sits on, in both schemes.
