// Run-wizard support: validateConfig() lists user-facing problems with a TrainingRunConfig and
// estimate() predicts its size (docs/NNUE_FORMAT.md "Training-run guidance").
import type { DatasetRecord, EngineRecord, NetworkRecord, TrainingRunConfig } from "@/types";
import { isValidHidden, MAX_HIDDEN, MIN_HIDDEN } from "@/nnue/format";
import { parameterCount } from "@/nnue/init";
import { validateHyperParams } from "@/nnue/trainer";
import {
  FINE_TUNE_MAX_LEARNING_RATE,
  FINE_TUNE_SUGGESTED_LEARNING_RATE,
  FINE_TUNE_USEFUL_DATA_FRACTION,
  MIN_USEFUL_POSITIONS,
  MIN_USEFUL_STEPS,
  POSITIONS_PER_GAME_ESTIMATE,
} from "./constants";
import { NETWORK_ENGINE_ID } from "./selfplay-job";
import type { RunEstimate } from "./types";

/** Lookups validation needs (repositories in the app). */
export interface ValidationSources {
  network(id: string): Promise<NetworkRecord | undefined>;
  networkHasData(id: string): Promise<boolean>;
  dataset(id: string): Promise<DatasetRecord | undefined>;
  engine(id: string): Promise<EngineRecord | undefined>;
}

/** Batch sizes / epoch counts beyond these are not suggested in the estimate's advice. */
const SENSIBLE_MIN_BATCH = 128;
const SENSIBLE_MAX_EPOCHS = 100;

const isInt = (v: unknown): v is number => typeof v === "number" && Number.isInteger(v);
const isId = (v: unknown): v is string => typeof v === "string" && v !== "";
const fmt = (n: number) => n.toLocaleString("en-US");

/** "4.9 million", "350,000": a count rounded to two digits, for sentences. */
function roughly(n: number): string {
  const r = Number(n.toPrecision(2));
  return r >= 1e6 ? `${Number((r / 1e6).toPrecision(2))} million` : fmt(r);
}

/** A small number without rounding noise or exponent: 0.00002. */
const plain = (v: number) => (v >= 1e-6 ? String(Number(v.toPrecision(3))) : v.toFixed(12).replace(/0+$/, ""));

/** The trained network a run continues or widens (undefined for a new network or a missing one). */
async function sourceNetwork(config: TrainingRunConfig, src: ValidationSources): Promise<NetworkRecord | undefined> {
  const n = config.network;
  if (!n || (n.mode !== "continue" && n.mode !== "widen") || !isId(n.networkId)) return undefined;
  return src.network(n.networkId);
}

/** Hidden size the run's network will have (null when the source network is unknown). */
async function targetHidden(config: TrainingRunConfig, src: ValidationSources): Promise<number | null> {
  const n = config.network;
  if (n.mode === "new") return n.hidden;
  if (n.mode === "widen") return n.newHidden;
  const rec = isId(n.networkId) ? await src.network(n.networkId) : undefined;
  return rec ? rec.hidden : null;
}

