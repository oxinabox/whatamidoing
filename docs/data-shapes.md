# Data shapes

Everything here is invented. The repo is public, so the fixtures use `acme/rocket`, `alex`, `ROCK-12` and similar names. The person is `me-user` on GitHub and `Me` in Linear.

## Flow

```
fetchers -> snapshots (github, linear) -> buildBoard -> board JSON -> page
```

Snapshots hold what the APIs said. Only the board decides groups, colours and links. The page only draws the board.

Fixed time for every fixture: `now` = `2026-12-22T10:00:00Z`. `now` is used only for `builtAt`.

Timestamps are any valid ISO 8601 string, with or without milliseconds. Readers pass them through unchanged. Anyone who compares them parses them first with `Date.parse`. The Linear fixture has milliseconds and the GitHub fixture does not, so both forms are tested. Every field that is null is written as `null` in JSON.

## GitHub snapshot

`test/fixtures/github.json`

| Field | Type | Null? | Meaning |
|---|---|---|---|
| `fetchedAt` | string | no | When the fetch ran. |
| `viewer.login` | string | no | The person's GitHub login. |
| `prs` | array of PR | no | Every open PR in the organisation. May be empty. |
| `branches` | array of Branch | no | Candidate base branches. The board shows only the ones a shown PR merges into. |

### PR

Names are GitHub's GraphQL names.

