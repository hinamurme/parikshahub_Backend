const prisma = require("../../../config/database");
const { sha256 } = require("../../../utils/crypto");
const { notFound, conflict, badRequest } = require("../../../utils/AppError");
const { cached, invalidate } = require("../../../utils/cache");
const { pageArgs } = require("../../../utils/validation");
const { audit } = require("../../../utils/audit");
const logger = require("../../../utils/logger");
const clock = require("../../../utils/clock");
const { EVENTS } = require("../../../events/eventTypes");
const { publish } = require("./events");
const { normalise, stats } = require("./normalisation");
const { rank } = require("./ranking");


// ── inputs (from events) ────────────────────────────────────────────────

// allocation.completed -> who the candidate is and which shift they sit.
function registerCandidate(tx, payload) {
  const identity = {
    applicationId: payload.applicationId,
    candidateId: payload.candidateId,
    candidateName: payload.candidate.fullName,
    category: payload.candidate.category,
    dateOfBirth: new Date(payload.candidate.dateOfBirth),
    applicationSubmittedAt: new Date(payload.submittedAt),
    shiftId: payload.shift.id,
  };
  return tx.result.upsert({
    where: { examId_rollNumber: { examId: payload.examId, rollNumber: payload.rollNumber } },
    create: { examId: payload.examId, rollNumber: payload.rollNumber, ...identity },
    update: identity,
  });
}

// scoring.completed -> latest raw marks. Older scores never overwrite newer ones.
async function recordScores(tx, { examId, answerKeyVersionId, answerKeyStatus, scores }) {
  for (const score of scores) {
    const updated = await tx.result.updateMany({
      where: {
        examId,
        rollNumber: score.rollNumber,
        OR: [{ scoredAt: null }, { scoredAt: { lte: new Date(score.scoredAt) } }],
      },
      data: {
        rawScore: score.rawScore,
        correctCount: score.correctCount,
        wrongCount: score.wrongCount,
        scoreId: score.scoreId,
        answerKeyVersionId,
        answerKeyStatus: answerKeyStatus ?? null,
        scoredAt: new Date(score.scoredAt),
      },
    });
    if (updated.count === 0) logger.warn("score not applied (unknown roll number or older score)", { rollNumber: score.rollNumber });
    if (score.answerSheetId) await trackSheet(tx, { answerSheetId: score.answerSheetId, examId, rollNumber: score.rollNumber, scoredAt: new Date(score.scoredAt) });
  }
}

// ── sheet tracking + current keys (publication gate inputs) ─────────────

// Timestamps only move forward, so these events may arrive late / reordered.
function trackSheet(tx, { answerSheetId, examId, rollNumber = null, acceptedAt = null, scoredAt = null, reviewOpenedAt = null, reviewClosedAt = null, rejectedAt = null }) {
  return tx.$executeRaw`
    INSERT INTO "result"."SheetTracking" ("answerSheetId", "examId", "rollNumber", "acceptedAt", "scoredAt", "reviewOpenedAt", "reviewClosedAt", "rejectedAt")
    VALUES (${answerSheetId}, ${examId}, ${rollNumber}, ${acceptedAt}, ${scoredAt}, ${reviewOpenedAt}, ${reviewClosedAt}, ${rejectedAt})
    ON CONFLICT ("answerSheetId") DO UPDATE SET
      "rollNumber"     = COALESCE(EXCLUDED."rollNumber", "SheetTracking"."rollNumber"),
      "acceptedAt"     = GREATEST("SheetTracking"."acceptedAt", EXCLUDED."acceptedAt"),
      "scoredAt"       = GREATEST("SheetTracking"."scoredAt", EXCLUDED."scoredAt"),
      "reviewOpenedAt" = GREATEST("SheetTracking"."reviewOpenedAt", EXCLUDED."reviewOpenedAt"),
      "reviewClosedAt" = GREATEST("SheetTracking"."reviewClosedAt", EXCLUDED."reviewClosedAt"),
      "rejectedAt"     = GREATEST("SheetTracking"."rejectedAt", EXCLUDED."rejectedAt")`;
}

const onSheetAccepted = (tx, payload, event) =>
  trackSheet(tx, { answerSheetId: payload.answerSheetId, examId: payload.examId, rollNumber: payload.rollNumber, acceptedAt: new Date(event.occurredAt) });

