// Pure marking rules. Bump SCORING_VERSION whenever these rules change, so
// every stored score says exactly which rules produced it.
const SCORING_VERSION = 1;

// Marks in quarter-points to avoid floating point error:
// correct +1, wrong -0.25, blank 0, dropped question +1 for everyone.
const QUARTERS = { correct: 4, wrong: -1, blank: 0, dropped: 4 };

// A response is a string of marked options: "" (blank), "B", or "AC"
// (more than one bubble filled = invalid, marked as wrong).
function judge(marked, question) {
  if (question.isDropped) return "dropped";
  if (!marked) return "blank";
  if (marked.length > 1) return "wrong";
  return question.correctOptions.includes(marked) ? "correct" : "wrong";
}

function scoreSheet(responses, questions) {
  const counts = { correct: 0, wrong: 0, blank: 0, dropped: 0 };
  for (const question of questions) counts[judge(responses[String(question.questionNumber)] || "", question)]++;
  const quarters = Object.entries(counts).reduce((sum, [kind, count]) => sum + QUARTERS[kind] * count, 0);
  return {
    correctCount: counts.correct,
    wrongCount: counts.wrong,
    blankCount: counts.blank,
    droppedCount: counts.dropped,
    rawScore: quarters / 4,
  };
}

module.exports = { SCORING_VERSION, scoreSheet };
