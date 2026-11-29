// Stage `encode` (SPEC.md section 12.1): the lossless scene segments of a cut and its mix become one MP4.
import { spawn } from "node:child_process";

export const outputNames = (version) => ({
  full: { video: `c64bridge-showcase-${version}.mp4`, captions: `c64bridge-showcase-${version}.srt`, master: `c64bridge-showcase-${version}-upload.mp4` },
  short: { video: `c64bridge-short-${version}.mp4`, captions: `c64bridge-short-${version}.srt`, master: `c64bridge-short-${version}-upload.mp4` },
});

const CRF = { full: 16, short: 17 };
const BT709 = ["-colorspace", "bt709", "-color_primaries", "bt709", "-color_trc", "bt709", "-color_range", "tv"];

/**
 * segments  [{ file, frames }] in timeline order; a draft segment holds every second frame, at half the rate
 * scale     2 for the upload master: the same pictures, each pixel doubled
 */
export function encodeArguments({ segments, audio, out, cut, fps, draft = false, scale = 1 }) {
  // Every segment is brought to the video rate and cut to its exact length, so that odd scene lengths cannot add up.
  const chains = segments.map(({ frames }, i) => `[${i}:v]fps=${fps},tpad=stop_mode=clone:stop=2,trim=end_frame=${frames},setpts=N/(${fps}*TB)[v${i}]`);
  const scaled = scale === 1 ? "" : `scale=iw*${scale}:ih*${scale}:flags=neighbor,`;
  const joined = `${segments.map((_, i) => `[v${i}]`).join("")}concat=n=${segments.length}:v=1:a=0,${scaled}format=yuv420p[v]`;
  return [
    "-v", "error", "-nostdin", "-y",
    ...segments.flatMap(({ file }) => ["-i", file]),
    "-i", audio,
    "-filter_complex", [...chains, joined].join(";"),
    "-map", "[v]", "-map", `${segments.length}:a`,
    "-c:v", "libx264", "-preset", draft ? "veryfast" : "slow", "-crf", String(draft ? 28 : CRF[cut]), "-g", "100", "-r", String(fps),
    ...BT709,
    "-c:a", "aac", "-aac_coder", "fast", "-b:a", "320k", "-ar", "48000", "-ac", "2",
    "-movflags", "+faststart",
    out,
  ];
}

export function encode(options) {
  const args = encodeArguments(options);
  return new Promise((resolve, reject) => {
    const child = spawn("ffmpeg", args, { stdio: ["ignore", "ignore", "pipe"] });
    const kill = () => child.kill("SIGKILL");
    process.once("exit", kill);
    let stderr = "";
    child.stderr.on("data", (chunk) => (stderr = (stderr + chunk).slice(-4000)));
    child.once("error", reject);
    child.once("close", (code) => {
      process.removeListener("exit", kill);
      if (code === 0) resolve(options.out);
      else reject(new Error(`ffmpeg failed with code ${code}: ${stderr}`));
    });
  });
}
