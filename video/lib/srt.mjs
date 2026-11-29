function formatTime(frame, fps) {
  const totalMilliseconds = Math.round((frame * 1000) / fps);
  const hours = Math.floor(totalMilliseconds / 3_600_000);
  const minutes = Math.floor((totalMilliseconds % 3_600_000) / 60_000);
  const seconds = Math.floor((totalMilliseconds % 60_000) / 1000);
  const milliseconds = totalMilliseconds % 1000;

  return `${String(hours).padStart(2, "0")}:${String(minutes).padStart(2, "0")}:${String(seconds).padStart(2, "0")},${String(milliseconds).padStart(3, "0")}`;
}

export function toSrt(compiled) {
  const { fps, scenes } = compiled;
  const captions = [];
  let order = 0;

  for (const scene of scenes) {
    for (const caption of scene.captions) {
      captions.push({
        start: scene.start + caption.from,
        end: scene.start + caption.to,
        text: caption.text,
        order: order++,
      });
    }
  }

  captions.sort((a, b) => a.start - b.start || a.order - b.order);

  return captions.map((caption, index) =>
    `${index + 1}\n${formatTime(caption.start, fps)} --> ${formatTime(caption.end, fps)}\n${caption.text}`
  ).join("\n\n") + "\n";
}
