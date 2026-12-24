# Rebasing
 - We prefer rebasing over merging, for cleaner diffs.
 - If you need to change a branch with other branches coming off it, rebase any branches off it if no one else is working on them. If someone else is working on them, instruct them to pause and perform the rebase (give them notes).
 - Rebasing requires force pushes; you are allowed to do these.

# Pull Requests
 - Pull requests with any graphical effect should always contain one or more screenshots indicating the change.
 - Pull requests should always contain a link to a Claude artifact that shows the relevant demo for this branch.
 - Pull request text should be concise and clear. Details about the plan, decisions, etc., if needed, should go within `<details>` blocks.

# Benchmarks
 - Measure the computer's load before and during every benchmark, both from other processes and from our own (tests, reviews, other agents), and report it with the numbers. If the load is high or changes between runs, don't trust the numbers: wait or measure again.

# Shell commands
 - Write short, simple commands that never need approval: one plain program per call. The person doesn't like being asked. Avoid:
   - Long commands. Stay under 300 characters. Put scripts and long text in a file with the Write tool, then run the file.
   - Braces next to quotes: `{ "..."; }` groups, `${...}` inside quotes, and inline awk, jq, JSON or JavaScript with a quote after `{`. They trigger "A quote after an opening brace in this command can't be checked before it runs".
   - Subshells `( ... )` and more than one `cd`. Use absolute paths or `git -C`.
   - Command substitution `$( ... )`, above all in an `rm`. Run the inner command first, then use its literal output.
   - Chains with `&&`, `;` or `|`, where separate calls would do. Every part has to be allowed on its own.
   - `find` with `-exec` or `-delete`, and redirects to a path with `~` or a wildcard.
