/*
C64 Bridge - Local RAG bootstrap
GPL-2.0-only
*/

import fs from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { setTimeout as delay } from "node:timers/promises";
import { LocalMiniHashEmbedding } from "./embeddings.js";
import {
  buildAllIndexes,
  freshnessCheckpointPath,
  indexSignature,
  loadIndexes,
  sourceSignature,
  writeFreshnessCheckpoint,
} from "./indexer.js";
import type { LoadedIndexes } from "./indexer.js";
import { LocalRagRetriever } from "./retriever.js";
import { LoggingRagRetriever } from "./loggingRetriever.js";
import type { RagRetriever } from "./types.js";
const PACKAGE_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..", "..");
const assetRoot = process.env.C64BRIDGE_ASSET_ROOT ? path.resolve(process.env.C64BRIDGE_ASSET_ROOT) : PACKAGE_ROOT;
export interface LazyRagRetriever extends RagRetriever {
  warmup(): Promise<void>;
}

interface LazyRagHooks {
  onInitStart?: () => void;
  onInitComplete?: () => void;
  onInitError?: (error: unknown) => void;
}

export function createLazyRagRetriever(
  factory: () => Promise<RagRetriever>,
  hooks: LazyRagHooks = {},
): LazyRagRetriever {
  let resolved: RagRetriever | undefined;
  let pending: Promise<RagRetriever> | undefined;

  const ensure = async (): Promise<RagRetriever> => {
    if (resolved) {
      return resolved;
    }

    if (!pending) {
      hooks.onInitStart?.();
      pending = factory().then((retriever) => {
        resolved = retriever;
        hooks.onInitComplete?.();
        return retriever;
      }).catch((error) => {
        pending = undefined;
        hooks.onInitError?.(error);
        throw error;
      });
    }

    return pending;
  };

  return {
    async retrieve(query, topK, filterLanguage) {
      const retriever = await ensure();
      return retriever.retrieve(query, topK, filterLanguage);
    },
    async warmup() {
      await ensure();
    },
  };
}

export async function initRag(): Promise<RagRetriever> {
  const initDelayMs = Number(process.env.RAG_INIT_DELAY_MS ?? 0);
  if (Number.isFinite(initDelayMs) && initDelayMs > 0) {
    await delay(initDelayMs);
  }

  const model = new LocalMiniHashEmbedding(384);
  const embeddingsDir = path.resolve(process.env.RAG_EMBEDDINGS_DIR ?? path.join(assetRoot, "data"));
  const loadOptions = { embeddingsDir, expectedDim: model.dim };
  const buildOnStart = String(process.env.RAG_BUILD_ON_START ?? "").trim().toLowerCase();
  const intervalMs = Number(process.env.RAG_REINDEX_INTERVAL_MS ?? 0);
  const canBuildOnStart = ["1", "true", "yes"].includes(buildOnStart);
  const complete = (indexes: LoadedIndexes) => Object.keys(indexes).length === 5;
  let published: string | undefined;
  let concurrentRefresh = false;

  const signature = async () => JSON.stringify([await sourceSignature(), await indexSignature(embeddingsDir)]);
  const refresh = async (): Promise<LoadedIndexes | undefined> => {
    if (concurrentRefresh) return;
    concurrentRefresh = true;
    try {
      const sources = await sourceSignature();
      const before = JSON.stringify([sources, await indexSignature(embeddingsDir)]);
      if (before === published) return;
      const updated = await buildAllIndexes({ model, embeddingsDir, publishIf: async () => (
        sources === await sourceSignature()
      ) });
      if (!updated) return;
      published = JSON.stringify([sources, await indexSignature(embeddingsDir)]);
      try {
        // This completion checkpoint is advisory. A failed write triggers a rebuild on the next start.
        await writeFreshnessCheckpoint(embeddingsDir, published);
      } catch (error) {
        console.warn("RAG freshness checkpoint error", error);
      }
      return updated;
    } catch (error) {
      console.warn("RAG reindex error", error);
    } finally {
      concurrentRefresh = false;
    }
  };

  // Bracket loading with metadata checks so a concurrent replacement cannot
  // mark an older, in-memory generation as fresh.
  const beforeLoad = canBuildOnStart || intervalMs > 0 ? await signature().catch(() => undefined) : undefined;
  let indexes = await loadIndexes(loadOptions);
  if (beforeLoad && complete(indexes) && beforeLoad === await signature().catch(() => undefined)) {
    const checkpoint = await fs.readFile(freshnessCheckpointPath(embeddingsDir), "utf8").catch(() => undefined);
    if (checkpoint === beforeLoad) published = beforeLoad;
  }
  if (canBuildOnStart) indexes = (await refresh()) ?? indexes;
  const baseRetriever = new LocalRagRetriever(model, indexes);
  if (intervalMs > 0) {
    setInterval(async () => {
      const updated = await refresh();
      if (updated) baseRetriever.updateIndexes(updated);
    }, intervalMs).unref();
  }

  return new LoggingRagRetriever(baseRetriever);
}
