const { createMessagingVendor } = require("./messagingVendor");
const { startSimulator } = require("./switchboard");

// WhatsApp vendor: the fallback channel (more reliable, lower throughput).
const createWhatsappVendor = () => createMessagingVendor({ channel: "WHATSAPP", ratePerSecond: 50, silentFailureRate: 0.005 });

if (require.main === module) startSimulator(createWhatsappVendor().app, Number(process.env.PORT || 5003), "whatsapp-vendor");

module.exports = { createWhatsappVendor };
