export function formatStarCount(count: number): string {
  if (count < 1000) return String(count);
  const value = (count / 1000).toFixed(count >= 10000 ? 0 : 1);
  return `${value.replace(/\.0$/, '')}k`;
}

export function starLabel(label: string, count: number): string {
  return `${label} (${count} ${count === 1 ? 'star' : 'stars'})`;
}

export async function fetchStarCount(repo: string): Promise<number | null> {
  try {
    const response = await fetch(`https://api.github.com/repos/${repo}`, {
      headers: { Accept: 'application/vnd.github+json' },
      signal: AbortSignal.timeout(3500),
    });
    if (!response.ok) return null;
    const { stargazers_count: count } = await response.json();
    return Number.isSafeInteger(count) && count >= 0 ? count : null;
  } catch {
    return null;
  }
}

// Reuse the same request across all pages in the static build.
let buildStars: Promise<number | null> | undefined;
export function getBuildTimeStars(repo: string) {
  return (buildStars ??= fetchStarCount(repo));
}
