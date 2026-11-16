// Helpers for building synthetic test material. Nothing here is a real talk.
import sharp from "sharp";

const pad = (n: number) => String(n).padStart(2, "0");

/** EXIF capture time for an instant, as a phone in this machine's time zone would write it. */
export function exifTime(ms: number) {
  const d = new Date(ms);
  const minutes = -d.getTimezoneOffset();
  return {
    DateTimeOriginal: `${d.getFullYear()}:${pad(d.getMonth() + 1)}:${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}:${pad(d.getSeconds())}`,
    OffsetTimeOriginal: `${minutes < 0 ? "-" : "+"}${pad(Math.floor(Math.abs(minutes) / 60))}:${pad(Math.abs(minutes) % 60)}`,
  };
}

const xml = (text: string) =>
  text.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");

/**
 * A slide as a phone photo: JPEG, with the capture time in EXIF when
 * `takenAt` is given and no metadata at all (like a screenshot) when not.
 */
export async function slidePhoto(
  slide: { title: string; lines: string[]; footer?: string },
  takenAt?: number,
  colors: { bg: string; ink: string } = { bg: "#f4efe4", ink: "#1f2a37" },
) {
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="1600" height="900"><rect width="1600" height="900" fill="${colors.bg}"/><text x="90" y="110" font-family="Helvetica, Arial, sans-serif" font-size="24" fill="${colors.ink}" opacity=".6">${xml(slide.footer || "SYNTHETIC TEST SLIDE")}</text><text x="90" y="250" font-family="Helvetica, Arial, sans-serif" font-weight="bold" font-size="64" fill="${colors.ink}">${xml(slide.title)}</text>${slide.lines.map((line, i) => `<text x="90" y="${390 + i * 96}" font-family="Helvetica, Arial, sans-serif" font-size="44" fill="${colors.ink}">${xml(line)}</text>`).join("")}</svg>`;
  let image = sharp(Buffer.from(svg)).jpeg({ quality: 88 });
  if (takenAt !== undefined)
    image = image.withExif({ IFD2: exifTime(takenAt) });
  return image.toBuffer();
}

/** Rewrite a JPEG so its EXIF says it was taken at `takenAt`. */
export const retime = (jpeg: Buffer, takenAt: number) =>
  sharp(jpeg)
    .jpeg({ quality: 90 })
    .withExif({ IFD2: exifTime(takenAt) })
    .toBuffer();
