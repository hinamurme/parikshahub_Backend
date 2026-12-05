// Picks selected candidates for recruitment posts from a merit list (pure).
//
// Posts are filled in priority order. For each post the unreserved (UR)
// vacancies are filled first by overall merit from ALL categories; then each
// reserved vacancy is filled by merit from that category only. A candidate is
// selected for at most one post.
const RESERVED = ["OBC", "SC", "ST", "EWS"];

function selectCandidates(posts, ranks) {
  const merit = [...ranks].sort((a, b) => a.overallRank - b.overallRank);
  const taken = new Set();
  const selections = [];

  const take = (post, bucket, eligible, count) => {
    for (const candidate of merit) {
      if (count <= 0) break;
      if (taken.has(candidate.rollNumber) || !eligible(candidate)) continue;
      taken.add(candidate.rollNumber);
      selections.push({ postId: post.id, selectedAgainst: bucket, ...candidate });
      count--;
    }
  };

  const ordered = [...posts].sort((a, b) => a.priority - b.priority || a.code.localeCompare(b.code));
  for (const post of ordered) {
    take(post, "UR", () => true, post.vacancies.UR || 0);
    for (const category of RESERVED) take(post, category, (c) => c.category === category, post.vacancies[category] || 0);
  }
  return selections;
}

module.exports = { selectCandidates };
