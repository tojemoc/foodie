export function analyticsScreenName(segments: string[]): string {
  const parts = segments.filter(
    (segment) => !(segment.startsWith('(') && segment.endsWith(')')) && segment !== 'index',
  );
  return parts.length ? `/${parts.join('/')}` : '/';
}