const onReviewOpened = (tx, payload, event) =>
  trackSheet(tx, { answerSheetId: payload.answerSheetId, examId: payload.examId, reviewOpenedAt: new Date(event.occurredAt) });

function onReviewResolved(tx, payload, event) {
  const at = new Date(event.occurredAt);
  if (payload.decision === "REJECT") return trackSheet(tx, { answerSheetId: payload.answerSheetId, examId: payload.examId, rejectedAt: at, reviewClosedAt: at });
  if (payload.stillOpen) return null;
  return trackSheet(tx, { answerSheetId: payload.answerSheetId, examId: payload.examId, rollNumber: payload.rollNumber, reviewClosedAt: at });
}

// answer_key.published -> newest FINAL key per shift (versions only go up).
function onAnswerKeyPublished(tx, { examId, shiftId, answerKeyVersionId, version, status }) {
  if (status !== "FINAL") return null;
  return tx.$executeRaw`
    INSERT INTO "result"."ShiftKey" ("examId", "shiftId", "answerKeyVersionId", "version", "status")
    VALUES (${examId}, ${shiftId}, ${answerKeyVersionId}, ${version}, ${status})
    ON CONFLICT ("examId", "shiftId") DO UPDATE SET
      "answerKeyVersionId" = EXCLUDED."answerKeyVersionId", "version" = EXCLUDED."version", "status" = EXCLUDED."status"
    WHERE "ShiftKey"."version" < EXCLUDED."version"`;
}

// Invariant 6: a revision may be published only when
//   - no answer sheet of the exam is waiting for a person or for scoring,
//   - every mark in it was scored with its shift's CURRENT final key,
//   - it includes every scored sheet (nothing scored after it was built).
// Returns a list of human-readable blockers (empty = publishable).
async function publicationBlockers(db, revision) {
  const { examId, id: revisionId } = revision;
  const blockers = [];
  const [{ pending }] = await db.$queryRaw`
    SELECT count(*)::int AS pending FROM "result"."SheetTracking"
     WHERE "examId" = ${examId} AND "rejectedAt" IS NULL
       AND (("reviewOpenedAt" IS NOT NULL AND ("reviewClosedAt" IS NULL OR "reviewClosedAt" < "reviewOpenedAt"))
         OR ("acceptedAt" IS NOT NULL AND "scoredAt" IS NULL))`;
  if (pending > 0) blockers.push(`${pending} answer sheet(s) are still in manual review or waiting to be scored`);

  const [{ stale }] = await db.$queryRaw`
    SELECT count(*)::int AS stale FROM "result"."RevisionInput" i
      LEFT JOIN "result"."ShiftKey" k ON k."examId" = ${examId} AND k."shiftId" = i."shiftId"
     WHERE i."revisionId" = ${revisionId} AND (k."answerKeyVersionId" IS NULL OR i."answerKeyVersionId" IS DISTINCT FROM k."answerKeyVersionId")`;
  if (stale > 0) blockers.push(`${stale} mark(s) were not scored with their shift's current final answer key`);

  const [{ missing }] = await db.$queryRaw`
    SELECT count(*)::int AS missing FROM "result"."Result" r
     WHERE r."examId" = ${examId} AND r."rawScore" IS NOT NULL
       AND NOT EXISTS (SELECT 1 FROM "result"."RevisionInput" i WHERE i."revisionId" = ${revisionId} AND i."rollNumber" = r."rollNumber"
                         AND i."scoreId" IS NOT DISTINCT FROM r."scoreId")`;
  if (missing > 0) blockers.push(`${missing} mark(s) changed or arrived after this revision was built; create a new revision`);
  return blockers;
}

async function getReadiness(revisionId) {
  const revision = await prisma.resultRevision.findUnique({ where: { id: revisionId } });
  if (!revision) throw notFound("Result revision");
  const blockers = await publicationBlockers(prisma, revision);
  return { revisionId, revisionNumber: revision.revisionNumber, publishable: blockers.length === 0, blockers };
}

// ── revisions ───────────────────────────────────────────────────────────

const toNumber = (r) => ({ ...r, rawScore: Number(r.rawScore) });

async function scoredResults(tx, examId) {
  const rows = await tx.result.findMany({ where: { examId, rawScore: { not: null } }, orderBy: { rollNumber: "asc" } });
  return rows.map(toNumber);
}

