# CanadianSME Podcast Thumbnail Studio

Team login (ID + password) → paste an unlisted YouTube link → the app reads the episode, finds the guest's headshot (Fillout, Google Drive or upload), Claude Opus 5.5 researches and writes the hooks, and 8 brand designs are made, and any option can be enhanced with an AI scene in one click — ChatGPT reviews the design and plans the fix, the image model renders (OpenAI, Gemini fallback), then Claude checks the raw image and re-renders once if it finds issues — in the CanadianSME brand: exact Small Business Podcast logo, headline always drawn in Sora + IBM Plex Sans (the image model never writes text).

- **✦ AI edit** — chat with Claude about any option, attach reference images / PDFs / text; Claude changes the headline, layout or colour instantly, or directs a new AI render.
- **▶ Add to video** — sets the chosen thumbnail on the YouTube video (connect the channel once via `/api/youtube-connect`).
- **Multiple guests** — up to 3 guests per episode (detected from the description or added by hand), each with their own photo (Drive → Fillout, or upload), shown together on every design and in AI renders.
- **Recents** — every run is saved and can be reopened by the whole team.

## Structure
- `public/index.html` — the whole front end (canvas designs, UI, Recents)
- `netlify/functions/`
  - `youtube.mts` — `/api/youtube` episode title + description (YouTube Data API, oEmbed fallback)
  - `guest-photo.mts` — `/api/guest-photo` finds the headshot in Fillout and/or Google Drive (`source=fillout|drive`), Claude picks the match
  - `claude.mts` — `/api/claude` hooks and photo crop
  - `render-start.mts` / `render-result.mts` — `/api/render` background AI scene (OpenAI → Gemini) stored in Netlify Blobs
  - `recents.mts` — `/api/recents` shared history (Netlify Blobs)
  - `claude-bg.mts` — `/api/claude-bg` long Claude jobs in the background (hooks with web research, AI edit chat)
  - `stash.mts` — `/api/stash` uploads large images/files before background jobs
  - `login.mts` — `/api/login` team sign-in (IDs in `APP_USERS`); every API checks the session
  - `youtube-connect.mts` / `youtube-callback.mts` / `set-thumbnail.mts` — connect the YouTube channel and set thumbnails
  - `health.mts` — `/api/health` checks every connection
- `netlify/lib/` — shared code (Claude, login, uploads, YouTube auth)

## Deploy (Netlify)
1. Import this repo in Netlify (no build command, publish dir `public`).
2. Add the variables from `.env.example` under Site configuration → Environment variables.
3. Share the Google Drive guest folders with the `GOOGLE_SA_EMAIL` service account.
4. Open `/api/health` to confirm all connections.

Brand rules (Canadiansme.ca brand guidelines): headlines only in Sora 700 / IBM Plex Sans; Brand Red never used as a text or fill colour; Amber is graphic-only (bars and rules, never type); no skewed text; logo is the exact Canva export embedded in `index.html`; partner name beside the logo only for sponsored episodes.
