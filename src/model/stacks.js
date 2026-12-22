// Stack links: a PR into the PR or branch it merges into, and GitHub's own stacks.
// Every key includes the repository, because two repositories can share names and numbers.

const prId = (repo, number) => `pr:${repo}#${number}`;
const branchId = (repo, name) => `branch:${repo}:${name}`;

export function findStacks(prs, branches) {
  const openIds = new Set(prs.map((p) => prId(p.repository.nameWithOwner, p.number)));

  // `repo:ref` -> every PR or branch that a PR with that base merges into.
  const targets = new Map();
  const add = (key, id) => targets.set(key, [...(targets.get(key) ?? []), id]);
  for (const b of branches) add(`${b.repository.nameWithOwner}:${b.name}`, branchId(b.repository.nameWithOwner, b.name));
  // A fork's branch lives in the fork, so its name must not match a base in this repository.
  for (const p of prs.filter((p) => !p.isCrossRepository)) add(`${p.repository.nameWithOwner}:${p.headRefName}`, prId(p.repository.nameWithOwner, p.number));

  // A Map keyed by id keeps each link once, even when two sources give it.
  const links = new Map();
  const link = (source, target) => {
    const id = `stack:${source}->${target}`;
    if (source !== target) links.set(id, { id, source, target, kind: 'stack' });
  };

  for (const p of prs) {
    const repo = p.repository.nameWithOwner;
    for (const target of targets.get(`${repo}:${p.baseRefName}`) ?? []) link(prId(repo, p.number), target);
  }

  // Each entry merges into the one directly below it. The lowest position is nearest the base.
  // The snapshot drops null entries, so only consecutive positions are neighbours.
  for (const p of prs) {
    if (!p.stack) continue;
    const repo = p.repository.nameWithOwner;
    const entries = [...p.stack.entries].sort((a, b) => a.position - b.position);
    for (let i = 1; i < entries.length; i++) {
      const upper = prId(repo, entries[i].pullRequest.number);
      const lower = prId(repo, entries[i - 1].pullRequest.number);
      const adjacent = entries[i].position - entries[i - 1].position === 1;
      if (adjacent && openIds.has(upper) && openIds.has(lower)) link(upper, lower);
    }
  }

  return [...links.values()].sort((a, b) => (a.id < b.id ? -1 : 1));
}