const checksum = (rows) => sha256(JSON.stringify(rows.map((r) => [r.rollNumber, r.shiftId, r.rawScore, r.scoreId])));

function meritLists(ranked) {
  const groups = { ALL: ranked };
  for (const entry of ranked) (groups[entry.category] ||= []).push(entry);
  return Object.entries(groups).map(([category, list]) => ({
    category,
    candidateCount: list.length,
    topScore: list[0].normalisedScore,
    lowestScore: list[list.length - 1].normalisedScore,
  }));
}

const toInput = (revisionId, r) => ({
  revisionId,
  rollNumber: r.rollNumber,
  candidateId: r.candidateId,
  candidateName: r.candidateName,
  category: r.category,
  dateOfBirth: r.dateOfBirth,
  applicationSubmittedAt: r.applicationSubmittedAt,
  shiftId: r.shiftId,
  rawScore: r.rawScore,
  correctCount: r.correctCount,
  wrongCount: r.wrongCount,
  scoreId: r.scoreId,
  answerKeyVersionId: r.answerKeyVersionId,
  answerKeyStatus: r.answerKeyStatus,
});

const rankRow = (revisionId, r) => ({
  revisionId,
  rollNumber: r.rollNumber,
  candidateId: r.candidateId,
  candidateName: r.candidateName,
  category: r.category,
  shiftId: r.shiftId,
  rawScore: r.rawScore,
  normalisedScore: r.normalisedScore,
  overallRank: r.overallRank,
  categoryRank: r.categoryRank,
});

