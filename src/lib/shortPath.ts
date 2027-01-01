/** `~/code/app` instead of `/home/name/code/app`, also for macOS and Windows home folders. */
export function shortPath(path: string): string {
  return path.replace(/^(?:\/(?:home|Users)\/[^/]+|[A-Za-z]:\\Users\\[^\\]+)(?=[\\/]|$)/, '~');
}
