import { SONGS, type Song } from './songs';

/**
 * Server-only helpers for the YouTube Data API v3.
 * The API key never reaches the browser: the client calls /api/tracks and
 * this module talks to Google.
 */

export type Track = { id: string; title: string; artist: string; duration: number };
export type TracksPayload = { source: 'playlist' | 'search'; title: string; tracks: Track[] };

// YOUTUBE_API_BASE exists so the route can be tested against a local mock.
const BASE = process.env.YOUTUBE_API_BASE ?? 'https://www.googleapis.com/youtube/v3';
const WEEK = 60 * 60 * 24 * 7;
const MAX_TRACKS = 200;

export class YouTubeError extends Error {
  constructor(
    public status: number,
    message: string,
    public reason?: string,
  ) {
    super(message);
  }
}

type Params = Record<string, string | number | boolean | undefined>;

async function call<T>(path: string, params: Params): Promise<T> {
  const key = process.env.YOUTUBE_API_KEY?.trim();
  if (!key) throw new YouTubeError(503, 'YOUTUBE_API_KEY is not set.', 'missing_key');

  const url = new URL(BASE + path);
  for (const [k, v] of Object.entries(params)) if (v !== undefined) url.searchParams.set(k, String(v));
  url.searchParams.set('key', key);

  const res = await fetch(url, { next: { revalidate: WEEK } });
  if (!res.ok) {
    let message = res.statusText;
    let reason: string | undefined;
    try {
      const body = await res.json();
      message = body?.error?.message ?? message;
      reason = body?.error?.errors?.[0]?.reason ?? body?.error?.status;
    } catch {
      /* body was not JSON */
    }
    throw new YouTubeError(res.status, message, reason);
  }
  return (await res.json()) as T;
}

/* ---------- small helpers ---------- */

const ENTITIES: Record<string, string> = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'" };
function decode(s: string): string {
  return s.replace(/&(#x[0-9a-f]+|#\d+|amp|lt|gt|quot|apos);/gi, (m, e: string) => {
    if (e[0] === '#') {
      const code = e[1].toLowerCase() === 'x' ? parseInt(e.slice(2), 16) : parseInt(e.slice(1), 10);
      return Number.isFinite(code) ? String.fromCodePoint(code) : m;
    }
    return ENTITIES[e.toLowerCase()] ?? m;
  });
}

/** "Song (Official Video) | Movie" becomes "Song". Leaves titles alone if nothing would remain. */
function tidy(title: string): string {
  const t = decode(title)
    .replace(/\s*[([][^)\]]*(official|video|audio|lyric|full song|hd|4k|visualizer)[^)\]]*[)\]]/gi, '')
    .replace(/\s*\|.*$/, '')
    .trim();
  return t || decode(title);
}

function parseDuration(iso: string | undefined): number {
  const m = /^P(?:(\d+)D)?(?:T(?:(\d+)H)?(?:(\d+)M)?(?:(\d+)S)?)?$/.exec(iso ?? '');
  if (!m) return 0;
  const [d, h, mi, s] = [m[1], m[2], m[3], m[4]].map((x) => Number(x ?? 0));
  return d * 86400 + h * 3600 + mi * 60 + s;
}

/* ---------- API shapes (only the fields we read) ---------- */

type PlaylistItems = {
  nextPageToken?: string;
  items?: {
    snippet?: {
      title: string;
      channelTitle?: string;
      videoOwnerChannelTitle?: string;
      resourceId?: { videoId?: string };
    };
  }[];
};
type Videos = {
  items?: { id: string; contentDetails?: { duration?: string }; status?: { embeddable?: boolean } }[];
};
type Search = { items?: { id?: { videoId?: string } }[] };

