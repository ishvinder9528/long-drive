'use client';

import { memo, useCallback, useEffect, useMemo, useRef, useState } from 'react';

type Track = { id: string; title: string; artist: string; duration: number };
type Payload = { source: 'playlist' | 'search'; title: string; tracks: Track[] };
type ApiError = { error: string; message?: string };

/* The few parts of the YouTube IFrame Player API used here. */
type YTPlayer = {
  playVideo(): void;
  pauseVideo(): void;
  loadVideoById(id: string): void;
  cueVideoById(id: string): void;
  seekTo(seconds: number, allowSeekAhead: boolean): void;
  getCurrentTime(): number;
  getDuration(): number;
  destroy(): void;
};
declare global {
  interface Window {
    YT?: { Player: new (el: HTMLElement, opts: object) => YTPlayer };
    onYouTubeIframeAPIReady?: () => void;
  }
}

const SPOTIFY = 'https://open.spotify.com/playlist/02d3dszOlM4I9ZQAajDVbv?si=_EeVExlESqqaFKaCKhihjA';
const thumb = (id: string) => `https://i.ytimg.com/vi/${id}/mqdefault.jpg`;
const ytMusic = (id: string) => `https://music.youtube.com/watch?v=${id}`;
const fmt = (s: number) => {
  const n = Math.max(0, Math.floor(s) || 0);
  return `${Math.floor(n / 60)}:${String(n % 60).padStart(2, '0')}`;
};

let ytReady: Promise<void> | null = null;
function loadYT(): Promise<void> {
  if (ytReady) return ytReady;
  ytReady = new Promise<void>((resolve, reject) => {
    if (window.YT?.Player) return resolve();
    const prev = window.onYouTubeIframeAPIReady;
    window.onYouTubeIframeAPIReady = () => {
      prev?.();
      resolve();
    };
    const s = document.createElement('script');
    s.src = 'https://www.youtube.com/iframe_api';
    s.async = true;
    s.onerror = () => {
      ytReady = null;
      reject(new Error('YouTube player script failed to load'));
    };
    document.head.appendChild(s);
  });
  return ytReady;
}

function explain(e: ApiError): { title: string; body: string; steps?: string[] } {
  switch (e.error) {
    case 'missing_key':
      return {
        title: 'Add your YouTube API key',
        body: 'The server has no YOUTUBE_API_KEY yet, so it cannot fetch songs.',
        steps: [
          'Create a key in Google Cloud Console (README.md has the steps).',
          'Paste it into .env.local as YOUTUBE_API_KEY=your-key',
          'Restart npm run dev and reload this page.',
        ],
      };
    case 'keyInvalid':
    case 'badRequest':
      return { title: 'The API key was rejected', body: 'Check that YOUTUBE_API_KEY in .env.local is copied in full, with no quotes or spaces.' };
    case 'accessNotConfigured':
    case 'SERVICE_DISABLED':
      return { title: 'Turn on YouTube Data API v3', body: 'In Google Cloud Console, open APIs & Services, then Library, search for YouTube Data API v3 and click Enable for the project that owns your key.' };
    case 'quotaExceeded':
    case 'dailyLimitExceeded':
      return { title: 'Daily quota used up', body: 'The free quota resets at midnight Pacific time. Set YOUTUBE_PLAYLIST_ID in .env.local to use far fewer units.' };
    case 'playlistNotFound':
      return { title: 'Playlist not found', body: 'Check YOUTUBE_PLAYLIST_ID. The playlist must be public or unlisted.' };
    case 'ipRefererBlocked':
    case 'API_KEY_HTTP_REFERRER_BLOCKED':
    case 'API_KEY_IP_ADDRESS_BLOCKED':
      return { title: 'The key is restricted', body: 'The key has an application restriction that blocks this server. For a server-side key, use an IP restriction (or none while developing), not an HTTP referrer restriction.' };
    case 'no_tracks':
      return { title: 'No playable songs', body: e.message ?? 'Nothing could be played.' };
    default:
      return { title: 'Could not load songs', body: 'The server could not get songs from YouTube.' };
  }
}

type RowsProps = { tracks: Track[]; q: string; current: number; onPick: (i: number) => void };
const Rows = memo(function Rows({ tracks, q, current, onPick }: RowsProps) {
  const needle = q.trim().toLowerCase();
  const items = tracks
    .map((t, i) => ({ t, i }))
    .filter(({ t }) => !needle || `${t.title} ${t.artist}`.toLowerCase().includes(needle));
  if (!items.length) return <ul className="list"><li className="none">Nothing matches that. Try a singer or a movie name.</li></ul>;
  return (
    <ul className="list">
      {items.map(({ t, i }) => (
        <li key={`${t.id}-${i}`} className={`row${i === current ? ' now' : ''}`}>
          <button className="pick" onClick={() => onPick(i)} aria-label={`Play ${t.title}`}>
            <span className="n">{i + 1}</span>
            <span className="pt">
              <b>{t.title}</b>
              <span>{t.artist}</span>
            </span>
            <span className="pd">{t.duration ? fmt(t.duration) : ''}</span>
          </button>
          <a className="ext" href={ytMusic(t.id)} target="_blank" rel="noopener noreferrer" aria-label={`Open ${t.title} on YouTube Music`}>
            ↗
          </a>
        </li>
      ))}
    </ul>
  );
});

