const FINISHED_TYPES = new Set(['completed', 'canceled', 'duplicate']);

export function isFinished(ticket) {
  return FINISHED_TYPES.has(ticket.state.type);
}

function isMineTicket(bundle, ticket) {
  return !!ticket.assignee && ticket.assignee.id === bundle.viewer.id;
}

function isMinePr(bundle, pr) {
  return !!pr.author && pr.author.login === bundle.viewer.login;
}

function hasOpenPr(ticket) {
  return ticket.prs.length > 0;
}

function isInReview(ticket) {
  return ticket.state.name === 'In Review' && !isFinished(ticket);
}

function isAttachedTo(ticket, pr) {
  return ticket.prs.some((attached) => attached.url === pr.url);
}

function isToDoOrInProgress(ticket) {
  return !hasOpenPr(ticket) && !isFinished(ticket) && !isInReview(ticket);
}

function isStarted(ticket) {
  return !hasOpenPr(ticket) && ticket.state.type === 'started' && !isInReview(ticket);
}

function isUnassignedToDo(ticket) {
  return ticket.state.type === 'unstarted' && !ticket.assignee;
}

function isWaitingForReviewer(pr) {
  return pr.turn === 'reviewer';
}

function isDraft(pr) {
  return pr.turn === 'draft';
}

function isBackWithAuthor(pr) {
  return pr.turn === 'author' || pr.turn === 'ci-failing';
}

function isReadyToMerge(pr) {
  return pr.turn === 'ready' || pr.turn === 'ci-pending';
}

const isBotReview = (review) => review.isBot;

const isBotComment = (comment) => comment.__typename === 'Bot';

function hasPersonReview(pr) {
  return pr.reviews.some((review) => !isBotReview(review));
}

function reviewedOrCommentedBy(pr) {
  const authorLogin = pr.author ? pr.author.login : null;
  const reviewers = pr.reviews.filter((review) => !isBotReview(review)).map((review) => review.login);
  const commenters = pr.commentAuthors.filter((comment) => !isBotComment(comment)).map((comment) => comment.login);
  return [...reviewers, ...commenters].filter((login) => login !== authorLogin);
}

function anyTicketOrPrIsMine(bundle) {
  return bundle.tickets.some((ticket) => isMineTicket(bundle, ticket))
    || bundle.prs.some((pr) => isMinePr(bundle, pr));
}

function anyTicketInCurrentCycle(bundle) {
  return bundle.tickets.length > 0;
}

function anyInProgressOrToDo(bundle) {
  return bundle.prs.some((pr) => !isWaitingForReviewer(pr)) || bundle.tickets.some(isToDoOrInProgress);
}

function anyPrBackWithAuthor(bundle) {
  return bundle.prs.some(isBackWithAuthor);
}

function anyPrReadyToMerge(bundle) {
  return bundle.prs.some(isReadyToMerge);
}

function anyStarted(bundle) {
  return bundle.prs.some(isDraft) || bundle.tickets.some(isStarted);
}

function anyOpenPr(bundle) {
  return bundle.prs.length > 0;
}

function anyPrNotReviewedYet(bundle) {
  return bundle.prs.some((pr) => !hasPersonReview(pr));
}

function anyTicketInReview(bundle) {
  return bundle.tickets.some(isInReview);
}

function waitingPrsOnInReviewTickets(bundle) {
  return bundle.prs.filter((pr) => isWaitingForReviewer(pr)
    && bundle.tickets.some((ticket) => isInReview(ticket) && isAttachedTo(ticket, pr)));
}

function anyWaitingPrOnInReviewTicket(bundle) {
  return waitingPrsOnInReviewTickets(bundle).length > 0;
}

function anyWaitingPrHasNoComments(bundle) {
  return waitingPrsOnInReviewTickets(bundle).some((pr) => reviewedOrCommentedBy(pr).length === 0);
}

function iCommentedOnAnyWaitingPr(bundle) {
  return waitingPrsOnInReviewTickets(bundle).some((pr) => reviewedOrCommentedBy(pr).includes(bundle.viewer.login));
}

function anyUnassignedToDo(bundle) {
  return bundle.tickets.some(isUnassignedToDo);
}

function anyTicketAssigned(bundle) {
  return bundle.tickets.some((ticket) => !!ticket.assignee);
}

function repoOf(bundle) {
  return bundle.prs[0].repository.nameWithOwner;
}

export function chooseGroup(bundle) {
  if (anyTicketOrPrIsMine(bundle)) {
    if (!anyTicketInCurrentCycle(bundle)) return { group: 'my-other-prs', subgroup: repoOf(bundle) };

    if (anyInProgressOrToDo(bundle)) {
      if (anyPrBackWithAuthor(bundle)) return { group: 'my-in-progress', subgroup: 'PR back on me' };
      if (anyPrReadyToMerge(bundle)) return { group: 'my-in-progress', subgroup: 'PR ready to merge' };
      if (anyStarted(bundle)) return { group: 'my-in-progress', subgroup: 'In progress' };
      return { group: 'my-in-progress', subgroup: 'Not started' };
    }

    if (anyOpenPr(bundle)) {
      if (anyPrNotReviewedYet(bundle)) return { group: 'my-in-review', subgroup: 'Needs first review' };
      return { group: 'my-in-review', subgroup: 'Needs re-review' };
    }

    if (anyTicketInReview(bundle)) return { group: 'my-in-review', subgroup: 'Outside of github' };
    return { group: 'my-done', subgroup: null };
  }

  if (anyWaitingPrOnInReviewTicket(bundle)) {
    if (anyWaitingPrHasNoComments(bundle)) return { group: 'could-review', subgroup: 'Needs reviewer' };
    if (iCommentedOnAnyWaitingPr(bundle)) return { group: 'could-review', subgroup: 'I am reviewer' };
    return { group: 'could-review', subgroup: 'Someone else' };
  }

  if (anyUnassignedToDo(bundle)) return { group: 'could-pick-up', subgroup: null };
  return null;
}

// The same for everyone: nothing asks who is looking. Sprint backlog is what Could pick up becomes.
export function chooseTeamGroup(bundle) {
  if (!anyTicketInCurrentCycle(bundle)) {
    if (anyOpenPr(bundle)) return { group: 'team-other-prs', subgroup: repoOf(bundle) };
    return null;
  }

  if (anyInProgressOrToDo(bundle)) {
    if (anyPrBackWithAuthor(bundle)) return { group: 'team-in-progress', subgroup: 'PR back with author' };
    if (anyPrReadyToMerge(bundle)) return { group: 'team-in-progress', subgroup: 'PR ready to merge' };
    if (anyStarted(bundle)) return { group: 'team-in-progress', subgroup: 'In progress' };
    if (anyTicketAssigned(bundle)) return { group: 'team-in-progress', subgroup: 'Not started' };
    return { group: 'team-sprint-backlog', subgroup: null };
  }

  if (anyOpenPr(bundle)) {
    if (anyPrNotReviewedYet(bundle)) return { group: 'team-in-review', subgroup: 'Needs first review' };
    return { group: 'team-in-review', subgroup: 'Needs re-review' };
  }

  if (anyTicketInReview(bundle)) return { group: 'team-in-review', subgroup: 'Outside of github' };
  return { group: 'team-done', subgroup: null };
}
