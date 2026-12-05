// Hide personal data from staff screens and logs that do not need it.
const maskPhone = (phone) => (phone ? `${"*".repeat(Math.max(0, phone.length - 4))}${phone.slice(-4)}` : phone);

module.exports = { maskPhone };
