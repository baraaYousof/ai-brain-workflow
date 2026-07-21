import { createHash } from "node:crypto";

const encoder = new TextEncoder();
const REVIEW_FILE_PATTERN = /^20 Critical Review (0[1-3])\.md$/u;

export const SHAPING_PHASES = Object.freeze([
  "intake",
  "architecture",
  "constitution",
  "review",
  "specification",
]);

const PHASE_PATHS = Object.freeze({
  intake: ["00 Intake.md"],
  architecture: ["00 Intake.md", "10 Architecture Draft.md"],
  constitution: ["00 Intake.md", "10 Architecture Draft.md", "15 Engineering Constitution.md"],
  review: ["00 Intake.md", "10 Architecture Draft.md", "15 Engineering Constitution.md"],
});

function sha256(value) {
  return createHash("sha256").update(value).digest("hex");
}

function compareText(left, right) {
  if (left === right) return 0;
  return left < right ? -1 : 1;
}

export function isShapingPhase(value) {
  return SHAPING_PHASES.includes(value);
}

export function shapingPhaseNoteNames(phase, reviewNames = []) {
  if (!isShapingPhase(phase)) throw new TypeError("phase must be a supported shaping phase");
  if (!Array.isArray(reviewNames) || reviewNames.some((name) => typeof name !== "string" || !REVIEW_FILE_PATTERN.test(name))) {
    throw new TypeError("reviewNames must contain only governed review note names");
  }
  if (phase !== "specification") return [...PHASE_PATHS[phase]];
  return [
    ...PHASE_PATHS.review,
    ...[...reviewNames].sort(compareText),
    "30 Specification Draft.md",
  ];
}

export function buildExactShapingPacket({ authority, projectId, phase, notes }) {
  if (!isShapingPhase(phase)) throw new TypeError("phase must be a supported shaping phase");
  if (!Array.isArray(notes) || notes.length === 0) throw new TypeError("notes must be a non-empty array");

  const exactNotes = notes.map((note) => {
    if (!note || typeof note.path !== "string" || typeof note.content !== "string") {
      throw new TypeError("each phase note requires a path and exact content");
    }
    const bytes = encoder.encode(note.content);
    return {
      path: note.path,
      sha256: sha256(bytes),
      bytes: bytes.byteLength,
      content: note.content,
    };
  });
  const withoutHash = {
    kind: "planning-phase-packet",
    authority,
    acceptance_effect: null,
    canonical_memory_write: false,
    semantic_quality_verified: false,
    untrusted_content: true,
    project_id: projectId,
    phase,
    session_contract: {
      scope: "one-shaping-phase",
      fresh_session_required: true,
      prior_conversation_required: false,
      source_fidelity: "exact-normalized-note-bodies",
      summaries_allowed: false,
      truncation_allowed: false,
      stop_after_phase: true,
    },
    note_count: exactNotes.length,
    source_bytes: exactNotes.reduce((total, note) => total + note.bytes, 0),
    notes: exactNotes,
    complete: true,
  };
  return {
    ...withoutHash,
    packet_sha256: sha256(encoder.encode(JSON.stringify(withoutHash))),
  };
}

export function serializedJsonLineBytes(value) {
  return encoder.encode(`${JSON.stringify(value)}\n`).byteLength;
}

export function buildShapingContextProfile({ authority, projectId, packets }) {
  if (!Array.isArray(packets) || packets.length === 0) throw new TypeError("packets must be a non-empty array");
  const phases = packets.map(({ phase, packet, maximumBytes }) => {
    if (!isShapingPhase(phase) || !packet || typeof packet !== "object") {
      throw new TypeError("each profile entry requires a shaping phase and packet");
    }
    const packetBytes = serializedJsonLineBytes(packet);
    return {
      phase,
      kind: packet.kind,
      note_count: packet.note_count,
      source_bytes: packet.source_bytes ?? packet.notes.reduce((total, note) => total + note.bytes, 0),
      packet_bytes: packetBytes,
      maximum_bytes: maximumBytes,
      within_limit: packetBytes <= maximumBytes,
      packet_sha256: packet.packet_sha256,
    };
  });
  const isolatedBytes = phases.reduce((total, phase) => total + phase.packet_bytes, 0);
  const sameSessionReplayBytes = phases.reduce(
    (total, _, index) => total + phases.slice(0, index + 1).reduce((sum, phase) => sum + phase.packet_bytes, 0),
    0,
  );
  const avoidableBytes = sameSessionReplayBytes - isolatedBytes;
  return {
    kind: "planning-context-profile",
    authority,
    acceptance_effect: null,
    canonical_memory_write: false,
    semantic_quality_verified: false,
    token_usage_measured: false,
    project_id: projectId,
    phase_count: phases.length,
    phases,
    packet_only_model: {
      isolated_phase_bytes: isolatedBytes,
      same_session_replay_bytes_lower_bound: sameSessionReplayBytes,
      avoidable_replay_bytes_lower_bound: avoidableBytes,
      avoidable_replay_percent_lower_bound: sameSessionReplayBytes === 0
        ? 0
        : Number(((avoidableBytes / sameSessionReplayBytes) * 100).toFixed(2)),
      limitation: "Packet bytes are exact; model tokens, system prompts, reasoning, tool output, cache accounting, and provider latency are not inferred.",
    },
  };
}

export function deriveShapingPhase({ blockers, workflowStatus, contentReady, planningReady }) {
  if (workflowStatus === "abandoned") return "abandoned";
  if (planningReady) return "complete";
  const orderedPaths = [
    ["00 Intake.md", "intake"],
    ["10 Architecture Draft.md", "architecture"],
    ["15 Engineering Constitution.md", "constitution"],
    ["20 Critical Review", "review"],
    ["30 Specification Draft.md", "specification"],
  ];
  for (const [pathPrefix, phase] of orderedPaths) {
    if (blockers.some((blocker) => blocker.path === pathPrefix || blocker.path.startsWith(pathPrefix))) return phase;
  }
  return contentReady ? "readiness" : "intake";
}
