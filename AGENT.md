# Rebasing
 - We prefer rebasing over merging, for cleaner diffs.
 - If you need to change a branch with other branches coming off it, rebase any branches off it if no one else is working on them. If someone else is working on them, instruct them to pause and perform the rebase (give them notes).
 - Rebasing requires force pushes; you are allowed to do these.

# Pull Requests
 - Pull requests with any graphical effect should always contain one or more screenshots indicating the change.
 - Pull requests should always contain a link to a Claude artifact that shows the relevant demo for this branch.
 - Pull request text should be concise and clear. Details about the plan, decisions, etc., if needed, should go within `<details>` blocks.

# Shell commands
 - Never run a command that triggers "A quote after an opening brace in this command can't be checked before it runs". That means no `{ "..."; }` groups, and no inline awk, jq, JSON or JavaScript with a quote right after `{`.
 - Put scripts and long text in a file with the Write tool, then run a short plain command.
