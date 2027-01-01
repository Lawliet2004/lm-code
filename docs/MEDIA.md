# Pictures, video and sound

LM Code opens, plays, cuts and exports the media in a project. It works with every
agent and model, because it only looks at files.

## Project media

Open **Media** in the side panel (`Ctrl+Shift+M`). It lists the pictures, videos and
sound in the project, newest first, also when Git ignores them. A long series of
numbered frames is one entry. The list follows new files while you work.

- Click a file to open it. **Add to chat** puts its path in your draft, and the
  picture itself for images.
- Pick two pictures to compare them with a divider.

Under an answer, the chat shows the files that reply made, and pictures that a
connected service returned. It reads file names from the answer and the commands and
shows only files that changed since your message.

## Video and sound

| Do this | With |
| --- | --- |
| Play or pause | `Space` |
| One frame back or forward | `←` `→` |
| One second back or forward | `Shift+←` `Shift+→` |
| Mark the start or the end of a part | `I` `O` |

- **Add to chat** adds the current frame and a note such as
  `renders/film.mp4 from 0:04.00 to 0:09.00`, so an agent knows the exact place.
- **Export** saves a clip, a full-size frame, a smaller file, a GIF, the sound, or
  another shape such as 9:16. It can also bring the sound to -14 LUFS with peaks
  below -1 dBTP, and measure the loudness first.
- An export is a new file beside the original. The original is never changed.

## Pictures

Zoom, edit (crop, draw, highlight), add to the chat, or export in another size or
format. **Edit** saves a new file ending in `-edited`. Large pictures and formats such
as HEIC, TIFF and Photoshop open as a reduced copy.

## Files dropped on the chat

Small pictures, PDFs and MP4 files are attached. A long recording, or a format that
models cannot read, stays where it is and its path is added to your draft.

## FFmpeg

Thumbnails, frames, exports and previews need [FFmpeg](https://ffmpeg.org), found on
the `PATH` or in the usual folders. Without it, files still open and play when the web
view knows their format.

The web view on Linux often has no H.264, so it cannot play most MP4 files. LM Code
then makes a light preview copy once, about eight times faster than the video plays,
and keeps it. Frames and exports always use the original. To play MP4 directly on
Debian or Ubuntu, install `gstreamer1.0-libav`.

## For models

The workspace tool `media_inspect` gives an API model the length, size, frame rate and
codecs of a recording, a sheet of frames with their times, and the loudness on request.
Connected agents use FFmpeg through their own shell.

## How it works

- `src-tauri/src/media.rs` opens files through the same checks as the editor: inside the
  project, no links. The content decides what a file is, so a playlist with a video name
  never reaches FFmpeg. FFmpeg gets fixed arguments and may only read local files.
- Playback streams from disk in parts and never loads a whole file. macOS and Windows use
  the private address `lmcode-media:`. The Linux player cannot open that, so there the same
  files are served on `127.0.0.1` at a random port. The random name of a file is its key,
  and requests under another host name are refused.
- Preview copies and thumbnails are in `media-cache` in the app's data folder. It is kept
  below 3 GB and entries older than 30 days are removed.
- Three pictures are decoded at a time and one conversion runs at a time.
- Tests: `cargo test --lib media::` and
  `npx vitest run src/lib/media.test.ts src/components/media`. The FFmpeg tests are skipped
  where it is not installed.
