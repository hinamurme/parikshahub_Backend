const { createMessagingVendor } = require("./messagingVendor");
const { startSimulator } = require("./switchboard");

// SMS vendor: 100 messages/second, ~2% silent delivery failure.
const createSmsVendor = () => createMessagingVendor({ channel: "SMS", ratePerSecond: 100, silentFailureRate: 0.02 });

if (require.main === module) startSimulator(createSmsVendor().app, Number(process.env.PORT || 5002), "sms-vendor");

module.exports = { createSmsVendor };
