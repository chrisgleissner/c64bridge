// The one icon set of the video (SPEC.md section 7.7): line icons on a 24-unit grid with a 2-unit margin, a 1.75-unit
// stroke with round caps and joins, and one soft fill per icon for its key shape. Every tool of the recorded tools/list
// has an icon of its own; the devices of the architecture diagram use the same set. Without DOM or Node APIs, so
// that the architecture export can bundle it.

/** [d, tone]: "l" a line, "f" the key shape (filled softly and outlined), "s" a solid detail, "k" a knob over a line. */
export const ICON_SET = Object.freeze({
  c64_program: [["M5.5 4h13a2.5 2.5 0 0 1 2.5 2.5v11a2.5 2.5 0 0 1-2.5 2.5h-13A2.5 2.5 0 0 1 3 17.5v-11A2.5 2.5 0 0 1 5.5 4z", "l"], ["M10 8.8l5.6 3.2-5.6 3.2z", "f"]],
  c64_input: [["M7 15h10a2.5 2.5 0 0 1 2.5 2.5v.5a2 2 0 0 1-2 2h-11a2 2 0 0 1-2-2v-.5A2.5 2.5 0 0 1 7 15z", "l"], ["M12 15V9.2", "l"], ["M12 3.8a2.7 2.7 0 1 1 0 5.4 2.7 2.7 0 0 1 0-5.4z", "f"], ["M16.6 12.2a1 1 0 1 1 0 2 1 1 0 0 1 0-2z", "s"]],
  c64_system: [["M7.6 6.9a7.5 7.5 0 1 0 8.8 0", "l"], ["M12 3.5v8", "l"]],
  c64_select_backend: [["M4 8h15", "l"], ["M15.5 4.5L19 8l-3.5 3.5", "l"], ["M20 16H5", "l"], ["M8.5 12.5L5 16l3.5 3.5", "l"]],
  c64_batch: [["M12 3.5l8.5 4.3-8.5 4.3-8.5-4.3z", "f"], ["M3.5 12l8.5 4.3 8.5-4.3", "l"], ["M3.5 16.2l8.5 4.3 8.5-4.3", "l"]],
  c64_memory: [["M8 6h8a2 2 0 0 1 2 2v8a2 2 0 0 1-2 2H8a2 2 0 0 1-2-2V8a2 2 0 0 1 2-2z", "l"], ["M9.8 9.8h4.4v4.4H9.8z", "f"], ["M9.5 3v3M14.5 3v3M9.5 18v3M14.5 18v3M3 9.5h3M3 14.5h3M18 9.5h3M18 14.5h3", "l"]],
  c64_debug: [["M10.5 4a6.5 6.5 0 1 1 0 13 6.5 6.5 0 0 1 0-13z", "f"], ["M15.3 15.3l5.2 5.2", "l"], ["M9 8.3v4.4M12 8.3v4.4", "l"]],
  c64_graphics: [["M6 4.5h12a2.5 2.5 0 0 1 2.5 2.5v10a2.5 2.5 0 0 1-2.5 2.5H6A2.5 2.5 0 0 1 3.5 17V7A2.5 2.5 0 0 1 6 4.5z", "l"], ["M3.8 16.5L9 11.3l4 4 2.5-2.5 4.8 4.8", "l"], ["M15.5 7.5a1.6 1.6 0 1 1 0 3.2 1.6 1.6 0 0 1 0-3.2z", "s"]],
  c64_extract: [["M12 14V3.8", "l"], ["M8 7.5L12 3.5l4 4", "l"], ["M4 12.5v5a2.5 2.5 0 0 0 2.5 2.5h11a2.5 2.5 0 0 0 2.5-2.5v-5", "l"], ["M8 15.5h8", "l"]],
  c64_sound: [["M2.8 12h2.4l2.1-5.5 3.2 11 3.1-13 3.1 10.5 1.9-3h2.6", "l"]],
  c64_disk: [["M5.5 3.5h10l4 4v11a2 2 0 0 1-2 2h-12a2 2 0 0 1-2-2v-13a2 2 0 0 1 2-2z", "l"], ["M8 3.5h7v4.5H8z", "f"], ["M7.5 13.5h9v7h-9z", "l"]],
  c64_drive: [["M4.5 6.5h15a2 2 0 0 1 2 2v7a2 2 0 0 1-2 2h-15a2 2 0 0 1-2-2v-7a2 2 0 0 1 2-2z", "l"], ["M6 10.5h12", "l"], ["M10.5 10.5h3v2.5h-3z", "f"], ["M6.5 13.3a1 1 0 1 1 0 2 1 1 0 0 1 0-2z", "s"]],
  c64_printer: [["M7 9V3.5h10V9", "l"], ["M5.5 9h13a2 2 0 0 1 2 2v4.5a2 2 0 0 1-2 2h-13a2 2 0 0 1-2-2V11a2 2 0 0 1 2-2z", "l"], ["M7 14h10v6.5H7z", "f"], ["M16.8 11.2a.9.9 0 1 1 0 1.8.9.9 0 0 1 0-1.8z", "s"]],
  c64_stream: [["M12 9.8a2.2 2.2 0 1 1 0 4.4 2.2 2.2 0 0 1 0-4.4z", "f"], ["M8.5 15.5a5 5 0 0 1 0-7M15.5 8.5a5 5 0 0 1 0 7", "l"], ["M5.6 18.4a9 9 0 0 1 0-12.8M18.4 5.6a9 9 0 0 1 0 12.8", "l"]],
  c64_config: [["M6 4v16M12 4v16M18 4v16", "l"], ["M4 13h4v3H4zM10 7h4v3h-4zM16 15h4v3h-4z", "k"]],
  c64_vice: [["M4.5 7.5h2.8l1.7-2.5h6l1.7 2.5h2.8a1.5 1.5 0 0 1 1.5 1.5v9.5a1.5 1.5 0 0 1-1.5 1.5h-15A1.5 1.5 0 0 1 3 18.5V9a1.5 1.5 0 0 1 1.5-1.5z", "l"], ["M12 10a3.6 3.6 0 1 1 0 7.2 3.6 3.6 0 0 1 0-7.2z", "f"]],
  c64_rag: [["M12 6.5C10 5 7 4.5 3.5 5v13c3.5-.5 6.5 0 8.5 1.5", "f"], ["M12 6.5c2-1.5 5-2 8.5-1.5v13c-3.5-.5-6.5 0-8.5 1.5", "l"], ["M12 6.5v13", "l"]],
  user: [["M12 4.2a3.8 3.8 0 1 1 0 7.6 3.8 3.8 0 0 1 0-7.6z", "f"], ["M4.8 20.5a7.2 7.2 0 0 1 14.4 0", "l"]],
  c64u: [["M4.5 8h15a2 2 0 0 1 2 2v6a2 2 0 0 1-2 2h-15a2 2 0 0 1-2-2v-6a2 2 0 0 1 2-2z", "l"], ["M6 11.2h1.2M9 11.2h1.2M12 11.2h1.2M15 11.2h1.2M18 11.2h0", "l"], ["M8 14.6h8", "f"]],
  u64: [["M5 5h14a2 2 0 0 1 2 2v10a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V7a2 2 0 0 1 2-2z", "l"], ["M7 9h6v6H7z", "f"], ["M16 9h2M16 12h2M16 15h2", "l"]],
  u2: [["M7 3.5h10a1 1 0 0 1 1 1v12H6v-12a1 1 0 0 1 1-1z", "l"], ["M8.5 6.5h7v4h-7z", "f"], ["M8 16.5v4h8v-4M10.5 18.3v2M13.5 18.3v2", "l"]],
});