export default function Player() {
  const [data, setData] = useState<Payload | null>(null);
  const [err, setErr] = useState<ApiError | null>(null);
  const [i, setI] = useState(0);
  const [playing, setPlaying] = useState(false);
  const [ready, setReady] = useState(false);
  const [pos, setPos] = useState(0);
  const [dur, setDur] = useState(0);
  const [dragging, setDragging] = useState(false);
  const [shuffle, setShuffle] = useState(false);
  const [q, setQ] = useState('');
  const [open, setOpen] = useState(false);
  const [note, setNote] = useState('');
  const [clock, setClock] = useState('');
  const [online, setOnline] = useState(38);

  const host = useRef<HTMLDivElement>(null);
  const bg = useRef<HTMLVideoElement>(null);
  const player = useRef<YTPlayer | null>(null);
  const idx = useRef(0);
  const list = useRef<Track[]>([]);
  const shuf = useRef(false);
  const skipped = useRef(new Set<string>());

  const tracks = useMemo(() => data?.tracks ?? [], [data]);
  const cur: Track | undefined = tracks[i];
  const hasTracks = tracks.length > 0;

  /* 1. songs from our API route (which calls the YouTube Data API) */
  useEffect(() => {
    let dead = false;
    fetch('/api/tracks')
      .then(async (r) => {
        const j = await r.json();
        if (!r.ok) throw j;
        return j as Payload;
      })
      .then((j) => {
        if (dead) return;
        list.current = j.tracks;
        setDur(j.tracks[0]?.duration ?? 0);
        setData(j);
      })
      .catch((e: unknown) => {
        if (dead) return;
        setErr(e && typeof e === 'object' && 'error' in e ? (e as ApiError) : { error: 'network', message: 'Could not reach the server.' });
      });
    return () => {
      dead = true;
    };
  }, []);

  /* 2. navigation helpers (stable, read from refs so player callbacks never go stale) */
  const go = useCallback((n: number, autoplay: boolean) => {
    const L = list.current;
    if (!L.length) return;
    const k = ((n % L.length) + L.length) % L.length;
    idx.current = k;
    setI(k);
    setPos(0);
    setDur(L[k].duration);
    const p = player.current;
    if (!p) return;
    if (autoplay) p.loadVideoById(L[k].id);
    else p.cueVideoById(L[k].id);
  }, []);

  const nextIndex = useCallback(() => {
    const L = list.current;
    if (L.length > 1 && shuf.current) {
      let j: number;
      do j = Math.floor(Math.random() * L.length);
      while (j === idx.current);
      return j;
    }
    return idx.current + 1;
  }, []);

  /* 3. the YouTube player is mounted off-screen so we keep the audio without a visible window */
  useEffect(() => {
    const el = host.current;
    if (!hasTracks || !el) return;
    let dead = false;
    const mount = document.createElement('div');
    el.appendChild(mount);

    loadYT()
      .then(() => {
        if (dead || !window.YT) return;
        player.current = new window.YT.Player(mount, {
          width: '100%',
          height: '100%',
          videoId: list.current[idx.current].id,
          playerVars: { playsinline: 1, rel: 0, controls: 0, disablekb: 1, fs: 0, iv_load_policy: 3, origin: window.location.origin },
          events: {
            onReady: () => {
              if (!dead) setReady(true);
            },
            onStateChange: (e: { data: number }) => {
              if (dead) return;
              if (e.data === 1) {
                setPlaying(true);
                const d = player.current?.getDuration();
                if (d) setDur(d);
              } else if (e.data === 2) {
                setPlaying(false);
              } else if (e.data === 0) {
                setPlaying(false);
                go(nextIndex(), true);
              }
            },
            onError: () => {
              if (dead) return;
              const L = list.current;
              const t = L[idx.current];
              skipped.current.add(t.id);
              setNote(`Skipped "${t.title}" because YouTube would not play it here.`);
              if (skipped.current.size < L.length) go(nextIndex(), true);
              else setPlaying(false);
            },
          },
        });
      })
      .catch(() => setNote('Could not load the YouTube player. Check your connection or ad blocker.'));

    return () => {
      dead = true;
      try {
        player.current?.destroy();
      } catch {
        /* already gone */
      }
      player.current = null;
      setReady(false);
      el.innerHTML = '';
    };
  }, [hasTracks, go, nextIndex]);

  /* 4. progress */
  useEffect(() => {
    if (!ready || dragging) return;
    const t = setInterval(() => {
      const p = player.current;
      if (!p) return;
      const c = p.getCurrentTime?.();
      if (typeof c === 'number') setPos(c);
      const d = p.getDuration?.();
      if (d) setDur(d);
    }, 250);
    return () => clearInterval(t);
  }, [ready, dragging]);

  /* 5. clock, background video, note timeout */
  useEffect(() => {
    const tick = () => {
      const d = new Date();
      const h = d.getHours();
      setClock(`${h % 12 || 12}:${String(d.getMinutes()).padStart(2, '0')} ${h >= 12 ? 'pm' : 'am'}`);
    };
    tick();
    const t = setInterval(tick, 1000);
    return () => clearInterval(t);
  }, []);

  useEffect(() => {
    const nextOnline = () => {
      const v = Math.floor(Math.random() * 4) + 37;
      setOnline(v);
      const delay = Math.floor(Math.random() * (40000 - 15000 + 1)) + 15000;
      return delay;
    };

    let timeoutId: ReturnType<typeof setTimeout> | undefined;
    const update = () => {
      const delay = nextOnline();
      timeoutId = setTimeout(update, delay);
    };
    update();

    return () => {
      if (timeoutId) clearTimeout(timeoutId);
    };
  }, []);

  useEffect(() => {
    const v = bg.current;
    if (!v) return;
    if (window.matchMedia('(prefers-reduced-motion: reduce)').matches) {
      v.pause();
      return;
    }
    const kick = () => void v.play().catch(() => {});
    kick();
    document.addEventListener('pointerdown', kick, { once: true });
    return () => document.removeEventListener('pointerdown', kick);
  }, []);

  useEffect(() => {
    if (!note) return;
    const t = setTimeout(() => setNote(''), 6000);
    return () => clearTimeout(t);
  }, [note]);

  /* 6. controls */
  const toggle = useCallback(() => {
    const p = player.current;
    if (!p || !ready) return;
    if (playing) p.pauseVideo();
    else p.playVideo();
  }, [playing, ready]);

  const pick = useCallback(
    (n: number) => {
      if (n === idx.current) toggle();
      else go(n, true);
    },
    [go, toggle],
  );

  const prev = () => {
    if (pos > 3) {
      player.current?.seekTo(0, true);
      setPos(0);
    } else go(idx.current - 1, playing);
  };
  const commitSeek = (v: number) => {
    player.current?.seekTo(v, true);
    setDragging(false);
  };
  const flipShuffle = () => {
    shuf.current = !shuf.current;
    setShuffle(shuf.current);
  };

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if ((e.target as HTMLElement).closest('input,textarea,button,a')) return;
      if (e.metaKey || e.ctrlKey || e.altKey) return;
      const k = e.key.toLowerCase();
      if (k === ' ') {
        e.preventDefault();
        toggle();
      } else if (k === 'n') go(nextIndex(), playing);
      else if (k === 'p') go(idx.current - 1, playing);
      else if (e.key === 'ArrowRight') player.current?.seekTo((player.current?.getCurrentTime() ?? 0) + 10, true);
      else if (e.key === 'ArrowLeft') player.current?.seekTo(Math.max(0, (player.current?.getCurrentTime() ?? 0) - 10), true);
    };
    document.addEventListener('keydown', onKey);
    return () => document.removeEventListener('keydown', onKey);
  }, [toggle, go, nextIndex, playing]);

  const info = err ? explain(err) : null;
  const total = dur || cur?.duration || 0;
  const pct = total ? Math.min(100, (pos / total) * 100) : 0;

  return (
    <>
      <video ref={bg} className="bgv" src="/bg.mp4" poster="/poster.jpg" autoPlay muted loop playsInline preload="auto" aria-hidden="true" tabIndex={-1} />
      <div className="shade" />

      <div className="bar">
        <span className="clk" suppressHydrationWarning>{clock}</span>
        <span className="online">
          <span className="dot" />
          <span><b>{online}</b> Online</span>
        </span>
        <div className="links">
          <a className="lk" href={SPOTIFY} target="_blank" rel="noopener noreferrer">
            <svg viewBox="0 0 24 24" aria-hidden="true"><circle cx="12" cy="12" r="11" fill="#fff" /><path d="M5.8 9.3c4-1.2 8.7-.9 12.2 1.1M6.6 12.5c3.4-1 7.3-.7 10.2.9M7.4 15.4c2.8-.8 5.7-.5 8 .8" fill="none" stroke="#23232b" strokeWidth="1.7" strokeLinecap="round" /></svg>
            Spotify <span className="ar">↗</span>
          </a>
          <a className="lk" href={cur ? ytMusic(cur.id) : 'https://music.youtube.com/'} target="_blank" rel="noopener noreferrer">
            <svg viewBox="0 0 24 24" aria-hidden="true"><circle cx="12" cy="12" r="11" fill="#fff" /><circle cx="12" cy="12" r="6.2" fill="none" stroke="#23232b" strokeWidth="1.6" /><path d="M10.4 9v6l5-3z" fill="#23232b" /></svg>
            YT Music <span className="ar">↗</span>
          </a>
        </div>
      </div>

      <h1 className="sign">Long Drive</h1>

      {info && (
        <section className="setup glass" role="alert">
          <h2>{info.title}</h2>
          <p>{info.body}</p>
          {info.steps && (
            <ol>
              {info.steps.map((s) => (
                <li key={s}>{s}</li>
              ))}
            </ol>
          )}
          {err?.message && err.error !== 'missing_key' && <p className="raw">Google says: {err.message}</p>}
        </section>
      )}

      <div className="yt" aria-hidden="true">
        <div ref={host} className="yt-in" />
      </div>

      <div className="dock">
        {open && hasTracks && (
          <section className="sheet glass" aria-label="Playlist">
            <div className="sh">
              <h2>
                {data?.title}
                <small>{q.trim() ? 'Filtered' : `${tracks.length} songs`}</small>
              </h2>
              <button className="ib" onClick={flipShuffle} aria-pressed={shuffle} aria-label="Shuffle" title="Shuffle">
                <svg viewBox="0 0 24 24"><path d="M16 3h5v5l-2-2-4.6 4.6-1.4-1.4L17.6 4.6zM3 6h4.6l9.4 9.4 2-2 2 2v5h-5l2-2L16 17.4 12.6 14 14 12.6 16.4 15 7 6H3zM3 17h4l2.4-2.4 1.4 1.4L8.6 19H3z" /></svg>
              </button>
            </div>
            <input className="sq" type="search" value={q} onChange={(e) => setQ(e.target.value)} placeholder="Search songs or singers" aria-label="Search songs or singers" autoComplete="off" />
            <Rows tracks={tracks} q={q} current={i} onPick={pick} />
          </section>
        )}

        {note && <p className="toast" role="status">{note}</p>}

        <div className="pill glass">
          {cur ? (
            // eslint-disable-next-line @next/next/no-img-element
            <img className={`art${playing ? ' spin' : ''}`} src={thumb(cur.id)} alt="" />
          ) : (
            <div className="art blank" />
          )}
          <div className="info">
            <b>{cur ? cur.title : err ? 'Songs unavailable' : 'Loading songs…'}</b>
            <span className="artist">{cur ? cur.artist : err ? 'See the message above' : ''}</span>
            <input
              type="range"
              min={0}
              max={total || 1}
              step={0.1}
              value={Math.min(pos, total || 1)}
              disabled={!ready}
              style={{ ['--p' as string]: `${pct}%` }}
              onChange={(e) => {
                setDragging(true);
                setPos(+e.target.value);
              }}
              onPointerUp={(e) => commitSeek(+e.currentTarget.value)}
              onKeyUp={(e) => commitSeek(+e.currentTarget.value)}
              aria-label="Seek"
            />
            <div className="tm">
              <span>{fmt(pos)} / {fmt(total)}</span>
              {cur && <a href={ytMusic(cur.id)} target="_blank" rel="noopener noreferrer">Open on YouTube Music ↗</a>}
            </div>
          </div>
          <div className="ctl">
            <button className="ib" onClick={prev} disabled={!hasTracks} aria-label="Previous song">
              <svg viewBox="0 0 24 24"><path d="M6 5h2v14H6zM20 5v14L9 12z" /></svg>
            </button>
            <button className="ib go" onClick={toggle} disabled={!ready} aria-label={playing ? 'Pause' : 'Play'}>
              <svg viewBox="0 0 24 24">{playing ? <path d="M6 4h4v16H6zM14 4h4v16h-4z" /> : <path d="M7 4v16l13-8z" />}</svg>
            </button>
            <button className="ib" onClick={() => go(nextIndex(), playing)} disabled={!hasTracks} aria-label="Next song">
              <svg viewBox="0 0 24 24"><path d="M16 5h2v14h-2zM4 5l11 7-11 7z" /></svg>
            </button>
            <button className="ib" onClick={() => setOpen((o) => !o)} disabled={!hasTracks} aria-expanded={open} aria-label="Show playlist">
              <svg viewBox="0 0 24 24"><path d="M3 6h14v2H3zM3 11h14v2H3zM3 16h9v2H3zM19 5v9.3a3 3 0 1 0 2 2.7V8h2V5z" /></svg>
            </button>
          </div>
        </div>
      </div>
    </>
  );
}
