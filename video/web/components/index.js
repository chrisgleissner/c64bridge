// The component registry. A component is { name, slot, render(ctx, beat, t) }; see README.md.
import shortScore from "./short-score.js";
import agent from "./agent.js";
import beam from "./beam.js";
import chapter from "./chapter.js";
import flow from "./flow.js";
import overview from "./overview.js";
import architecture from "./architecture.js";
import bmRows from "./bm-rows.js";
import labels from "./labels.js";
import packet from "./packet.js";
import signal from "./signal.js";
import c64 from "./c64.js";
import debug from "./debug.js";
import scope from "./scope.js";
import story from "./story.js";
import thumbnail from "./thumbnail.js";
import tour from "./tour.js";
import music from "./music.js";

export const components = new Map([architecture, c64, packet, bmRows, scope, tour, ...agent, ...labels, ...signal, ...debug, ...story, ...beam, ...chapter, ...flow, ...overview, ...music, shortScore].map((component) => [component.name, component]));

/** Stills that are not video frames, such as the thumbnail: name to { width, height, render(ctx) }. */
export const stills = new Map([[thumbnail.name, thumbnail]]);
