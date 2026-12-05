const { createPublisher } = require("../../../events/publishers/eventPublisher");

// Events recorded by this service carry source "application-service".
module.exports = { publish: createPublisher("application-service") };
