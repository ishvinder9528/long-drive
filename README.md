# Long Drive

A full-screen evening-drive video with a glass music player. Songs come from the YouTube Data API and play in the YouTube embedded player.

Built with Next.js (App Router), React and TypeScript.

## Run it

```bash
npm install
# put your API key in .env.local (steps below)
npm run dev          # http://localhost:3000
```

Production: `npm run build && npm start`.

## How it works

```
Browser ──GET /api/tracks──▶ Next.js route ──▶ YouTube Data API v3  (needs your API key, stays on the server)
   │                              └─ returns [{ id, title, artist, duration }]
   └─ YouTube IFrame Player API plays each video id (this is what makes sound)
```

The Data API only returns song information such as titles, ids and durations. It cannot return audio. YouTube's terms require playback through their embedded player, so the small video window on the page has to stay visible.

## Get a YouTube API key

1. Open https://console.cloud.google.com and sign in with a Google account.
2. Click the project picker at the top, then **New project**. Name it `long-drive` and click **Create**. Make sure it is selected afterwards.
3. Go to **APIs & Services → Library**, search for **YouTube Data API v3**, open it and click **Enable**.
4. Go to **APIs & Services → Credentials → Create credentials → API key**. Copy the key.
5. Click **Edit API key** (or the key's name) and restrict it:
   - **API restrictions**: choose **Restrict key** and tick only **YouTube Data API v3**.
   - **Application restrictions**: leave **None** while developing. In production, pick **IP addresses** and add your server's IP. Do not pick **Websites (HTTP referrers)**. This key is used from the server, which sends no referrer, so every request would be rejected.
6. Put the key in `.env.local`:

   ```
   YOUTUBE_API_KEY=AIza...your-key...
   ```

7. Restart `npm run dev`. Reload the page.

You do not need OAuth or a billing account. The free quota is 10,000 units per day, resetting at midnight Pacific time.

### Use a playlist (recommended)

1. Create a **public** or **unlisted** playlist on YouTube or YouTube Music with your songs.
2. Copy the part after `list=` in its URL, for example `PLabc123...`.
3. Put it in `.env.local`:

   ```
   YOUTUBE_PLAYLIST_ID=PLabc123...
   ```

Reading a playlist costs about 2 units. YouTube Music auto-generated mixes (ids starting with `RD`) usually cannot be read this way.

### Without a playlist

If `YOUTUBE_PLAYLIST_ID` is empty, the server searches YouTube for each song in `src/lib/songs.ts` (the 47 songs from your Spotify playlist) and plays the first result. Search costs 100 units per song, so a full run is about 4,700 units, which is under the daily quota once. Results are cached for a week by Next.js and for 6 hours in memory, so reloading the page does not spend more. The first search result may be a live version or a cover, so a playlist gives better control.

## Settings

| Variable | Required | What it does |
| --- | --- | --- |
| `YOUTUBE_API_KEY` | yes | Your key from step 4. |
| `YOUTUBE_PLAYLIST_ID` | no | Read songs from this playlist instead of searching. |
| `PLAYLIST_TITLE` | no | Heading in the playlist panel. |

Songs that the uploader has blocked from embedding are dropped automatically. If one fails while playing, the player skips it.

## Deploy

On Vercel (or any Node host), add the same variables in the project settings and deploy. Do not commit `.env.local`.

## Files

```
public/bg.mp4, poster.jpg      background video (1080p, muted, loops)
src/app/api/tracks/route.ts    GET /api/tracks
src/lib/youtube.ts             Data API calls, caching, quota-aware search
src/lib/songs.ts               fallback song list for search mode
src/components/Player.tsx      the page: player, playlist, controls
src/app/globals.css            all styling
```

Keyboard: Space play/pause, N next, P previous, ← → seek 10 seconds.
