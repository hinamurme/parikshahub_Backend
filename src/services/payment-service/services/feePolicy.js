const config = require("../../../config/env");

// Application fee exemption: SC, ST, PwD and women candidates (the usual rule
// for central government recruitment). Everyone else pays the standard fee.
function applicationFee(candidate) {
  if (["SC", "ST"].includes(candidate.category)) return { waived: true, reason: `Category ${candidate.category}` };
  if (candidate.isPwd) return { waived: true, reason: "Person with disability" };
  if (candidate.gender === "FEMALE") return { waived: true, reason: "Women candidate" };
  return { waived: false, amountPaise: config.payment.applicationFeePaise };
}

module.exports = { applicationFee, objectionFeePaise: () => config.payment.objectionFeePaise };
