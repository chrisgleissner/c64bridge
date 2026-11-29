export function redactText(text, { repo, home }) {
  return text.split(repo).join("<repo>").split(home).join("~");
}

function replaceBytes(bytes, search, replacement) {
  if (search.length === 0) return bytes;

  const chunks = [];
  let offset = 0;
  let match = bytes.indexOf(search, offset);

  while (match !== -1) {
    chunks.push(bytes.subarray(offset, match), replacement);
    offset = match + search.length;
    match = bytes.indexOf(search, offset);
  }

  if (offset === 0) return bytes;
  chunks.push(bytes.subarray(offset));
  return Buffer.concat(chunks);
}

export function redactHex(hex, paths) {
  let bytes = Buffer.from(hex, "hex");
  bytes = replaceBytes(
    bytes,
    Buffer.from(paths.repo, "utf8"),
    Buffer.from("<repo>", "utf8"),
  );
  bytes = replaceBytes(
    bytes,
    Buffer.from(paths.home, "utf8"),
    Buffer.from("~", "utf8"),
  );
  return bytes.toString("hex");
}
