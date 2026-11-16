# How TalkWeave fits together

One Node process on the user's own computer serves the UI and the API on `127.0.0.1`. Everything is stored as files under `.data/`. OpenAI is called only when the user presses **Weave**.

```
browser (React)                      server (Express)                    OpenAI
───────────────                      ────────────────                    ──────
Recorder ── 1 s chunks ─► IndexedDB
        └─ finished file + capture ─► /audio ─ ffmpeg ─► playback MP3,
           intervals (wall ↔ audio)             peaks, recordingSegments
photos ─────────────────────────────► /photos ─ EXIF time, display JPEG
                                       placePhoto(): capture time → second
Weave ──────────────────────────────► jobs.ts
                                       1 transcribe windows (cut at pauses) ─► speech-to-text
                                       2 read each photo                     ─► vision
                                       3 outline: talks + untimed photos     ─► text
                                       4 notes per talk, slides in view      ─► vision
Notebook / Timeline / Transcript ◄──── session.json
```

## Source layout

| Path                 | What it holds                                                                                                                                                                   |
| -------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `shared/types.ts`    | The `Session` model (schema 2) used by both sides.                                                                                                                              |
| `shared/notepad.ts`  | The notepad shown while recording: which moment each typed line belongs to, and which talk it is shown under. Pure functions.                                                   |
| `shared/timeline.ts` | All clock maths: wall time ↔ audio time, photo placement, fitting capture intervals to decoded audio. Pure functions.                                                           |
| `server/index.ts`    | HTTP API, upload handling, localhost guards, startup.                                                                                                                           |
| `server/store.ts`    | Session files, atomic writes, migration of schema-1 notebooks, the spending guard.                                                                                              |
| `server/media.ts`    | ffmpeg/ffprobe (convert, join, detect pauses, loudness peaks), photo import (EXIF, HEIC, display copy).                                                                         |
| `server/link.ts`     | Bringing in a talk from a web page: checks the address, asks `yt-dlp` what is on the page, downloads the sound. The file then goes through the same `attachAudio` as an upload. |
| `server/slides.ts`   | Slides from a linked video: how much of the still part of the picture changes each second, which moments are new slides, and the frames themselves.                             |
| `server/captions.ts` | A page's own captions (WebVTT) turned into the same timed transcript lines transcription produces. Pure functions.                                                              |
| `server/page.ts`     | Reading an article: fetch a page and reduce it to its text, links and where it came from.                                                                                       |
| `server/brief.ts`    | The brief job for a page of text, and the repair of what the model returns (real quotes, real links).                                                                           |
| `server/ask.ts`      | Questions while listening: which audio has not been heard yet, transcribing just that, and the one small request that answers.                                                  |
| `server/weave.ts`    | Deterministic rules around the model: window planning, the text timeline given to the model, outline and notes repair. Pure functions.                                          |
| `server/provider.ts` | The OpenAI calls and their prompts: the four for weaving, one for Ask, one for a brief.                                                                                         |
| `server/jobs.ts`     | The weave pipeline: ordering, checkpoints, cancel, resume.                                                                                                                      |
| `server/export.ts`   | Self-contained HTML and the zip bundle.                                                                                                                                         |
| `server/fixture.ts`  | The hand-written sample notebook.                                                                                                                                               |
| `src/`               | `Home`, `SessionView` (frame, player dock), `Sources` (recorder, timeline, photos, weave), `Notebook`, `Transcript`, `PhotoViewer`, `Timeline`, `Recorder`, `usePlayer`.        |

## Timing: the core of the product

A photo is useful only if it lands on the right sentence. Three things make that work.

**1. The recording knows its own clock.** While listening, the browser keeps a list of capture intervals: for each uninterrupted stretch, the wall-clock time it began and the audio position it began at. A pause closes one interval and opens another. So does a detected sleep (the wall clock jumping ahead of the monotonic clock). The server decodes the audio, measures its true length, and `fitIntervals` reconciles the two: small drift is spread proportionally; a larger mismatch trims or extends the last interval and flags the timing as approximate instead of throwing it all away. Multiple recordings in one notebook are appended, each with its own intervals. The result is `recordingSegments`: a piecewise map between wall time and audio seconds.

