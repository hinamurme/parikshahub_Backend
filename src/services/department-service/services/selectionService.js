const { EVENTS } = require("../../../events/eventTypes");
const { publish } = require("./events");
const { selectCandidates } = require("./selection");

const toSelectionRow = (examId, revisionNumber) => (s) => ({
  postId: s.postId,
  examId,
  resultRevision: revisionNumber,
  rollNumber: s.rollNumber,
  candidateId: s.candidateId,
  candidateName: s.candidateName,
  category: s.category,
  overallRank: s.overallRank,
  selectedAgainst: s.selectedAgainst,
});

// What changed for one post compared with the previous revision.
function diff(previous, current) {
  const before = new Set(previous.map((s) => s.rollNumber));
  const after = new Set(current.map((s) => s.rollNumber));
  return {
    added: current.filter((s) => !before.has(s.rollNumber)).map((s) => s.rollNumber),
    removed: previous.filter((s) => !after.has(s.rollNumber)).map((s) => s.rollNumber),
  };
}

// result.published / result.revised -> selections per post, then one signed
// delivery per department webhook containing ONLY that department's posts.
async function onResult(tx, payload, eventType) {
  const { examId, revisionNumber, previousRevisionNumber, ranks } = payload;
  const posts = await tx.recruitmentPost.findMany({ where: { examId }, include: { department: { include: { webhooks: { where: { isActive: true } } } } } });
  if (posts.length === 0) return;

  const selections = selectCandidates(posts, ranks).map(toSelectionRow(examId, revisionNumber));
  await tx.departmentSelection.createMany({ data: selections, skipDuplicates: true });
  const previous = previousRevisionNumber
    ? await tx.departmentSelection.findMany({ where: { examId, resultRevision: previousRevisionNumber } })
    : [];

  const departments = new Map(posts.map((p) => [p.departmentId, p.department]));
  for (const department of departments.values()) {
    const ownPosts = posts.filter((p) => p.departmentId === department.id);
    const data = {
      examId,
      resultRevision: revisionNumber,
      previousRevision: previousRevisionNumber,
      isRevision: eventType === "result.revised",
      posts: ownPosts.map((post) => {
        const current = selections.filter((s) => s.postId === post.id);
        return {
          postCode: post.code,
          title: post.title,
          vacancies: post.vacancies,
          selected: current.map(({ rollNumber, candidateName, category, overallRank, selectedAgainst }) => ({ rollNumber, candidateName, category, overallRank, selectedAgainst })),
          changes: previousRevisionNumber ? diff(previous.filter((s) => s.postId === post.id), current) : undefined,
        };
      }),
    };
    await tx.departmentDelivery.createMany({
      data: department.webhooks.map((webhook) => ({
        departmentId: department.id,
        webhookId: webhook.id,
        eventType: "selection.updated",
        idempotencyKey: `${webhook.id}:selection:${examId}:r${revisionNumber}`,
        payload: data,
        priority: data.isRevision ? 10 : 0,
      })),
      skipDuplicates: true,
    });
  }
  await publish(tx, EVENTS.DEPARTMENT_SELECTION_UPDATED, {
    examId,
    resultRevision: revisionNumber,
    departments: [...departments.keys()],
    selectedCount: selections.length,
  });
}

module.exports = { onResult };
