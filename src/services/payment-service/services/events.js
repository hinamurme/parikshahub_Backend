const { createPublisher } = require("../../../events/publishers/eventPublisher");

module.exports = { publish: createPublisher("payment-service") };