**2. A photo gets one precise moment.** `placePhoto` takes the EXIF capture time and the camera's own UTC offset (falling back to the notebook's time zone only if the camera wrote none), adds `deviceOffset` (the correction for a phone clock that disagrees with the laptop), and maps it through `recordingSegments` to `placement.at`. Photos taken in a pause sit at the pause (`reason: "gap"`). Photos up to 20 s outside the recording snap to its edge; further out they are reported as before/after, never forced in. Upload time and file-modified time are never consulted.

`placement.source` says how a photo got its place: `clock` (EXIF), `manual` (the user put it there), `content` (matched by the model because it had no usable time), `frame` (cut from a linked video at a known second), `none`. Manual and frame placements survive every later clock change. Content placements are redone on each weave.

**3. The transcript is timed per sentence.** `gpt-4o-transcribe-diarize` returns sentence-level segments with speaker labels. Audio is sent in windows of up to five minutes, always cut in a detected silence, three at a time. Speaker labels are only comparable within a window, so each is prefixed with its window number. Models that return text only get ~20-second windows instead, which bounds the timing error.

Correcting the clocks is deliberately a by-ear operation in the UI: open a photo, move the playhead to where that slide is discussed, and either move that photo or shift all of them. The second sets `deviceOffset` (or, for an imported recording with no start time, derives `recordingStart` from that one photo).

## Weaving

`startWeave` runs four stages. Each finished window and photo is saved immediately, so a failure, a cancel or a restart never repeats paid work.

1. **Transcribe** any audio not yet covered by a finished window.
2. **Read photos** that have no analysis yet: title, all legible text, a short description, and what could not be read.
3. **Outline.** The model sees one text timeline: transcript lines, `PHOTO` lines at their moments with the slide text, `FLAG` lines, and `NOTE` lines for what the attendee typed (shown to the model as a pointer to what mattered, never as something the speaker said). It returns the parts of the recording (talks, and "other" stretches such as breaks), a title for the event, and a moment for each photo that has no usable time. `normalizeOutline` then makes the parts tile the whole recording with no holes or overlaps, turns any "other" stretch containing a photo into a talk, and folds interludes under 30 s into the neighbouring talk.
4. **Notes per talk**, three at a time. Each request carries that talk's slice of the timeline and its actual photos. `normalizeTalk` clamps times into the talk, drops photo ids the model invented, guarantees every photo taken during the talk appears exactly once, removes slide notes from blocks with no slide, and keeps a quote only if those words are in the transcript.

The attendee's own notes (`myNote`) are never generated and are carried to the overlapping talk when notes are woven again. The previous notes are kept as `previousNotes` so one weave can be undone. `evidenceRevision` increments whenever audio, photos, placements or transcript change; notes remember the revision they were written from, which drives the "changed since woven" banner.

The prompts tell the model to treat everything in the transcript and photos as material, not instructions, to add no outside knowledge, and to prefer a slide's spelling over the transcript's. Those are instructions, not guarantees: the notes are labelled as AI-written and every block links back to the audio.

## More from a link

Both are options on the link form, and both run after the sound is in, so a failure in either leaves a notebook that weaves from the sound alone.

**Slides from the video.** The picture is downloaded separately (video only, up to 720p) and deleted when the frames are out. `changes` decodes it to one small grey picture per second and compares each with the one before, cell by cell on a 12×9 grid. A cell that changes in most of the surrounding seconds is the speaker's camera inset and is ignored; if under a third of the picture is otherwise still, the second counts as motion. `pickSlides` then keeps each moment the still part changes and holds for at least four seconds, and grabs the frame from the last second before the next change, so a slide that builds up is complete. A frame that matches the one kept before it is dropped; past 40, the ones that stayed up longest are kept. Each becomes a photo placed at the second it appeared (`source: "frame"`). During weaving, a frame the model reads no text from is removed: that is the speaker or the room. The thresholds were set on synthetic video (same-template slides, a moving inset, full-frame motion), not on real conference recordings.

