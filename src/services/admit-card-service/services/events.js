const { createPublisher } = require("../../../events/publishers/eventPublisher");

module.exports = { publish: createPublisher("admit-card-service") };
