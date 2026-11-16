# Future work

Things decided against for now, with the reason, so they are not lost. Slides from a linked video, captions, briefs of articles and questions while listening were on this list and are now built; what is left of each is below.

## A mobile app

Today the laptop records and the phone only takes photos, which are added afterwards. That is fine for now.

The aim is one phone app that does both: it keeps recording in the background while the attendee takes pictures with the same phone.

- **Photos while recording.** The recording must carry on, uninterrupted, when the camera is opened and a picture is taken. This is the core requirement.
- **Videos while recording.** Ambitious, and possibly not allowed: the working assumption is that an iPhone will not let one app keep recording audio while a video is being shot. This has not been checked. Find out when we get there, and decide then.

Not yet looked into: how iOS and Android each treat a background recording when the camera opens, and whether photos should be taken inside the app or with the phone's own camera.

Not started. It is a separate native project: the app here is a web page served on `127.0.0.1`, which a phone cannot open, and the core requirement can only be proven on real devices.

## Microphone processing in a real room

Not important yet.

The recorder turns the browser's echo cancellation and noise suppression off, on the reasoning that both are tuned for a voice close to the microphone and may thin out a speaker at the far end of a room. That reasoning has not been tested: every recording so far used computer voices at close range.

The switch for the test now exists: "Use the browser's voice clean-up" on the home page and under Start listening. It applies to the next recording, and a recording made with it says so. What remains is the test itself: record a real talk from the audience with the processing off and again with it on, compare the transcripts, and keep whichever reads better. Type in the notepad during both, to hear how much of the keyboard ends up in the recording.

## Slides from a linked video: what is left

Built as an option on the link form. Known gaps, none tried on a real conference recording yet:

- **Tune on real videos.** The thresholds (how much of the picture must change, how long it must hold) come from synthetic video. Check a few real talks: a plain screen recording, slides with the speaker in a corner, and one that cuts between speaker and screen.
- **Slides that build.** A slide that adds one bullet at a time is kept once, in its final state. A slide that changes only a small part may be missed altogether.
- **Demos and video clips.** Anything that keeps moving is treated as not-a-slide and yields no frame.
- **Cost.** Every frame is read by the model before the ones without text are dropped. A cheaper local test for "is there text here" would save that.

## Captions: what is left

Built as an option, off by default. Captions have no speakers, so talk boundaries lean entirely on the words. Not done: a way to transcribe properly afterwards a notebook that was woven from captions (today: bring the link in again without the box ticked).

## Briefs: what is left

A page with nothing to play becomes a brief; text can be pasted. Open:

- **Pages that need a browser.** Text drawn by scripts, sign-ins and paywalls are refused with a pointer to pasting. A dedicated fetch service or a readability library would reach more pages; sites will break either regularly, the same way YouTube breaks `yt-dlp`.
- **Export.** A brief can be read in the app only; there is no HTML export of one.
- **Screenshots of the page** cannot be attached the way photos are to a talk.
- **Very long pages** are cut at 150,000 characters without saying where.

## Questions while listening: what is left

Built: a quiet "Ask a question" at the foot of the notepad, off until pressed, listening only. Still open:

- **Prove the microphone path first.** If the laptop cannot hear the speaker well enough to transcribe, Ask will only produce confident nonsense. It has never been run in a room, or against a real model.
- **Window length.** Three minutes is a guess. Flags and "new talk" moments do not cut the window.
- **Reuse by Weave.** The transcript made for Ask is thrown away, so the same audio is transcribed again at Weave. Reusing it would save money and would mix partial mid-talk windows into the final pass.
- **After a restart** of the app mid-talk, the next Ask pays for its whole window again.
- **Browser speech recognition** as a free rough transcript was not evaluated.
- **Ask about a finished talk** (after weaving, from the full transcript) is a different, easier feature and is not built.
- **The phone** never sees this.