/** The paths of icon `name` in a 24-unit box, coloured `colour`: SVG markup to place inside an <svg> or a <g>. */
export function iconPaths(name, colour, { stroke = 1.75, fill = 0.22, ground = "var(--panel)" } = {}) {
  const parts = ICON_SET[name];
  if (!parts) throw new Error(`there is no icon ${name}`);
  const line = `stroke="${colour}" stroke-width="${stroke}" stroke-linecap="round" stroke-linejoin="round"`;
  return parts.map(([d, tone]) => {
    if (tone === "f") return `<path d="${d}" fill="${colour}" fill-opacity="${fill}" ${line}/>`;
    if (tone === "s") return `<path d="${d}" fill="${colour}"/>`;
    if (tone === "k") return `<path d="${d}" fill="${ground}" ${line}/>`;
    return `<path d="${d}" fill="none" ${line}/>`;
  }).join("");
}

/** Icon `name` as a group at (x, y), `size` px wide, inside another SVG. */
export function iconGroup(name, x, y, size, colour, options = {}) {
  return `<g transform="translate(${x} ${y}) scale(${size / 24})">${iconPaths(name, colour, options)}</g>`;
}

/** Icon `name` as a standalone SVG element of `size` px. */
export function iconSvg(name, size, colour, options = {}) {
  return `<svg xmlns="http://www.w3.org/2000/svg" width="${size}" height="${size}" viewBox="0 0 24 24">${iconPaths(name, colour, options)}</svg>`;
}