// Builds a new immutable revision (normalise -> rank -> merit lists).
async function createRevision(examId, reason, createdBy) {
  return prisma.$transaction(
    async (tx) => {
      await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${`result:${examId}`}))`;
      const rows = await scoredResults(tx, examId);
      if (rows.length === 0) throw conflict("No scored candidates for this exam yet");

      const inputChecksum = checksum(rows);
      const latest = await tx.resultRevision.findFirst({ where: { examId }, orderBy: { revisionNumber: "desc" } });
      if (latest?.inputChecksum === inputChecksum) throw conflict(`Nothing changed since revision ${latest.revisionNumber}`);

      const { method, shiftStats, globalStats, scored } = normalise(rows);
      const ranked = rank(scored);
      const lastNorm = await tx.normalisationVersion.findFirst({ where: { examId }, orderBy: { version: "desc" } });
      const normalisation = await tx.normalisationVersion.create({
        data: { examId, version: (lastNorm?.version || 0) + 1, method, shiftStats, globalStats },
      });
      const revision = await tx.resultRevision.create({
        data: {
          examId,
          revisionNumber: (latest?.revisionNumber || 0) + 1,
          normalisationVersionId: normalisation.id,
          reason,
          inputChecksum,
          createdBy,
        },
      });
      await tx.candidateRank.createMany({ data: ranked.map((r) => rankRow(revision.id, r)) });
      await tx.meritList.createMany({ data: meritLists(ranked).map((m) => ({ ...m, revisionId: revision.id })) });
      // Immutable inputs: rebuild + "every mark traces to its sheet score, key and normalisation".
      for (let i = 0; i < rows.length; i += 5000) {
        await tx.revisionInput.createMany({ data: rows.slice(i, i + 5000).map((r) => toInput(revision.id, r)) });
      }
      await audit({ action: "RESULT_REVISION_CREATED", entityType: "ResultRevision", entityId: revision.id, details: { revisionNumber: revision.revisionNumber, candidates: ranked.length } }, tx);
      return { ...revision, candidates: ranked.length, normalisation: { method, shiftStats, globalStats } };
    },
    { timeout: 300000 },
  );
}

// Controlled release: nothing is visible to candidates until releaseAt has
// passed AND the scheduler has published the revision.
async function scheduleRelease(revisionId, releaseAt) {
  const scheduled = await scheduleInTx(revisionId, releaseAt);
  await invalidate(visibleKey(scheduled.examId));
  return scheduled;
}

function scheduleInTx(revisionId, releaseAt) {
  return prisma.$transaction(async (tx) => {
    const revision = await tx.resultRevision.findUnique({ where: { id: revisionId } });
    if (!revision) throw notFound("Result revision");
    if (revision.status !== "DRAFT") throw conflict(`Revision is already ${revision.status.toLowerCase()}`);
    const newer = await tx.resultRevision.findFirst({ where: { examId: revision.examId, revisionNumber: { gt: revision.revisionNumber } } });
    if (newer) throw badRequest(`Revision ${newer.revisionNumber} is newer; schedule that one instead`);
    const blockers = await publicationBlockers(tx, revision);
    if (blockers.length) throw conflict(`Revision ${revision.revisionNumber} cannot be published yet: ${blockers.join("; ")}`, { blockers });

    // Only one scheduled revision per exam: an earlier schedule goes back to draft.
    await tx.resultRevision.updateMany({ where: { examId: revision.examId, status: "SCHEDULED" }, data: { status: "DRAFT", releaseAt: null } });
    const scheduled = await tx.resultRevision.update({ where: { id: revisionId }, data: { status: "SCHEDULED", releaseAt } });
    await publish(tx, EVENTS.RESULT_PUBLICATION_SCHEDULED, {
      examId: revision.examId,
      revisionId,
      revisionNumber: revision.revisionNumber,
      releaseAt: releaseAt.toISOString(),
    });
    await audit({ action: "RESULT_SCHEDULED", entityType: "ResultRevision", entityId: revisionId, details: { releaseAt } }, tx);
    return scheduled;
  });
}

async function publishRevision(revision) {
  const published = await prisma.$transaction(
    async (tx) => {
      // Re-checked at release time: something may have changed since scheduling.
      const blockers = await publicationBlockers(tx, revision);
      if (blockers.length) {
        logger.error("scheduled revision NOT published: blocked", { revisionId: revision.id, blockers });
        return null;
      }
      const claimed = await tx.resultRevision.updateMany({
        where: { id: revision.id, status: "SCHEDULED", releaseAt: { lte: clock.now() } },
        // publishedAt = the announced minute, not whenever the scheduler woke up.
        data: { status: "PUBLISHED", publishedAt: revision.releaseAt },
      });
      if (claimed.count === 0) return null; // another instance released it
      const previous = await tx.resultRevision.findFirst({ where: { examId: revision.examId, status: "PUBLISHED", id: { not: revision.id } } });
      if (previous) await tx.resultRevision.update({ where: { id: previous.id }, data: { status: "SUPERSEDED" } });

      const ranks = await tx.candidateRank.findMany({ where: { revisionId: revision.id }, orderBy: { overallRank: "asc" } });
      await publish(tx, previous ? EVENTS.RESULT_REVISED : EVENTS.RESULT_PUBLISHED, {
        examId: revision.examId,
        revisionId: revision.id,
        revisionNumber: revision.revisionNumber,
        reason: revision.reason,
        previousRevisionNumber: previous?.revisionNumber ?? null,
        ranks: ranks.map((r) => ({
          rollNumber: r.rollNumber,
          candidateId: r.candidateId,
          candidateName: r.candidateName,
          category: r.category,
          overallRank: r.overallRank,
          categoryRank: r.categoryRank,
          normalisedScore: Number(r.normalisedScore),
        })),
      });
      return ranks;
    },
    { timeout: 120000 },
  );
  if (published) await invalidate(visibleKey(revision.examId));
  return Boolean(published);
}

// Called by the release scheduler loop.
async function releaseDueRevisions() {
  const due = await prisma.resultRevision.findMany({ where: { status: "SCHEDULED", releaseAt: { lte: clock.now() } } });
  let released = 0;
  for (const revision of due) if (await publishRevision(revision)) released++;
  return released;
}

// ── queries ─────────────────────────────────────────────────────────────

// ── candidate lookups (result-day read path) ────────────────────────────
//
// A revision becomes visible at its announced minute for EVERYONE at once:
// visibility is decided by releaseAt <= clock.now(), not by when the
// scheduler happened to flip the status. Lookups only touch the result
// service's own tables (revisions + ranks are immutable once built), so they
// keep working while scanning / scoring services are stopped.
const visibleKey = (examId) => `result-visible:${examId}`;
const rankKey = (revisionId, candidateId) => `result-rank:${revisionId}:${candidateId}`;

async function loadVisible(examId) {
  const now = clock.now();
  const revision = await prisma.resultRevision.findFirst({
    where: { examId, OR: [{ status: "PUBLISHED" }, { status: "SCHEDULED", releaseAt: { lte: now } }] },
    orderBy: { revisionNumber: "desc" },
    select: { id: true },
  });
  const next = await prisma.resultRevision.findFirst({
    where: { examId, status: "SCHEDULED", releaseAt: { gt: now } },
    orderBy: { releaseAt: "asc" },
    select: { releaseAt: true },
  });
  return { id: revision?.id || null, nextReleaseAt: next?.releaseAt?.toISOString() || null };
}

// Cached for a few seconds, but the cached answer carries the next release
// minute: once the clock passes it the answer is recomputed immediately, so
// the switch happens at the announced instant, not "within the TTL".
async function visibleRevisionId(examId) {
  const hit = await cached(visibleKey(examId), 5, () => loadVisible(examId));
  if (hit.nextReleaseAt && clock.now() >= new Date(hit.nextReleaseAt)) {
    const fresh = await loadVisible(examId);
    await invalidate(visibleKey(examId));
    return fresh.id;
  }
  return hit.id;
}

// Every revision the candidate could have seen, with the reason it was made:
// answers "why did my marks change?" (invariant 7, scenario 10).
async function candidateHistory(examId, candidateId, upToRevisionNumber) {
  const revisions = await prisma.resultRevision.findMany({
    where: { examId, revisionNumber: { lte: upToRevisionNumber }, status: { in: ["PUBLISHED", "SUPERSEDED"] } },
    orderBy: { revisionNumber: "asc" },
    include: { normalisation: { select: { version: true, method: true } }, ranks: { where: { candidateId } }, inputs: { where: { candidateId } } },
  });
  return revisions.map((r) => ({
    revisionNumber: r.revisionNumber,
    reason: r.reason,
    publishedAt: r.publishedAt,
    normalisationVersion: r.normalisation.version,
    rawScore: r.ranks[0] ? Number(r.ranks[0].rawScore) : null,
    normalisedScore: r.ranks[0] ? Number(r.ranks[0].normalisedScore) : null,
    overallRank: r.ranks[0]?.overallRank ?? null,
    correctCount: r.inputs[0]?.correctCount ?? null,
    wrongCount: r.inputs[0]?.wrongCount ?? null,
    answerKeyVersionId: r.inputs[0]?.answerKeyVersionId ?? null,
  }));
}

async function getMyResult(candidateId, examId) {
  const revisionId = await visibleRevisionId(examId);
  if (!revisionId) return { published: false };
  // Immutable per revision -> safe to cache for a long time.
  return cached(rankKey(revisionId, candidateId), 3600, async () => {
    const revision = await prisma.resultRevision.findUnique({ where: { id: revisionId }, include: { normalisation: { select: { version: true, method: true } } } });
    const entry = await prisma.candidateRank.findFirst({ where: { revisionId, candidateId } });
    if (!entry) return { published: true, revisionNumber: revision.revisionNumber, found: false };
    const input = await prisma.revisionInput.findUnique({ where: { revisionId_rollNumber: { revisionId, rollNumber: entry.rollNumber } } });
    return {
      published: true,
      revisionNumber: revision.revisionNumber,
      revisionReason: revision.reason,
      publishedAt: revision.releaseAt || revision.publishedAt,
      rollNumber: entry.rollNumber,
      rawScore: Number(entry.rawScore),
      normalisedScore: Number(entry.normalisedScore),
      overallRank: entry.overallRank,
      categoryRank: entry.categoryRank,
      category: entry.category,
      correctCount: input?.correctCount ?? null,
      wrongCount: input?.wrongCount ?? null,
      // traceability (invariant 5)
      scoreId: input?.scoreId ?? null,
      answerKeyVersionId: input?.answerKeyVersionId ?? null,
      normalisationVersion: revision.normalisation.version,
      normalisationMethod: revision.normalisation.method,
      history: await candidateHistory(examId, candidateId, revision.revisionNumber),
    };
  });
}

// ── rebuild (scenario 18) ───────────────────────────────────────────────
//
// Rebuilds a revision's ranks and merit lists from its own history: the
// immutable input snapshot + the normalisation version it recorded. The
// result is checked against the stored input checksum and, for a published
// revision, against the ranks announced in the result.published / revised
// event this service emitted (its outbox). Any difference aborts.
async function rebuildRevision(revisionId) {
  return prisma.$transaction(
    async (tx) => {
      const revision = await tx.resultRevision.findUnique({ where: { id: revisionId }, include: { normalisation: true } });
      if (!revision) throw notFound("Result revision");
      const inputs = (await tx.revisionInput.findMany({ where: { revisionId }, orderBy: { rollNumber: "asc" } })).map((r) => ({ ...r, rawScore: Number(r.rawScore) }));
      if (!inputs.length) throw conflict("This revision has no recorded inputs to rebuild from");
      if (checksum(inputs) !== revision.inputChecksum) throw conflict("Recorded inputs do not match the revision checksum; refusing to rebuild");

      const { scored } = normalise(inputs);
      const ranked = rank(scored);
      const expected = await announcedRanks(tx, revision);
      if (expected) {
        const mismatch = ranked.find((r) => {
          const e = expected.get(r.rollNumber);
          return !e || e.overallRank !== r.overallRank || e.categoryRank !== r.categoryRank || Number(e.normalisedScore) !== r.normalisedScore;
        });
        if (mismatch || expected.size !== ranked.length) throw conflict(`Rebuilt ranks differ from the published ones (roll ${mismatch?.rollNumber ?? "count"}); refusing to replace`);
      }
      await tx.candidateRank.deleteMany({ where: { revisionId } });
      await tx.meritList.deleteMany({ where: { revisionId } });
      await tx.candidateRank.createMany({ data: ranked.map((r) => rankRow(revisionId, r)) });
      await tx.meritList.createMany({ data: meritLists(ranked).map((m) => ({ ...m, revisionId })) });
      await audit({ action: "RESULT_REVISION_REBUILT", entityType: "ResultRevision", entityId: revisionId, details: { candidates: ranked.length, verifiedAgainstPublished: Boolean(expected) } }, tx);
      return { revisionId, revisionNumber: revision.revisionNumber, candidates: ranked.length, verifiedAgainstPublished: Boolean(expected) };
    },
    { timeout: 300000 },
  );
}

// Ranks this service announced when the revision went live (own outbox).
async function announcedRanks(tx, revision) {
  const event = await tx.outboxEvent.findFirst({
    where: { source: "result-service", eventType: { in: [EVENTS.RESULT_PUBLISHED, EVENTS.RESULT_REVISED] }, payload: { path: ["revisionId"], equals: revision.id } },
  });
  if (!event) return null;
  return new Map(event.payload.ranks.map((r) => [r.rollNumber, r]));
}

const listRevisions = (examId) =>
  prisma.resultRevision.findMany({ where: { examId }, include: { meritLists: true, normalisation: true }, orderBy: { revisionNumber: "desc" } });

async function getRevision(revisionId) {
  const revision = await prisma.resultRevision.findUnique({ where: { id: revisionId }, include: { meritLists: true, normalisation: true } });
  if (!revision) throw notFound("Result revision");
  return revision;
}

async function listRanks(revisionId, { category, ...page }) {
  const where = { revisionId, category };
  const [items, total] = await Promise.all([
    prisma.candidateRank.findMany({ where, ...pageArgs(page), orderBy: { overallRank: "asc" } }),
    prisma.candidateRank.count({ where }),
  ]);
  return { items, total, ...page };
}

async function rawMarks(examId, page) {
  const where = { examId };
  const [items, total] = await Promise.all([
    prisma.result.findMany({ where, ...pageArgs(page), orderBy: { rollNumber: "asc" } }),
    prisma.result.count({ where }),
  ]);
  return { items, total, ...page };
}

// Live shift statistics from the current raw marks.
async function shiftStatistics(examId) {
  const rows = await scoredResults(prisma, examId);
  if (rows.length === 0) return { shifts: {}, overall: null };
  const byShift = {};
  for (const row of rows) (byShift[row.shiftId] ||= []).push(row.rawScore);
  return {
    shifts: Object.fromEntries(Object.entries(byShift).map(([shiftId, values]) => [shiftId, stats(values)])),
    overall: stats(rows.map((r) => r.rawScore)),
  };
}

module.exports = {
  registerCandidate,
  recordScores,
  onSheetAccepted,
  onReviewOpened,
  onReviewResolved,
  onAnswerKeyPublished,
  publicationBlockers,
  getReadiness,
  rebuildRevision,
  createRevision,
  scheduleRelease,
  releaseDueRevisions,
  getMyResult,
  listRevisions,
  getRevision,
  listRanks,
  rawMarks,
  shiftStatistics,
};
