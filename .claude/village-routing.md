# Village routing

These rules win over the village models preset and its review protocol.

## Models

- All work starts on haiku: implementing, scouting, docs, cleanup and design.
- Two strikes on a task move it up one model: haiku, then sonnet, then opus. Each model gets two attempts.
- When opus has failed twice, stop the task and tell the person.

## Reviews

- Codex does every review.
- Each task under review gets its own fresh Codex session. Never reuse a session for a different task.
- Keep that same session alive until the task is approved. After the implementer responds, resume the session so the same Codex checks the response.
- The first review covers the task's whole diff. Every later review covers only what changed since that session's last review, including whether its findings were addressed. Give it the commit it last reviewed and the new one.
- There is no fresh final pass before a merge. It happens after the merge instead, as below.

## After every merge step

- After any merge, into main or any other branch, a fresh Codex session does a final review of the merged result. Merging several branches together in one go counts as one merge step.
- Send each finding back to the agent that wrote the code. When a finding comes from how two agents' work fits together, send it to both and name which one makes the fix.
- Keep implementers alive until the final review of the merge holding their work is clean, even if the batch is otherwise done. If one is already gone, respawn it under the same name with a brief on its task and the finding.
- The Codex session that did the final review stays alive to check the fixes, looking only at what changed since its last review.
- Merging those fixes does not start another fresh review. The same session checks them.