| Field | Type | Null? | Meaning |
|---|---|---|---|
| `number` | int | no | PR number in its repository. |
| `title` | string | no | |
| `url` | string | no | |
| `bodyText` | string | no | Body, cut to 240 characters. |
| `isDraft` | bool | no | |
| `isCrossRepository` | bool | no | True when the PR comes from a fork. A fork PR's `pushes` is always `[]`, and its `headRefName` is never a merge target for stacks. |
| `createdAt` | string | no | |
| `updatedAt` | string | no | |
| `additions` | int | no | |
| `deletions` | int | no | |
| `baseRefName` | string | no | Branch this PR merges into. |
| `headRefName` | string | no | This PR's own branch. |
| `author` | `{ __typename, login, avatarUrl }` | yes | `null` when the account is gone. `__typename` is `User` or `Bot`. |
| `comments` | `{ totalCount }` | no | Every plain comment on the PR, not only the first page. |
| `commentAuthors` | array of `{ __typename, login }` | no | One per distinct author of a plain comment, sorted by `login`. `__typename` is `User` or `Bot`. A deleted account has no author, so it is left out. May be empty. |
| `labels` | `{ nodes: [{ name, color }] }` | no | `color` is six hex digits, no `#`. |
| `repository` | `{ name, nameWithOwner, defaultBranchRef: { name } }` | no | |
| `ci` | `SUCCESS`, `FAILURE`, `PENDING` or null | yes | GitHub's own verdict on the head commit, as on github.com: `ERROR` becomes `FAILURE`, `EXPECTED` becomes `PENDING`. Nothing in `checks` overrules it. `null` means there is no CI. |
| `checks` | `{ passed, skipped, failed, failedCount, running, runningCount }` or null | yes | The head commit's checks, see [Checks](#checks). `null` means no CI, or no details: a page of checks failed to load, or could not be read whole. `ci` tells which: a `null` `ci` means no CI. |
| `mergeable` | `MERGEABLE`, `CONFLICTING` or `UNKNOWN` | no | GitHub's own answer on whether the PR merges. `UNKNOWN` is asked once more at the end of the refresh. The turn uses only `CONFLICTING`, on an approved PR. |
| `conflicts` | `{ base, files, count }` or null | yes | Set when GitHub says the PR conflicts (`mergeable` is `CONFLICTING`), else null, including when GitHub has not worked it out yet. `base` is the base branch. `files` is the sorted paths git says conflict (at most 1000), or null when git has not answered yet or failed. `count` is the full number of those files, or null with `files`. See [Conflicts](#conflicts). |
| `autoMerge` | bool | no | `true` when GitHub has an auto-merge request on the PR (`autoMergeRequest` is not null). |
| `timelineItems` | `{ nodes: [...] }` | no | Only the four event types below. May be empty. |
| `pushes` | array of string | no | Times of pushes to `headRefName`. May be empty. |
| `stack` | `{ number, size, baseRefName, entries: [{ position, pullRequest: { number } }] }` or null | yes | GitHub's own stack, from `PullRequest.stack`. `entries` is in `position` order. Entries whose `pullRequest` is null are left out. See [Stacks](#stacks). |

Timeline nodes, by `__typename`:

| `__typename` | Fields | Meaning |
|---|---|---|
| `PullRequestReview` | `submittedAt` (string or null), `state`, `author` (`{ __typename, login, avatarUrl }` or null) | `state` is `APPROVED`, `CHANGES_REQUESTED`, `COMMENTED`, `DISMISSED` or `PENDING`. `submittedAt` is null while pending. `author` is null for a deleted account. |
| `ReadyForReviewEvent` | `createdAt` | Marked ready for review. |
| `ConvertToDraftEvent` | `createdAt` | Turned back into a draft. |
| `ReviewRequestedEvent` | `createdAt` | Review asked for. |

### Checks

`checks` is what the head commit's checks say, read from GitHub's `statusCheckRollup`. Check runs and old commit statuses both count. A job is one check, found by its app, workflow, event and name (a check run's `checkSuite`). A run replaces an earlier run of the same job only when both have an app and a known time, and the earlier one is older: a check run by its `databaseId`, a status by its `createdAt`. A rerun of a job in the same workflow and event therefore counts once, by its newer run. The same name in another workflow or event is a different job. A run with no app, no time, or a workflow run with no workflow id or event is never replaced, so a failure is not lost to a missing field. Equal times keep the worse run. A status is one check by its context. Every page is read; if an extra page fails, or a page has a missing or unreadable part, the PR's `checks` is null, never a partial count, and the refresh goes on. A failed first request still fails the refresh. Names are text from GitHub: they are kept as they are, and never read as markup or keys.

| Field | Type | Meaning |
|---|---|---|
| `passed` | int | Checks that passed. |
| `skipped` | int | Checks that were skipped or neutral. |
| `failed` | array of string | Names of failed checks, at most 20, in GitHub's order. A name two failed or running checks share is `workflow / name`, or `workflow (event) / name` if the workflows match too. |
| `failedCount` | int | Every failed check, not only the names kept. |
| `running` | array of string | Names of checks still running or waiting, at most 20. Same labels as `failed`. |
| `runningCount` | int | Every running check. |

A check run is judged by its conclusion once it is complete, and by its status until then. A status context is judged by its state.

- Passed: `SUCCESS`, state `SUCCESS`.
- Skipped: `NEUTRAL`, `SKIPPED`.
- Running: status `QUEUED`, `IN_PROGRESS`, `WAITING`, `PENDING` or `REQUESTED`, or conclusion `STALE` (gh shows it as running); state `PENDING` or `EXPECTED`.
- Failed: `FAILURE`, `TIMED_OUT`, `CANCELLED`, `ACTION_REQUIRED`, `STARTUP_FAILURE`; state `FAILURE` or `ERROR`. Any state not listed here is failed, so an unknown state never reads as a pass.

A snapshot saved before `checks` existed has no such field. It still loads, and its nodes get `checks` null.

### Conflicts

GitHub says whether a PR conflicts (`mergeable`), not which files. The files come from git: for each conflicting PR, `git merge-tree --write-tree` merges the base branch's current tip with the PR's head commit, and the paths git reports are the files. Each repo has one blobless bare clone under `data/conflicts/<owner>/<name>.git`, which holds only the commits it needs (each base and head commit, fetched by id); it is never checked out. The answers are kept in `data/conflicts/answers.json`. Git's answers are kept by repo and by the base and head commit ids, so a PR whose commits did not change gets no git work, and the kept answers survive a restart. A clone is made again when it is asked for and has had no successful fetch and merge for a day. A clone not used for 30 days is removed; the sweep touches only `data/conflicts/`, and never a clone a job is using. Git runs at most 4 processes at once, and never two jobs on one clone. A refresh waits at most 3 seconds for git; a PR still being worked out has `files` null and gets its files on a later refresh. Git version 2.41 or later is needed (`merge-tree --write-tree`, and `--attr-source` so the base commit's own attributes decide the merge); without it, or on a failed git call, `files` and `count` are null. A PR with no conflict makes no git work and no extra request. A PR GitHub has not worked out (`UNKNOWN`) is asked once more after the other requests; the answer counts only if the PR is still open with the same head and base, and it has no conflicts if it is still unknown. The list keeps 1000 paths at most; `count` is the full number. Folder lines in the tooltip are shown up to 1000 files. Git's token is passed only in its environment, never in arguments or in the clone's config.

A repo's clone is made with `git clone --filter=blob:none --single-branch` rather than `init` and `fetch`: on the same commits, the `init` clone gave different merge answers for some PRs.

A snapshot saved before `conflicts` existed has no such field. It still loads, and its nodes get `conflicts` null.

### Branch

| Field | Type | Null? | Meaning |
|---|---|---|---|
| `repository` | object, same as PR | no | |
| `name` | string | no | Branch name. |
| `headCommit` | `{ message, author, committedDate }` | no | `author` is `{ name, login, avatarUrl }`. `login` and `avatarUrl` are null when the commit is not linked to a GitHub user. |
| `ci` | `SUCCESS`, `FAILURE`, `PENDING` or null | yes | As for PRs. |
| `checks` | object or null | yes | As for PRs. |
| `mergedPr` | `{ number, url }` or null | yes | The merged PR whose head was this branch. Non-null means `alreadyMerged`. |

A branch is a candidate when it is the `baseRefName` of an open PR, has no open PR of its own, and is not the repository's default branch.

## Linear snapshot

`test/fixtures/linear.json`. The shape is the same as `data/linear.json`, which holds real data and is not copied here.

| Field | Type | Null? | Meaning |
|---|---|---|---|
| `fetchedAt` | string | no | |
| `source` | string | no | Where the snapshot came from. |
| `data.viewer` | `{ id, name }` | no | `name` is `Me`. |
| `data.cycle` | `{ id, name, number, startsAt, endsAt }` | no | The current cycle. |
| `data.issues.nodes` | array of Issue | no | The tickets of the current cycle. |
| `notice` | string, optional | no | Left out when there is nothing to say, and never null. Set when Linear answered with nothing to show, now "no active cycle". The snapshot then has no `data`, and `fetchedAt` is when Linear answered. A saved file may hold a notice snapshot too, and is checked as one. |

Issue:

| Field | Type | Null? | Meaning |
|---|---|---|---|
| `id` | string | no | Linear's internal id. |
| `identifier` | string | no | For example `ROCK-12`. |
| `title`, `url`, `description` | string | no | |
| `priority` | int | no | 0 to 4. |
| `priorityLabel` | string | no | `No priority`, `Urgent`, `High`, `Medium` or `Low`. |
| `estimate` | number | yes | |
| `dueDate` | string | yes | |
| `updatedAt` | string | no | |
| `state` | `{ name, type }` | no | `type` is `triage`, `backlog`, `unstarted`, `started`, `completed`, `canceled` or `duplicate`. Any other value is allowed too and counts as unfinished. `completed`, `canceled` and `duplicate` are finished. |
| `assignee` | `{ id, name, displayName, avatarUrl }` or null | yes | |
| `labels` | `{ nodes: [{ name, color, parent }] }` | no | `parent` is the label's group, `{ name }`, or `null` when it has none. A snapshot saved before groups existed has no `parent` field, which means no group. |
| `project` | `{ name }` | yes | |
| `relations` | `{ nodes: [{ type, relatedIssue }] }` | yes | Optional. The board never reads it. |
| `inverseRelations` | `{ nodes: [{ type, issue }] }` | no | `type` is `blocks` or `related`. A `blocks` entry means `issue` blocks this ticket. |
| `attachments` | `{ nodes: [{ sourceType, title, url }] }` | no | GitHub PRs linked to the ticket have `sourceType` `github`. |

`relatedIssue` and `issue` are linked tickets. They hold `id`, `identifier`, `title`, `url` and `state`. Only tickets in the cycle carry the full Issue shape.

## Board

`buildBoard` returns `{ builtAt, sources, views: { me, team } }` from the two snapshots and `now`. The bundles, turns and stacks are worked out once and shared. Each view then groups them and works out what follows from its grouping (context, cards, links, column order). Only the grouping differs.

`test/fixtures/board.json` holds the me view, with `builtAt` and `sources`, in the shape the board had before the team view. The test in `test/board.test.js` checks the me view against it, and that fixture is not regenerated. The team view is checked by the tests in the same file, from the team chart.

| Field | Type | Null? | Meaning |
|---|---|---|---|
| `builtAt` | string | no | Equal to `now`. |
| `sources` | `{ github, linear }` | no | Each is `{ fetchedAt, error, notice? }`. `fetchedAt` is the snapshot's own `fetchedAt`, or null when there is no snapshot. `error` is the error message string, or null. `notice` is a string, left out when the source has nothing to say (see the Linear snapshot). |
| `views` | `{ me, team }` | no | Each view has `groups`, `bundles`, `nodes` and `links`, as below. |

Each view, in `views.me` and `views.team`:

| Field | Type | Null? | Meaning |
|---|---|---|---|
| `groups` | array of `{ id, title }` | no | The me view, in this order: `my-in-progress` "My Inprogress/TODO", `my-in-review` "My stuff in review", `could-review` "Could review", `could-pick-up` "Could pick up", `my-other-prs` "My Other CBH PRs", `my-done` "My Done". The team view, in this order: `team-in-progress` "In Progress/TODO", `team-in-review` "In Review", `team-sprint-backlog` "Sprint backlog", `team-other-prs` "Other CBH PRs", `team-done` "Done". See [Team view](#team-view). |
| `bundles` | array of `{ id, tickets, prs }` | no | One per shown bundle, sorted by `id`. See [Board](#board) below. |
| `nodes` | array | no | Each item appears once. In the team view no node is `mine`: a ticket of the viewer's reads like anyone's. |
| `links` | array | no | |

Source failures. A source module throws an `Error` whose message a person can read. The server keeps the last good snapshot for each source. `buildBoard` receives a snapshot or null for each source, plus `errors`, which holds a message or null for each source.

- A null snapshot gives no nodes from that source. The board still builds. For Linear, a snapshot with no `data` gives no nodes too.
- A snapshot with a `notice` shows it on its source line, with no nodes from it and no error. If a later load fails, the notice has no data to keep, so the source's `fetchedAt` is null and the page shows the error, not the notice.
- A snapshot with an error means "showing old data". The nodes come from the snapshot, `fetchedAt` is the snapshot's own time, and `error` is the message.

Every node has: `id`, `kind` (`pr`, `ticket` or `branch`), `title`, `url`, `group` (string, or null for a context node), `subgroup` (string or null), `extra` (bool), and `avatarUrl` (string or null).

`extra` is true for a context node: a node shown only as context for a grouped bundle (see [Context](#context)). A context node has `group` null, `subgroup` null and `extra` true, and it comes after every grouped node in `nodes`, sorted by `id`. All nodes of a bundle have the same `group`, `subgroup` and `extra`.

Nodes have no bundle field. The `bundles` list says which nodes belong together.

`bundles` is a list of `{ id, tickets, prs }`, one per shown bundle (see [Bundles](#bundles)), sorted by `id`. `tickets` and `prs` hold node ids, from top to bottom in the page's columns. A branch goes in `prs`. Tickets go by `id`. PRs and branches go by the average position of the tickets they are attached to, then by `id`, so a PR attached to two tickets sits between them. A bundle with no ticket has an empty `tickets` list.

`pr` nodes add:

| Field | Type | Null? | Meaning |
|---|---|---|---|
| `number` | int | no | |
| `repo` | string | no | `owner/repo`. |
| `author` | string | no | Login. A PR whose snapshot author is null shows `ghost`, with `avatarUrl` null. |
| `mine` | bool | no | Author is the viewer. In the me view only: always false in the team view. |
| `description` | string | no | `bodyText`. |
| `labels` | array of `{ name, color }` | no | |
| `comments` | int | no | `comments.totalCount`. |
| `additions`, `deletions` | int | no | |
| `updatedAt` | string | no | |
| `ci` | string or null | yes | As in the snapshot. |
| `checks` | object or null | yes | As in the snapshot. |
| `conflicts` | object or null | yes | As in the snapshot. A card shows its merge conflict icon only when it is not null. |
| `autoMerge` | bool | no | As in the snapshot. A card shows its auto-merge icon only when it is `true`. |
| `approved` | bool | no | See [Turn](#turn). |
| `turn` | string | no | `ready`, `ci-pending`, `ci-failing`, `reviewer`, `author` or `draft`. |
| `reviews` | array | no | See [Reviews](#reviews). |

`ticket` nodes add:

| Field | Type | Null? | Meaning |
|---|---|---|---|
| `identifier` | string | no | |
| `status` | string | no | State name, such as `In Review`. |
| `statusType` | string | no | `triage`, `backlog`, `unstarted`, `started`, `completed`, `canceled` or `duplicate`. Any other value is allowed too and counts as unfinished. `completed`, `canceled` and `duplicate` are finished. |
| `assignee` | string or null | yes | Assignee's name. Null means nobody. A blocker outside the cycle has no `assignee` field at all, because its assignee is not known. |
| `mine` | bool | no | Assignee is the viewer. In the me view only: always false in the team view. |
| `priority` | string or null | yes | `priorityLabel`. Null only for a blocker outside the cycle. |
| `estimate` | number or null | yes | Linear's estimate, the points. 0 is an estimate. Null when Linear has none. A blocker outside the cycle has no `estimate` field at all, because its estimate is not known. |
| `labels` | array of `{ name, color }` | no | Empty for a blocker outside the cycle. Labels hidden by `config.json` are left out, and no group is kept. |
| `description` | string or null | yes | Null only for a blocker outside the cycle. |

A ticket that is only a blocker outside the cycle is built from its inverse-relation object, which holds only `identifier`, `title`, `url` and `state`. It has no `assignee` field, its `avatarUrl` and `description` are null, `mine` is false, `priority` is null, `labels` is `[]` and it has no `estimate` field.

`branch` nodes add:

| Field | Type | Null? | Meaning |
|---|---|---|---|
| `repo` | string | no | `owner/repo`. |
| `ci` | string or null | yes | |
| `checks` | object or null | yes | As in the snapshot. |
| `author` | string | no | `headCommit.author.login`, or `headCommit.author.name` when there is no login, or `unknown` when neither is set. |
| `alreadyMerged` | bool | no | `mergedPr` is not null. |

A branch's `title` is its name. Its `url` is `https://github.com/<owner>/<repo>/compare/<default>...<name>`, or the merged PR's url when `alreadyMerged`. Its `avatarUrl` is the head commit author's avatar, or null.

A PR's `avatarUrl` is its author's avatar. A ticket's is its assignee's avatar. The `subgroup` comes from the bundle's group choice (see [Groups](#groups)). Context nodes have a `subgroup` of null.

Links:

| Field | Type | Null? | Meaning |
|---|---|---|---|
| `id` | string | no | `<kind>:<source>-><target>`. |
| `source` | string | no | |
| `target` | string | no | |
| `kind` | string | no | `blocked-by` or `stack`. |
| `resolved` | bool | only `blocked-by` | True when the blocker is finished: `completed`, `canceled` or `duplicate`. |

Direction:
- `blocked-by`: source is blocked by target.
- `stack`: source merges into target.

A `blocked-by` link exists when both tickets are shown and the blocked one is unfinished. A `stack` link exists when both ends are shown. There are no links between a ticket and a PR: the bundle says which PRs belong to a ticket.

## Rules

### Turn

`prTurn(pr)` in `src/model/turn.js` applies these rules to one PR and returns `{ turn, approved, reviews }`. It sees only the PR, so it replays every event in the snapshot and never filters by `now`.

1. If `isDraft`, the turn is `draft`.
2. Otherwise, replay the timeline. Collect these events, in time order:
   - human reviews: `APPROVED` is an approval, `CHANGES_REQUESTED` or `COMMENTED` is a review. Bot reviews, deleted-account reviews, the author's own reviews, and `PENDING` or `DISMISSED` reviews are ignored.
   - `ReviewRequestedEvent`, `ReadyForReviewEvent` and `ConvertToDraftEvent`.
   - each push to the head branch.

   Times are compared as parsed dates, so `10:05:00Z` and `10:05:00.000Z` are the same instant, and `10:05:00.500Z` is after `10:05:00Z`. Events at the same instant are ordered by kind name: approval, convert to draft, push, ready for review, review, review requested. So a push and a review at the same instant end on `author`, and a review and a new review request at the same instant end on `reviewer`. A review at `10:05:00Z` followed by a push at `10:05:00.500Z` ends on `reviewer`.
3. Start in `draft` if the first of `ReadyForReviewEvent` and `ConvertToDraftEvent` is a ready event, otherwise start in `reviewer`.
4. Apply each event:

| State | Event | Next state |
|---|---|---|
| `reviewer` | review | `author` |
| `reviewer` | approval | `approved` |
| `author` | push | `reviewer` |
| `author` | review requested | `reviewer` |
| `author` | approval | `approved` |
| `approved` | review | `author` |
| `draft` | ready for review | `reviewer` |
| any of the three non-draft states | convert to draft | `draft` |

Any other pair leaves the state unchanged. In particular, a push while `reviewer` holds the turn keeps it with the reviewer. Fixture `pr:acme/rocket#106` covers this.

5. `approved` is true when the final state is `approved` and `isDraft` is false.
6. If `approved` and `mergeable` is `CONFLICTING`, the turn is `author`, whatever CI says: an approved PR that cannot merge waits for its author. `approved` stays true. `UNKNOWN` and a missing `mergeable` are no conflict. Otherwise, if `approved`, the turn comes from CI: `SUCCESS` or null is `ready`, `PENDING` is `ci-pending`, `FAILURE` is `ci-failing`.
7. Otherwise the turn is the final state: `reviewer` or `author`.

### Reviews

One entry per person: their latest review that passes the review filter in step 2, except that bots and deleted accounts are kept here. The PR's author is left out. Bots are included with `isBot` true. A deleted account is shown as login `ghost`, `avatarUrl` null and `isBot` true. Entries are sorted by `login`.

`verdict` is `approved` for `APPROVED`, `changes` for `CHANGES_REQUESTED`, and `commented` for `COMMENTED`.

### Bundles

A bundle is the tickets and open PRs joined through ticket attachments, directly or through each other. A PR is attached to a ticket when the ticket's `attachments` include the PR's url. A ticket, PR or branch with no such link is a bundle of one. A blocker outside the cycle is not in any of these bundles: when it is shown as context, it is a bundle of its own, with its id and no PRs.

A bundle's `id` is its first ticket by `id`, or its first PR by `id` when it has no ticket. A branch's bundle is its own id.

### Groups

`chooseGroup(bundle)` in `src/model/grouping.js` answers the chart's questions in order, for one bundle. It returns `{ group, subgroup }`, or null when the bundle has no group. The chart is `.village/grouping-chart/build.py`.

- **Mine**: a ticket assigned to the viewer, or a PR written by the viewer.
- **Finished**: state type `completed`, `canceled` or `duplicate`. Any other state is unfinished.
- **In Review**: the status name is `In Review` and the ticket is not finished. A finished ticket is never In Review, even if its status is named that.
- **Turn**: the PR's `turn`, from [Turn](#turn).
- **Reviewed by a person**: a review by someone who is not a bot and not a deleted account.
- **Commented**: a review or a plain comment by a person other than the PR's author. Bots and deleted accounts don't count.

The tree:

- **Mine?**
  - **In the current cycle?** No: `my-other-prs`, with the PR's repo as subgroup.
  - Yes, and **in progress or to do?** That is a PR whose turn is not `reviewer`, or a ticket with no open PR that is unfinished and not In Review. A ticket with an open PR goes by the PR, never by its status.
    - **PR back on me?** A PR with turn `author` or `ci-failing`: `my-in-progress`, "PR back on me".
    - **PR ready to merge?** A PR with turn `ready` or `ci-pending`: `my-in-progress`, "PR ready to merge".
    - **Started?** A PR with turn `draft`, or a ticket with no open PR whose state type is `started` and that is not In Review: `my-in-progress`, "In progress".
    - Otherwise: `my-in-progress`, "Not started".
  - Otherwise, **does it have any open PRs?**
    - **Any PR not reviewed by a person?** `my-in-review`, "Needs first review".
    - Otherwise: `my-in-review`, "Needs re-review".
  - Otherwise, **is any ticket In Review?** `my-in-review`, "Outside of github".
  - Otherwise: `my-done`, with no subgroup.
- Not mine. **Is any PR waiting for a reviewer (turn `reviewer`) that is attached to a ticket In Review?** Only a PR attached to an In Review ticket counts, so a draft or a waiting PR on other tickets does not. Call these the review PRs.
  - **Does any review PR have no comments yet?** `could-review`, "Needs reviewer".
  - Otherwise, **have I commented on a review PR?** `could-review`, "I am reviewer".
  - Otherwise: `could-review`, "Someone else".
- Otherwise, **is any ticket an unassigned to-do?** A ticket with no assignee and state type `unstarted`: `could-pick-up`, with no subgroup.
- Otherwise: no group. The bundle may still be context (below).

A blocker in the cycle takes its state from the cycle's ticket, not from the relation. A blocker outside the cycle uses the relation's state, and if several relations name it, one that says finished settles it. A blocker comes from `inverseRelations` with type `blocks`. `related` entries make no link.

### Context

A bundle with no group is still shown, as context, if one of these holds. Each holds for a grouped bundle only: a context bundle never brings in more context.

- **Stack**: the whole stack of each grouped PR, branches included. A bundle in that stack that has no group of its own is context. A bundle with a group keeps its group.
- **Blocks**: an unfinished ticket that blocks an unfinished ticket in a grouped bundle, in or out of the cycle.
- **Blocked**: an unfinished ticket of this cycle that is blocked by an unfinished ticket in a grouped bundle, whoever it belongs to.

A context bundle is shown whole, and its nodes have `group` null, `subgroup` null and `extra` true. A finished blocker never brings its bundle onto the board. If its bundle is there for another reason, for example it shares a bundle with a grouped PR, its card shows, and the blocked-by link to it is resolved (`resolved` true). Anything that is neither grouped nor context is not on the board.

### Team view

The team view is built from the same snapshots and the same bundles, turns and stacks as the me view, but it is a different selection: it shows every ticket in the current cycle and every open PR, grouped for the whole team, so nothing in it asks who is looking. `chooseTeamGroup(bundle)` in `src/model/grouping.js` answers the team chart's questions in order. The chart is `.village/grouping-chart/team.py`. It shares the questions of the me view that mean the same thing, such as "PR back with author" (the me view's "PR back on me").

- **No ticket in the current cycle?** If the bundle has an open PR: `team-other-prs`, with the PR's repo as subgroup. Otherwise the bundle is not grouped.
- **Any ticket or PR in progress or still to do?** The same test as the me view.
  - **A PR back with its author?** `team-in-progress`, "PR back with author".
  - **A PR ready to merge?** `team-in-progress`, "PR ready to merge".
  - **Started?** `team-in-progress`, "In progress".
  - **Is anyone assigned to a ticket in it?** `team-in-progress`, "Not started".
  - Otherwise, nothing is started and nobody has it: `team-sprint-backlog`, with no subgroup.
- Otherwise, **does it have any open PRs?**
  - **Any PR not reviewed by a person?** `team-in-review`, "Needs first review".
  - Otherwise: `team-in-review`, "Needs re-review".
- Otherwise, **is any ticket In Review?** `team-in-review`, "Outside of github".
- Otherwise: `team-done`, with no subgroup.

Every ticket of the cycle and every open PR is grouped, so each is on the team board once. A bundle with no group is not on the board, unless it is context (see [Context](#context)), as in the me view. A blocker outside the cycle, and the rest of the context, work the same in both views.

### Stacks

Stack links join a PR to the PR or branch that it merges into. They come from two sources, combined without duplicates:
- a PR whose `baseRefName` is the `headRefName` of another open PR that is not from a fork (`isCrossRepository` false), or the name of a candidate branch.
- GitHub's own stack (see below).

A stack is a connected set of PRs and branches joined by these links. A grouped PR pulls in its whole stack, as context (see [Context](#context)).

Matching is always within one repository (`nameWithOwner`). A branch name or PR number is only meaningful with its repository. Two repositories can share both, so a branch lookup and a PR-number lookup must both include the repository. Every stack link has the same repository at both ends.

GitHub's own stack is `PullRequest.stack`, a `PullRequestStack` with `number`, `size`, `baseRefName` and `entries`. Each entry has a `position` and a `pullRequest`. The snapshot keeps `number`, `size`, `baseRefName`, and each entry's `position` and `pullRequest.number`.

For each stack, position 1 is the entry nearest the base, and each higher position merges into the entry directly below it.

The stack links for `#150`/`#151` and `#140`/`#141` are both in the fixture. `#140`/`#141` is in both sources, and the link appears once.

The mismatch in stack 12 is deliberate. `#151` sits above `#150` in GitHub's stack, but its `baseRefName` is `main`, not `#150`'s head `flag-part-1`. So `#150`/`#151` is a stack known only from GitHub's entries. If `#151`'s base matched `#150`'s head, it would become a second "known from both" case and the GitHub-only case would be lost.

### Ordering

Nodes are sorted by group order, then by `id` as a plain string comparison. Extra nodes (group null) come last, sorted by `id` the same way. Links are sorted by `id`.

### Ids

- PR: `pr:owner/repo#12`
- Branch: `branch:owner/repo:name`
- Ticket: `ticket:ROCK-12`
- Link: `<kind>:<source>-><target>`

## Module interfaces

Names and arguments only.

- `src/sources/github.js`: `fetchGithub({ org, graphql, rest })`, returns the GitHub snapshot. Throws an `Error` with a readable message on failure.
- `src/sources/linear.js`: `readLinear({ path })`, returns the Linear snapshot. Throws an `Error` with a readable message on failure.
- `src/model/turn.js`: `prTurn(pr)`, returns `{ turn, approved, reviews }`.
- `src/model/stacks.js`: `findStacks(prs, branches)`, returns the `stack` links between PR and branch ids. Matches within one repository only.
- `src/model/grouping.js`: `chooseGroup(bundle)`, returns `{ group, subgroup }`, or null. `bundle` is `{ viewer: { id, login }, tickets, prs }`, where each ticket carries `prs` (its open PRs) and each PR carries `turn` and `reviews`. `isFinished(ticket)`, returns whether the ticket is finished. `chooseTeamGroup(bundle)`, the team view's grouping, with the same arguments and return.
- `src/model/board.js`: `buildBoard({ github, linear, errors, now, hidden })`, returns `{ builtAt, sources, views: { me, team } }`. `github` and `linear` are a snapshot or null; for Linear, a snapshot with no `data` gives no nodes. `errors` is `{ github, linear }`, each a string or null. `now` is an ISO string. `hidden` is what `readHidden` returns in `src/hidden-labels.js`: `{ labels, groups }`, two sets of lower-case names, the labels and the label groups to hide. It defaults to nothing hidden, `{ labels: new Set(), groups: new Set() }`. `buildBoard` never changes the snapshots it is given.
- `src/board-store.js`: `createBoardStore({ root, loadGithub, loadLinear, intervalMs })` reads `config.json` under `root` once and returns the store whose every board hides those labels. The start uses it.
- `src/server.js`: `startServer({ port, store, webDir })`, serves the files of `webDir`, `GET /api/board` and `POST /api/refresh`. `POST /api/refresh` answers 500 with `{ error }` when the board cannot be built, and `GET /api/board` keeps the last good board. The last good snapshot per source is kept by `createStore` in `src/store.js`.

## Fixture cases

The test in `test/fixtures.test.js` finds each case by its input record (PR number, branch name or ticket identifier).

| Case | Where |
|---|---|
| Each `turn` value | `pr:acme/rocket#101` ready, `#102` ci-pending, `#103` ci-failing, `#105` draft, `#106` reviewer, `#107` author |
| Each `ci` value | SUCCESS (`#101`), FAILURE (`#103`), PENDING (`#102`), null (`#104`) |
| Approval with no CI | `pr:acme/engine#104` |
| Auto-merge on (every other PR is off) | `pr:acme/rocket#102` |
| Reviews from two people and a bot | `pr:acme/rocket#108` (reviews from `alex`, `sam` and `review-bot[bot]`) |
| Approval after changes | `pr:acme/rocket#109` |
| Review by a deleted account | `pr:acme/rocket#301` (`ghost`) |
| Author replying on own PR | `pr:acme/rocket#108` (the author's own COMMENTED review is left out) |
| Push after changes, back to reviewer | `pr:acme/rocket#110` |
| Stack from merge targets only | `pr:acme/rocket#120` into `#121` |
| Stack from GitHub only | `pr:acme/rocket#151` into `#150` by GitHub's entries. `#151`'s base is `main`, not `#150`'s head, on purpose (see Stacks). |
| Stack from both | `pr:acme/rocket#140` into `#141`, from the merge target and GitHub's stack. Linked once. |
| Somebody else's PR pulled in by a stack | `pr:acme/rocket#121` (`alex`) |
| Base branch without a PR | `branch:acme/rocket:feat/old-api` |
| Already-merged base branch | `branch:acme/rocket:feat/done-thing` |
| Ticket with two PRs, one bundle | `ticket:ROCK-102` with `#102` and `#103` |
| PR on two tickets, one bundle | `pr:acme/rocket#106` with `ROCK-104` and `ROCK-105` |
| Ticket with a merged PR, no PR node | `ticket:ROCK-140`, whose attachment is `acme/rocket#119`, merged per `branch:acme/rocket:feat/done-thing`. In progress. |
| Same branch name and PR number in two repositories, no link between them | `pr:acme/engine#122` and `pr:acme/rocket#122`, both on base `feat/old-api`. Each links only to its own repository's branch. |
| No Linear snapshot | `board-linear-error.json`: no ticket nodes, no blocked-by links, `sources.linear` has a null `fetchedAt` and an error |
| Stale Linear snapshot | `board-stale-linear.json`: the same nodes as `board.json`, `sources.linear` keeps its `fetchedAt` and has an error |
| Timestamps with and without milliseconds | Linear's `fetchedAt` has milliseconds, GitHub's does not |
| Someone else's In Review ticket without a PR, not on the board | `ticket:ROCK-121` (Sam) |
| Backlog blocker, unresolved | `ticket:ROCK-103` (unstarted, mine) blocked by `ROCK-150` (`backlog`, outside the cycle). `ticket:ROCK-150` is an extra node, and the link is unresolved. |
| Fork PR from `main` into `main` | `pr:acme/rocket#160` (`sam`, `isCrossRepository` true, no pushes). Not on the board, and its head `main` is not a merge target. |
| Unfinished blocker | `ticket:ROCK-130` blocks `ticket:ROCK-101` |
| Finished blocker of someone else's, not shown | `ticket:ROCK-131` (Kim, completed) blocks `ticket:ROCK-110`. No node, no link. |
| Viewer's own finished blocker, shown | `ticket:ROCK-133` (mine, completed) blocks `ticket:ROCK-101`. Link `resolved` true. |
| Blocker of a finished ticket, not shown | `ticket:ROCK-132` blocks `ticket:ROCK-133` |
| Unassigned todo, in `could-pick-up` | `ticket:ROCK-110` |
| My todo, not started, in `my-in-progress` | `ticket:ROCK-103` |
| Someone else's todo, not shown | `ROCK-111` (in the Linear snapshot only) |
| Base branch with no shown PR, not shown | `branch:acme/rocket:feat/stale` (its PR `#302` is not shown) |
| Team view: Sprint backlog | `ticket:ROCK-110` (unassigned, not started) |
| Team view: In Progress/TODO, Not started | `ticket:ROCK-111` (someone's, not started) |
| Team view: Outside of github | `ticket:ROCK-121` (In Review, no PR) |
| Team view: Other CBH PRs | `pr:acme/rocket#160`, a PR with no ticket in the cycle |
| Team view: PR back with author, mixed with its ticket | `ticket:ROCK-102`, `#102` and `#103` (`#103` is `ci-failing`) |
| Checks agree with `ci` and with `null` for no CI | Every PR and branch in `github.json`: `#101` SUCCESS, `#102` PENDING with one running check, `#103` FAILURE with two failed names, `#104` no CI (checks `null`). |