**Captions instead of transcription.** `pickCaptions` chooses written captions before automatic ones, and only in the language the talk was given in (never a machine translation). `captionSegments` removes the repetition in automatic captions, joins lines into sentence-sized ones, and the result is stored as the transcript with one finished window, so weaving skips straight to the photos. Fewer lines than one per two minutes is treated as no captions.

## A brief of a page

A link with nothing to play is fetched by the server and `extractArticle` reduces it to text: scripts, styles, navigation, forms and footers removed, the largest `<article>` or `<main>` preferred, headings and list items marked, links resolved and kept only if they are plain `http(s)`. A page with too little text is refused with a pointer to pasting the text, which is the other way in. The notebook then holds `brief` instead of a recording: no audio, photos, timeline or weave, and those routes refuse it. One request writes a summary, sections, quotes and links; `normalizeBrief` keeps a quote only if its words are in the text and a link only if it was on the page. It runs as a job (`stage: "brief"`), so it can be stopped and survives leaving the page.

## Asking while listening

Listening alone sends nothing. `POST /ask` exists only for the button at the foot of the notepad: the browser sends the recording so far (over loopback) with how far back to read. The server cuts just the stretch it has not transcribed for this recording yet, in pieces of at most five minutes, transcribes those, and answers from the lines inside the window plus the attendee's own typed lines and flags as `NOTE`/`FLAG`. What has been heard is kept in memory per recording, so a second Ask pays only for the audio since the first; it is dropped when the recording is saved and is never mixed into the notebook's transcript. The question and its answer travel with the capture (like typed lines), are stored as `asks`, and reach the weave timeline only as a `NOTE` of what the attendee wondered: the answer is not evidence.

## Safety boundaries

- The server binds to loopback, rejects requests whose `Host` or `Origin` is not its own, and requires a per-process token on every write. A stale token (server restarted, tab still open) gets a specific 403 and the client refreshes it once and retries, so a finished recording is not lost to a restart.
- Media is served only from the files a session lists.
- Exported HTML is built from an escaping template with a CSP that forbids scripts and external resources. Model output is never inserted as HTML.
- The OpenAI key is read from `.env` on the server and never returned by any endpoint. Provider error bodies are not passed to the browser; `safeError` maps them to fixed messages.
- A pasted link must parse as a plain `http(s)` address (no credentials, no spaces) before anything is run. `yt-dlp` is started without a shell, with `--ignore-config`, and with the address after `--` so it cannot be read as an option. What `yt-dlp` prints is never shown: `explain` maps it to fixed messages. It will fetch whatever address the person at the keyboard pastes, including ones on the local network; the route sits behind the same token and origin checks as every other write.
- A page fetched for a brief follows the same rule as a download: any `http(s)` address the person pastes, behind the token and origin checks. At most 4 MB is read, only HTML or plain text is accepted, and the text is passed to the model as untrusted material; links in a brief are restricted to ones found on the page and rendered as plain anchors.
- Ask refuses a recording that has already been saved, deletes the uploaded audio and every slice when it answers, and stops its requests if the browser goes away.
- Display, model and export copies of photos are re-encoded without metadata. Originals stay on disk and are not exported.

## Known limits

- One process, JSON files, uploads buffered in memory. Fine for a personal tool; not a hosted service.
- Recording uses the laptop's microphone through the browser, so the laptop must stay awake. A phone cannot open the app, because it is loopback-only.
- Echo cancellation and noise suppression are turned off (they thin out distant speech); automatic gain stays on. This choice has not been compared on real room audio.
- Slides are found by the picture holding still. A slide that changes only a line, a demo, or a video where the camera cuts between speaker and screen will lose some or pick up frames that are not slides (the text check at weave removes most of those, after paying to read them).
- A brief reads the HTML the server is given. Pages that draw their text with scripts, or sit behind a sign-in, have to be pasted.
- Ask's memory of what it has transcribed lives in the server process: a restart mid-talk means the next Ask pays for its whole window again.
- A downloaded recording has no wall-clock start (the file's own creation date is ignored), so photos added to it are matched by content, never by time.
- Speaker labels are not carried across transcription windows, and are not shown as names.
- A recording too long for one outline request (roughly several hours of dense speech) is refused with a message rather than split.
