import { GITHUB_REPO } from '../config/site';

let cachedBuildStars: Promise<number | null> | null = null;

/** Format a GitHub star count compactly (e.g. 950 -> "950", 1240 -> "1.2k"). */
export function formatStarCount(count: number): string {
  const safe = Number.isFinite(count) ? Math.max(0, Math.floor(count)) : 0;
  if (safe < 1000) return String(safe);
  const formatted = (safe / 1000).toFixed(safe >= 10000 ? 0 : 1);
  return `${formatted}k`.replace(/\.0k$/, 'k');
}

async function fetchBuildTimeStars(): Promise<number | null> {
  try {
    const headers: Record<string, string> = {
      Accept: 'application/vnd.github+json',
      'User-Agent': 'nitrolist-docs-build',
    };
    const token = process.env.GITHUB_TOKEN?.trim();
    if (token) {
      headers.Authorization = `Bearer ${token}`;
    }

    const response = await fetch(`https://api.github.com/repos/${GITHUB_REPO}`, {
      headers,
      signal: AbortSignal.timeout(2000),
    });
    if (!response.ok) return null;

    const payload = (await response.json()) as { stargazers_count?: unknown };
    if (
      typeof payload?.stargazers_count === 'number' &&
      Number.isFinite(payload.stargazers_count)
    ) {
      return Math.max(0, Math.floor(payload.stargazers_count));
    }
    return null;
  } catch {
    return null;
  }
}

/**
 * Resolve repository stars once per build without failing offline/rate-limited builds.
 */
export function getBuildTimeStars(): Promise<number | null> {
  if (!cachedBuildStars) {
    cachedBuildStars = fetchBuildTimeStars();
  }
  return cachedBuildStars;
}
