/**
 * Maps a failed git call to a fixed phrase. The raw message holds the full command line and the
 * absolute repo path, and stderr can hold file paths, so neither may reach notes or the CLI output.
 */
export function describeGitError(error) {
  if (error?.code === 'ETIMEDOUT') return 'timed out after 10 s';
  if (error?.code === 'ENOBUFS') return 'output too large';
  if (error?.code === 'ENOENT') return 'git not found';
  if (Number.isInteger(error?.status)) return `git exited with status ${error.status}`;
  return 'git failed';
}
