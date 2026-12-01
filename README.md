# CanadianSME Podcast Thumbnail Studio

Paste an unlisted YouTube link → the app reads the episode, finds the guest's headshot (Fillout, Google Drive or upload), has Claude write the hooks and designs 5–8 YouTube thumbnails in the CanadianSME brand (exact Small Business Podcast logo, Sora + IBM Plex Sans). Optional AI scenes (OpenAI, Gemini fallback) are generated text-free; the headline is always drawn on top in Sora.

## Structure
- `public/index.html` — the whole front end (canvas designs, UI, Recents)
- `netlify/functions/`
  - `youtube.mts` — `/api/youtube` episode title + description (YouTube Data API, oEmbed fallback)
  - `guest-photo.mts` — `/api/guest-photo` finds the headshot in Fillout and/or Google Drive (`source=fillout|drive`), Claude picks the match
  - `claude.mts` — `/api/claude` hooks and photo crop
  - `render-start.mts` / `render-result.mts` — `/api/render` background AI scene (OpenAI → Gemini) stored in Netlify Blobs
  - `recents.mts` — `/api/recents` shared history (Netlify Blobs)
  - `health.mts` — `/api/health` checks every connection

## Deploy (Netlify)
1. Import this repo in Netlify (no build command, publish dir `public`).
2. Add the variables from `.env.example` under Site configuration → Environment variables.
3. Share the Google Drive guest folders with the `GOOGLE_SA_EMAIL` service account.
4. Open `/api/health` to confirm all connections.

Brand rules: headlines only in Sora / IBM Plex Sans; logo is the exact Canva export embedded in `index.html`; partner name beside the logo only for sponsored episodes.
