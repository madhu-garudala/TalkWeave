# TalkWeave

Lightning talks pack a lot into three minutes. You can listen properly or you can take notes, not both.

TalkWeave listens in the background while you watch. You snap slides with your phone's own camera, as you would anyway. Afterwards you drop the photos in, and TalkWeave uses **when each photo was taken** to place it in the recording, then writes your notes talk by talk, with each photo next to what was being said at that moment.

It also takes a talk that is already on the web: paste a link to a YouTube video (or any page that plays a video or a recording) and it writes the same notes from that.

It runs on your own computer. There is no account and nothing is hosted.

## Run it

You need Node.js 22.12 or newer, and `ffmpeg` on your PATH (`brew install ffmpeg` on macOS, `sudo apt-get install ffmpeg` on Debian/Ubuntu). Bringing in a link also needs [`yt-dlp`](https://github.com/yt-dlp/yt-dlp) (`brew install yt-dlp`); everything else works without it.

```sh
npm ci
cp -n .env.example .env   # then put your OpenAI key in .env
npm run dev
```

Open **http://127.0.0.1:3000**.

Recording and adding photos work without a key. Weaving (transcription and note writing) needs `OPENAI_API_KEY` in `.env`; restart after changing it. Run one copy at a time: a second copy refuses to start and says so.

`npm run build && npm start` serves the built app the same way.

## How to use it

1. **Listen.** Press **Start listening** and allow the microphone. That is the only step: no title to type, nothing to save. The page becomes a plain notepad: type if you like, and each line is kept with the moment you wrote it. The only sign of the recording is a small **Recording** button in the corner; click it for the clock, the microphone level, **Pause**, **Flag this moment**, **Dim the screen** (blacks the page out in a dark room) and **Finish**. Use other tabs or apps freely; it keeps recording. Keep the window open and the laptop awake (closing the lid stops the microphone). The browser's own microphone indicator in the tab and the system's in the menu bar still show, as they should.
2. **Snap.** Take photos of slides with your phone's normal camera. Nothing to install.
3. **Finish.** The recording saves itself to the notebook.
4. **Add photos**, whenever suits: AirDrop, cable, iCloud or Google Photos, then drag them in. JPEG, PNG and HEIC all work. Each photo appears on the recording's timeline at the moment it was taken.
5. **Weave.** TalkWeave transcribes the recording, reads the photos, works out where each talk starts and ends, and writes notes for each one.
6. **Read.** Every timestamp plays the recording from that point. Open the transcript alongside, search, correct anything, and add your own notes under each talk. What you typed while listening is there too, under the talk it was written during; it also tells the note-writer which moments mattered to you. Export a single web page (photos embedded), or a zip that also carries the audio.

Already recorded the session on a phone or voice recorder? **Bring a recording** takes M4A, MP3, WAV, WebM, OGG, FLAC, AAC, CAF, MP4 or MOV.

### From a link

The talk is already online? Choose **From a link**, paste the address of the page it plays on, and press **Get the notes**. TalkWeave checks the page, downloads the sound, and goes straight on to transcribing and writing the notes; there is nothing else to press. A seven-minute video took about three minutes from paste to notes.

- It works with YouTube and with the many other sites `yt-dlp` knows (Vimeo, podcast pages, conference archives), and with a direct link to an audio or video file.
- Playlists, channels, live streams that have not ended, and videos that need a sign-in are refused.
- **Pull the slides from the video** (on by default) also downloads the picture, keeps a frame each time it changes and then holds still, and places each at the second it came on screen. The video itself is deleted afterwards. When the notes are woven, frames with nothing legible on them (the speaker, the room) are dropped. Up to 40 frames; each one is read by the model like a photo, so a long talk with many slides costs more. Untick it to use the sound alone.
- **Use its captions instead of transcribing** (off by default) takes the page's own captions as the transcript when it has them in the talk's language: faster and free, but captions name no speakers and vary in quality. Without usable captions the recording is transcribed as usual.
- If you took screenshots, add them under **Your photos**: a recording from the web has no clock to line pictures up against, so each is placed by what it shows.
- A page with nothing to play but text to read (an article, a blog post, a write-up) becomes a **brief** instead: a summary, the substance section by section, a few quotes and the links worth following. A brief has no recording, timeline or photos. If the page can't be fetched (a sign-in, a paywall, text drawn by scripts), choose **Or paste an article's text**.
- Sites change, and YouTube in particular breaks downloaders now and then. If a link that plays in your browser can't be brought in, `brew upgrade yt-dlp` is the first thing to try.
- Fetch only what you are allowed to.

### Asking a question while listening

While it records, the foot of the notepad has a small **Ask a question**. It does nothing until you open it and press a button inside. Then it sends the recent part of the recording (the last 3 minutes by default; 5 minutes or everything so far if you choose) to OpenAI to be transcribed, and either suggests two or three questions you could put to the speaker, or answers a short question of your own from what was just said. This is the one thing that sends audio before you press Weave, and it happens only on that press.

- The answer comes from a rough transcript of a few minutes: names and numbers may be misheard. It says so, and it can be copied into your notes as lines of your own.
- A second question sends only the audio since the last one.
- What you asked is kept with the recording and shown later under the talk it was asked during. The transcript made for it is thrown away; Weave makes its own.
- It needs a key, and is only there while listening: not for imported recordings or links.

### How photos find their place

- A recording made in TalkWeave knows exactly when it started and where any pauses fall. A photo's EXIF capture time is mapped straight onto it. A photo taken during a pause sits at the pause.
- Photos keep their capture time only if the original file reaches the computer. Screenshots, and photos forwarded through chat apps, usually lose it. Those are matched by **what they show** against what was said, and marked as such.
- An imported recording uses the start time stored in the file if there is one; otherwise TalkWeave asks. Upload and file-modified times are never used.
- If the phone's clock and the laptop's disagree: open any photo, move the playhead to the moment that slide is discussed, and choose **Shift all photos to match**. One photo corrects them all. **Put this photo at…** moves only that photo.

### If something goes wrong while listening

- The audio is written to the browser's storage every second. If the tab closes, crashes or reloads, open the notebook again in the same browser and it is recovered and saved.
- If saving fails (for example the app was stopped), the page keeps retrying and offers a download of the audio.
- If the computer sleeps, the gap is recorded as a pause so later photos still line up.
- The recording stays tied to the address you used: `localhost:3000` and `127.0.0.1:3000` have separate browser storage.

## Limits

|                   |                                                                                                                                         |
| ----------------- | --------------------------------------------------------------------------------------------------------------------------------------- |
| Recording         | Up to 3 hours per notebook, in as many parts as you like ("Listen some more" appends). Imported files up to 400 MB.                     |
| Links             | One video or recording per notebook, up to 3 hours. No playlists, live streams or pages behind a sign-in. Up to 40 slides from a video. |
| Briefs            | One page per notebook: up to 4 MB of page and 150,000 characters of text. Pages with under 600 characters of text are refused.          |
| Photos            | Up to 60 per notebook, 40 MB each. Exact duplicates are skipped. HEIC is converted with `sips` on macOS or `ffmpeg` elsewhere.          |
| Privacy of photos | Originals stay on disk untouched. The copies shown, sent for reading and exported are resized and carry no EXIF or GPS data.            |

## What leaves your computer

Nothing, until you press **Weave**, bring in a link, or press a button under **Ask a question** while listening (which sends the recent audio then, not later). A page that becomes a brief is fetched by TalkWeave itself and its text is sent to be summarised. Weaving sends the audio and the resized photos to OpenAI with your key to be transcribed and read. A link is fetched from its site by `yt-dlp` on this computer, as your browser would, and is then woven without a further press when a key is set (`store: false` is set on note-writing requests; that is not a promise about OpenAI's retention). The key stays on the server side and is never sent to the browser or logged.

Recordings, photos and notes live in `.data/` inside this folder. The server only listens on `127.0.0.1`, checks the Host and Origin of every request, and requires a per-run token for changes. There are no user accounts: do not expose it through a tunnel or a public address.

**Record only where you are allowed to.**

## Models and cost

Set in `.env`:

- `TRANSCRIPTION_MODEL=gpt-4o-transcribe-diarize` (default). Returns a timestamp for every sentence and tells speakers apart, which is what makes "what was being said when this photo was taken" precise. `whisper-1` also works (sentence timing, no speakers). `gpt-transcribe` returns text only, so TalkWeave falls back to cutting the audio into roughly 20-second pieces at pauses: usable, but coarser.
- `NOTES_MODEL=gpt-6.1-sol` (default) reads the photos and writes the notes. Any model that accepts images and structured output will do; `gpt-6-astra` is the step up at about five times the price, `gpt-6.1-terra` the step down at half. The synthetic two-minute test session costs about 8 cents in all at list prices.
- `TEST_BUDGET_USD=50` is a local guard, not a bill. Before every request TalkWeave adds a rough upper estimate (sized for the default models) to `.data/budget.json` and stops weaving once the total reaches this figure. Raise it, or delete that file, to carry on. Check real spending in your OpenAI dashboard.

Finished work is saved as it lands. If weaving fails or you stop it, picking it up again does not repeat (or re-bill) the parts already done. Weaving again after adding photos re-uses the transcript.

## Development

```sh
npm test          # timeline maths, weaving rules, media handling, export safety (no network)
npm run test:e2e  # the app in headless Chrome with a fake microphone (no key, no network; the link tests
                  # fetch from a throwaway local web server and are skipped if yt-dlp is missing; Ask and
                  # briefs run against a stand-in for OpenAI on this computer)
npm run build     # typecheck + production build
npm run dev:watch # like dev, but restarts the server when server code changes
```

A full run against OpenAI, on synthetic material:

```sh
npm run fixture   # builds a computer-voiced two-talk "meetup" and its slides (macOS `say` + ffmpeg)
npm run test:live # Chrome hears it through a fake microphone; the app records, weaves and is checked
```

`test:live` spends roughly ten cents on the key in `.env` and writes what it produced to `fixtures/generated/live-result/`. It checks that every photo lands in the right talk, that the photo without a timestamp is matched by content, and that the numbers in the talks survive into the notes.

The **sample notebook** on the home page is written by hand (silent audio, drawn slides). It is there to show how a woven notebook reads; it makes no API calls.

See [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md) for how it fits together and [docs/PROGRESS.md](docs/PROGRESS.md) for what has and has not been verified.