/** User-facing problems with a run configuration; [] means it can be started. */
export async function validateRunConfig(config: TrainingRunConfig, src: ValidationSources): Promise<string[]> {
  const problems: string[] = [];
  if (!config || typeof config !== "object") return ["The run settings are missing."];
  if (typeof config.name !== "string" || config.name.trim() === "") problems.push("Give the run a name.");

  // --- network ---
  const n = config.network;
  let sourceExists = false;
  if (!n || typeof n !== "object") {
    problems.push("Choose whether to train a new network or continue / widen an existing one.");
  } else if (n.mode === "new") {
    if (!isValidHidden(n.hidden)) problems.push(`The hidden size must be a multiple of 8 between ${MIN_HIDDEN} and ${fmt(MAX_HIDDEN)} (got ${String(n.hidden)}).`);
    if (n.activation !== 0 && n.activation !== 1) problems.push("Choose an activation function (CReLU or SCReLU).");
  } else if (n.mode === "continue" || n.mode === "widen") {
    const rec = isId(n.networkId) ? await src.network(n.networkId) : undefined;
    if (!rec) problems.push(`The network to ${n.mode === "continue" ? "continue training" : "widen"} no longer exists. Choose another one.`);
    else if (!(await src.networkHasData(rec.id))) problems.push(`The weights of the network “${rec.name}” are missing. Import it again or choose another network.`);
    else sourceExists = true;
    if (n.mode === "widen") {
      if (!isValidHidden(n.newHidden)) problems.push(`The new hidden size must be a multiple of 8 between ${MIN_HIDDEN} and ${fmt(MAX_HIDDEN)} (got ${String(n.newHidden)}).`);
      else if (rec && n.newHidden <= rec.hidden) problems.push(`Widening needs a larger hidden size than the network's current ${rec.hidden} (got ${n.newHidden}).`);
    }
  } else {
    problems.push(`Unknown network mode “${String((n as { mode?: unknown }).mode)}”.`);
  }

  // --- data ---
  const data = config.data ?? { datasetIds: [], selfPlay: null };
  const ids = Array.isArray(data.datasetIds) ? data.datasetIds : [];
  let positions = 0;
  let missing = 0;
  for (const id of ids) {
    // A malformed id (e.g. undefined from a stale form) counts as missing instead of reaching IndexedDB.
    const ds = isId(id) ? await src.dataset(id) : undefined;
    if (!ds) missing++;
    else positions += ds.positions;
  }
  if (missing > 0) problems.push(missing === 1 ? "One of the selected datasets no longer exists." : `${missing} of the selected datasets no longer exist.`);
  const sp = data.selfPlay;
  if (!sp && positions === 0) problems.push("There is nothing to train on: choose datasets that contain positions, or generate data with self-play.");

  if (sp) {
    if (!sp.engineId) {
      problems.push("Choose the engine that plays the self-play games.");
    } else if (sp.engineId === NETWORK_ENGINE_ID) {
      if (!sourceExists) {
        problems.push(
          "Self-play with the run's own network needs an existing network for the first cycle. Choose an engine for self-play, or continue / widen an existing network.",
        );
      }
    } else if (!isId(sp.engineId) || !(await src.engine(sp.engineId))) {
      problems.push("The self-play engine no longer exists. Choose another engine.");
    }
    if (!isInt(sp.games) || sp.games < 1) problems.push("Self-play needs at least 1 game per cycle.");
    else if (sp.games > 1_000_000) problems.push("Self-play is limited to 1,000,000 games per cycle.");
    if (!isInt(sp.concurrency) || sp.concurrency < 1) problems.push("Use at least 1 self-play worker.");
    if (!isInt(sp.randomPlies) || sp.randomPlies < 0 || sp.randomPlies > 60) problems.push("Random opening plies must be between 0 and 60.");
    if (!isInt(sp.maxPlies) || sp.maxPlies < 10) problems.push("The maximum game length must be at least 10 plies.");
    else if (isInt(sp.randomPlies) && sp.maxPlies <= sp.randomPlies) problems.push("The maximum game length must be longer than the random opening.");
    if (!isInt(sp.skipPlies) || sp.skipPlies < 0) problems.push("Skipped plies must be 0 or more.");
    const l = sp.limits ?? {};
    for (const [key, label] of [
      ["depth", "depth"],
      ["nodes", "nodes"],
      ["movetimeMs", "move time"],
    ] as const) {
      const v = l[key];
      if (v !== undefined && v !== null && !(typeof v === "number" && Number.isFinite(v) && v >= 0)) problems.push(`The self-play ${label} limit must be a positive number.`);
    }
  }

  // --- hyperparameters ---
  const h = config.hyper;
  if (!h) {
    problems.push("The training settings are missing.");
  } else {
    try {
      validateHyperParams(h);
    } catch (e) {
      problems.push((e instanceof Error ? e.message : String(e)).replace(/^Invalid training settings: /, "Training settings: ").replace(/([^.])$/, "$1."));
    }
    if (!isInt(h.threads) || h.threads < 1) problems.push("Use at least 1 training thread.");
  }

  // --- loop ---
  const loop = config.loop;
  if (loop) {
    if (loop.enabled) {
      if (!sp) problems.push("The reinforcement loop needs self-play: every cycle generates new games with the newest network.");
      if (loop.cycles !== null && (!isInt(loop.cycles) || loop.cycles < 1)) problems.push("The number of cycles must be at least 1 (or unlimited).");
      if (loop.keepCycles !== null && (!isInt(loop.keepCycles) || loop.keepCycles < 1)) problems.push("Keep the data of at least 1 cycle (or all of them).");
    }
    if (loop.gating) {
      if (!loop.enabled) problems.push("Gating compares each cycle's network with the previous one, so it needs the reinforcement loop.");
      const g = loop.gating;
      if (!isInt(g.games) || g.games < 2) problems.push("Gating needs at least 2 games (one with each colour).");
      if (!(typeof g.minScore === "number" && g.minScore >= 0 && g.minScore <= 1)) problems.push("The gating score threshold must be between 0 and 1 (e.g. 0.55 = 55%).");
    }
  }
  return problems;
}