/** Duration and embeddability for up to many ids (50 per request, 1 unit each). */
async function details(ids: string[]): Promise<Map<string, { duration: number; embeddable: boolean }>> {
  const out = new Map<string, { duration: number; embeddable: boolean }>();
  for (let i = 0; i < ids.length; i += 50) {
    const r = await call<Videos>('/videos', {
      part: 'contentDetails,status',
      id: ids.slice(i, i + 50).join(','),
      maxResults: 50,
    });
    for (const v of r.items ?? []) {
      out.set(v.id, {
        duration: parseDuration(v.contentDetails?.duration),
        embeddable: v.status?.embeddable !== false,
      });
    }
  }
  return out;
}

/* ---------- source 1: a playlist (about 2 quota units) ---------- */

async function fromPlaylist(playlistId: string): Promise<Track[]> {
  const raw: { id: string; title: string; artist: string }[] = [];
  let pageToken: string | undefined;
  do {
    const r: PlaylistItems = await call<PlaylistItems>('/playlistItems', {
      part: 'snippet',
      playlistId,
      maxResults: 50,
      pageToken,
    });
    for (const it of r.items ?? []) {
      const sn = it.snippet;
      const id = sn?.resourceId?.videoId;
      if (!sn || !id || sn.title === 'Private video' || sn.title === 'Deleted video') continue;
      raw.push({
        id,
        title: tidy(sn.title),
        artist: decode(sn.videoOwnerChannelTitle ?? sn.channelTitle ?? '').replace(/ - Topic$/, ''),
      });
    }
    pageToken = r.nextPageToken;
  } while (pageToken && raw.length < MAX_TRACKS);

  const info = await details(raw.map((t) => t.id));
  return raw
    .filter((t) => info.get(t.id)?.embeddable)
    .map((t) => ({ ...t, duration: info.get(t.id)?.duration ?? 0 }));
}

/* ---------- source 2: search each song (100 quota units each) ---------- */

async function fromSearch(songs: Song[]): Promise<Track[]> {
  const found: (Track | null)[] = songs.map(() => null);
  let next = 0;
  let failure: unknown;

  async function worker() {
    while (!failure && next < songs.length) {
      const i = next++;
      const s = songs[i];
      try {
        const r = await call<Search>('/search', {
          part: 'snippet',
          type: 'video',
          videoCategoryId: 10, // Music
          videoEmbeddable: true,
          maxResults: 1,
          q: `${s.title} ${s.artist.split(',')[0]} official audio`,
        });
        const id = r.items?.[0]?.id?.videoId;
        if (id) found[i] = { id, title: s.title, artist: s.artist, duration: 0 };
      } catch (e) {
        failure = e; // quota, bad key, API not enabled: stop everything
      }
    }
  }
  await Promise.all(Array.from({ length: 4 }, worker));
  if (failure) throw failure;

  const tracks = found.filter((t): t is Track => t !== null);
  const info = await details(tracks.map((t) => t.id));
  return tracks
    .filter((t) => info.get(t.id)?.embeddable !== false)
    .map((t) => ({ ...t, duration: info.get(t.id)?.duration ?? 0 }));
}

/* ---------- public entry point, with a small in-memory cache ---------- */

let memo: { at: number; key: string; data: TracksPayload } | null = null;
const TTL = 6 * 60 * 60 * 1000;

export async function getTracks(): Promise<TracksPayload> {
  const playlistId = process.env.YOUTUBE_PLAYLIST_ID?.trim() || undefined;
  const key = playlistId ? `playlist:${playlistId}` : 'search';
  if (memo && memo.key === key && Date.now() - memo.at < TTL) return memo.data;

  const source = playlistId ? 'playlist' : 'search';
  const tracks = playlistId ? await fromPlaylist(playlistId) : await fromSearch(SONGS);
  if (!tracks.length) {
    throw new YouTubeError(
      404,
      playlistId
        ? 'The playlist has no playable songs. Make sure it is public or unlisted and its videos allow embedding.'
        : 'No playable songs were found.',
      'no_tracks',
    );
  }

  const data: TracksPayload = {
    source,
    title: process.env.PLAYLIST_TITLE?.trim() || 'Highway road trip Hindi songs',
    tracks,
  };
  memo = { at: Date.now(), key, data };
  return data;
}
