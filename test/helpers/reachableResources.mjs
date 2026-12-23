/** The URIs that a client can take from resources/list: the entries, and the documents that an entry names as c64://printer/{a,b}. */
export function listedUris(resources) {
  return resources.flatMap(({ uri, description }) => {
    const [, family, ends] = /(c64:\/\/[\w/-]+\/)\{([^}]+)\}/.exec(description ?? "") ?? [];
    return [uri, ...(ends?.split(",") ?? []).map((end) => `${family}${end}`)];
  });
}

/** The URIs that a document names. */
export const urisIn = (text) => [...text.matchAll(/c64:\/\/[\w./-]*\w/g)].map(([uri]) => uri);