/** Positions the first cycle will train on: existing datasets + planned self-play. */
async function plannedPositions(config: TrainingRunConfig, src: ValidationSources): Promise<number> {
  let positions = 0;
  for (const id of config.data?.datasetIds ?? []) {
    const ds = isId(id) ? await src.dataset(id) : undefined;
    if (ds) positions += ds.positions;
  }
  const sp = config.data?.selfPlay;
  if (sp && isInt(sp.games) && sp.games > 0) positions += sp.games * POSITIONS_PER_GAME_ESTIMATE;
  return positions;
}

/** Size and duration indicators for the run wizard (first cycle). */
export async function estimateRun(config: TrainingRunConfig, src: ValidationSources): Promise<RunEstimate> {
  const warnings: string[] = [];
  const positions = await plannedPositions(config, src);
  const h = config.hyper;
  const split = h && Number.isFinite(h.validationSplit) ? Math.min(0.5, Math.max(0, h.validationSplit)) : 0;
  const trainPositions = positions > 1 ? Math.max(1, positions - Math.max(split > 0 ? 1 : 0, Math.round(positions * split))) : positions;
  const batch = h && isInt(h.batchSize) && h.batchSize > 0 ? Math.min(h.batchSize, Math.max(1, trainPositions)) : 1;
  const stepsPerEpoch = trainPositions > 0 ? Math.ceil(trainPositions / batch) : 0;
  const epochs = h && isInt(h.epochs) && h.epochs > 0 ? h.epochs : 0;
  const totalSteps = stepsPerEpoch * epochs;
  const hidden = await targetHidden(config, src);
  const parameters = hidden !== null && isValidHidden(hidden) ? parameterCount(hidden) : 0;

  if (positions === 0) {
    warnings.push("There are no positions to train on yet: add datasets or enable self-play.");
  } else {
    if (totalSteps < MIN_USEFUL_STEPS) {
      // Only quote numbers that are sensible to type in: tiny batches train badly (noisy
      // gradients, slow), and hundreds of epochs over a few positions just memorise them.
      const batchForSteps = epochs > 0 ? Math.floor((trainPositions * epochs) / MIN_USEFUL_STEPS) : 0;
      const neededEpochs = stepsPerEpoch > 0 ? Math.ceil(MIN_USEFUL_STEPS / stepsPerEpoch) : 0;
      const advice: string[] = [];
      if (batchForSteps >= SENSIBLE_MIN_BATCH && batchForSteps < batch) advice.push(`a smaller batch size (about ${fmt(batchForSteps)})`);
      if (neededEpochs > epochs && neededEpochs <= SENSIBLE_MAX_EPOCHS) advice.push(`about ${fmt(neededEpochs)} epochs`);
      warnings.push(
        `Only ${fmt(totalSteps)} optimizer steps per cycle — below about ${fmt(MIN_USEFUL_STEPS)} a network barely learns. ` +
          (advice.length > 0
            ? `Use ${advice.join(" or ")}.`
            : "Add more positions (more self-play games or datasets), or use a smaller batch size and more epochs."),
      );
    }
    // A run that starts from a trained network gets advice of its own (see ./constants).
    const source = await sourceNetwork(config, src);
    const stats = source?.stats;
    // Positions the network has learned from: what it saw, per pass over its data.
    const learned = stats && stats.positionsSeen > 0 ? stats.positionsSeen / Math.max(1, stats.epochs) : 0;
    if (source && h && Number.isFinite(h.learningRate) && h.learningRate > FINE_TUNE_MAX_LEARNING_RATE) {
      warnings.push(
        `A learning rate of ${plain(h.learningRate)} is high for a network that is already trained: the first steps would undo much of what it has learned. ` +
          `Around ${plain(FINE_TUNE_SUGGESTED_LEARNING_RATE)} is a safe choice.`,
      );
    }
    if (source && learned > 0 && positions < learned * FINE_TUNE_USEFUL_DATA_FRACTION) {
      warnings.push(
        `About ${roughly(positions)} new positions are few next to the ${roughly(learned)} this network has already learned from. ` +
          "Expect it to play about as well as before, not better — it takes much more data to improve a trained network.",
      );
    } else if (positions < MIN_USEFUL_POSITIONS) {
      warnings.push(
        source
          ? `Only about ${fmt(positions)} positions — too few to teach a trained network much. More self-play games or datasets will help.`
          : `Only about ${fmt(positions)} positions. A network usually needs a few hundred thousand positions to beat the simple material + piece-square evaluation — ` +
              "more self-play games or datasets will help.",
      );
    }
  }
  return { positions, stepsPerEpoch, totalSteps, parameters, warnings };
}
