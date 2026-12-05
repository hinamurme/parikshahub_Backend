// Merit ranking with a total, documented tie-break order (pure function):
//   1. higher normalised score            (assessment rule)
//   2. fewer wrong answers                 (assessment rule)
//   3. earlier date of birth (older first) (assessment rule)
//   4. earlier application submission     (our addition: the brief stops at DOB)
//   5. roll number                         (our addition: always unique, so the
//                                           order is total and re-runs are identical)
const time = (value) => new Date(value).getTime();

function compare(a, b) {
  return (
    b.normalisedScore - a.normalisedScore ||
    (a.wrongCount ?? 0) - (b.wrongCount ?? 0) ||
    time(a.dateOfBirth) - time(b.dateOfBirth) ||
    time(a.applicationSubmittedAt) - time(b.applicationSubmittedAt) ||
    a.rollNumber.localeCompare(b.rollNumber)
  );
}

function rank(entries) {
  const categoryCounters = {};
  return [...entries].sort(compare).map((entry, index) => {
    categoryCounters[entry.category] = (categoryCounters[entry.category] || 0) + 1;
    return { ...entry, overallRank: index + 1, categoryRank: categoryCounters[entry.category] };
  });
}

module.exports = { rank };
