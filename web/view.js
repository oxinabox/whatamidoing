// Which view of the board the page shows, from the address: `/?view=team` is Team, and any other value is Me.
// A view has the group in the middle and the key its saved positions, zoom and pan are kept under.
export const VIEWS = {
  me: { centre: 'my-in-progress', storageKey: 'whatamievendoing.canvas.3' },
  team: { centre: 'team-in-progress', storageKey: 'whatamievendoing.canvas.3.team' },
};

// The switch's two links, in order: the view, its label, and its address.
export const VIEW_LINKS = [['me', 'Me', '/'], ['team', 'Team', '/?view=team']];

export function viewOf(search) {
  return new URLSearchParams(search).get('view') === 'team' ? 'team' : 'me';
}
